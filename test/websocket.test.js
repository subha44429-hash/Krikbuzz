import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import Ball from '../server/models/Ball.js';
import { createRealtimeHub } from '../server/realtime.js';
import { createSimulator } from '../server/simulator.js';
import { runLoad } from '../scripts/ws-load.js';

let database;
let simulator;
let server;
let hub;
let baseUrl;

before(async () => {
  database = await MongoMemoryServer.create();
  await mongoose.connect(database.getUri());
  simulator = createSimulator({ tickMs: 60_000, random: () => 0.5, onBall: (ball) => hub?.broadcastBall(ball) });
  await simulator.initialize();

  const app = createApp({ jwtSecret: 'phase-three-websocket-test-secret-long-enough', simulator });
  server = createServer(app);
  hub = createRealtimeHub({
    server,
    ballModel: createDelayedBallModel(),
    heartbeatIntervalMs: 100,
    replayBatchSize: 1,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `ws://127.0.0.1:${server.address().port}/ws?matchId=demo`;
  assert.equal(await simulator.start(), true);
});

after(async () => {
  await hub.close();
  await simulator.stop();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await database.stop();
});

describe('WebSocket ball feed', () => {
  it('replays from zero and buffers live deliveries without gaps or duplicates', async () => {
    await simulator.advanceBall();
    await simulator.advanceBall();
    await simulator.advanceBall();

    const socket = new WebSocket(`${baseUrl}&since=0`);
    const messages = [];
    let injected = false;
    const allFour = collect(socket, messages, 4, (message) => {
      if (message.seq === 1 && !injected) {
        injected = true;
        simulator.advanceBall();
      }
    });
    await waitForOpen(socket);
    await allFour;
    await new Promise((resolve) => setTimeout(resolve, 80));

    const fifthDelivery = collect(socket, messages, 5);
    await simulator.advanceBall();
    await fifthDelivery;

    assert.deepEqual(messages.map((message) => message.seq), [1, 2, 3, 4, 5]);
    assert.ok(messages.every((message) => message.type === 'ball'));
    assert.ok(messages.every((message) => Number.isInteger(message.seq)));
    socket.close();
  });

  it('treats a missing since parameter as live-only', async () => {
    const socket = new WebSocket(baseUrl);
    const messages = [];
    const oneMessage = collect(socket, messages, 1);
    await waitForOpen(socket);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(messages, []);

    const saved = await simulator.advanceBall();
    await oneMessage;
    assert.deepEqual(messages.map((message) => message.seq), [saved.seq]);
    socket.close();
  });

  it('reconnects from the last sequence and replays only later deliveries', async () => {
    const socket = new WebSocket(`${baseUrl}&since=2`);
    const messages = [];
    const replay = collect(socket, messages, 3);
    await waitForOpen(socket);
    await replay;
    assert.deepEqual(messages.map((message) => message.seq), [3, 4, 5]);
    socket.close();
  });

  it('pushes leaderboard events to live clients for the subscribed match', async () => {
    const socket = new WebSocket(baseUrl);
    const messages = [];
    const received = collect(socket, messages, 1);
    await waitForOpen(socket);
    hub.broadcastEvent({ type: 'leaderboard', matchId: 'demo', cycle: 1, entries: [] });
    await received;
    assert.deepEqual(messages[0], { type: 'leaderboard', matchId: 'demo', cycle: 1, entries: [] });
    socket.close();
  });

  it('rejects invalid cursors and unknown matches during the upgrade', async () => {
    await assert.rejects(openFailure(`${baseUrl}&since=`), /Unexpected server response: 400/);
    await assert.rejects(openFailure(`${baseUrl}&since=1&since=2`), /Unexpected server response: 400/);
    await assert.rejects(openFailure(`${baseUrl.replace('matchId=demo', 'matchId=unknown')}`), /Unexpected server response: 404/);
  });

  it('terminates a slow consumer after its outbound buffer exceeds the configured cap', async () => {
    const slowServer = createServer(createApp({
      jwtSecret: 'slow-consumer-test-secret-long-enough',
      simulator,
    }));
    const slowHub = createRealtimeHub({ server: slowServer, maxBufferedBytes: 1024 });
    await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
    const socket = new WebSocket(`ws://127.0.0.1:${slowServer.address().port}/ws?matchId=demo`);
    try {
      await waitForOpen(socket);
      socket._socket.pause();
      const oversizedBall = {
        matchId: 'demo', seq: 9001, largeTestPayload: 'x'.repeat(2_000_000),
      };
      slowHub.broadcastBall(oversizedBall);
      slowHub.broadcastBall({ ...oversizedBall, seq: 9002, largeTestPayload: undefined });
      const closed = new Promise((resolve) => {
        const timeout = setTimeout(() => resolve(false), 2000);
        socket.once('close', () => {
          clearTimeout(timeout);
          resolve(true);
        });
      });
      socket._socket.resume();
      const didClose = await closed;
      assert.equal(didClose, true);
      assert.equal(socket.readyState, WebSocket.CLOSED);
    } finally {
      socket.terminate();
      await slowHub.close();
      await new Promise((resolve) => slowServer.close(resolve));
    }
  });

  it('handles 50 simultaneous clients without missing or duplicate sequence numbers', async () => {
    const report = await runLoad(baseUrl, { clientCount: 50, durationMs: 40, drainMs: 1500 });
    assert.equal(report.openedClients, 50);
    assert.equal(report.totalMissingSeqs, 0, JSON.stringify(report));
    assert.equal(report.totalDuplicateSeqs, 0);
    assert.ok(report.perClient.every((client) => client.received === report.expectedDeliveries));
  });
});

function collect(socket, messages, expectedCount, onMessage = () => {}) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out after ${messages.length} WebSocket messages`)), 5000);
    const handleMessage = (data) => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      onMessage(message);
      if (messages.length >= expectedCount) {
        clearTimeout(timeout);
        socket.off('message', handleMessage);
        resolve();
      }
    };
    const handleError = (error) => {
      clearTimeout(timeout);
      socket.off('message', handleMessage);
      socket.off('error', handleError);
      reject(error);
    };
    socket.on('message', handleMessage);
    socket.on('error', handleError);
  });
}

function waitForOpen(socket) {
  return new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
}

function openFailure(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    socket.once('open', () => reject(new Error('Expected the WebSocket upgrade to fail')));
    socket.once('error', reject);
  });
}

function createDelayedBallModel() {
  return {
    find(...args) {
      const query = Ball.find(...args);
      const execute = query.lean.bind(query);
      query.lean = async (...leanArgs) => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return execute(...leanArgs);
      };
      return query;
    },
  };
}
