import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../server/app.js';

const jwtSecret = 'phase-one-test-secret-that-is-long-enough';
let database;
let app;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  app = createApp({ jwtSecret });
});

after(async () => {
  await mongoose.disconnect();
  await database.stop();
});

describe('phase-one API contract', () => {
  it('returns the exact health response', async () => {
    const response = await request(app).get('/api/health').expect(200);
    assert.deepEqual(response.body, { status: 'ok' });
  });

  it('creates a fan and ignores a requested admin role', async () => {
    const response = await request(app).post('/api/auth/signup').send({
      email: 'Fan@Example.com', password: 'strong-pass-123', name: 'Fan One', role: 'admin',
    }).expect(201);
    assert.equal(typeof response.body.token, 'string');
    assert.deepEqual(response.body.user, {
      id: response.body.user.id,
      email: 'fan@example.com',
      name: 'Fan One',
      role: 'fan',
    });
  });

  it('logs in with the same response shape', async () => {
    const response = await request(app).post('/api/auth/login').send({
      email: 'fan@example.com', password: 'strong-pass-123',
    }).expect(200);
    assert.equal(typeof response.body.token, 'string');
    assert.equal(response.body.user.email, 'fan@example.com');
    assert.equal(response.body.user.role, 'fan');
    assert.equal(response.body.user.name, 'Fan One');
  });

  it('rejects malformed signup and login input', async () => {
    await request(app).post('/api/auth/signup').send({ email: 'bad', password: 'short', name: '' }).expect(400);
    await request(app).post('/api/auth/signup').send({
      email: 'long-password@example.com', password: '😀'.repeat(19), name: 'Long Password',
    }).expect(400);
    await request(app).post('/api/auth/login').send({ email: 'bad', password: '' }).expect(400);
  });

  it('returns conflict for normalized duplicate email and unauthorized for bad credentials', async () => {
    await request(app).post('/api/auth/signup').send({
      email: 'FAN@example.com', password: 'strong-pass-123', name: 'Another Fan',
    }).expect(409);
    await request(app).post('/api/auth/login').send({
      email: 'fan@example.com', password: 'wrong-password',
    }).expect(401);
  });

  it('rate limits repeated login attempts and reports when a retry is allowed', async () => {
    const limitedApp = createApp({
      jwtSecret,
      rateLimits: { login: { limit: 1, windowMs: 60_000 } },
    });
    await request(limitedApp).post('/api/auth/login').send({
      email: 'missing@example.com', password: 'wrong-password',
    }).expect(401);
    const response = await request(limitedApp).post('/api/auth/login').send({
      email: 'missing@example.com', password: 'wrong-password',
    }).expect(429);
    assert.ok(Number(response.headers['retry-after']) >= 1);
  });
});
