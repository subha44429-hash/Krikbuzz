import 'dotenv/config';
import bcrypt from 'bcrypt';
import { createServer } from 'node:http';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { createRealtimeHub } from './realtime.js';
import { createSimulator } from './simulator.js';
import { createPredictionService } from './predictions.js';
import { createChatService } from './chat.js';
import { createGroqModerationCheck, createModerationService } from './moderation.js';
import User from './models/User.js';

const port = Number(process.env.PORT ?? 3000);
const mongoUri = process.env.MONGODB_URI;
const jwtSecret = process.env.JWT_SECRET;

if (!mongoUri) throw new Error('MONGODB_URI must be configured');
if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

await mongoose.connect(mongoUri);
await seedAdmin();

let realtimeHub;
const predictions = createPredictionService({ publishLeaderboard: (event) => realtimeHub?.broadcastEvent(event) });
const chat = createChatService({
  moderator: createModerationService({
    modelCheck: createGroqModerationCheck({ apiKey: process.env.GROQ_API_KEY, model: process.env.GROQ_MODEL }),
    timeoutMs: 2000,
  }),
  publishMessage: (event) => realtimeHub?.broadcastEvent(event),
});
const simulator = createSimulator({
  onBall: (ball) => {
    realtimeHub?.broadcastBall(ball);
    predictions.onBall(ball).catch((error) => console.error('Prediction settlement failed', error));
  },
});
await simulator.initialize();
const app = createApp({ jwtSecret, serveClient: true, simulator, predictions, chat });
const server = createServer(app);
realtimeHub = createRealtimeHub({ server });
server.listen(port, '0.0.0.0', () => {
  console.log(`Krikbuzz Live listening on port ${port}`);
});
const simulatorStarted = await simulator.start();
console.log(simulatorStarted ? 'Demo match simulator started' : 'Demo match simulator is owned by another instance');

async function seedAdmin() {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
  if (!email && !password) return;
  if (!email || !password || password.length < 12) {
    throw new Error('Set both ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters');
  }
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(password, 12);
  await User.findOneAndUpdate(
    { email: normalizedEmail },
    { $set: { email: normalizedEmail, name: 'Krikbuzz Admin', password: passwordHash, role: 'admin' } },
    { upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );
}

async function shutdown(signal) {
  console.log(`${signal} received; closing server`);
  await simulator.stop();
  await realtimeHub.close();
  server.close(async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));