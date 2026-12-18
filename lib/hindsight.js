// The hindsight engine: grades every roster move and lineup in a Sleeper
// league using what actually happened afterwards. Pure numbers, no AI.

const sleeper = require("./sleeper");
const { scoreStats, bestLineup, startingSlots, SLOT_ELIGIBILITY, round2 } = require("./scoring");
const { reviewDraft } = require("./draft");

const MOVE_TYPES = new Set(["waiver", "free_agent", "trade"]);

function playerInfo(players, id) {
  const p = players[id];
  const isTeam = !p || p.position === "DEF" || /^[A-Z]{2,3}$/.test(id);
  const base = p || { name: id, position: "DEF", positions: ["DEF"], team: id };
  return {
    id,
    name: isTeam && !p ? `${id} D/ST` : base.name,
    position: base.position,
    positions: base.positions && base.positions.length ? base.positions : [base.position],
    team: base.team,
    image: isTeam
      ? `https://sleepercdn.com/images/team_logos/nfl/${id.toLowerCase()}.png`
      : `https://sleepercdn.com/content/nfl/players/thumb/${id}.jpg`,
  };
}

// Last week whose games are all finished.
function lastFinalWeek(league, state) {
  const lastScored = Number(league.settings && league.settings.last_scored_leg) || 0;
  if (String(league.season) !== String(state.season)) return lastScored || 17;
  if (state.season_type === "pre") return 0;
  const inProgress = state.season_type === "regular" || state.season_type === "post" ? state.week : 18;
  return Math.max(0, Math.min(lastScored || inProgress - 1, inProgress - 1));
}

async function resolveUser(usernameOrId) {
  const user = await sleeper.getUser(usernameOrId);
  if (!user) throw Object.assign(new Error(`No Sleeper user "${usernameOrId}"`), { status: 404 });
  return user;
}

async function listLeagues(usernameOrId, season) {
  const user = await resolveUser(usernameOrId);
  const state = await sleeper.getState();
  const yr = season || state.season;
  const leagues = (await sleeper.getUserLeagues(user.user_id, yr)) || [];
  return {
    user: { id: user.user_id, name: user.display_name || user.username },
    season: String(yr),
    leagues: leagues.map((l) => ({ id: l.league_id, name: l.name, status: l.status, teams: l.total_rosters })),
  };
}

// Fetch everything needed for one league, then compute.
async function loadLeague(leagueId) {
  const [state, league] = await Promise.all([sleeper.getState(), sleeper.getLeague(leagueId)]);
  if (!league) throw Object.assign(new Error(`No Sleeper league "${leagueId}"`), { status: 404 });
  const lastWeek = lastFinalWeek(league, state);
  const weeks = Array.from({ length: lastWeek }, (_, i) => i + 1);
  // Moves made this week (after the last finished week) still get listed.
  const txWeeks = [...weeks, lastWeek + 1];

  const [users, rosters, players, matchups, transactions, stats, draft, draftPicks] = await Promise.all([
    sleeper.getLeagueUsers(leagueId),
    sleeper.getRosters(leagueId),
    sleeper.getPlayers(),
    Promise.all(weeks.map((w) => sleeper.getMatchups(leagueId, w, true))),
    Promise.all(txWeeks.map((w) => sleeper.getTransactions(leagueId, w, w <= lastWeek))),
    Promise.all(weeks.map((w) => sleeper.getWeekStats(league.season, w, true))),
    league.draft_id ? sleeper.getDraft(league.draft_id) : null,
    league.draft_id ? sleeper.getDraftPicks(league.draft_id) : null,
  ]);

  return computeHindsight({
    league,
    users: users || [],
    rosters: rosters || [],
    players: players || {},
    lastWeek,
    matchupsByWeek: Object.fromEntries(weeks.map((w, i) => [w, matchups[i] || []])),
    transactions: transactions.flat().filter(Boolean),
    statsByWeek: Object.fromEntries(weeks.map((w, i) => [w, stats[i] || {}])),
    draft,
    draftPicks: draftPicks || [],
  });
}

