import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';
import { createRealtimeHub } from '../server/realtime.js';
import { createSimulator } from '../server/simulator.js';

const database = await MongoMemoryServer.create();
let server;
let hub;
let simulator;

try {
  await mongoose.connect(database.getUri());
  let publishBall;
  simulator = createSimulator({
    tickMs: 60_000,
    random: () => 0.5,
    onBall: (ball) => publishBall?.(ball),
  });
  await simulator.initialize();

  const app = createApp({
    jwtSecret: 'production-smoke-test-secret-long-enough',
    simulator,
    serveClient: true,
  });
  server = createServer(app);
  hub = createRealtimeHub({ server });
  publishBall = hub.broadcastBall;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const httpUrl = `http://127.0.0.1:${server.address().port}`;
  const page = await request(httpUrl).get('/').expect(200);
  assert.match(page.text, /Krikbuzz Live/);
  const scriptAsset = page.text.match(/src="([^"]+\.js)"/u)?.[1];
  assert.ok(scriptAsset, 'built JavaScript asset is referenced by index.html');
  await request(httpUrl).get(scriptAsset).expect(200);
  assert.deepEqual((await request(httpUrl).get('/api/health').expect(200)).body, { status: 'ok' });

  await simulator.start();
  const socket = new WebSocket(`${httpUrl.replace('http:', 'ws:')}/ws?matchId=demo&since=0`);
  const received = new Promise((resolve, reject) => {
    socket.once('message', (data) => resolve(JSON.parse(data.toString())));
    socket.once('error', reject);
  });
  await simulator.advanceBall();
  const message = await received;
  assert.equal(message.type, 'ball');
  assert.equal(message.seq, 1);
  socket.close();

  console.log('Production topology smoke passed: built app, JS asset, exact health, and same-origin WebSocket delivery.');
} finally {
  if (simulator) await simulator.stop();
  if (hub) await hub.close();
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  if (mongoose.connection.readyState) await mongoose.disconnect();
  await database.stop();
}