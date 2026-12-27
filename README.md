# Krikbuzz Live

Krikbuzz Live is a mobile-first cricket match centre. The single Node service serves the React app and Express API, backed by MongoDB. Phases 1-7 provide health and account access, the persistent `demo` T20 simulation, match/ball APIs, ordered WebSocket replay, scoreboard calculations, predictions, fan chat, and grounded AI features.

## Requirements

- Node.js 20.19 or newer
- A MongoDB Atlas database (or local MongoDB)

## Local setup

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, a random `JWT_SECRET` of at least 32 characters, and both admin credentials. Admin passwords must be at least 12 characters and no more than 72 UTF-8 bytes. `GROQ_API_KEY` is optional; the local moderation and AI fallbacks work without it.
2. Install dependencies with `npm install`.
3. Start the API with `npm run dev:server` and the Vite UI with `npm run dev` in separate terminals. Vite proxies `/api` and `/ws` to port 3000.
4. Open the Vite URL printed in the terminal.

For a production-style local run, use `npm run build` followed by `npm start`; Express serves the built UI and API on the same port. The demo match advances automatically every 2.5 seconds and stores deliveries in MongoDB, so its sequence continues after a server restart.

## Tests

Run `npm test`. The tests use an ephemeral MongoDB instance and cover every implemented endpoint, simulator restart/lease recovery, scoreboard and prediction scoring, chat moderation/rate limits, AI validation and fallbacks, WebSocket replay, and the 50-client feed test. Run `npm run test:coverage` for Node's built-in line, branch, and function coverage report.

After `npm run build`, run `npm run test:production-smoke` to verify that Express serves the built app, exact health response, and WebSocket feed from one process.

For a 50-client WebSocket load check against the live service, set `WS_LOAD_URL` to the Render URL and run `npm run test:load`. The script reads the current sequence first, so it tests live delivery without replaying the match's full lifetime history. Optional settings are `WS_LOAD_CLIENTS`, `WS_LOAD_DURATION_MS`, and `WS_LOAD_DRAIN_MS`. The report includes maximum live-delivery latency, missing sequences, and duplicates per client.

## API

- `GET /api/matches` returns the live demo match, current-cycle innings scoreboards, and the latest persisted sequence for efficient client startup.
- `GET /api/matches/demo/balls?since=0` returns persisted deliveries after the given sequence in ascending order. Add `&limit=500` to page through at most 1,000 deliveries per request; omitting `limit` preserves the full-history contract.
- `POST /api/matches/demo/simulate` advances one delivery using the same serialized simulator path and requires an admin bearer token.
- `POST /api/matches/demo/predictions` accepts `{ "innings": 1, "over": 1, "bucket": "0-5" }` for the next over and requires a fan bearer token.
- `GET /api/matches/demo/leaderboard` returns cycle-scoped fan rankings.
- `GET /api/matches/demo/chat` returns recent approved chat messages.
- `POST /api/matches/demo/chat` accepts `{ "text": "..." }` from a fan bearer token, with a five-message sliding limit per ten seconds.
- `POST /api/matches/demo/ask` accepts `{ "question": "..." }` and returns a server-computed answer for a supported match-data question.
- `GET /api/health`, `POST /api/auth/signup`, and `POST /api/auth/login` provide health and account access.
- `ws(s)://<host>/ws?matchId=demo&since=0` replays every saved ball after the cursor, then streams live balls. Omitting `since` subscribes to live balls only.

The demo is a generated simulation, not a feed from a real fixture. Player names belong to real India and Australia players; scores and delivery outcomes are created by the simulator.

Predictions lock when the first delivery of their over is persisted. The completed over's total includes bat runs and all extras. A correct bucket earns 10 points, an adjacent bucket earns 3, and a non-adjacent bucket earns 0. Unique prediction keys and conditional score updates prevent duplicates and repeated settlement.

Chat is checked against a local English/Hindi/Hinglish blocklist before saving. When `GROQ_API_KEY` is configured, a bounded two-second classification check runs as well; if the model times out or is unavailable, the local blocklist still applies. Without a Groq key, local moderation remains active.

Signup is limited to five requests per IP per hour, login to ten per IP per fifteen minutes, and Ask to twenty per IP per minute. Chat has its separate per-user limit. `TRUST_PROXY_HOPS` controls client IP detection; use one hop on Render and zero for direct local connections. Limits are in memory and reset on restart, which is suitable for the configured single service instance.

Each saved delivery is broadcast before queued AI commentary runs. Commentary output with digits, multiple lines, or player/team names outside that delivery is discarded in favor of a delivery-derived template. Ask the match uses AI only to select a whitelisted intent and optional roster player; all statistics and answer text are computed locally. A keyword matcher handles Ask requests when the model is unavailable.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to `3000` |
| `TRUST_PROXY_HOPS` | No | Trusted proxy count; defaults to `0`, Render sets `1` |
| `MONGODB_URI` | Yes | MongoDB connection string |
| `JWT_SECRET` | Yes | JWT signing secret, at least 32 characters |
| `ADMIN_EMAIL` | Yes for deployment | Email for the seeded administrator |
| `ADMIN_PASSWORD` | Yes for deployment | Seeded administrator password, at least 12 characters |
| `GROQ_API_KEY` | No | Enables the external moderation and AI model calls |
| `GROQ_MODEL` | No | Groq model name; defaults to `llama-3.1-8b-instant` |
| `GROQ_MIN_INTERVAL_MS` | No | Minimum spacing between queued Groq calls; defaults to `2500` |
| `GROQ_MAX_QUEUED_REQUESTS` | No | Maximum active and queued Groq calls before new calls fall back; defaults to `20` |

## Deployment

`render.yaml` defines one always-on Render Starter web service using `npm ci` and the checked-in lockfile. The Starter plan is billable; it avoids free-instance sleep so the simulator can keep ticking. Connect this repository in Render, authorize the plan, provide the MongoDB Atlas URI and admin credentials, and set a random JWT secret. The production process requires admin credentials and verifies required MongoDB indexes before opening the listener. Configure Atlas network access so the Render service can connect. Add a Groq key if model-backed moderation/commentary is desired; fallbacks work without it. The live URL will be recorded here after a successful deploy. No production URL exists yet because this workspace has no Git remote, Render connection, or database credentials.
