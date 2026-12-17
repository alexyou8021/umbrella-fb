// The hindsight engine: grades every roster move and lineup in a Sleeper
// league using what actually happened afterwards. Pure numbers, no AI.

const sleeper = require("./sleeper");
const { scoreStats, bestLineup, startingSlots, SLOT_ELIGIBILITY, round2 } = require("./scoring");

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

  const [users, rosters, players, matchups, transactions, stats] = await Promise.all([
    sleeper.getLeagueUsers(leagueId),
    sleeper.getRosters(leagueId),
    sleeper.getPlayers(),
    Promise.all(weeks.map((w) => sleeper.getMatchups(leagueId, w, true))),
    Promise.all(txWeeks.map((w) => sleeper.getTransactions(leagueId, w, w <= lastWeek))),
    Promise.all(weeks.map((w) => sleeper.getWeekStats(league.season, w, true))),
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
  });
}

// Pure function over already-fetched data (this is what the tests exercise).
function computeHindsight({ league, users, rosters, players, lastWeek, matchupsByWeek, transactions, statsByWeek }) {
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

  // ----- Replacement level: what a waiver-wire body scores at each position -----
  // Raw points can't be compared across positions (a TE at 9 is worth more than
  // a WR at 9), so moves are judged on points above replacement instead.
  const replacement = replacementLevels({
    weeks,
    teams: rosters.length,
    rosterPositions: league.roster_positions,
    poolForWeek: (w) =>
      [...new Set([...Object.keys(statsByWeek[w] || {}), ...Object.keys(official[w] || {})])]
        .filter((id) => players[id] || /^[A-Z]{2,3}$/.test(id))
        .map((id) => ({ id, positions: info(id).positions, points: pointsOf(id, w) })),
  });
  const baselineOf = (pid) => {
    const levels = info(pid).positions.filter((p) => p in replacement).map((p) => replacement[p]);
    return levels.length ? Math.min(...levels) : 0;
  };
  // A week below replacement counts as zero: you'd have started the waiver guy.
  const valueOf = (pid, w) => Math.max(0, pointsOf(pid, w) - baselineOf(pid));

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
      const drops = dropped.map((pid) => ({
        ...info(pid),
        replacementLevel: round2(baselineOf(pid)),
        pointsAfter: sum(span.map((w) => pointsOf(pid, w))),
        valueAfter: sum(span.map((w) => valueOf(pid, w))),
        pointsForOthersStarted: sum(
          span.map((w) =>
            Object.entries(started[w]).some(([r, set]) => Number(r) !== rid && set.has(pid)) ? pointsOf(pid, w) : 0,
          ),
        ),
      }));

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
      const rawGaveUp = sum(drops.map((d) => d.pointsAfter));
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

// Net points above replacement from moves, relative to how many were made.
function gradeNet(net, count) {
  if (!count) return null;
  const perMove = net / count;
  if (net >= 60 || perMove >= 10) return "A";
  if (net >= 25 || perMove >= 4) return "B";
  if (net >= 0) return "C";
  if (net >= -25) return "D";
  return "F";
}

// Replacement level per position: the average weekly score of the best players
// left over once every team's starting lineup is filled league-wide (the next
// `teams` players at that position, i.e. one waiver option per team).
// Flex slots are filled with whoever scored most, so a position that eats
// flex spots gets a lower replacement level. Weekly levels are averaged over
// the season so one boom week doesn't move the bar.
function replacementLevels({ weeks, teams, rosterPositions, poolForWeek }) {
  const slots = startingSlots(rosterPositions);
  if (!weeks.length || !teams || !slots.length) return {};
  const leagueSlots = Array.from({ length: teams }, () => slots).flat();
  const positions = [...new Set(slots.flatMap((s) => SLOT_ELIGIBILITY[s] || [s]))];
  const fits = (p, pos) => p.positions.includes(pos);
  const totals = Object.fromEntries(positions.map((p) => [p, 0]));

  for (const w of weeks) {
    const pool = poolForWeek(w).filter((p) => p.points > 0);
    // Only players who could matter: per position, enough to fill every slot
    // they're eligible for plus the replacement tier.
    const keep = new Set();
    for (const pos of positions) {
      const room = leagueSlots.filter((s) => (SLOT_ELIGIBILITY[s] || [s]).includes(pos)).length + teams;
      pool.filter((p) => fits(p, pos)).sort((a, b) => b.points - a.points).slice(0, room).forEach((p) => keep.add(p));
    }
    const candidates = [...keep];
    const starters = new Set(bestLineup(candidates, leagueSlots).lineup.filter((l) => l.player).map((l) => l.player.id));
    for (const pos of positions) {
      const next = candidates
        .filter((p) => fits(p, pos) && !starters.has(p.id))
        .sort((a, b) => b.points - a.points)
        .slice(0, teams);
      totals[pos] += next.reduce((a, p) => a + p.points, 0) / teams;
    }
  }
  return Object.fromEntries(positions.map((p) => [p, round2(totals[p] / weeks.length)]));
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
  };
}

module.exports = { listLeagues, resolveUser, loadLeague, computeHindsight, forUser, lastFinalWeek, gradeEfficiency, gradeNet, replacementLevels };
