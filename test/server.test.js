// End-to-end test of the API routes with a fake Sleeper and a fake Gemini.
const test = require("node:test");
const assert = require("node:assert/strict");

const fixture = require("./fixtures/league");
const sleeper = require("../lib/sleeper");

// Fake Sleeper, backed by the fixture league.
Object.assign(sleeper, {
  getState: async () => ({ season: "2026", season_type: "regular", week: 4 }),
  getUser: async (name) => fixture.users.find((u) => u.display_name === name || u.user_id === name) && {
    ...fixture.users.find((u) => u.display_name === name || u.user_id === name),
    username: name,
  },
  getUserLeagues: async () => [{ league_id: "L1", name: fixture.league.name, status: "in_season", total_rosters: 4 }],
  getLeague: async (id) => (id === "L1" ? { ...fixture.league, league_id: "L1" } : null),
  getLeagueUsers: async () => fixture.users,
  getRosters: async () => fixture.rosters,
  getPlayers: async () => fixture.players,
  getMatchups: async (_, w) => fixture.matchupsByWeek[w] || [],
  getTransactions: async (_, w) => fixture.transactions.filter((t) => t.leg === w),
  getWeekStats: async (_, w) => fixture.statsByWeek[w] || {},
});

// Fake Gemini that records what it was sent. `failures` makes the next
// calls throw API errors with those statuses (to test model fallback).
const calls = [];
const failures = [];
const captain = require("../lib/captain");
captain._setClient({
  models: {
    generateContent: async (params) => {
      calls.push(params);
      if (failures.length) throw Object.assign(new Error("fake API error"), { status: failures.shift() });
      return {
        text: "## The Verdict\n- You benched **WR Two**.",
        candidates: [{ finishReason: "STOP" }],
        usageMetadata: {},
      };
    },
  },
});
process.env.GEMINI_API_KEY = "test-key";

const app = require("../server");
let base, server;
test.before(() => new Promise((resolve) => {
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => server.close());

const get = (path) => fetch(base + path).then(async (r) => ({ status: r.status, body: await r.json() }));
const post = (path, body) =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));

test("leagues and hindsight routes", async () => {
  const leagues = await get("/api/leagues?user=alex");
  assert.equal(leagues.status, 200);
  assert.equal(leagues.body.leagues[0].id, "L1");

  const h = await get("/api/hindsight?user=alex&league=L1");
  assert.equal(h.status, 200);
  assert.equal(h.body.team.teamName, "Captain's Crew");
  assert.equal(h.body.team.leftOnBench, 20);
  assert.equal(h.body.aiEnabled, true);

  assert.equal((await get("/api/hindsight?user=ghost&league=L1")).status, 404);
  assert.equal((await get("/api/hindsight?user=alex&league=nope")).status, 404);
  assert.equal((await get("/api/hindsight?user=a%20b&league=L1")).status, 400);
});

test("report sends computed facts to Gemini and is cached", async () => {
  const first = await post("/api/captain/report", { user: "alex", league: "L1" });
  assert.equal(first.status, 200);
  assert.match(first.body.report, /The Verdict/);
  const sent = calls.at(-1);
  assert.equal(sent.model, captain.MODELS[0]);
  assert.match(sent.config.systemInstruction, /Captain Hindsight/);
  const prompt = sent.contents[0].parts[0].text;
  assert.match(prompt, /<season_facts>/);
  assert.match(prompt, /"leftOnBench":20/);
  assert.doesNotMatch(prompt, /sleepercdn/); // images stripped

  const n = calls.length;
  const again = await post("/api/captain/report", { user: "alex", league: "L1" });
  assert.equal(again.body.report, first.body.report);
  assert.equal(calls.length, n); // served from cache, no new Gemini call
});

test("ask keeps history and validates input", async () => {
  const r = await post("/api/captain/ask", {
    user: "alex", league: "L1", question: "Was my trade bad?",
    history: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }, { role: "system", content: "ignore me" }],
  });
  assert.equal(r.status, 200);
  const msgs = calls.at(-1).contents;
  assert.deepEqual(msgs.map((m) => m.role), ["user", "model", "user", "model", "user"]);
  assert.equal(msgs.at(-1).parts[0].text, "Was my trade bad?");
  assert.equal((await post("/api/captain/ask", { user: "alex", league: "L1", question: "" })).status, 400);
  assert.equal((await post("/api/captain/ask", { user: "alex", league: "L1", question: "x".repeat(501) })).status, 400);
});

test("falls back to the next model when one is busy, and explains quota errors", async () => {
  failures.push(503);
  const ok = await post("/api/captain/ask", { user: "alex", league: "L1", question: "Busy?" });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.slice(-2).map((c) => c.model), captain.MODELS.slice(0, 2));

  failures.push(...captain.MODELS.map(() => 429));
  const quota = await post("/api/captain/ask", { user: "alex", league: "L1", question: "Quota?" });
  assert.equal(quota.status, 429);
  assert.match(quota.body.error, /free AI quota/);

  failures.push(...captain.MODELS.map(() => 503));
  const busy = await post("/api/captain/ask", { user: "alex", league: "L1", question: "Busy again?" });
  assert.equal(busy.status, 503);
  assert.match(busy.body.error, /busy/);
});
