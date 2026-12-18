const test = require("node:test");
const assert = require("node:assert/strict");

const { scoreStats, bestLineup } = require("../lib/scoring");
const { computeHindsight, forUser, lastFinalWeek, replacementLevels } = require("../lib/hindsight");
const fixture = require("./fixtures/league");

const P = (id, positions, points) => ({ id, positions, points });

test("scoreStats applies league scoring settings", () => {
  const scoring = { rec: 0.5, rec_yd: 0.1, rec_td: 6, pts_allow_21_27: 0 };
  assert.equal(scoreStats({ rec: 6, rec_yd: 90, rec_td: 1, gp: 1 }, scoring), 18);
  assert.equal(scoreStats(undefined, scoring), 0);
});

test("bestLineup reshuffles players between slots to fit a later player", () => {
  // The WR gets the FLEX first, then must move to WR so the RB can take FLEX.
  const { points, lineup } = bestLineup([P("wr", ["WR"], 10), P("rb", ["RB"], 9)], ["FLEX", "WR", "BN"]);
  assert.equal(points, 19);
  assert.deepEqual(lineup.map((l) => l.player.id).sort(), ["rb", "wr"]);
});

test("bestLineup handles superflex and leaves slots empty rather than start negatives", () => {
  const roster = [P("qb1", ["QB"], 25), P("qb2", ["QB"], 22), P("rb", ["RB"], 8), P("bad", ["WR"], -2)];
  const { points, lineup } = bestLineup(roster, ["QB", "SUPER_FLEX", "WR", "BN", "IR"]);
  assert.equal(points, 47);
  assert.equal(lineup.length, 3); // bench and IR are not starting slots
  assert.equal(lineup.find((l) => l.slot === "WR").player, null);
});

test("lastFinalWeek excludes the week in progress", () => {
  const league = { season: "2026", settings: { last_scored_leg: 15 } };
  assert.equal(lastFinalWeek(league, { season: "2026", season_type: "regular", week: 15 }), 14);
  assert.equal(lastFinalWeek({ season: "2025", settings: { last_scored_leg: 17 } }, { season: "2026", week: 15 }), 17);
  assert.equal(lastFinalWeek(league, { season: "2026", season_type: "pre", week: 1 }), 0);
});

test("computeHindsight grades lineups, pickups and trades", () => {
  const result = computeHindsight(fixture);
  const me = forUser(result, "u1");

  // Lineups: week 1 left WR Two (25) on the bench and lost 43-46.
  assert.deepEqual(
    me.weeks.map((w) => [w.week, w.actual, w.best, w.leftOnBench, w.result]),
    [[1, 43, 63, 20, "L"], [2, 53, 53, 0, "W"], [3, 57, 57, 0, "W"]],
  );
  assert.equal(me.weeks[0].hindsightLoss, true);
  assert.deepEqual(me.weeks[0].shouldHaveStarted.map((p) => p.name), ["WR Two"]);
  assert.equal(me.team.record, "2-1");
  assert.equal(me.team.leftOnBench, 20);
  assert.equal(me.team.lineupEfficiency, 88.44);
  assert.equal(me.team.hindsightLosses, 1);

  // Moves are newest first; the week-4 pickup has no finished games yet.
  const [pending, trade, waiver] = me.moves;
  assert.equal(pending.pending, true);

  // The only free agent who played is WR Two (18, then 7), so the WR bar is 12.5.
  // No other position had anyone on waivers, so their bar is 0.
  assert.deepEqual(result.league.replacementLevels, { QB: 0, RB: 0, WR: 12.5, TE: 0 });

  // Waiver: Free Agent Star scored 14 + 16 for us; dropped WR Two scored 18 + 7 as a free agent (from raw stats).
  // Nobody picked WR Two up, so dropping him cost nothing.
  assert.equal(waiver.pointsGained, 30);
  assert.equal(waiver.drops[0].pointsAfter, 25);
  assert.equal(waiver.drops[0].weeksElsewhere, 0);
  assert.equal(waiver.pointsGivenUp, 0);
  assert.equal(waiver.adds[0].valueForYou, 5); // (14 - 12.5) + (16 - 12.5)
  assert.equal(waiver.net, 5);
  assert.equal(waiver.faabSpent, 12);

  // Trade: got Team2 WR (11, below the 12.5 WR bar) for RB Two (20 for mike), a 2027 3rd, and paid $5 FAAB.
  assert.equal(trade.rawNet, -9);
  assert.equal(trade.net, -21.5);
  assert.deepEqual(trade.partners, ["Team mike"]);
  assert.deepEqual(trade.picks, [{ season: "2027", round: 3, direction: "received" }]);
  assert.equal(trade.faabTraded, -5);

  assert.deepEqual(me.team.grades, { lineups: "B", pickups: "B", trades: "D", draft: "D" });

  // Failed and commissioner transactions are ignored.
  assert.equal(result.moves[3], undefined);
  assert.equal(result.moves[4], undefined);
});

