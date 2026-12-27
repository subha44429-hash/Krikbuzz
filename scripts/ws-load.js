import WebSocket from 'ws';

const clientCount = positiveInteger(process.env.WS_LOAD_CLIENTS, 50);
const durationMs = positiveInteger(process.env.WS_LOAD_DURATION_MS, 15_000);
const drainMs = positiveInteger(process.env.WS_LOAD_DRAIN_MS, 2_000);

if (import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const url = process.env.WS_LOAD_URL;
  if (!url) {
    console.error('Set WS_LOAD_URL to the deployed service URL, for example https://your-service.onrender.com');
    process.exitCode = 2;
  } else {
    runLoad(url, { clientCount, durationMs, drainMs })
      .then((report) => {
        console.log(JSON.stringify(report, null, 2));
        if (report.openedClients !== clientCount || report.totalMissingSeqs || report.totalDuplicateSeqs
          || (report.maxLiveLatencyMs !== null && report.maxLiveLatencyMs > 1000)) process.exitCode = 1;
      })
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  }
}

export async function runLoad(targetUrl, { clientCount: count = 50, durationMs: duration = 15_000, drainMs: drain = 2_000 } = {}) {
  const url = makeWebSocketUrl(targetUrl);
  const clients = Array.from({ length: count }, (_unused, id) => connectClient(url, id + 1));
  await Promise.all(clients.map((client) => client.connected));
  await delay(duration);
  await waitForCatchup(clients, drain);

  const highestSeq = Math.max(0, ...clients.map((client) => client.highestSeq));
  const expectedSeqs = Array.from({ length: highestSeq }, (_unused, index) => index + 1);
  let totalMissingSeqs = 0;
  let totalDuplicateSeqs = 0;
  const perClient = clients.map((client) => {
    const missingSeqs = expectedSeqs.filter((seq) => !client.sequences.has(seq));
    totalMissingSeqs += missingSeqs.length;
    totalDuplicateSeqs += client.duplicates;
    return {
      id: client.id,
      connected: client.isConnected,
      received: client.sequences.size,
      missingSeqs: missingSeqs.length,
      duplicateSeqs: client.duplicates,
      maxLiveLatencyMs: client.maxLatencyMs,
    };
  });
  const latencySamples = clients.filter((client) => client.maxLatencyMs !== null);
  const maxLiveLatencyMs = latencySamples.length
    ? Math.max(...latencySamples.map((client) => client.maxLatencyMs))
    : null;

  await Promise.all(clients.map((client) => closeSocket(client.socket)));
  return {
    clientCount: count,
    openedClients: clients.filter((client) => client.isConnected).length,
    durationMs: duration,
    highestSeq,
    maxLiveLatencyMs,
    latencySamples: latencySamples.length,
    totalMissingSeqs,
    totalDuplicateSeqs,
    perClient,
  };
}

function connectClient(url, id) {
  const socket = new WebSocket(url);
  const client = {
    id,
    socket,
    sequences: new Set(),
    highestSeq: 0,
    duplicates: 0,
    isConnected: false,
    connectedAt: null,
    maxLatencyMs: null,
  };
  client.connected = new Promise((resolve) => {
    const timeout = setTimeout(() => {
      socket.terminate();
      resolve(false);
    }, 10_000);
    socket.on('open', () => {
      clearTimeout(timeout);
      client.isConnected = true;
      client.connectedAt = Date.now();
      resolve(true);
    });
    socket.on('error', () => {
      clearTimeout(timeout);
      resolve(false);
    });
  });
  socket.on('error', () => {});
  socket.on('message', (data) => {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message.type !== 'ball' || !Number.isSafeInteger(message.seq)) return;
    if (client.sequences.has(message.seq)) client.duplicates += 1;
    else {
      client.sequences.add(message.seq);
      client.highestSeq = Math.max(client.highestSeq, message.seq);
    }

    const createdAt = Date.parse(message.createdAt);
    if (client.connectedAt !== null && Number.isFinite(createdAt) && createdAt >= client.connectedAt) {
      const latency = Math.max(0, Date.now() - createdAt);
      client.maxLatencyMs = Math.max(client.maxLatencyMs ?? 0, latency);
    }
  });
  return client;
}

function makeWebSocketUrl(targetUrl) {
  const url = new URL(targetUrl);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('WS_LOAD_URL must use http(s) or ws(s)');
  url.pathname = '/ws';
  url.searchParams.set('matchId', process.env.WS_LOAD_MATCH_ID ?? 'demo');
  url.searchParams.set('since', '0');
  return url;
}

function closeSocket(socket) {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      socket.terminate();
      resolve();
    }, 500);
    socket.once('close', () => {
      clearTimeout(timeout);
      resolve();
    });
    socket.close();
  });
}

function positiveInteger(value, fallback) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error('Load test counts and durations must be positive integers');
  return parsed;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForCatchup(clients, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let previousState = '';
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const highestSeq = Math.max(0, ...clients.map((client) => client.highestSeq));
    const caughtUp = clients.every((client) => !client.isConnected || client.sequences.has(highestSeq));
    const currentState = clients.map((client) => `${client.id}:${client.highestSeq}`).join(',');
    if (currentState !== previousState) {
      previousState = currentState;
      stableSince = Date.now();
    } else if (caughtUp && Date.now() - stableSince >= 100) {
      return;
    }
    await delay(25);
  }
}