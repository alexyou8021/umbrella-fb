# Captain Hindsight

Grades every move you made in your Sleeper fantasy football league, with perfect hindsight.

Enter a Sleeper username and pick a league to see:

- **Lineup regrets:** your best possible lineup each week, the points you left on the bench, and the losses your best lineup would have won.
- **Moves:** every waiver pickup, free-agent pickup and trade, scored by the value the players you added gave you minus the value the players you gave up produced afterwards. FAAB and draft picks are shown too.
- **Draft:** every pick graded with hindsight: the player's season value, how it compares with what that slot should have produced, and who you should have taken instead. Works for snake and auction drafts.
- **League:** standings with grades for every team, plus awards (worst drop, most lopsided trade, worst bench week...).
- **The Captain:** an AI-written season report and a chat where you can ask Captain Hindsight about your decisions.

Every number is computed in code from Sleeper data, using your league's own scoring settings. The AI (Google Gemini, free tier) only explains those numbers; it is told never to invent stats.

### How moves are valued

Raw points don't compare across positions: a tight end who scores 9 is worth more than a wide receiver who scores 9, because a waiver-wire TE scores less than a waiver-wire WR. So moves are judged on **points over replacement**, with replacement set by your own league:

1. **Replacement level comes from your league's waiver wire.** Each week, take the players at each position who played but weren't on any roster in your league. Rank them by their average up to that week (the players you'd actually have looked at) and average what the top 3 scored. Then average those weekly levels over the season. Because it uses your league's real rosters, it follows your settings: more teams, deeper benches or a superflex slot leave a thinner waiver wire and a lower bar. If roster data is missing for a week, the rostered pool is estimated from the settings instead (teams × roster spots).
2. **Value = points minus replacement level**, for each week the player played. Bad weeks count as negative. Byes and inactive weeks count as 0.
3. **A player you added** counts for the weeks they were on your roster. **A player you dropped** counts only for the weeks another team in your league had them. If nobody picked them up, letting them go cost nothing.
4. **Grades go by net value per move**, with three break-even moves mixed in, so one lucky move doesn't make an A and making lots of moves isn't punished. The cutoffs come from simulated 12-team seasons on real 2026 stats. In those seasons the typical manager loses about 2 points of value per move (hot pickups cool off, slow starters you drop recover), so a C sits a bit below zero: A ≥ +2, B ≥ −0.5, C ≥ −3, D ≥ −6.

Raw points are still shown next to every player, and on hover over a move's value.

### How the draft is graded

- **Value** is the same points over replacement, for the player's whole season, whoever had them.
- **vs. slot** compares each pick with a hindsight redraft: if the league redrafted knowing how the season went, pick #1 would get the season's most valuable drafted player, pick #2 the second most valuable, and so on. A pick's vs. slot is its value minus that. Early picks are held to a higher bar, and the numbers add up to zero across the league. Auction drafts use price rank instead of pick number.
- **Should have taken** is the most valuable player picked in the next round's worth of picks after yours (the next 12 picks in a 12-team league), so the suggestion is someone who realistically went near your spot.
- **The team draft grade** compares a team's total vs. slot with the rest of the league, in standard deviations: A ≥ +1, B ≥ +0.35, C ≥ −0.35, D ≥ −1, F below.
- Also shown: picks above replacement, draft picks still on your roster, and league awards (biggest steal, biggest bust, best first-rounder, best and worst draft).

## How it works

| Part | File |
|---|---|
| Sleeper API client (public, no key) with caching | `lib/sleeper.js` |
| Fantasy scoring and best-possible lineup | `lib/scoring.js` |
| Hindsight engine: moves, trades, lineups, grades, awards | `lib/hindsight.js` |
| Draft review | `lib/draft.js` |
| Captain Hindsight AI layer (report and chat, Gemini) | `lib/captain.js` |
| Express server and API routes | `server.js` |
| Front end | `public/` |

## Running it

Requires Node 20+.

```bash
npm install
npm test
npm start            # http://localhost:8080
```

### Deploying to Render

`render.yaml` describes the service. In Render, choose **New > Blueprint**, connect this repo and pick the branch to deploy, then paste your Gemini API key when asked. Render installs, starts and redeploys on every push.

### Environment variables

| Variable | Needed for | Default |
|---|---|---|
| `GEMINI_API_KEY` | The Captain's report and chat (free key from Google AI Studio). Without it, everything else still works. | none |
| `GEMINI_MODELS` | Gemini models to try, in order; the next one is used if a model is busy, out of free quota or retired | `gemini-3.5-flash-lite,gemini-3.5-flash,gemini-3.8-flash` |
| `CAPTAIN_THINKING` | How much the model thinks: `MINIMAL`, `LOW`, `MEDIUM` or `HIGH` | `LOW` |
| `AI_REQUESTS_PER_HOUR` | AI calls allowed per visitor per hour | `20` |
| `TRUST_PROXY` | Set to `1` when hosted behind a proxy (Render, Fly, Railway...) so per-visitor limits see real IPs | off |
| `PORT` | Port to listen on | `8080` |

Reports are cached per team per week, so each team's report uses one Gemini call per week.

**Free tier notes:** Google's free tier has per-minute and per-day limits; when they're hit, the Captain says so and everything else keeps working. On the free tier, Google may use prompts and responses to improve its products, and that includes questions visitors type into the chat.

## API

- `GET /api/leagues?user=<username>&season=2026`
- `GET /api/hindsight?user=<username>&league=<league id>`
- `POST /api/captain/report` with `{ user, league }`
- `POST /api/captain/ask` with `{ user, league, question, history }`