// Pure function over already-fetched data (this is what the tests exercise).
function computeHindsight({ league, users, rosters, players, lastWeek, matchupsByWeek, transactions, statsByWeek, draft = null, draftPicks = [] }) {
  const scoring = league.scoring_settings || {};
  const weeks = Array.from({ length: lastWeek }, (_, i) => i + 1);
  const info = (id) => playerInfo(players, id);

  // ----- Teams -----
  const userById = Object.fromEntries(users.map((u) => [u.user_id, u]));
  const teams = {};
  for (const r of rosters) {
    const u = userById[r.owner_id] || {};
    teams[r.roster_id] = {
      rosterId: r.roster_id,
      ownerId: r.owner_id,
      coOwnerIds: r.co_owners || [],
      owner: u.display_name || "Unclaimed team",
      teamName: (u.metadata && u.metadata.team_name) || `Team ${u.display_name || r.roster_id}`,
      avatar: u.avatar ? `https://sleepercdn.com/avatars/thumbs/${u.avatar}` : null,
    };
  }

  // ----- Player points: official league points when Sleeper has them -----
  const official = {}; // week -> pid -> pts
  const onRoster = {}; // week -> rosterId -> Set(pid)
  const started = {}; // week -> rosterId -> Set(pid)
  for (const w of weeks) {
    official[w] = {};
    onRoster[w] = {};
    started[w] = {};
    for (const m of matchupsByWeek[w]) {
      Object.assign(official[w], m.players_points || {});
      onRoster[w][m.roster_id] = new Set(m.players || []);
      started[w][m.roster_id] = new Set((m.starters || []).filter((p) => p && p !== "0"));
    }
  }
  const pointsOf = (pid, w) => {
    if (official[w] && pid in official[w]) return official[w][pid];
    return scoreStats(statsByWeek[w] && statsByWeek[w][pid], scoring);
  };
  const sum = (arr) => round2(arr.reduce((a, b) => a + b, 0));

  // ----- Replacement level: what your league's waiver wire offered -----
  // Raw points can't be compared across positions (a TE at 9 is worth more than
  // a WR at 9), so moves are judged on points over replacement instead.
  // Did the player actually play that week? Byes, injuries and inactives don't count.
  // Sleeper sends a stats entry for inactive players too (team snap counts,
  // "active" flags) but only sets gp when they took the field. Without gp,
  // count the week only if they scored.
  const played = (pid, w) => {
    const st = statsByWeek[w] && statsByWeek[w][pid];
    if (st && st.gp !== undefined) return st.gp > 0;
    return pointsOf(pid, w) !== 0;
  };
  // Average over the games before week w: what a manager could see when
  // deciding who to pick up. Week 1 has no history, so it uses the season.
  const avgCache = {};
  const avgBefore = (pid, w) => {
    const key = `${pid}:${w}`;
    if (!(key in avgCache)) {
      const ws = weeks.filter((x) => (w === 1 || x < w) && played(pid, x));
      avgCache[key] = ws.length ? ws.reduce((a, x) => a + pointsOf(pid, x), 0) / ws.length : 0;
    }
    return avgCache[key];
  };
  const rosteredIn = (w) => new Set(Object.values(onRoster[w] || {}).flatMap((set) => [...set]));
  const replacement = replacementLevels({
    weeks,
    teams: rosters.length,
    rosterPositions: league.roster_positions,
    rosteredForWeek: rosteredIn,
    poolForWeek: (w) =>
      [...new Set([...Object.keys(statsByWeek[w] || {}), ...Object.keys(official[w] || {})])]
        .filter((id) => (players[id] || /^[A-Z]{2,3}$/.test(id)) && played(id, w))
        .map((id) => ({ id, positions: info(id).positions, points: pointsOf(id, w), avg: avgBefore(id, w) })),
  });
  const baselineOf = (pid) => {
    const levels = info(pid).positions.filter((p) => p in replacement).map((p) => replacement[p]);
    return levels.length ? Math.min(...levels) : 0;
  };
  // Points minus replacement level, good weeks and bad. A week the player
  // didn't play counts as 0: you'd have started someone else.
  const valueOf = (pid, w) => (played(pid, w) ? pointsOf(pid, w) - baselineOf(pid) : 0);

  // ----- Weekly lineups: actual vs best possible -----
  const lineupWeeks = {}; // rosterId -> [week rows]
  for (const w of weeks) {
    const byMatchup = {};
    for (const m of matchupsByWeek[w]) {
      if (m.matchup_id != null) (byMatchup[m.matchup_id] ||= []).push(m);
    }
    for (const m of matchupsByWeek[w]) {
      const roster = (m.players || []).map((pid) => ({ ...info(pid), points: pointsOf(pid, w) }));
      const best = bestLineup(roster, league.roster_positions);
      const actual = round2(m.points || 0);
      const opp = m.matchup_id != null ? (byMatchup[m.matchup_id] || []).find((o) => o.roster_id !== m.roster_id) : null;
      const oppPts = opp ? round2(opp.points || 0) : null;
      const startedSet = started[w][m.roster_id];
      const benched = best.lineup
        .filter((l) => l.player && !startedSet.has(l.player.id))
        .map((l) => ({ id: l.player.id, name: l.player.name, points: l.player.points, slot: l.slot }));
      (lineupWeeks[m.roster_id] ||= []).push({
        week: w,
        actual,
        best: best.points,
        leftOnBench: round2(Math.max(0, best.points - actual)),
        opponent: opp ? teams[opp.roster_id]?.teamName : null,
        opponentPoints: oppPts,
        result: oppPts == null ? null : actual > oppPts ? "W" : actual < oppPts ? "L" : "T",
        hindsightLoss: oppPts != null && actual < oppPts && best.points > oppPts,
        shouldHaveStarted: benched,
      });
    }
  }

  // ----- Roster moves -----
  const weeksAfter = (w) => weeks.filter((x) => x >= Math.max(1, w));
  const moves = {}; // rosterId -> [moves]
  const done = transactions
    .filter((t) => t.status === "complete" && MOVE_TYPES.has(t.type))
    .sort((a, b) => (a.leg - b.leg) || (a.status_updated || a.created || 0) - (b.status_updated || b.created || 0));

  for (const t of done) {
    for (const rid of t.roster_ids || []) {
      const span = weeksAfter(t.leg);
      const added = Object.entries(t.adds || {}).filter(([, r]) => r === rid).map(([pid]) => pid);
      const dropped = Object.entries(t.drops || {}).filter(([, r]) => r === rid).map(([pid]) => pid);

      const adds = added.map((pid) => {
        const kept = span.filter((w) => onRoster[w][rid] && onRoster[w][rid].has(pid));
        const startedWeeks = kept.filter((w) => started[w][rid] && started[w][rid].has(pid));
        return {
          ...info(pid),
          replacementLevel: round2(baselineOf(pid)),
          weeksOnRoster: kept.length,
          pointsForYou: sum(kept.map((w) => pointsOf(pid, w))),
          pointsStarted: sum(startedWeeks.map((w) => pointsOf(pid, w))),
          valueForYou: sum(kept.map((w) => valueOf(pid, w))),
        };
      });
      // A dropped player only counts while another team in the league rostered
      // them. If nobody picked them up, letting them go cost nothing.
      const drops = dropped.map((pid) => {
        const elsewhere = span.filter((w) =>
          Object.entries(onRoster[w] || {}).some(([r, set]) => Number(r) !== rid && set.has(pid)),
        );
        return {
          ...info(pid),
          replacementLevel: round2(baselineOf(pid)),
          weeksElsewhere: elsewhere.length,
          pointsAfter: sum(span.map((w) => pointsOf(pid, w))),
          pointsElsewhere: sum(elsewhere.map((w) => pointsOf(pid, w))),
          valueAfter: sum(elsewhere.map((w) => valueOf(pid, w))),
          pointsForOthersStarted: sum(
            span.map((w) =>
              Object.entries(started[w]).some(([r, set]) => Number(r) !== rid && set.has(pid)) ? pointsOf(pid, w) : 0,
            ),
          ),
        };
      });

      const faabSpent = t.type === "waiver" ? Number(t.settings && t.settings.waiver_bid) || 0 : 0;
      const faabTraded = (t.waiver_budget || []).reduce(
        (acc, b) => acc + (b.receiver === rid ? b.amount : 0) - (b.sender === rid ? b.amount : 0),
        0,
      );
      const picks = (t.draft_picks || [])
        .filter((p) => p.owner_id === rid || p.previous_owner_id === rid)
        .map((p) => ({
          season: p.season,
          round: p.round,
          direction: p.owner_id === rid ? "received" : "sent",
        }));

      const gained = sum(adds.map((a) => a.valueForYou));
      const gaveUp = sum(drops.map((d) => d.valueAfter));
      const rawGained = sum(adds.map((a) => a.pointsForYou));
      const rawGaveUp = sum(drops.map((d) => d.pointsElsewhere));
      (moves[rid] ||= []).push({
        id: t.transaction_id,
        type: t.type,
        week: t.leg,
        pending: t.leg > lastWeek, // no finished games since the move yet
        partners: t.type === "trade" ? (t.roster_ids || []).filter((r) => r !== rid).map((r) => teams[r]?.teamName) : [],
        adds,
        drops,
        faabSpent,
        faabTraded,
        picks,
        valueGained: gained,
        valueGivenUp: gaveUp,
        net: round2(gained - gaveUp), // points above replacement
        pointsGained: rawGained,
        pointsGivenUp: rawGaveUp,
        rawNet: round2(rawGained - rawGaveUp),
      });
    }
  }

  // ----- Draft -----
  const owners = {};
  for (const r of rosters) for (const id of [r.owner_id, ...(r.co_owners || [])]) if (id) owners[id] = r.roster_id;
  const draftReview = reviewDraft(draft, draftPicks, { weeks, info, pointsOf, valueOf, played, onRoster, teams, owners });

  // ----- Per-team summary -----
  const summaries = Object.values(teams).map((team) => {
    const rows = lineupWeeks[team.rosterId] || [];
    const teamMoves = moves[team.rosterId] || [];
    const actual = sum(rows.map((r) => r.actual));
    const best = sum(rows.map((r) => r.best));
    const scored = teamMoves.filter((m) => !m.pending);
    const trades = scored.filter((m) => m.type === "trade");
    const pickups = scored.filter((m) => m.type !== "trade");
    const record = rows.reduce((acc, r) => ({ ...acc, [r.result]: (acc[r.result] || 0) + 1 }), {});
    const efficiency = best > 0 ? round2((actual / best) * 100) : null;
    const pickupNet = sum(pickups.map((m) => m.net));
    const tradeNet = sum(trades.map((m) => m.net));
    return {
      ...team,
      record: `${record.W || 0}-${record.L || 0}${record.T ? "-" + record.T : ""}`,
      pointsFor: actual,
      bestPossible: best,
      leftOnBench: round2(best - actual),
      lineupEfficiency: efficiency,
      hindsightLosses: rows.filter((r) => r.hindsightLoss).length,
      moves: scored.length,
      pickupNet,
      tradeNet,
      faabSpent: sum(pickups.map((m) => m.faabSpent)),
      grades: {
        lineups: gradeEfficiency(efficiency),
        pickups: gradeNet(pickupNet, pickups.length),
        trades: trades.length ? gradeNet(tradeNet, trades.length) : null,
        draft: (draftReview.teams && draftReview.teams[team.rosterId] && draftReview.teams[team.rosterId].grade) || null,
      },
    };
  });

  return {
    league: {
      id: league.league_id,
      name: league.name,
      season: String(league.season),
      scoringType: describeScoring(scoring),
      lastFinalWeek: lastWeek,
      teams: summaries.length,
      replacementLevels: replacement,
    },
    teams: summaries.sort((a, b) => b.pointsFor - a.pointsFor),
    lineupWeeks,
    moves,
    draft: draftReview,
    awards: computeAwards(summaries, moves, lineupWeeks, teams),
  };
}

