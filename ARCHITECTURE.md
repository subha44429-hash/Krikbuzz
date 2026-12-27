# Architecture

## Service and phase one

One Node process connects to MongoDB, waits for account/prediction/chat indexes, seeds the administrator from environment variables, serves the Express API, and serves the React build from the same origin. Passwords are bcrypt hashes. Signup always creates a `fan`; only the environment seeder assigns the `admin` role. Email is normalized before the unique MongoDB index is applied. JWTs carry the user ID and role and expire after seven days. Signup, login, and Ask use process-local per-IP limits; Render's one trusted proxy hop supplies the client IP. These limits reset on restart and are not shared between instances.

## Phase two match data

The `demo` match and its deliveries are MongoDB documents. Each delivery uses the next sequence after the highest persisted delivery, carries a cycle number, and is saved before the match's recovery state is updated. On restart, the simulator reconstructs the active innings from the latest cycle's deliveries, so it resumes batting state without resetting the sequence. A database lease prevents a second service instance from starting another automatic simulator loop. The loop ticks every 2.5 seconds; an admin-triggered delivery uses the same serialized advancement function.

The scoreboard calculation is pure for API reads. Prediction processing keeps a per-cycle accumulator with maps keyed by innings and player, so normal delivery updates do not rescan the full innings. After a restart, it rebuilds that accumulator once from persisted balls. It counts only legal balls for overs and run rate, charges wides and no-balls to the bowler, excludes byes and leg-byes from bowler concessions, and derives batter and bowler figures from delivery data.

## Predictions and leaderboard

A fan can create one prediction for the server-derived next over. MongoDB enforces one record per match, cycle, innings, over, and user. The first saved delivery for an over stamps its predictions as locked, including a wide or no-ball. When the following over starts, the service sums every run from that over and conditionally scores only records that have not already been scored. The exact/adjacent/distant bucket result is calculated locally; the leaderboard is derived from these stored scores and pushed to subscribers as a match-scoped WebSocket event.

## Chat and moderation

Chat requests are accepted only from fans. A per-user sliding window limits requests to five messages in ten seconds. Before saving, the service checks a normalized local English/Hindi/Hinglish blocklist, then optionally asks Groq to classify the text with a two-second timeout. A blocked message is never inserted or broadcast. If the external check fails, the local blocklist still runs. The web client renders user text as React text nodes, not HTML, so markup in a message cannot execute.

## Reconnecting fans

The WebSocket connection registers in replay mode before querying persisted balls newer than the client's last sequence. New arrivals are buffered until the ordered replay is sent; the buffer is then flushed with already-sent sequence numbers skipped. Replay waits for socket buffers to drain, and a client that remains slow is disconnected so it can reconnect from its last sequence. Both socket backlog and replay buffering have limits. Persisting before broadcast makes the database the source for replay after disconnects or process restarts. A connection without `since` starts in live-only mode.

## Keeping AI grounded in match data

AI output does not calculate or author scoreboard values. Commentary receives one persisted delivery at a time through a serialized queue, and the server rejects digits, multiple lines, and player/team names outside that delivery before sending it. A delivery-derived template guarantees commentary if a model call times out, is rate-limited, or returns invalid text. The shared Groq request queue has a fixed configurable bound; calls beyond it take the existing fallback path instead of accumulating stale work. Match questions are mapped to a whitelisted intent and optional roster name; the server computes the response from stored deliveries and fixed text templates. If AI is unavailable, a keyword matcher selects the intent. AI is not on the delivery persistence or immediate broadcast path.

## First scale limit

At 100,000 concurrent fans, a single Node process will first run out of comfortable connection and broadcast capacity, while each socket also consumes memory and file descriptors. Socket backpressure limits prevent a few slow clients from growing memory without bound, but do not increase total fan-out capacity. The next step is horizontally scaled WebSocket/API instances with Redis pub/sub for fan-out, a separately coordinated single simulator, connection-aware load balancing, and measured backpressure. MongoDB indexes and bounded replay batches remain necessary; adding instances without shared pub/sub would split the live audience.
