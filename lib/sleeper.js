// Thin client for Sleeper's public, read-only API (no key needed).
// Docs: https://docs.sleeper.com
//
// Responses are cached in memory. Finished weeks never change, so their
// matchups, transactions and stats are cached for a long time; anything about
// the current week is cached briefly.

const BASE = "https://api.sleeper.app/v1";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const cache = new Map(); // url -> { expires, promise }

async function getJSON(path, ttlMs = 5 * MINUTE) {
  const url = BASE + path;
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.promise;

  const promise = (async () => {
    const res = await fetch(url, { headers: { "User-Agent": "captain-hindsight" } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Sleeper API ${res.status} for ${path}`);
    return res.json();
  })();
  if (ttlMs > 0) {
    cache.set(url, { expires: Date.now() + ttlMs, promise });
    promise.catch(() => cache.delete(url)); // don't cache failures
  }
  return promise;
}

const getState = () => getJSON("/state/nfl", 10 * MINUTE);
const getUser = (usernameOrId) => getJSON(`/user/${encodeURIComponent(usernameOrId)}`, HOUR);
const getUserLeagues = (userId, season) => getJSON(`/user/${userId}/leagues/nfl/${season}`, 10 * MINUTE);
const getLeague = (leagueId) => getJSON(`/league/${leagueId}`, 10 * MINUTE);
const getLeagueUsers = (leagueId) => getJSON(`/league/${leagueId}/users`, HOUR);
const getRosters = (leagueId) => getJSON(`/league/${leagueId}/rosters`, 10 * MINUTE);

// `final` = the week is over, so its data can be cached for a day.
const getMatchups = (leagueId, week, final) =>
  getJSON(`/league/${leagueId}/matchups/${week}`, final ? 24 * HOUR : 5 * MINUTE);
const getTransactions = (leagueId, week, final) =>
  getJSON(`/league/${leagueId}/transactions/${week}`, final ? 24 * HOUR : 5 * MINUTE);
const getWeekStats = (season, week, final) =>
  getJSON(`/stats/nfl/regular/${season}/${week}`, final ? 24 * HOUR : 30 * MINUTE);

const getDraft = (draftId) => getJSON(`/draft/${draftId}`, HOUR);
const getDraftPicks = (draftId) => getJSON(`/draft/${draftId}/picks`, HOUR);

// The full player list is ~5MB, so keep only the fields we use.
let players = null; // { expires, promise }
function getPlayers() {
  if (players && players.expires > Date.now()) return players.promise;
  const promise = getJSON("/players/nfl", 0).then((all) => {
    const slim = {};
    for (const [id, p] of Object.entries(all || {})) {
      slim[id] = {
        name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(" ") || id,
        position: p.position,
        positions: p.fantasy_positions || (p.position ? [p.position] : []),
        team: p.team,
      };
    }
    return slim;
  });
  players = { expires: Date.now() + 24 * HOUR, promise };
  promise.catch(() => (players = null));
  return promise;
}

module.exports = {
  getState,
  getUser,
  getUserLeagues,
  getLeague,
  getLeagueUsers,
  getRosters,
  getMatchups,
  getTransactions,
  getWeekStats,
  getDraft,
  getDraftPicks,
  getPlayers,
};
