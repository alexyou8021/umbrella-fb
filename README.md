# Captain Hindsight

Grades every move you made in your Sleeper fantasy football league, with perfect hindsight.

Enter a Sleeper username and pick a league to see:

- **Lineup regrets:** your best possible lineup each week, the points you left on the bench, and the losses your best lineup would have won.
- **Moves:** every waiver pickup, free-agent pickup and trade, scored by what the players you added scored for you minus what the players you gave up scored afterwards. FAAB and draft picks are shown too.
- **League:** standings with grades for every team, plus awards (worst drop, most lopsided trade, worst bench week...).
- **The Captain:** an AI-written season report and a chat where you can ask Captain Hindsight about your decisions.

Every number is computed in code from Sleeper data, using your league's own scoring settings. The AI (Google Gemini, free tier) only explains those numbers; it is told never to invent stats.

## How it works

| Part | File |
|---|---|
| Sleeper API client (public, no key) with caching | `lib/sleeper.js` |
| Fantasy scoring and best-possible lineup | `lib/scoring.js` |
| Hindsight engine: moves, trades, lineups, grades, awards | `lib/hindsight.js` |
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
