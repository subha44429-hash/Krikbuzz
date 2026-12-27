import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../server/app.js';
import ChatMessage from '../server/models/ChatMessage.js';
import Match from '../server/models/Match.js';
import User from '../server/models/User.js';
import { createChatService } from '../server/chat.js';
import { createModerationService } from '../server/moderation.js';
import { createSlidingWindowLimiter } from '../server/rateLimit.js';

const jwtSecret = 'phase-six-chat-test-secret-that-is-long-enough';
let database;
let app;
let fan;
let fanToken;
let adminToken;
let published;
let modelCalls;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  await Promise.all([ChatMessage.init(), Match.init(), User.init()]);
  await Match.create({ matchId: 'demo', teams: [
    { name: 'India', code: 'IND', players: ['One'], bowlers: ['Two'] },
    { name: 'Australia', code: 'AUS', players: ['Three'], bowlers: ['Four'] },
  ] });
  fan = await User.create({ email: 'chatter@example.test', name: 'Chat Fan', password: 'test-hash', role: 'fan' });
  fanToken = jwt.sign({ sub: fan.id, role: 'fan' }, jwtSecret, { expiresIn: '1h' });
  adminToken = jwt.sign({ sub: 'admin-id', role: 'admin' }, jwtSecret, { expiresIn: '1h' });
  published = [];
  modelCalls = 0;
  const chat = createChatService({
    moderator: createModerationService({ modelCheck: async (text) => {
      modelCalls += 1;
      return text.includes('model flagged');
    } }),
    limiter: createSlidingWindowLimiter(),
    publishMessage: (event) => published.push(event),
  });
  app = createApp({ jwtSecret, chat });
});

after(async () => {
  await mongoose.disconnect();
  await database.stop();
});

describe('fan chat API', () => {
  it('validates input and requires an authenticated fan', async () => {
    await request(app).post('/api/matches/demo/chat').send({ text: 'Hello' }).expect(401);
    await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${adminToken}`).send({ text: 'Hello' }).expect(403);
    await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: '   ' }).expect(400);
    await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: 'x'.repeat(241) }).expect(400);
    await request(app).post('/api/matches/unknown/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: 'Hello' }).expect(404);
  });

  it('does not save or broadcast locally blocked or model-flagged messages', async () => {
    const beforeCount = await ChatMessage.countDocuments({ matchId: 'demo' });
    await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: 'That was bullshit' }).expect(422);
    await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: 'model flagged message' }).expect(422);
    assert.equal(await ChatMessage.countDocuments({ matchId: 'demo' }), beforeCount);
    assert.deepEqual(published, []);
    assert.equal(modelCalls, 1);
  });

  it('stores then publishes allowed text and returns ordered history with literal text intact', async () => {
    const response = await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`).send({ text: '<b>What a finish</b>!' }).expect(201);
    assert.equal(response.body.message.name, 'Chat Fan');
    assert.equal(response.body.message.text, '<b>What a finish</b>!');
    assert.equal(published.length, 1);
    assert.equal(published[0].type, 'chat');
    assert.equal(published[0].message.id, response.body.message.id);

    const history = await request(app).get('/api/matches/demo/chat').expect(200);
    assert.equal(history.body.messages.length, 1);
    assert.equal(history.body.messages[0].text, '<b>What a finish</b>!');
    await request(app).get('/api/matches/unknown/chat').expect(404);
  });

  it('returns 429 and Retry-After after five messages in the sliding window', async () => {
    const otherFan = await User.create({ email: 'rate@example.test', name: 'Rate Fan', password: 'test-hash', role: 'fan' });
    const token = jwt.sign({ sub: otherFan.id, role: 'fan' }, jwtSecret, { expiresIn: '1h' });
    for (let count = 0; count < 5; count += 1) {
      await request(app).post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${token}`).send({ text: `Good play ${count}` }).expect(201);
    }
    const blocked = await request(app).post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`).send({ text: 'One more' }).expect(429);
    assert.equal(Number(blocked.headers['retry-after']) >= 1, true);
  });
});