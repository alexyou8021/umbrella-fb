// Draft review: how every pick turned out, with perfect hindsight.
//
// Each drafted player gets a season value: points over replacement for every
// week they played, the same measure used for pickups and trades. A pick is
// then compared with a hindsight redraft: if the league redrafted knowing how
// the season went, pick #k would get the k-th most valuable drafted player.
// "vsSlot" is the player's value minus that hindsight value for the slot.
// It's zero-sum across the league, and it accounts for draft position:
// the 1st pick is expected to land the best player, the 120th isn't.
// Auction drafts use price rank instead of pick number.

const { round2 } = require("./scoring");

// Team draft grade: how far a team's total vsSlot is from the league's,
// in league standard deviations.
function gradeDraft(z) {
  if (z == null) return null;
  if (z >= 1) return "A";
  if (z >= 0.35) return "B";
  if (z >= -0.35) return "C";
  if (z >= -1) return "D";
  return "F";
}

// `ctx` gives access to the season the hindsight engine already computed:
//   weeks, info(pid), pointsOf(pid, w), valueOf(pid, w), played(pid, w),
//   onRoster (week -> rosterId -> Set), teams (rosterId -> team), owners (userId -> rosterId)
function reviewDraft(draft, picks, ctx) {
  if (!draft) return { status: "none", message: "This league has no draft on Sleeper." };
  if (draft.status !== "complete") {
    return { status: draft.status || "unknown", message: "The draft isn't finished yet, so there's nothing to review." };
  }
  if (!picks || !picks.length) return { status: "none", message: "Sleeper has no picks for this draft (offline drafts often don't)." };
  if (!ctx.weeks.length) return { status: "early", message: "No games are finished yet, so every pick is still a mystery." };

  const { weeks, info, pointsOf, valueOf, played, onRoster, teams, owners } = ctx;
  const auction = draft.type === "auction";
  const lastWeek = weeks[weeks.length - 1];
  const slotToRoster = draft.slot_to_roster_id || {};

  const rosterOfPick = (p) => {
    const direct = Number(p.roster_id);
    if (direct && teams[direct]) return direct;
    const bySlot = Number(slotToRoster[p.draft_slot]);
    if (bySlot && teams[bySlot]) return bySlot;
    return owners[p.picked_by] || null;
  };

  const rows = picks
    .filter((p) => p.player_id)
    .map((p) => {
      const pid = String(p.player_id);
      const base = info(pid);
      const name = base.name === pid && p.metadata ? `${p.metadata.first_name || ""} ${p.metadata.last_name || ""}`.trim() || pid : base.name;
      const games = weeks.filter((w) => played(pid, w));
      const rosterId = rosterOfPick(p);
      return {
        id: pid,
        name,
        position: base.position || (p.metadata && p.metadata.position),
        team: base.team,
        image: base.image,
        rosterId,
        round: p.round,
        pick: p.pick_no,
        amount: auction ? Number(p.metadata && p.metadata.amount) || 0 : null,
        keeper: Boolean(p.is_keeper),
        games: games.length,
        points: round2(games.reduce((a, w) => a + pointsOf(pid, w), 0)),
        value: round2(games.reduce((a, w) => a + valueOf(pid, w), 0)),
        stillOnRoster: Boolean(rosterId && onRoster[lastWeek] && onRoster[lastWeek][rosterId] && onRoster[lastWeek][rosterId].has(pid)),
      };
    });

  // Hindsight redraft: the k-th slot (by pick, or by price in an auction) is
  // worth the k-th best season value among drafted players.
  const order = auction
    ? [...rows].sort((a, b) => b.amount - a.amount || a.pick - b.pick)
    : [...rows].sort((a, b) => a.pick - b.pick);
  const bestValues = rows.map((r) => r.value).sort((a, b) => b - a);
  order.forEach((r, i) => {
    r.slotRank = i + 1;
    r.hindsightValue = bestValues[i];
    r.vsSlot = round2(r.value - bestValues[i]);
  });

  // "Should have taken": the most valuable player from the next round's worth
  // of picks (the next `teams` picks), not the whole rest of the board, so the
  // suggestion is someone who realistically went around that spot.
  const draftTeams =
    Number(draft.settings && draft.settings.teams) || new Set(rows.map((r) => r.rosterId).filter(Boolean)).size || 1;
  for (const r of order) {
    const later = order.filter(
      (o) => o.slotRank > r.slotRank && o.slotRank <= r.slotRank + draftTeams && o.value > r.value,
    );
    const best = later.sort((a, b) => b.value - a.value)[0];
    r.shouldHaveTaken = best ? { id: best.id, name: best.name, position: best.position, value: best.value, pick: best.pick } : null;
  }

  // Per team.
  const byTeam = {};
  for (const r of order) if (r.rosterId) (byTeam[r.rosterId] ||= []).push(r);
  const totals = Object.entries(byTeam).map(([rid, list]) => ({ rid: Number(rid), vsSlot: list.reduce((a, r) => a + r.vsSlot, 0) }));
  const mean = totals.reduce((a, t) => a + t.vsSlot, 0) / (totals.length || 1);
  const sd = Math.sqrt(totals.reduce((a, t) => a + (t.vsSlot - mean) ** 2, 0) / (totals.length || 1));

  const teamReviews = {};
  for (const { rid, vsSlot } of totals) {
    const list = byTeam[rid];
    const byPosition = {};
    for (const r of list) byPosition[r.position] = round2((byPosition[r.position] || 0) + r.value);
    const sorted = [...list].sort((a, b) => b.vsSlot - a.vsSlot);
    const pickSummary = (r) => r && { name: r.name, position: r.position, round: r.round, pick: r.pick, value: r.value, vsSlot: r.vsSlot };
    teamReviews[rid] = {
      rosterId: rid,
      teamName: teams[rid] && teams[rid].teamName,
      picks: list.sort((a, b) => a.pick - b.pick),
      totalValue: round2(list.reduce((a, r) => a + r.value, 0)),
      vsSlot: round2(vsSlot),
      hits: list.filter((r) => r.value > 0).length,
      stillOnRoster: list.filter((r) => r.stillOnRoster).length,
      byPosition,
      bestPick: pickSummary(sorted[0]),
      worstPick: pickSummary(sorted[sorted.length - 1]),
      grade: gradeDraft(sd > 0 ? (vsSlot - mean) / sd : 0),
    };
  }

  const all = Object.values(byTeam).flat();
  const top = (arr, key, dir = -1) => [...arr].sort((a, b) => dir * (a[key] - b[key]))[0] || null;
  const steal = top(all, "vsSlot");
  const bust = top(all, "vsSlot", 1);
  const firstRounders = all.filter((r) => r.round === 1);
  const teamList = Object.values(teamReviews);
  const awardPick = (r) => r && { team: teams[r.rosterId] && teams[r.rosterId].teamName, player: r.name, position: r.position, round: r.round, pick: r.pick, value: r.value, vsSlot: r.vsSlot };
  const awardTeam = (t) => t && { team: t.teamName, vsSlot: t.vsSlot, grade: t.grade };

  return {
    status: "complete",
    type: draft.type,
    season: draft.season,
    rounds: draft.settings && draft.settings.rounds,
    teams: teamReviews,
    awards: {
      biggestSteal: awardPick(steal),
      biggestBust: awardPick(bust),
      bestFirstRounder: awardPick(top(firstRounders, "value")),
      bestDraft: awardTeam(top(teamList, "vsSlot")),
      worstDraft: awardTeam(top(teamList, "vsSlot", 1)),
    },
  };
}

module.exports = { reviewDraft, gradeDraft };