test("both sides of a trade are scored, and co-owners can look up their team", () => {
  const result = computeHindsight(fixture);
  const other = forUser(result, "u9"); // co-owner of roster 2
  assert.equal(other.team.rosterId, 2);
  assert.equal(other.moves[0].net, 21.5);
  assert.equal(other.moves[0].faabTraded, 5);
  assert.equal(result.awards.mostLopsidedTrade.team, "Team mike");
  assert.deepEqual(result.awards.worstDrop, { team: "Captain's Crew", week: 3, player: "RB Two", pointsAfter: 20, valueAfter: 20 });
  assert.throws(() => forUser(result, "nobody"), /isn't on a team/);
});

// One week of scores. "avg" is each player's average so far.
const POOL = {
  QB: [[20, 20], [12, 15], [9, 8], [5, 10]],
  RB: [[15, 14], [8, 9], [4, 6], [6, 3], [2, 1]],
  WR: [[14, 13], [9, 7], [8, 8], [7, 6], [3, 2]],
  TE: [[9, 9], [8, 6], [6, 5], [4, 4], [3, 1]],
};
const poolPlayers = Object.entries(POOL).flatMap(([pos, list]) =>
  list.map(([points, avg], i) => ({ id: `${pos.toLowerCase()}${i}`, positions: [pos], points, avg })),
);
// The first player at each position is on a roster; everyone else is a free agent.
const rostered = new Set(["qb0", "rb0", "wr0", "te0"]);

test("replacementLevels averages the top free agents (by average so far) at each position", () => {
  const levels = replacementLevels({
    weeks: [1],
    teams: 2,
    rosterPositions: ["QB", "RB", "WR", "TE", "FLEX", "BN"],
    poolForWeek: () => poolPlayers,
    rosteredForWeek: () => rostered,
  });
  // Top 3 free agents by average: QB 12, 5, 9 | RB 8, 4, 6 | WR 8, 9, 7 | TE 8, 6, 4.
  assert.deepEqual(levels, { QB: 8.67, RB: 6, WR: 8, TE: 6 });
});

test("replacementLevels estimates the rostered pool from league settings when rosters are missing", () => {
  const levels = replacementLevels({
    weeks: [1],
    teams: 2,
    rosterPositions: ["QB", "RB", "BN"], // 2 teams x 3 spots = top 6 by average are "rostered"
    poolForWeek: () => poolPlayers.filter((p) => ["QB", "RB"].includes(p.positions[0])),
    rosteredForWeek: () => new Set(),
  });
  // Rostered by average: QB 20, RB 14, QB 15, QB 10, RB 9, QB 8. Left: RB 6, 3, 1.
  assert.deepEqual(levels, { QB: 0, RB: 4 });
});

test("moves are judged on points over replacement: a 9-point WR doesn't beat an 8-point TE", () => {
  const ids = (pos, n) => Array.from({ length: n }, (_, i) => `${pos}${i}`);
  const all = [...ids("wr", 5), ...ids("te", 5)];
  const players = Object.fromEntries(
    all.map((id) => [id, { name: id, position: id.slice(0, 2).toUpperCase(), positions: [id.slice(0, 2).toUpperCase()], team: "AAA" }]),
  );
  // Week 1 and 2 scores. Free agents set the bar: WR 8, TE 4.
  const score = { wr0: 9, te0: 8, wr1: 8, wr2: 8, wr3: 8, wr4: 1, te1: 4, te2: 4, te3: 4, te4: 1 };
  const stats = Object.fromEntries(all.map((id) => [id, { rec: score[id], gp: 1 }]));
  const roster = (mine, theirs) => [
    { roster_id: 1, matchup_id: 1, players: mine, starters: mine, players_points: {}, points: 0 },
    { roster_id: 2, matchup_id: 1, players: theirs, starters: theirs, players_points: {}, points: 0 },
  ];
  const result = computeHindsight({
    league: { league_id: "L2", season: "2026", roster_positions: ["WR", "TE", "BN"], scoring_settings: { rec: 1 } },
    users: [{ user_id: "u1", display_name: "alex" }, { user_id: "u2", display_name: "mike" }],
    rosters: [{ roster_id: 1, owner_id: "u1" }, { roster_id: 2, owner_id: "u2" }],
    players,
    lastWeek: 2,
    // Week 1: I have the TE. Week 2: I've swapped him for the WR, and mike picked the TE up.
    matchupsByWeek: { 1: roster(["te0"], ["wr0"]), 2: roster(["wr0"], ["te0"]) },
    statsByWeek: { 1: stats, 2: stats },
    transactions: [
      { transaction_id: "t", type: "trade", status: "complete", leg: 2, roster_ids: [1, 2], adds: { wr0: 1, te0: 2 }, drops: { te0: 1, wr0: 2 } },
    ],
  });
  assert.deepEqual(result.league.replacementLevels, { WR: 8, TE: 4 });
  const [move] = result.moves[1];
  assert.equal(move.rawNet, 1); // looks like a win on raw points...
  assert.equal(move.adds[0].valueForYou, 1); // 9 - 8
  assert.equal(move.drops[0].valueAfter, 4); // 8 - 4
  assert.equal(move.net, -3); // ...but the TE was scarcer
});

test("pickup grades go by value per move, so busy managers aren't punished for volume", () => {
  const { gradeNet } = require("../lib/hindsight");
  assert.equal(gradeNet(0, 0), null);
  assert.equal(gradeNet(-30, 27), "C"); // -1 a move over 30 moves is average, not an F
  assert.equal(gradeNet(80, 20), "A");
  assert.equal(gradeNet(-60, 7), "D");
  assert.equal(gradeNet(-100, 7), "F");
  assert.equal(gradeNet(12, 1), "A"); // 12 / (1 + 3)
});

test("draft review compares every pick with a hindsight redraft", () => {
  const me = forUser(computeHindsight(fixture), "u1");
  const d = me.draft;
  assert.equal(d.status, "complete");
  // Season value (WR bar 12.5, others 0): QB One 60, Team2 QB 45, Team2 RB 31, RB One 30,
  // Team2 WR 29 - 37.5 = -8.5, WR One 23 - 37.5 = -14.5. Redraft gives pick k the k-th best.
  assert.deepEqual(
    d.mine.picks.map((p) => [p.pick, p.name, p.value, p.hindsightValue, p.vsSlot]),
    [[1, "QB One", 60, 60, 0], [4, "RB One", 30, 30, 0], [5, "WR One", -14.5, -8.5, -6]],
  );
  assert.deepEqual(d.mine.picks[2].shouldHaveTaken, { id: "x3", name: "Team2 WR", position: "WR", value: -8.5, pick: 6 });
  assert.equal(d.mine.picks[0].shouldHaveTaken, null);
  assert.equal(d.mine.vsSlot, -6);
  assert.equal(d.mine.hits, 2);
  assert.equal(d.mine.stillOnRoster, 3);
  assert.equal(d.mine.grade, "D"); // one standard deviation below the league
  assert.deepEqual(d.league.map((t) => [t.teamName, t.vsSlot, t.grade]), [["Team mike", 6, "A"], ["Captain's Crew", -6, "D"]]);
  assert.equal(d.awards.biggestSteal.player, "Team2 WR");
  assert.equal(d.awards.biggestBust.player, "WR One");
  assert.equal(d.awards.bestFirstRounder.player, "QB One");
  assert.equal(me.team.grades.draft, "D");
});

test("draft review explains when there's nothing to review", () => {
  const { reviewDraft } = require("../lib/draft");
  const ctx = { weeks: [1] };
  assert.equal(reviewDraft(null, [], ctx).status, "none");
  assert.equal(reviewDraft({ status: "drafting" }, [], ctx).status, "drafting");
  assert.equal(reviewDraft({ status: "complete" }, [], ctx).status, "none");
  assert.equal(reviewDraft({ status: "complete" }, [{ player_id: "q1" }], { weeks: [] }).status, "early");
});

test("auction drafts are judged by price rank", () => {
  const auction = {
    ...fixture,
    draft: { ...fixture.draft, type: "auction" },
    // Same players, but alex paid the most for WR One.
    draftPicks: fixture.draftPicks.map((p) => ({ ...p, metadata: { amount: String({ w1: 60, q1: 50, x1: 40, x2: 30, r1: 20, x3: 10 }[p.player_id]) } })),
  };
  const wr = forUser(computeHindsight(auction), "u1").draft.mine.picks.find((p) => p.name === "WR One");
  assert.equal(wr.amount, 60);
  assert.equal(wr.slotRank, 1);
  assert.equal(wr.vsSlot, -74.5); // -14.5 vs the best value, 60
});

test("should-have-taken only looks at the next round of picks", () => {
  // Alex takes WR One first. QB One (60) goes at pick 5, more than a round (2 picks) later.
  const order = ["w1", "x1", "x2", "r1", "q1", "x3"];
  const reordered = {
    ...fixture,
    draft: { ...fixture.draft, settings: { rounds: 3, teams: 2 } },
    draftPicks: fixture.draftPicks.map((p, i) => ({ ...p, player_id: order[i] })),
  };
  const first = forUser(computeHindsight(reordered), "u1").draft.mine.picks.find((p) => p.pick === 1);
  assert.equal(first.name, "WR One");
  // Picks 2 and 3 are in range: Team2 QB (45) beats Team2 RB (31).
  assert.equal(first.shouldHaveTaken.name, "Team2 QB");
  assert.equal(first.shouldHaveTaken.pick, 2);
});
