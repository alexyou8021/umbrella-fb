const test = require("node:test");
const assert = require("node:assert/strict");

const { scoreStats, bestLineup } = require("../lib/scoring");
const { computeHindsight, forUser, lastFinalWeek } = require("../lib/hindsight");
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

  // Waiver: Free Agent Star scored 14 + 16 for us; dropped WR Two scored 18 + 7 as a free agent (from raw stats).
  assert.equal(waiver.pointsGained, 30);
  assert.equal(waiver.pointsGivenUp, 25);
  assert.equal(waiver.net, 5);
  assert.equal(waiver.faabSpent, 12);

  // Trade: got Team2 WR (11) for RB Two (20), a 2027 3rd, and paid $5 FAAB.
  assert.equal(trade.net, -9);
  assert.deepEqual(trade.partners, ["Team mike"]);
  assert.deepEqual(trade.picks, [{ season: "2027", round: 3, direction: "received" }]);
  assert.equal(trade.faabTraded, -5);

  assert.deepEqual(me.team.grades, { lineups: "B", pickups: "C", trades: "D" });

  // Failed and commissioner transactions are ignored.
  assert.equal(result.moves[3], undefined);
  assert.equal(result.moves[4], undefined);
});

test("both sides of a trade are scored, and co-owners can look up their team", () => {
  const result = computeHindsight(fixture);
  const other = forUser(result, "u9"); // co-owner of roster 2
  assert.equal(other.team.rosterId, 2);
  assert.equal(other.moves[0].net, 9);
  assert.equal(other.moves[0].faabTraded, 5);
  assert.equal(result.awards.mostLopsidedTrade.team, "Team mike");
  assert.deepEqual(result.awards.worstDrop, { team: "Captain's Crew", week: 2, player: "WR Two", pointsAfter: 25 });
  assert.throws(() => forUser(result, "nobody"), /isn't on a team/);
});
