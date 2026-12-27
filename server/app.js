import bcrypt from 'bcrypt';
import express from 'express';
import jwt from 'jsonwebtoken';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import User from './models/User.js';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

export function createApp({ jwtSecret, serveClient = false } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_request, response) => {
    response.status(200).json({ status: 'ok' });
  });

  app.post('/api/auth/signup', async (request, response, next) => {
    try {
      const { email, password, name } = request.body ?? {};
      if (typeof email !== 'string' || !emailPattern.test(email.trim())
        || typeof password !== 'string' || password.length < 8 || password.length > 128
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

  app.post('/api/auth/login', async (request, response, next) => {
    try {
      const { email, password } = request.body ?? {};
      if (typeof email !== 'string' || !emailPattern.test(email.trim())
        || typeof password !== 'string' || !password.length || password.length > 128) {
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

function authPayload(user, jwtSecret) {
  const token = jwt.sign({ sub: user.id, role: user.role }, jwtSecret, { expiresIn: '7d' });
  return {
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  };
}