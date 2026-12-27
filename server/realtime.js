import { WebSocket, WebSocketServer } from 'ws';
import Ball from './models/Ball.js';
import Match from './models/Match.js';
import { DEMO_MATCH_ID } from './matchData.js';

export function createRealtimeHub({
  server,
  ballModel = Ball,
  matchModel = Match,
  heartbeatIntervalMs = 30_000,
  replayBatchSize = 100,
} = {}) {
  const webSocketServer = new WebSocketServer({ noServer: true });
  const connections = new Set();
  const heartbeat = setInterval(pingConnections, heartbeatIntervalMs);
  heartbeat.unref?.();

  server.on('upgrade', handleUpgrade);
  webSocketServer.on('connection', (socket, _request, options) => {
    const connection = {
      socket,
      matchId: options.matchId,
      replaying: options.since !== null,
      lastSent: options.since ?? 0,
      buffer: [],
      alive: true,
    };
    connections.add(connection);
    socket.on('pong', () => { connection.alive = true; });
    socket.on('close', () => connections.delete(connection));
    socket.on('error', () => connections.delete(connection));
    if (connection.replaying) replay(connection, options.since).catch(() => socket.terminate());
  });

  function broadcastBall(ball) {
    const ballData = typeof ball.toObject === 'function' ? ball.toObject() : ball;
    const { _id, __v, ...publicBall } = ballData;
    const seq = publicBall.seq;
    const serialized = JSON.stringify({ type: 'ball', ...publicBall });
    const message = { seq, serialized };
    for (const connection of connections) {
      if (connection.matchId !== publicBall.matchId) continue;
      if (connection.replaying) connection.buffer.push(message);
      else sendMessage(connection, message);
    }
  }

  function broadcastEvent(event) {
    const serialized = JSON.stringify(event);
    for (const connection of connections) {
      if (connection.matchId !== event.matchId || connection.socket.readyState !== WebSocket.OPEN) continue;
      connection.socket.send(serialized);
    }
  }

  async function replay(connection, since) {
    let cursor = since;
    while (connection.socket.readyState === WebSocket.OPEN) {
      const batch = await ballModel.find({ matchId: connection.matchId, seq: { $gt: cursor } })
        .sort({ seq: 1 })
        .limit(replayBatchSize)
        .lean();
      if (!batch.length) break;
      for (const ball of batch) {
        const { _id, __v, ...publicBall } = ball;
        sendMessage(connection, {
          seq: publicBall.seq,
          serialized: JSON.stringify({ type: 'ball', ...publicBall }),
        });
        cursor = publicBall.seq;
      }
      if (batch.length < replayBatchSize) break;
    }

    while (connection.buffer.length && connection.socket.readyState === WebSocket.OPEN) {
      const pending = connection.buffer.sort((left, right) => left.seq - right.seq);
      connection.buffer = [];
      for (const message of pending) sendMessage(connection, message);
    }
    connection.replaying = false;
    connection.buffer = [];
  }

  function sendMessage(connection, message) {
    if (message.seq <= connection.lastSent || connection.socket.readyState !== WebSocket.OPEN) return;
    connection.socket.send(message.serialized);
    connection.lastSent = message.seq;
  }

  function pingConnections() {
    for (const connection of connections) {
      if (connection.socket.readyState !== WebSocket.OPEN) {
        connections.delete(connection);
        if (connection.socket.readyState !== WebSocket.CLOSED) connection.socket.terminate();
        continue;
      }
      if (!connection.alive) {
        connections.delete(connection);
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      connection.socket.ping();
    }
  }

  async function handleUpgrade(request, socket, head) {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/ws') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }

    const matchIds = url.searchParams.getAll('matchId');
    const sinceValues = url.searchParams.getAll('since');
    const sinceValue = sinceValues[0];
    if (matchIds.length !== 1 || sinceValues.length > 1 || !matchIds[0]
      || (sinceValue !== undefined && !/^\d+$/.test(sinceValue))) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    const since = sinceValue === undefined ? null : Number(sinceValue);
    if (since !== null && !Number.isSafeInteger(since)) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    try {
      const match = await matchModel.exists({ matchId: matchIds[0] });
      if (!match) {
        rejectUpgrade(socket, 404, 'Not Found');
        return;
      }
      webSocketServer.handleUpgrade(request, socket, head, (client) => {
        webSocketServer.emit('connection', client, request, { matchId: matchIds[0], since });
      });
    } catch {
      rejectUpgrade(socket, 500, 'Internal Server Error');
    }
  }

  async function close() {
    clearInterval(heartbeat);
    server.off('upgrade', handleUpgrade);
    for (const connection of connections) connection.socket.close(1001, 'Server shutting down');
    await new Promise((resolve) => webSocketServer.close(resolve));
  }

  return { broadcastBall, broadcastEvent, close };
}

function rejectUpgrade(socket, status, message) {
  if (socket.destroyed) return;
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}