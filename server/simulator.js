import { randomUUID } from 'node:crypto';
import Ball from './models/Ball.js';
import Match from './models/Match.js';
import { DEMO_MATCH_ID, TEAMS } from './matchData.js';

const leaseDurationMs = 10_000;
const maxLegalBalls = 120;
const bowlerWickets = ['bowled', 'caught', 'lbw', 'stumped', 'hit wicket'];

export function createSimulator({ tickMs = 2500, leaseRetryMs = 2500, random = Math.random, onBall = () => {} } = {}) {
  const owner = randomUUID();
  let state;
  let timer;
  let retryTimer;
  let started = false;
  let starting = false;
  let queued = Promise.resolve();

  async function initialize() {
    await Promise.all([Match.init(), Ball.init()]);
    const match = await Match.findOneAndUpdate(
      { matchId: DEMO_MATCH_ID },
      { $setOnInsert: { matchId: DEMO_MATCH_ID, teams: TEAMS, status: 'live', format: 'T20' } },
      { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
    );
    const latest = await Ball.findOne({ matchId: DEMO_MATCH_ID }).sort({ seq: -1 }).lean();
    const currentCycleBalls = latest
      ? await Ball.find({ matchId: DEMO_MATCH_ID, cycle: latest.cycle }).sort({ seq: 1 }).lean()
      : [];
    state = restoreState(match, currentCycleBalls, latest?.seq ?? 0);
    await Match.updateOne({ matchId: DEMO_MATCH_ID }, {
      $set: { cycle: state.cycle, innings: state.innings, lastSeq: state.lastSeq },
    });
    return { cycle: state.cycle, innings: state.innings, lastSeq: state.lastSeq };
  }

  async function start() {
    if (started || starting) return false;
    starting = true;
    try {
      if (!state) await initialize();
      const now = new Date();
      const lock = await Match.findOneAndUpdate({
        matchId: DEMO_MATCH_ID,
        $or: [{ leaseUntil: { $lte: now } }, { simulatorOwner: owner }],
      }, {
        $set: { simulatorOwner: owner, leaseUntil: new Date(now.getTime() + leaseDurationMs) },
      }, { returnDocument: 'after' });
      if (!lock) {
        scheduleLeaseRetry();
        return false;
      }
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      started = true;
      timer = setInterval(() => {
        advanceBall().catch((error) => console.error('Simulator delivery failed', error));
      }, tickMs);
      timer.unref?.();
      return true;
    } finally {
      starting = false;
    }
  }

  async function stop() {
    if (timer) clearInterval(timer);
    if (retryTimer) clearTimeout(retryTimer);
    timer = undefined;
    retryTimer = undefined;
    started = false;
    await queued;
    await Match.updateOne({ matchId: DEMO_MATCH_ID, simulatorOwner: owner }, {
      $set: { simulatorOwner: null, leaseUntil: new Date(0) },
    });
  }

  function scheduleLeaseRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      start().catch((error) => console.error('Simulator lease retry failed', error));
    }, leaseRetryMs);
    retryTimer.unref?.();
  }

  function advanceBall() {
    const result = queued.then(() => advanceOnce());
    queued = result.then(() => undefined, () => undefined);
    return result;
  }

  async function advanceOnce() {
    if (!state) await initialize();
    const lease = await renewOrAcquireLease();
    if (!lease) throw new Error('Another simulator owns the live match');
    if (state.lastSeq !== lease.lastSeq) await initialize();
    transitionIfComplete();

    const battingTeam = TEAMS[state.innings === 1 ? 0 : 1];
    const bowlingTeam = TEAMS[state.innings === 1 ? 1 : 0];
    const legalBallNumber = state.legalBalls % 6;
    const overNumber = Math.floor(state.legalBalls / 6) + 1;
    const bowler = bowlingTeam.bowlers[(overNumber - 1) % bowlingTeam.bowlers.length];
    const delivery = generateDelivery(state, bowler, random);
    const saved = await Ball.create({
      matchId: DEMO_MATCH_ID,
      seq: state.lastSeq + 1,
      cycle: state.cycle,
      innings: state.innings,
      over: overNumber,
      ball: legalBallNumber + 1,
      ...delivery,
    });

    const publicBall = saved.toObject();
    try {
      onBall(publicBall);
    } catch (error) {
      console.error('Ball broadcast failed', error);
    }
    applyDelivery(state, delivery, battingTeam.players);
    state.lastSeq = saved.seq;
    await Match.updateOne({ matchId: DEMO_MATCH_ID, simulatorOwner: owner }, {
      $set: {
        cycle: state.cycle,
        innings: state.innings,
        lastSeq: state.lastSeq,
        leaseUntil: new Date(Date.now() + leaseDurationMs),
      },
    });
    return publicBall;
  }

  async function renewOrAcquireLease() {
    const now = new Date();
    const lease = await Match.findOneAndUpdate({
      matchId: DEMO_MATCH_ID,
      $or: [
        { simulatorOwner: owner },
        { leaseUntil: { $lte: now } },
      ],
    }, {
      $set: { simulatorOwner: owner, leaseUntil: new Date(now.getTime() + leaseDurationMs) },
    }, { returnDocument: 'after' });
    return lease;
  }

  function transitionIfComplete() {
    if (!isInningsComplete(state)) return;
    if (state.innings === 1) {
      state = createInningsState(state.cycle, 2, state.lastSeq, state.runs);
      return;
    }
    state = createInningsState(state.cycle + 1, 1, state.lastSeq, 0);
  }

  return { initialize, start, stop, advanceBall };
}

