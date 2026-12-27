import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../server/app.js';
import Ball from '../server/models/Ball.js';
import Match from '../server/models/Match.js';
import Prediction from '../server/models/Prediction.js';
import User from '../server/models/User.js';
import { TEAMS } from '../server/matchData.js';
import { createPredictionService } from '../server/predictions.js';
import { createSimulator } from '../server/simulator.js';

const jwtSecret = 'phase-five-prediction-test-secret-long-enough';
let database;
let app;
let simulator;
let service;
let fan;
let secondFan;
let fanToken;
let secondFanToken;
let adminToken;
const published = [];

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  await Promise.all([Match.init(), Ball.init(), Prediction.init(), User.init()]);
  simulator = createSimulator({ tickMs: 60_000, random: () => 0.5 });
  await simulator.initialize();
  assert.equal(await simulator.start(), true);
  fan = await User.create({ email: 'predictor@example.test', name: 'Predictor', password: 'test-hash', role: 'fan' });
  secondFan = await User.create({ email: 'second@example.test', name: 'Second Fan', password: 'test-hash', role: 'fan' });
  fanToken = jwt.sign({ sub: fan.id, role: 'fan' }, jwtSecret, { expiresIn: '1h' });
  secondFanToken = jwt.sign({ sub: secondFan.id, role: 'fan' }, jwtSecret, { expiresIn: '1h' });
  adminToken = jwt.sign({ sub: 'admin-id', role: 'admin' }, jwtSecret, { expiresIn: '1h' });
  service = createPredictionService({ publishLeaderboard: (event) => published.push(event) });
  app = createApp({ jwtSecret, simulator, predictions: service });
});

after(async () => {
  await simulator.stop();
  await mongoose.disconnect();
  await database.stop();
});

describe('prediction and leaderboard API', () => {
  it('validates input, role, and match before accepting a prediction', async () => {
    await request(app).post('/api/matches/demo/predictions').send({ innings: 1, over: 1, bucket: '0-5' }).expect(401);
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${adminToken}`).send({ innings: 1, over: 1, bucket: '0-5' }).expect(403);
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: '1', over: 1, bucket: '0-5' }).expect(400);
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 1, bucket: 'five' }).expect(400);
    await request(app).post('/api/matches/unknown/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 1, bucket: '0-5' }).expect(404);
  });

  it('accepts only the next over and returns 409 for a duplicate', async () => {
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 2, bucket: '0-5' }).expect(400);
    const accepted = await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 1, bucket: '6-10' }).expect(201);
    assert.equal(accepted.body.prediction.matchId, 'demo');
    assert.equal(accepted.body.prediction.cycle, 1);
    assert.equal(accepted.body.prediction.over, 1);
    assert.equal(accepted.body.prediction.bucket, '6-10');
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 1, bucket: '11+' }).expect(409);
  });

  it('locks on the first illegal delivery, settles total extras once, and ranks fans', async () => {
    const first = await Ball.create(testBall({
      seq: 1, over: 1, ball: 1, runsOffBat: 0, extras: { wides: 1 }, legal: false,
    }));
    await service.onBall(first.toObject());
    const locked = await Prediction.findOne({ matchId: 'demo', userId: fan.id }).lean();
    assert.ok(locked.lockedAt);
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanToken}`).send({ innings: 1, over: 1, bucket: '6-10' }).expect(409);

    await Prediction.create({ matchId: 'demo', userId: secondFan.id, cycle: 1, innings: 1, over: 2, bucket: '0-5' });
    const overBalls = [
      testBall({ seq: 2, over: 1, ball: 1, runsOffBat: 4 }),
      testBall({ seq: 3, over: 1, ball: 2, runsOffBat: 2 }),
      testBall({ seq: 4, over: 1, ball: 3, extras: { byes: 1 }, runsOffBat: 0 }),
      testBall({ seq: 5, over: 1, ball: 4, runsOffBat: 0 }),
      testBall({ seq: 6, over: 1, ball: 5, extras: { legByes: 1 }, runsOffBat: 0 }),
      testBall({ seq: 7, over: 1, ball: 6, runsOffBat: 0 }),
    ];
    await Ball.insertMany(overBalls);
    const nextOverBall = await Ball.create(testBall({ seq: 8, innings: 1, over: 2, ball: 1, runsOffBat: 0 }));
    await service.onBall(nextOverBall.toObject());

    const scored = await Prediction.findOne({ matchId: 'demo', userId: fan.id }).lean();
    assert.equal(scored.scoredRuns, 9);
    assert.equal(scored.points, 10);
    const scoredAt = scored.scoredAt.getTime();
    await service.settle('demo', 1, 1, 1);
    const afterRetry = await Prediction.findById(scored._id).lean();
    assert.equal(afterRetry.points, 10);
    assert.equal(afterRetry.scoredAt.getTime(), scoredAt);

    const leaderboard = await request(app).get('/api/matches/demo/leaderboard').expect(200);
    assert.deepEqual(leaderboard.body.map((entry) => [entry.name, entry.points]), [['Predictor', 10], ['Second Fan', 0]]);
    assert.equal(published.at(-1).type, 'leaderboard');
    assert.equal(published.at(-1).matchId, 'demo');
    await request(app).get('/api/matches/not-a-match/leaderboard').expect(404);
  });

  it('returns 409 for a new prediction on a locked over', async () => {
    const lateFan = await User.create({ email: 'late@example.test', name: 'Late Fan', password: 'test-hash', role: 'fan' });
    const token = jwt.sign({ sub: lateFan.id, role: 'fan' }, jwtSecret, { expiresIn: '1h' });
    await request(app).post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`).send({ innings: 1, over: 1, bucket: '0-5' }).expect(409);
  });

  it('reconciles a persisted delivery after restart and scores it idempotently', async () => {
    const recoveryFan = await User.create({ email: 'recovery@example.test', name: 'Recovery Fan', password: 'test-hash', role: 'fan' });
    await Prediction.create({ matchId: 'demo', userId: recoveryFan.id, cycle: 1, innings: 1, over: 3, bucket: '6-10' });
    await Ball.insertMany([
      testBall({ seq: 9, over: 3, ball: 1, runsOffBat: 4 }),
      testBall({ seq: 10, over: 4, ball: 1, runsOffBat: 0 }),
    ]);

    const first = await service.reconcile('demo');
    assert.ok(first.locked >= 1);
    const prediction = await Prediction.findOne({ matchId: 'demo', userId: recoveryFan.id }).lean();
    assert.ok(prediction.lockedAt);
    assert.equal(prediction.scoredRuns, 4);
    assert.equal(prediction.points, 3);
    const scoredAt = prediction.scoredAt.getTime();

    const second = await service.reconcile('demo');
    const afterRetry = await Prediction.findById(prediction._id).lean();
    assert.equal(second.settled, 0);
    assert.equal(afterRetry.points, 3);
    assert.equal(afterRetry.scoredAt.getTime(), scoredAt);
  });
});

function testBall(overrides = {}) {
  return {
    matchId: 'demo', cycle: 1, innings: 1, over: 1, ball: 1,
    striker: TEAMS[0].players[0], nonStriker: TEAMS[0].players[1],
    bowler: TEAMS[1].bowlers[0], runsOffBat: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 }, wicket: null, legal: true,
    ...overrides,
  };
}