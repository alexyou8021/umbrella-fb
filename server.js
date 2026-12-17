const express = require("express");
const path = require("path");

const hindsight = require("./lib/hindsight");
const captain = require("./lib/captain");

const app = express();
const port = process.env.PORT || 8080;

// Behind a hosting proxy (Render, Fly, Railway...), set TRUST_PROXY=1 so
// per-visitor AI limits see real IPs.
if (process.env.TRUST_PROXY) app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- Small in-memory caches ----------
const LEAGUE_TTL = 5 * 60 * 1000;
const leagueCache = new Map(); // leagueId -> { expires, promise }
function getLeagueHindsight(leagueId) {
  const hit = leagueCache.get(leagueId);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = hindsight.loadLeague(leagueId);
  leagueCache.set(leagueId, { expires: Date.now() + LEAGUE_TTL, promise });
  promise.catch(() => leagueCache.delete(leagueId));
  return promise;
}

const reportCache = new Map(); // league:roster:week -> report

// AI calls cost money, so limit them per visitor.
const AI_LIMIT = Number(process.env.AI_REQUESTS_PER_HOUR || 20);
const aiUsage = new Map(); // ip -> [timestamps]
function aiAllowed(ip) {
  const hourAgo = Date.now() - 60 * 60 * 1000;
  const recent = (aiUsage.get(ip) || []).filter((t) => t > hourAgo);
  if (recent.length >= AI_LIMIT) return false;
  recent.push(Date.now());
  aiUsage.set(ip, recent);
  return true;
}

const validId = (s) => typeof s === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(s);

function sendError(res, err) {
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  // 503s from the Captain carry a friendly message; other server errors don't leak details.
  const message = status < 500 || err.friendly ? err.message : "Something went wrong talking to Sleeper or the Captain's AI.";
  res.status(status).json({ error: message });
}

async function userView(leagueId, user) {
  const sleeperUser = await hindsight.resolveUser(user);
  const result = await getLeagueHindsight(leagueId);
  return hindsight.forUser(result, sleeperUser.user_id);
}

// ---------- API ----------

// For the host's health checks: answers instantly, without calling Sleeper or Gemini.
app.get("/healthz", (req, res) => res.json({ ok: true }));

// GET /api/leagues?user=<username or id>&season=2026
app.get("/api/leagues", async (req, res) => {
  const { user, season } = req.query;
  if (!validId(user)) return res.status(400).json({ error: "Enter a Sleeper username or user ID." });
  if (season && !/^\d{4}$/.test(season)) return res.status(400).json({ error: "Season must be a year." });
  try {
    res.json(await hindsight.listLeagues(user, season));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/hindsight?user=<username or id>&league=<league id>
app.get("/api/hindsight", async (req, res) => {
  const { user, league } = req.query;
  if (!validId(user) || !validId(league)) return res.status(400).json({ error: "Missing user or league." });
  try {
    res.json({ ...(await userView(league, user)), aiEnabled: captain.isConfigured() });
  } catch (err) {
    sendError(res, err);
  }
});

function aiGuard(req, res) {
  if (!captain.isConfigured()) {
    res.status(503).json({ error: "Captain Hindsight's AI isn't set up on this server yet." });
    return false;
  }
  if (!aiAllowed(req.ip)) {
    res.status(429).json({ error: "The Captain needs a break. Try again in a bit." });
    return false;
  }
  return true;
}

// POST /api/captain/report { user, league }
app.post("/api/captain/report", async (req, res) => {
  const { user, league } = req.body || {};
  if (!validId(user) || !validId(league)) return res.status(400).json({ error: "Missing user or league." });
  try {
    const view = await userView(league, user);
    const key = `${league}:${view.team.rosterId}:${view.league.lastFinalWeek}`;
    if (reportCache.has(key)) return res.json(reportCache.get(key));
    if (!aiGuard(req, res)) return;
    const { text } = await captain.writeReport(view);
    const report = { report: text, week: view.league.lastFinalWeek };
    reportCache.set(key, report);
    res.json(report);
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/captain/ask { user, league, question, history: [{role, content}] }
app.post("/api/captain/ask", async (req, res) => {
  const { user, league, question, history } = req.body || {};
  if (!validId(user) || !validId(league)) return res.status(400).json({ error: "Missing user or league." });
  if (typeof question !== "string" || !question.trim() || question.length > 500) {
    return res.status(400).json({ error: "Ask a question (500 characters max)." });
  }
  try {
    const view = await userView(league, user);
    if (!aiGuard(req, res)) return;
    const { text } = await captain.askCaptain(view, question.trim(), Array.isArray(history) ? history : []);
    res.json({ answer: text });
  } catch (err) {
    sendError(res, err);
  }
});

if (require.main === module) {
  app.listen(port, () => console.log(`Captain Hindsight running on http://localhost:${port}`));
}

module.exports = app;
