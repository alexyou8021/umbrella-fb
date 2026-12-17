# Captain Hindsight

Grades every move you made in your Sleeper fantasy football league, with perfect hindsight.

Enter a Sleeper username and pick a league to see:

- **Lineup regrets:** your best possible lineup each week, the points you left on the bench, and the losses your best lineup would have won.
- **Moves:** every waiver pickup, free-agent pickup and trade, scored by what the players you added scored for you minus what the players you gave up scored afterwards. FAAB and draft picks are shown too.
- **League:** standings with grades for every team, plus awards (worst drop, most lopsided trade, worst bench week...).
- **The Captain:** an AI-written season report and a chat where you can ask Captain Hindsight about your decisions.

Every number is computed in code from Sleeper data, using your league's own scoring settings. The AI (Claude) only explains those numbers; it is told never to invent stats.

## How it works

| Part | File |
|---|---|
| Sleeper API client (public, no key) with caching | `lib/sleeper.js` |
| Fantasy scoring and best-possible lineup | `lib/scoring.js` |
| Hindsight engine: moves, trades, lineups, grades, awards | `lib/hindsight.js` |
| Captain Hindsight AI layer (report and chat) | `lib/captain.js` |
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

`render.yaml` describes the service. In Render, choose **New > Blueprint**, connect this repo and pick the branch to deploy, then paste your Anthropic API key when asked. Render installs, starts and redeploys on every push.

### Environment variables

| Variable | Needed for | Default |
|---|---|---|
| `ANTHROPIC_API_KEY` | The Captain's report and chat. Without it, everything else still works. | none |
| `CAPTAIN_MODEL` | Which Claude model the Captain uses | `claude-opus-5-5` |
| `CAPTAIN_EFFORT` | How hard the model thinks: `low`, `medium` or `high` | `medium` |
| `AI_REQUESTS_PER_HOUR` | AI calls allowed per visitor per hour | `20` |
| `TRUST_PROXY` | Set to `1` when hosted behind a proxy (Render, Fly, Railway...) so per-visitor limits see real IPs | off |
| `PORT` | Port to listen on | `8080` |

Reports are cached per team per week, so each team's report costs one Claude call per week.

## API

- `GET /api/leagues?user=<username>&season=2026`
- `GET /api/hindsight?user=<username>&league=<league id>`
- `POST /api/captain/report` with `{ user, league }`
- `POST /api/captain/ask` with `{ user, league, question, history }`
