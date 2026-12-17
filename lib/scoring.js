// Fantasy points and best-possible lineups, computed in code so every number
// the Captain quotes is exact.

const round2 = (n) => Math.round(n * 100) / 100;

// Apply a league's scoring settings to one player's raw weekly stats.
// Sleeper's stat keys and scoring keys match (pass_yd, rec, pts_allow_21_27, ...).
function scoreStats(stats, scoring) {
  if (!stats) return 0;
  let pts = 0;
  for (const [key, value] of Object.entries(scoring || {})) {
    if (stats[key]) pts += stats[key] * value;
  }
  return round2(pts);
}

// Which player positions can fill each Sleeper lineup slot.
const SLOT_ELIGIBILITY = {
  QB: ["QB"],
  RB: ["RB"],
  WR: ["WR"],
  TE: ["TE"],
  K: ["K"],
  DEF: ["DEF"],
  FLEX: ["RB", "WR", "TE"],
  WRRB_FLEX: ["WR", "RB"],
  REC_FLEX: ["WR", "TE"],
  SUPER_FLEX: ["QB", "RB", "WR", "TE"],
  DL: ["DL", "DE", "DT"],
  LB: ["LB"],
  DB: ["DB", "CB", "S"],
  IDP_FLEX: ["DL", "DE", "DT", "LB", "DB", "CB", "S"],
};

const NON_STARTING = new Set(["BN", "IR", "TAXI"]);

function startingSlots(rosterPositions) {
  return (rosterPositions || []).filter((s) => !NON_STARTING.has(s));
}

// Highest-scoring legal lineup from `players` = [{ id, positions, points }].
// Lineup slots form a transversal matroid, so adding players in order of
// points and keeping each one that still fits (re-shuffling earlier players
// between slots via augmenting paths) gives the exact optimum.
function bestLineup(players, rosterPositions) {
  const slots = startingSlots(rosterPositions);
  const eligible = (p, slot) =>
    (SLOT_ELIGIBILITY[slot] || [slot]).some((pos) => p.positions.includes(pos));

  const assigned = new Array(slots.length).fill(-1); // slot -> player index
  const sorted = players
    .map((p, i) => ({ ...p, i }))
    .filter((p) => p.points > 0)
    .sort((a, b) => b.points - a.points);

  function tryPlace(pi, seen) {
    for (let s = 0; s < slots.length; s++) {
      if (seen[s] || !eligible(players[pi], slots[s])) continue;
      seen[s] = true;
      if (assigned[s] === -1 || tryPlace(assigned[s], seen)) {
        assigned[s] = pi;
        return true;
      }
    }
    return false;
  }

  for (const p of sorted) {
    const snapshot = assigned.slice();
    if (!tryPlace(p.i, new Array(slots.length).fill(false))) {
      assigned.splice(0, assigned.length, ...snapshot);
    }
  }

  const lineup = slots.map((slot, s) => ({
    slot,
    player: assigned[s] === -1 ? null : players[assigned[s]],
  }));
  const points = round2(lineup.reduce((sum, l) => sum + (l.player ? l.player.points : 0), 0));
  return { lineup, points };
}

module.exports = { scoreStats, bestLineup, startingSlots, SLOT_ELIGIBILITY, round2 };
