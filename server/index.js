import 'dotenv/config';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import User from './models/User.js';

const port = Number(process.env.PORT ?? 3000);
const mongoUri = process.env.MONGODB_URI;
const jwtSecret = process.env.JWT_SECRET;

if (!mongoUri) throw new Error('MONGODB_URI must be configured');
if (!jwtSecret || jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');

await mongoose.connect(mongoUri);
await seedAdmin();

const app = createApp({ jwtSecret, serveClient: true });
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Krikbuzz Live listening on port ${port}`);
});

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
  server.close(async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));