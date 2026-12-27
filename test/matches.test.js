import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../server/app.js';
import Ball from '../server/models/Ball.js';
import Match from '../server/models/Match.js';
import { TEAMS } from '../server/matchData.js';
import { createSimulator } from '../server/simulator.js';

const jwtSecret = 'phase-two-match-test-secret-that-is-long-enough';
let database;
let simulator;
let app;
let randomValues = [];

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  simulator = createSimulator({ tickMs: 60_000, random: () => randomValues.shift() ?? 0.5 });
  await simulator.initialize();
  assert.equal(await simulator.start(), true);
  assert.equal(await simulator.start(), false);
  app = createApp({ jwtSecret, simulator });
});

after(async () => {
  await simulator.stop();
  await mongoose.disconnect();
  await database.stop();
});

describe('phase-two match API', () => {
  it('lists the persistent live demo match with real squad names', async () => {
    const response = await request(app).get('/api/matches').expect(200);
    assert.equal(response.body.length, 1);
    assert.equal(response.body[0].id, 'demo');
    assert.equal(response.body[0].format, 'T20');
    assert.equal(response.body[0].lastSeq, 0);
    assert.equal(response.body[0].teams[0].players[0], 'Shubman Gill');
    assert.equal(response.body[0].teams[1].players[0], 'Travis Head');
    assert.deepEqual(response.body[0].innings, []);
  });

  it('validates the replay cursor and returns 404 for an unknown match', async () => {
    await request(app).get('/api/matches/demo/balls?since=-1').expect(400);
    await request(app).get('/api/matches/demo/balls?since=1.5').expect(400);
    await request(app).get('/api/matches/demo/balls?since=').expect(400);
    await request(app).get('/api/matches/demo/balls?limit=0').expect(400);
    await request(app).get('/api/matches/unknown/balls').expect(404);
  });

  it('requires an admin token for on-demand simulation', async () => {
    await request(app).post('/api/matches/demo/simulate').send({}).expect(401);
    const fanToken = jwt.sign({ sub: 'fan-id', role: 'fan' }, jwtSecret, { expiresIn: '1h' });
    await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${fanToken}`).send({}).expect(403);
  });

  it('does not advance the demo simulator through a different match URL', async () => {
    const adminToken = jwt.sign({ sub: 'admin-id', role: 'admin' }, jwtSecret, { expiresIn: '1h' });
    await request(app).post('/api/matches/another-match/simulate')
      .set('Authorization', `Bearer ${adminToken}`).send({}).expect(404);
    assert.equal(await Ball.countDocuments({ matchId: 'demo' }), 0);
  });

  it('saves an admin-triggered delivery and returns balls after the cursor in sequence order', async () => {
    const adminToken = jwt.sign({ sub: 'admin-id', role: 'admin' }, jwtSecret, { expiresIn: '1h' });
    const first = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`).send({}).expect(201);
    const second = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`).send({}).expect(201);

    assert.equal(first.body.ball.matchId, 'demo');
    assert.equal(first.body.ball.seq, 1);
    assert.equal(first.body.ball.cycle, 1);
    assert.equal(first.body.ball.innings, 1);
    assert.equal(typeof first.body.ball.striker, 'string');
    assert.equal(typeof first.body.ball.nonStriker, 'string');
    assert.equal(typeof first.body.ball.bowler, 'string');
    assert.equal(first.body.ball.legal, true);
    assert.equal(second.body.ball.seq, 2);

    randomValues.push(0, 0.5, 0.03, 0.5, 0.5);
    const wide = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`).send({}).expect(201);
    const noBall = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`).send({}).expect(201);
    assert.equal(wide.body.ball.legal, false);
    assert.equal(wide.body.ball.extras.wides, 1);
    assert.equal(wide.body.ball.ball, 3);
    assert.equal(noBall.body.ball.legal, false);
    assert.equal(noBall.body.ball.extras.noBalls, 1);
    assert.equal(noBall.body.ball.ball, 3);

    const replay = await request(app).get('/api/matches/demo/balls?since=0').expect(200);
    assert.deepEqual(replay.body.balls.map((ball) => ball.seq), [1, 2, 3, 4]);
    const afterFirst = await request(app).get('/api/matches/demo/balls?since=1').expect(200);
    assert.deepEqual(afterFirst.body.balls.map((ball) => ball.seq), [2, 3, 4]);
    const page = await request(app).get('/api/matches/demo/balls?since=0&limit=2').expect(200);
    assert.deepEqual(page.body.balls.map((ball) => ball.seq), [1, 2]);

    const matches = await request(app).get('/api/matches').expect(200);
    assert.equal(matches.body[0].innings[0].runs, 5);
    assert.equal(matches.body[0].innings[0].overs, '0.2');
  });

  it('restores sequence and innings state after a simulator restart', async () => {
    await simulator.stop();
    const resumed = createSimulator({ tickMs: 60_000, random: () => 0.5 });
    const restored = await resumed.initialize();
    assert.equal(restored.lastSeq, 4);
    assert.equal(restored.cycle, 1);
    assert.equal(restored.innings, 1);
    assert.equal(await resumed.start(), true);
    const next = await resumed.advanceBall();
    assert.equal(next.seq, 5);
    await resumed.stop();

    const persisted = await Ball.find({ matchId: 'demo' }).sort({ seq: 1 }).lean();
    assert.deepEqual(persisted.map((ball) => ball.seq), [1, 2, 3, 4, 5]);
    assert.equal(await Match.countDocuments({ matchId: 'demo' }), 1);
  });

  it('moves through both T20 innings and starts the next cycle without resetting seq', async () => {
    await Ball.insertMany(wicketDeliveries(6, 1, 1, TEAMS[0].players));
    const secondInningsSimulator = createSimulator({ tickMs: 60_000, random: () => 0.5 });
    const secondInningsState = await secondInningsSimulator.initialize();
    assert.equal(secondInningsState.innings, 2);
    assert.equal(secondInningsState.cycle, 1);
    assert.equal(secondInningsState.lastSeq, 15);
    assert.equal(await secondInningsSimulator.start(), true);
    const secondInningsBall = await secondInningsSimulator.advanceBall();
    assert.equal(secondInningsBall.seq, 16);
    assert.equal(secondInningsBall.innings, 2);
    await secondInningsSimulator.stop();

    await Ball.insertMany(wicketDeliveries(17, 1, 2, TEAMS[1].players));
    const nextCycleSimulator = createSimulator({ tickMs: 60_000, random: () => 0.5 });
    const nextCycleState = await nextCycleSimulator.initialize();
    assert.equal(nextCycleState.innings, 1);
    assert.equal(nextCycleState.cycle, 2);
    assert.equal(nextCycleState.lastSeq, 26);
    assert.equal(await nextCycleSimulator.start(), true);
    const nextCycleBall = await nextCycleSimulator.advanceBall();
    assert.equal(nextCycleBall.seq, 27);
    assert.equal(nextCycleBall.innings, 1);
    assert.equal(nextCycleBall.cycle, 2);
    await nextCycleSimulator.stop();
  });

  it('runs its automatic tick and prevents a second simulator from claiming the match', async () => {
    const automatic = createSimulator({ tickMs: 25, random: () => 0.5 });
    await automatic.initialize();
    assert.equal(await automatic.start(), true);

    const contender = createSimulator({ tickMs: 25, random: () => 0.5 });
    await contender.initialize();
    assert.equal(await contender.start(), false);
    await contender.stop();

    const beforeCount = await Ball.countDocuments({ matchId: 'demo' });
    await new Promise((resolve) => setTimeout(resolve, 90));
    await automatic.stop();
    const afterCount = await Ball.countDocuments({ matchId: 'demo' });
    assert.ok(afterCount > beforeCount);
  });

  it('retries a held simulator lease after the previous owner releases it', async () => {
    const owner = createSimulator({ tickMs: 60_000, random: () => 0.5 });
    await owner.initialize();
    assert.equal(await owner.start(), true);

    const waiting = createSimulator({ tickMs: 60_000, leaseRetryMs: 20, random: () => 0.5 });
    await waiting.initialize();
    assert.equal(await waiting.start(), false);
    const ownerFirst = await owner.advanceBall();
    const ownerSecond = await owner.advanceBall();
    assert.equal(ownerSecond.seq, ownerFirst.seq + 1);
    const beforeCount = await Ball.countDocuments({ matchId: 'demo' });
    await owner.stop();
    await new Promise((resolve) => setTimeout(resolve, 90));
    const resumed = await waiting.advanceBall();
    assert.equal(resumed.seq, ownerSecond.seq + 1);
    await waiting.stop();
    const afterCount = await Ball.countDocuments({ matchId: 'demo' });
    assert.ok(afterCount > beforeCount);
  });
});

function wicketDeliveries(firstSeq, cycle, innings, players) {
  return Array.from({ length: 10 }, (_unused, index) => {
    const playerOut = players[index];
    return {
      matchId: 'demo',
      seq: firstSeq + index,
      cycle,
      innings,
      over: Math.floor(index / 6) + 1,
      ball: (index % 6) + 1,
      striker: playerOut,
      nonStriker: players[(index + 1) % players.length],
      bowler: innings === 1 ? TEAMS[1].bowlers[0] : TEAMS[0].bowlers[0],
      runsOffBat: 0,
      extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0 },
      wicket: { kind: 'run out', playerOut },
      legal: true,
    };
  });
}
