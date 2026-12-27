# Krikbuzz Live

Krikbuzz Live is a mobile-first cricket match centre. Phase 1 provides the single-service React/Express deployment skeleton, MongoDB-backed fan accounts, an environment-seeded admin, and the health endpoint. Match APIs and live match features are added in later phases.

## Requirements

- Node.js 20 or newer
- A MongoDB Atlas database (or local MongoDB)

## Local setup

1. Copy `.env.example` to `.env` and set `MONGODB_URI`, a random `JWT_SECRET` of at least 32 characters, and both admin credentials. Admin passwords must be at least 12 characters.
2. Install dependencies with `npm install`.
3. Start the API with `npm run dev:server` and the Vite UI with `npm run dev` in separate terminals. Vite proxies `/api` requests to port 3000.
4. Open the Vite URL printed in the terminal.

For a production-style local run, use `npm run build` followed by `npm start`; Express serves the built UI and API on the same port.

## Tests

Run `npm test`. The API tests use an ephemeral MongoDB instance and exercise health, signup, login, validation, duplicate email handling, and fan role enforcement.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to `3000` |
| `MONGODB_URI` | Yes | MongoDB connection string |
| `JWT_SECRET` | Yes | JWT signing secret, at least 32 characters |
| `ADMIN_EMAIL` | Yes for deployment | Email for the seeded administrator |
| `ADMIN_PASSWORD` | Yes for deployment | Seeded administrator password, at least 12 characters |

## Deployment

`render.yaml` defines one Render web service. Connect this repository in Render, provide the MongoDB Atlas URI and admin credentials, and set a random JWT secret. The live URL will be recorded here after a successful deploy. No production URL exists yet because hosting credentials and database access have not been provided.