// Season-long lineup efficiency (actual / best possible).
function gradeEfficiency(pct) {
  if (pct == null) return null;
  if (pct >= 92) return "A";
  if (pct >= 88) return "B";
  if (pct >= 84) return "C";
  if (pct >= 80) return "D";
  return "F";
}

// Grade moves on net value per move, so a busy manager isn't punished just for
// making lots of moves. Three phantom "break-even" moves are added so a team
// with one lucky (or unlucky) move lands nearer the middle.
// Cutoffs come from simulated 12-team seasons on real 2026 stats, where the
// typical manager loses about 2 points of value per move (hot pickups cool
// off, slow starters you drop recover), so a C sits a bit below zero.
const GRADE_PRIOR_MOVES = 3;
function gradeNet(net, count) {
  if (!count) return null;
  const perMove = net / (count + GRADE_PRIOR_MOVES);
  if (perMove >= 2) return "A";
  if (perMove >= -0.5) return "B";
  if (perMove >= -3) return "C";
  if (perMove >= -6) return "D";
  return "F";
}

// How many of the best available free agents set the bar at each position.
const WAIVER_TIER = 3;

// Replacement level per position, from what your league left on the waiver wire.
// Each week, take the players at that position who played but weren't on any
// roster in the league, rank them by their average so far (the guys you'd
// actually have picked up), and average what the top few scored that week. Weekly
// levels are then averaged over the season. Because it uses the league's own
// rosters, it follows the league's settings: more teams, deeper benches or a
// superflex slot leave a thinner waiver wire and a lower bar.
// If a week has no roster data, the rostered pool is estimated from the
// settings instead: the top (teams x roster size) players by average so far.
function replacementLevels({ weeks, teams, rosterPositions, poolForWeek, rosteredForWeek }) {
  const slots = startingSlots(rosterPositions);
  if (!weeks.length || !slots.length) return {};
  const positions = [...new Set(slots.flatMap((s) => SLOT_ELIGIBILITY[s] || [s]))];
  const fits = (p, pos) => p.positions.includes(pos);
  const levels = Object.fromEntries(positions.map((p) => [p, []]));
  const byAvg = (a, b) => b.avg - a.avg;

  for (const w of weeks) {
    const pool = poolForWeek(w).filter((p) => positions.some((pos) => fits(p, pos)));
    let rostered = rosteredForWeek ? rosteredForWeek(w) : new Set();
    if (!rostered.size) {
      const depth = (teams || 0) * (rosterPositions || []).filter((s) => s !== "IR" && s !== "TAXI").length;
      rostered = new Set([...pool].sort(byAvg).slice(0, depth).map((p) => p.id));
    }
    const available = pool.filter((p) => !rostered.has(p.id));
    for (const pos of positions) {
      const tier = available.filter((p) => fits(p, pos)).sort(byAvg).slice(0, WAIVER_TIER);
      if (tier.length) levels[pos].push(tier.reduce((a, p) => a + p.points, 0) / tier.length);
    }
  }
  return Object.fromEntries(
    positions.map((p) => [p, levels[p].length ? round2(levels[p].reduce((a, b) => a + b, 0) / levels[p].length) : 0]),
  );
}