function restoreState(match, cycleBalls, lastSeq) {
  if (!cycleBalls.length) return createInningsState(match.cycle ?? 1, 1, lastSeq, 0);
  const cycle = cycleBalls[0].cycle;
  const firstInningsBalls = cycleBalls.filter((delivery) => delivery.innings === 1);
  const firstInningsRuns = inningsRuns(firstInningsBalls);
  const latestInnings = Math.max(...cycleBalls.map((delivery) => delivery.innings));
  const inningsBalls = cycleBalls.filter((delivery) => delivery.innings === latestInnings);
  const restored = restoreInningsState(cycle, latestInnings, lastSeq, firstInningsRuns, inningsBalls);
  if (isInningsComplete(restored)) {
    return latestInnings === 1
      ? createInningsState(cycle, 2, lastSeq, firstInningsRuns)
      : createInningsState(cycle + 1, 1, lastSeq, 0);
  }
  return restored;
}

function restoreInningsState(cycle, innings, lastSeq, firstInningsRuns, deliveries) {
  const team = TEAMS[innings === 1 ? 0 : 1];
  const state = createInningsState(cycle, innings, lastSeq, firstInningsRuns);
  for (const delivery of deliveries) applyDelivery(state, delivery, team.players);
  state.lastSeq = lastSeq;
  return state;
}

function createInningsState(cycle, innings, lastSeq, firstInningsRuns) {
  return {
    cycle,
    innings,
    lastSeq,
    firstInningsRuns,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    striker: TEAMS[innings === 1 ? 0 : 1].players[0],
    nonStriker: TEAMS[innings === 1 ? 0 : 1].players[1],
    nextBatter: 2,
  };
}

function generateDelivery(state, bowler, random) {
  const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  let runsOffBat = 0;
  let legal = true;

  const deliveryType = random();
  if (deliveryType < 0.025) {
    extras.wides = 1;
    legal = false;
  } else if (deliveryType < 0.045) {
    extras.noBalls = 1;
    legal = false;
    runsOffBat = batRuns(random());
  } else if (deliveryType < 0.06) {
    extras.byes = random() < 0.8 ? 1 : 2;
  } else if (deliveryType < 0.075) {
    extras.legByes = random() < 0.8 ? 1 : 2;
  } else {
    runsOffBat = batRuns(random());
  }

  let wicket = null;
  if (random() < 0.035 && (!extras.wides || random() < 0.15)) {
    const runOut = extras.noBalls || extras.wides || extras.byes || extras.legByes || random() < 0.22;
    const playerOut = random() < 0.5 ? state.striker : state.nonStriker;
    const kind = runOut
      ? 'run out'
      : bowlerWickets[Math.floor(random() * bowlerWickets.length)];
    wicket = { kind, playerOut };
  }

  return {
    striker: state.striker,
    nonStriker: state.nonStriker,
    bowler,
    runsOffBat,
    extras,
    wicket,
    legal,
  };
}

function batRuns(value) {
  if (value < 0.33) return 0;
  if (value < 0.7) return 1;
  if (value < 0.84) return 2;
  if (value < 0.87) return 3;
  if (value < 0.96) return 4;
  return 6;
}

function applyDelivery(state, delivery, battingPlayers) {
  const extras = delivery.extras ?? {};
  const extraRuns = (extras.wides ?? 0) + (extras.noBalls ?? 0) + (extras.byes ?? 0) + (extras.legByes ?? 0);
  const totalRuns = delivery.runsOffBat + extraRuns;
  const rotationRuns = delivery.runsOffBat + (extras.byes ?? 0) + (extras.legByes ?? 0) + Math.max(0, (extras.wides ?? 0) - 1);
  state.runs += totalRuns;
  if (delivery.legal) state.legalBalls += 1;

  if (rotationRuns % 2 === 1) swapStrike(state);
  if (delivery.wicket) {
    state.wickets += 1;
    if (state.striker === delivery.wicket.playerOut) state.striker = nextBatter(state, battingPlayers);
    else if (state.nonStriker === delivery.wicket.playerOut) state.nonStriker = nextBatter(state, battingPlayers);
  }
  if (delivery.legal && state.legalBalls % 6 === 0) swapStrike(state);
}

function nextBatter(state, players) {
  const incoming = players[state.nextBatter] ?? '';
  state.nextBatter += 1;
  return incoming;
}

function swapStrike(state) {
  [state.striker, state.nonStriker] = [state.nonStriker, state.striker];
}

function isInningsComplete(state) {
  return state.wickets >= 10
    || state.legalBalls >= maxLegalBalls
    || (state.innings === 2 && state.runs > state.firstInningsRuns);
}

function inningsRuns(deliveries) {
  return deliveries.reduce((total, delivery) => total + delivery.runsOffBat
    + (delivery.extras?.wides ?? 0)
    + (delivery.extras?.noBalls ?? 0)
    + (delivery.extras?.byes ?? 0)
    + (delivery.extras?.legByes ?? 0), 0);
}
