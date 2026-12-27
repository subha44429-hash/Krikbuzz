# Architecture

## Phase 1

One Node process connects to MongoDB, seeds the administrator from environment variables, serves the Express API, and serves the React build from the same origin. Passwords are bcrypt hashes. Signup always creates a `fan`; only the environment seeder assigns the `admin` role. Email is normalized before the unique MongoDB index is applied. JWTs carry the user ID and role and expire after seven days.

## Reconnect flow planned for the live feed

The WebSocket connection will register in replay mode before querying persisted balls newer than the client's last sequence. New arrivals are buffered until the ordered replay is sent; the buffer is then flushed with already-sent sequence numbers skipped. Persisting before broadcast makes the database the source for replay after disconnects or process restarts.

## Keeping AI grounded in match data

AI output will not calculate or author scoreboard values. Commentary will receive only one persisted delivery, and the server will validate its text before sending it. Match questions will be mapped to an allowlisted intent; the server will calculate the response from stored deliveries and fill a fixed text template. AI will not be on the delivery persistence or broadcast path.

## First scale limit

At 100,000 concurrent fans, a single Node process will first run out of comfortable connection and broadcast capacity, while each socket also consumes memory and file descriptors. The next step is horizontally scaled WebSocket/API instances with Redis pub/sub for fan-out, a separately coordinated single simulator, connection-aware load balancing, and measured backpressure. MongoDB indexes and bounded replay batches remain necessary; adding instances without shared pub/sub would split the live audience.