function describeScoring(s) {
  const rec = s.rec || 0;
  const base = rec >= 1 ? "PPR" : rec >= 0.5 ? "Half-PPR" : "Standard";
  return s.pass_td === 6 ? `${base}, 6-pt pass TD` : base;
}

function computeAwards(summaries, moves, lineupWeeks, teams) {
  const all = Object.entries(moves).flatMap(([rid, list]) =>
    list.filter((m) => !m.pending).map((m) => ({ ...m, team: teams[rid]?.teamName })),
  );
  const pickups = all.filter((m) => m.type !== "trade");
  const trades = all.filter((m) => m.type === "trade");
  const drops = all.flatMap((m) => m.drops.map((d) => ({ ...d, team: m.team, week: m.week })));
  const weekRows = Object.entries(lineupWeeks).flatMap(([rid, rows]) =>
    rows.map((r) => ({ ...r, team: teams[rid]?.teamName })),
  );
  const top = (arr, key, dir = -1) => [...arr].sort((a, b) => dir * (a[key] - b[key]))[0] || null;
  const pick = (m) => m && { team: m.team, week: m.week, net: m.net, adds: m.adds.map((a) => a.name), drops: m.drops.map((d) => d.name) };

  return {
    bestPickup: pick(top(pickups, "net")),
    worstPickup: pick(top(pickups, "net", 1)),
    mostLopsidedTrade: pick(top(trades, "net")),
    worstDrop: (() => {
      const d = top(drops, "valueAfter");
      return d && { team: d.team, week: d.week, player: d.name, pointsAfter: d.pointsAfter, valueAfter: d.valueAfter };
    })(),
    worstBenchWeek: (() => {
      const r = top(weekRows, "leftOnBench");
      return r && { team: r.team, week: r.week, leftOnBench: r.leftOnBench, lost: r.hindsightLoss };
    })(),
    mostHindsightLosses: (() => {
      const t = top(summaries, "hindsightLosses");
      return t && t.hindsightLosses ? { team: t.teamName, count: t.hindsightLosses } : null;
    })(),
    bestLineupSetter: (() => {
      const t = top(summaries.filter((s) => s.lineupEfficiency != null), "lineupEfficiency");
      return t && { team: t.teamName, efficiency: t.lineupEfficiency };
    })(),
  };
}

// The view for one manager: their team, their weeks, their moves, plus the league table.
function forUser(result, userId) {
  const team = result.teams.find((t) => t.ownerId === userId || t.coOwnerIds.includes(userId));
  if (!team) throw Object.assign(new Error("That user isn't on a team in this league"), { status: 404 });
  return {
    league: result.league,
    team,
    weeks: result.lineupWeeks[team.rosterId] || [],
    moves: (result.moves[team.rosterId] || []).slice().reverse(),
    standings: result.teams.map(({ coOwnerIds, ...t }) => t),
    awards: result.awards,
    draft: draftView(result.draft, team.rosterId),
  };
}

// Your picks in full; everyone else's as one line each.
function draftView(review, rosterId) {
  if (!review || review.status !== "complete") return review;
  const { teams, ...rest } = review;
  return {
    ...rest,
    mine: teams[rosterId] || null,
    league: Object.values(teams)
      .map(({ picks, byPosition, ...t }) => t)
      .sort((a, b) => b.vsSlot - a.vsSlot),
  };
}

module.exports = { listLeagues, resolveUser, loadLeague, computeHindsight, forUser, lastFinalWeek, gradeEfficiency, gradeNet, replacementLevels };
