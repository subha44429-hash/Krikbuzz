import bcrypt from 'bcrypt';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ball from './models/Ball.js';
import ChatMessage from './models/ChatMessage.js';
import Match from './models/Match.js';
import Prediction from './models/Prediction.js';
import User from './models/User.js';
import { calculateScoreboard } from './scoreboard.js';
import { DEMO_MATCH_ID } from './matchData.js';
import { createPredictionService } from './predictions.js';
import { createChatService } from './chat.js';
import { createAskService } from './askMatch.js';
import { createSlidingWindowLimiter } from './rateLimit.js';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

export function createApp({
  jwtSecret,
  serveClient = false,
  simulator,
  predictions = createPredictionService(),
  chat = createChatService(),
  ask = createAskService(),
  rateLimits = {},
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  const trustedProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
  if (!Number.isSafeInteger(trustedProxyHops) || trustedProxyHops < 0) {
    throw new Error('TRUST_PROXY_HOPS must be a non-negative integer');
  }
  app.set('trust proxy', trustedProxyHops);
  app.use(express.json({ limit: '16kb' }));
  const authenticate = requireAuth(jwtSecret);
  const signupLimit = createSlidingWindowLimiter({ limit: 5, windowMs: 60 * 60 * 1000, ...rateLimits.signup });
  const loginLimit = createSlidingWindowLimiter({ limit: 10, windowMs: 15 * 60 * 1000, ...rateLimits.login });
  const askLimit = createSlidingWindowLimiter({ limit: 20, windowMs: 60 * 1000, ...rateLimits.ask });

  app.get('/api/health', (_request, response) => {
    if (mongoose.connection.readyState !== 1) {
      return response.status(503).json({ status: 'unavailable' });
    }
    response.status(200).json({ status: 'ok' });
  });

  app.get('/api/admin/overview', authenticate, requireRole('admin'), async (_request, response, next) => {
    try {
      const matchId = DEMO_MATCH_ID;
      const [roleCounts, totalMessages, totalPredictions, scoredPredictions, users, messages, predictions] = await Promise.all([
        User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
        ChatMessage.countDocuments({ matchId }),
        Prediction.countDocuments({ matchId }),
        Prediction.countDocuments({ matchId, scoredAt: { $ne: null } }),
        User.find({}).sort({ createdAt: -1, _id: -1 }).limit(10)
          .select({ email: 1, name: 1, role: 1, createdAt: 1 }).lean(),
        ChatMessage.find({ matchId }).sort({ createdAt: -1, _id: -1 }).limit(10).lean(),
        Prediction.find({ matchId }).sort({ createdAt: -1, _id: -1 }).limit(10).lean(),
      ]);
      const roleTotals = new Map(roleCounts.map((entry) => [entry._id, entry.count]));
      const predictionUsers = await User.find({ _id: { $in: predictions.map((item) => item.userId) } })
        .select({ name: 1 }).lean();
      const nameById = new Map(predictionUsers.map((user) => [String(user._id), user.name]));

      return response.json({
        totals: {
          users: roleCounts.reduce((sum, entry) => sum + entry.count, 0),
          fans: roleTotals.get('fan') ?? 0,
          admins: roleTotals.get('admin') ?? 0,
          messages: totalMessages,
          predictions: totalPredictions,
          scoredPredictions,
        },
        users: users.map((user) => ({
          id: String(user._id), email: user.email, name: user.name, role: user.role, createdAt: user.createdAt,
        })),
        messages: messages.map((message) => ({
          id: String(message._id), name: message.name, text: message.text, createdAt: message.createdAt,
        })),
        predictions: predictions.map((prediction) => ({
          id: String(prediction._id), name: nameById.get(String(prediction.userId)) ?? 'Fan',
          cycle: prediction.cycle, innings: prediction.innings, over: prediction.over,
          bucket: prediction.bucket, points: prediction.points, scoredRuns: prediction.scoredRuns,
          status: prediction.scoredAt ? 'scored' : prediction.lockedAt ? 'locked' : 'open',
          createdAt: prediction.createdAt,
        })),
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/matches', async (_request, response, next) => {
    try {
      const match = await Match.findOne({ matchId: DEMO_MATCH_ID }).lean();
      if (!match) return response.json([]);
      const balls = await Ball.find({ matchId: match.matchId, cycle: match.cycle }).sort({ seq: 1 }).lean();
      const scoreboard = calculateScoreboard(balls, match.cycle);
      return response.json([{
        id: match.matchId,
        status: match.status,
        format: match.format,
        cycle: match.cycle,
        lastSeq: match.lastSeq,
        teams: match.teams,
        innings: scoreboard.innings,
      }]);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/matches/:id/balls', async (request, response, next) => {
    try {
      const sinceValue = request.query.since;
      const since = sinceValue === undefined ? 0 : Number(sinceValue);
      if (!Number.isSafeInteger(since) || since < 0
        || (sinceValue !== undefined && (typeof sinceValue !== 'string' || !/^\d+$/.test(sinceValue)))) {
        return response.status(400).json({ error: 'since must be a non-negative integer' });
      }
      const limitValue = request.query.limit;
      const limit = limitValue === undefined ? null : Number(limitValue);
      if (limitValue !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000
        || typeof limitValue !== 'string' || !/^\d+$/.test(limitValue))) {
        return response.status(400).json({ error: 'limit must be an integer from 1 to 1000' });
      }
      const match = await Match.findOne({ matchId: request.params.id }).select({ matchId: 1 }).lean();
      if (!match) return response.status(404).json({ error: 'Match not found' });
      let query = Ball.find({ matchId: match.matchId, seq: { $gt: since } }).sort({ seq: 1 });
      if (limit !== null) query = query.limit(limit);
      const balls = await query.lean();
      return response.json({ balls });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/matches/:id/simulate', authenticate, requireRole('admin'), async (request, response, next) => {
    try {
      // This process owns only the persistent demo simulator. Never let a
      // different match ID advance demo and return a misleading response.
      if (request.params.id !== DEMO_MATCH_ID) {
        return response.status(404).json({ error: 'Match not found' });
      }
      const match = await Match.findOne({ matchId: request.params.id }).select({ matchId: 1 }).lean();
      if (!match) return response.status(404).json({ error: 'Match not found' });
      if (!simulator) return response.status(503).json({ error: 'Simulator unavailable' });
      const ball = await simulator.advanceBall();
      return response.status(201).json({ ball });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/matches/:id/predictions', authenticate, requireRole('fan'), async (request, response, next) => {
    try {
      const { innings, over, bucket } = request.body ?? {};
      if (!Number.isSafeInteger(innings) || ![1, 2].includes(innings)
        || !Number.isSafeInteger(over) || over < 1 || over > 20
        || !['0-5', '6-10', '11+'].includes(bucket)) {
        return response.status(400).json({ error: 'Invalid prediction details' });
      }
      const result = await predictions.create(request.params.id, request.auth.sub, { innings, over, bucket });
      return response.status(result.status).json(result.body);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/matches/:id/leaderboard', async (request, response, next) => {
    try {
      const entries = await predictions.leaderboard(request.params.id);
      if (entries === null) return response.status(404).json({ error: 'Match not found' });
      return response.json(entries);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/matches/:id/chat', async (request, response, next) => {
    try {
      const messages = await chat.history(request.params.id);
      if (messages === null) return response.status(404).json({ error: 'Match not found' });
      return response.json({ messages });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/matches/:id/chat', authenticate, requireRole('fan'), async (request, response, next) => {
    try {
      const text = typeof request.body?.text === 'string'
        ? request.body.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
        : '';
      if (!text || text.length > 240) return response.status(400).json({ error: 'Message must contain 1 to 240 characters' });
      const result = await chat.send(request.params.id, request.auth.sub, text);
      for (const [name, value] of Object.entries(result.headers ?? {})) response.set(name, value);
      return response.status(result.status).json(result.body);
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/matches/:id/ask', rateLimit(askLimit), async (request, response, next) => {
    try {
      const question = typeof request.body?.question === 'string' ? request.body.question.trim() : '';
      if (!question || question.length > 300) {
        return response.status(400).json({ error: 'Question must contain 1 to 300 characters' });
      }
      const result = await ask.answer(request.params.id, question);
      return response.status(result.status).json(result.body);
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/auth/signup', rateLimit(signupLimit), async (request, response, next) => {
    try {
      const { email, password, name } = request.body ?? {};
      if (typeof email !== 'string' || !emailPattern.test(email.trim())
        || typeof password !== 'string' || password.length < 8 || password.length > 128
        || Buffer.byteLength(password, 'utf8') > 72
        || typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
        return response.status(400).json({ error: 'Invalid signup details' });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const passwordHash = await bcrypt.hash(password, 12);
      const user = await User.create({ email: normalizedEmail, name: name.trim(), password: passwordHash, role: 'fan' });
      return response.status(201).json(authPayload(user, jwtSecret));
    } catch (error) {
      if (error?.code === 11000) return response.status(409).json({ error: 'Email is already registered' });
      if (error?.name === 'ValidationError') return response.status(400).json({ error: 'Invalid signup details' });
      return next(error);
    }
  });

  app.post('/api/auth/login', rateLimit(loginLimit), async (request, response, next) => {
    try {
      const { email, password } = request.body ?? {};
      if (typeof email !== 'string' || !emailPattern.test(email.trim())
        || typeof password !== 'string' || !password.length || password.length > 128
        || Buffer.byteLength(password, 'utf8') > 72) {
        return response.status(400).json({ error: 'Invalid login details' });
      }

      const user = await User.findOne({ email: email.trim().toLowerCase() }).select('+password');
      if (!user || !(await bcrypt.compare(password, user.password))) {
        return response.status(401).json({ error: 'Invalid email or password' });
      }
      return response.status(200).json(authPayload(user, jwtSecret));
    } catch (error) {
      return next(error);
    }
  });

  if (serveClient) {
    const clientDirectory = path.resolve(currentDirectory, '../dist');
    app.use(express.static(clientDirectory, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api(?:\/|$)).*/, (_request, response) => {
      response.sendFile(path.join(clientDirectory, 'index.html'));
    });
  }

  app.use((error, _request, response, _next) => {
    if (response.headersSent) return;
    if (error?.type === 'entity.parse.failed') return response.status(400).json({ error: 'Invalid JSON body' });
    if (error?.type === 'entity.too.large') return response.status(413).json({ error: 'Request body is too large' });
    console.error(error);
    return response.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

export function requireAuth(jwtSecret) {
  return (request, response, next) => {
    const authorization = request.get('authorization') ?? '';
    const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
    if (!match) return response.status(401).json({ error: 'Authentication required' });
    try {
      request.auth = jwt.verify(match[1], jwtSecret);
      return next();
    } catch {
      return response.status(401).json({ error: 'Invalid or expired token' });
    }
  };
}

export function requireRole(role) {
  return (request, response, next) => {
    if (request.auth?.role !== role) return response.status(403).json({ error: 'Forbidden' });
    return next();
  };
}

function rateLimit(limiter) {
  return (request, response, next) => {
    const result = limiter.consume(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    if (result.allowed) return next();
    response.set('Retry-After', String(Math.max(1, Math.ceil(result.retryAfterMs / 1000))));
    return response.status(429).json({ error: 'Rate limit exceeded' });
  };
}

function authPayload(user, jwtSecret) {
  const token = jwt.sign({ sub: user.id, role: user.role }, jwtSecret, { expiresIn: '7d' });
  return {
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  };
}
