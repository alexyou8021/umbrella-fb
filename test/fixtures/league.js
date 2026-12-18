// A tiny 4-team, 3-week league shaped exactly like Sleeper API responses.
// Lineup: QB, RB, WR, FLEX + bench. Half-PPR-ish scoring.

const league = {
  league_id: "L1",
  name: "Hindsight Test League",
  season: "2026",
  settings: { last_scored_leg: 3 },
  roster_positions: ["QB", "RB", "WR", "FLEX", "BN", "BN", "BN"],
  scoring_settings: { pass_yd: 0.04, pass_td: 4, rush_yd: 0.1, rush_td: 6, rec: 0.5, rec_yd: 0.1, rec_td: 6 },
};

const users = [
  { user_id: "u1", display_name: "alex", metadata: { team_name: "Captain's Crew" } },
  { user_id: "u2", display_name: "mike", metadata: {} },
  { user_id: "u3", display_name: "sam", metadata: { team_name: "Sam's Squad" } },
  { user_id: "u4", display_name: "riley", metadata: {} },
];

const rosters = [
  { roster_id: 1, owner_id: "u1", co_owners: null },
  { roster_id: 2, owner_id: "u2", co_owners: ["u9"] },
  { roster_id: 3, owner_id: "u3" },
  { roster_id: 4, owner_id: "u4" },
];

const players = {
  q1: { name: "QB One", position: "QB", positions: ["QB"], team: "AAA" },
  r1: { name: "RB One", position: "RB", positions: ["RB"], team: "AAA" },
  r2: { name: "RB Two", position: "RB", positions: ["RB"], team: "BBB" },
  w1: { name: "WR One", position: "WR", positions: ["WR"], team: "AAA" },
  w2: { name: "WR Two", position: "WR", positions: ["WR"], team: "BBB" },
  t1: { name: "TE One", position: "TE", positions: ["TE"], team: "CCC" },
  fa: { name: "Free Agent Star", position: "WR", positions: ["WR"], team: "DDD" },
  x1: { name: "Team2 QB", position: "QB", positions: ["QB"], team: "EEE" },
  x2: { name: "Team2 RB", position: "RB", positions: ["RB"], team: "EEE" },
  x3: { name: "Team2 WR", position: "WR", positions: ["WR"], team: "EEE" },
  x4: { name: "Team2 TE", position: "TE", positions: ["TE"], team: "EEE" },
};

// Team 1 (alex): week 1 starts q1, r1, w1, r2(FLEX); bench w2 who scores big. Loses to team 2.
// Week 2: alex drops w2 (who keeps scoring as a free agent), adds fa via waiver for $12.
// Week 3: alex trades r2 to team 2 for x3.
const m = (roster_id, matchup_id, starters, players, players_points) => ({
  roster_id,
  matchup_id,
  starters,
  players,
  players_points,
  points: Math.round(starters.reduce((s, p) => s + (players_points[p] || 0), 0) * 100) / 100,
});

const matchupsByWeek = {
  1: [
    m(1, 1, ["q1", "r1", "w1", "r2"], ["q1", "r1", "w1", "r2", "w2", "t1"], { q1: 20, r1: 10, w1: 8, r2: 5, w2: 25, t1: 3 }),
    m(2, 1, ["x1", "x2", "x3", "x4"], ["x1", "x2", "x3", "x4"], { x1: 15, x2: 12, x3: 10, x4: 9 }),
    m(3, 2, [], [], {}),
    m(4, 2, [], [], {}),
  ],
  2: [
    m(1, 1, ["q1", "r1", "w1", "fa"], ["q1", "r1", "w1", "r2", "fa", "t1"], { q1: 18, r1: 12, w1: 9, r2: 4, fa: 14, t1: 2 }),
    m(2, 1, ["x1", "x2", "x3", "x4"], ["x1", "x2", "x3", "x4"], { x1: 20, x2: 10, x3: 8, x4: 7 }),
    m(3, 2, [], [], {}),
    m(4, 2, [], [], {}),
  ],
  3: [
    m(1, 1, ["q1", "r1", "x3", "fa"], ["q1", "r1", "w1", "fa", "x3", "t1"], { q1: 22, r1: 8, w1: 6, fa: 16, x3: 11, t1: 4 }),
    m(2, 1, ["x1", "r2", "x2", "x4"], ["x1", "x2", "r2", "x4"], { x1: 10, x2: 9, r2: 20, x4: 5 }),
    m(3, 2, [], [], {}),
    m(4, 2, [], [], {}),
  ],
};

// w2 is a free agent after week 1, so their points come from raw stats.
const statsByWeek = {
  1: {},
  2: { w2: { rec: 6, rec_yd: 90, rec_td: 1 } }, // 3 + 9 + 6 = 18
  3: { w2: { rec: 4, rec_yd: 50 } }, // 2 + 5 = 7
};

const transactions = [
  {
    transaction_id: "t1",
    type: "waiver",
    status: "complete",
    leg: 2,
    roster_ids: [1],
    adds: { fa: 1 },
    drops: { w2: 1 },
    settings: { waiver_bid: 12 },
  },
  {
    transaction_id: "t2",
    type: "trade",
    status: "complete",
    leg: 3,
    roster_ids: [1, 2],
    adds: { x3: 1, r2: 2 },
    drops: { r2: 1, x3: 2 },
    draft_picks: [{ season: "2027", round: 3, owner_id: 1, previous_owner_id: 2, roster_id: 2 }],
    waiver_budget: [{ sender: 1, receiver: 2, amount: 5 }],
  },
  { transaction_id: "t3", type: "free_agent", status: "failed", leg: 2, roster_ids: [3], adds: { fa: 3 } },
  { transaction_id: "t4", type: "commissioner", status: "complete", leg: 1, roster_ids: [4], adds: { t1: 4 } },
  { transaction_id: "t5", type: "free_agent", status: "complete", leg: 4, roster_ids: [1], adds: { t1: 1 }, drops: {} },
];

// A 3-round snake draft between teams 1 and 2 (slot 1 = alex, slot 2 = mike).
const draft = { draft_id: "D1", type: "snake", status: "complete", season: "2026", settings: { rounds: 3 }, slot_to_roster_id: { 1: 1, 2: 2 } };
const pick = (pick_no, round, draft_slot, player_id) => ({ pick_no, round, draft_slot, player_id, picked_by: "", metadata: {} });
const draftPicks = [
  pick(1, 1, 1, "q1"),
  pick(2, 1, 2, "x1"),
  pick(3, 2, 2, "x2"),
  pick(4, 2, 1, "r1"),
  pick(5, 3, 1, "w1"),
  pick(6, 3, 2, "x3"),
];

module.exports = { league, users, rosters, players, matchupsByWeek, statsByWeek, transactions, lastWeek: 3, draft, draftPicks };
