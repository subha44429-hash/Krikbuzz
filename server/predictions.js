import Ball from './models/Ball.js';
import Match from './models/Match.js';
import Prediction from './models/Prediction.js';
import User from './models/User.js';
import { calculateScoreboard, createScoreboardAccumulator } from './scoreboard.js';
import { scorePrediction } from './predictionScoring.js';

export function createPredictionService({ publishLeaderboard = () => {} } = {}) {
  const scoreboards = new Map();
  let ballQueue = Promise.resolve();

  async function create(matchId, userId, input) {
    const match = await Match.findOne({ matchId }).lean();
    if (!match) return { status: 404, body: { error: 'Match not found' } };

    const target = await nextTarget(match);
    const cycle = target?.cycle ?? match.cycle;
    const duplicate = await Prediction.exists({
      matchId,
      userId,
      cycle,
      innings: input.innings,
      over: input.over,
    });
    if (duplicate) return { status: 409, body: { error: 'A prediction already exists for this over' } };
    const lockedDelivery = await Ball.exists({
      matchId,
      cycle,
      innings: input.innings,
      over: input.over,
    });
    if (lockedDelivery) return { status: 409, body: { error: 'Predictions for this over are locked' } };
    if (!target || input.innings !== target.innings || input.over !== target.over) {
      return { status: 400, body: { error: 'Predictions are accepted for the next over only' } };
    }

    try {
      const prediction = await Prediction.create({
        matchId,
        userId,
        cycle: target.cycle,
        innings: target.innings,
        over: target.over,
        bucket: input.bucket,
      });
      // A delivery may be persisted after the first lock check and before the
      // insert. Recheck after creating the row so that this race cannot accept
      // a prediction for an over that has already started.
      const deliveryStarted = await Ball.exists({
        matchId,
        cycle: target.cycle,
        innings: target.innings,
        over: target.over,
      });
      if (deliveryStarted) {
        await Prediction.deleteOne({ _id: prediction._id });
        return { status: 409, body: { error: 'Predictions for this over are locked' } };
      }
      return {
        status: 201,
        body: { prediction: publicPrediction(prediction.toObject()) },
      };
    } catch (error) {
      if (error?.code === 11000) return { status: 409, body: { error: 'A prediction already exists for this over' } };
      if (error?.name === 'ValidationError') return { status: 400, body: { error: 'Invalid prediction' } };
      throw error;
    }
  }

  async function leaderboard(matchId) {
    const match = await Match.findOne({ matchId }).select({ matchId: 1, cycle: 1 }).lean();
    if (!match) return null;
    // The final ranking is sorted after totals are aggregated, so loading in
    // timestamp order only adds an unnecessary database sort here.
    const predictions = await Prediction.find({ matchId, cycle: match.cycle }).lean();
    const names = await User.find({ _id: { $in: predictions.map((item) => item.userId) } })
      .select({ name: 1 })
      .lean();
    const nameById = new Map(names.map((user) => [String(user._id), user.name]));
    const totals = new Map();
    for (const prediction of predictions) {
      const id = String(prediction.userId);
      const entry = totals.get(id) ?? { userId: id, name: nameById.get(id) ?? 'Fan', points: 0, predictions: 0 };
      entry.points += prediction.points ?? 0;
      entry.predictions += prediction.scoredAt ? 1 : 0;
      totals.set(id, entry);
    }
    return [...totals.values()]
      .sort((left, right) => right.points - left.points || left.name.localeCompare(right.name))
      .map((entry, index) => ({ rank: index + 1, ...entry }));
  }

  function onBall(ball) {
    const result = ballQueue.then(() => processBall(ball));
    ballQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function processBall(ball) {
    const currentPredictionCount = await Prediction.countDocuments({
      matchId: ball.matchId,
      cycle: ball.cycle,
      innings: ball.innings,
      over: ball.over,
    });
    await Prediction.updateMany(
      { matchId: ball.matchId, cycle: ball.cycle, innings: ball.innings, over: ball.over, lockedAt: null },
      { $set: { lockedAt: ball.createdAt ?? new Date() } },
    );

    const previousOver = ball.over - 1;
    if (previousOver >= 1) {
      await settle(ball.matchId, ball.cycle, ball.innings, previousOver);
    }
    const previousInningsPredictions = await Prediction.find({
      matchId: ball.matchId,
      scoredAt: null,
      $or: [
        { cycle: { $lt: ball.cycle } },
        { cycle: ball.cycle, innings: { $lt: ball.innings } },
      ],
    }).select({ cycle: 1, innings: 1, over: 1 }).lean();
    for (const over of groupOvers(previousInningsPredictions).values()) {
      await settle(ball.matchId, over.cycle, over.innings, over.over);
    }

    const scoreboard = await updateScoreboard(ball);
    const currentInnings = scoreboard.innings.find((item) => item.innings === ball.innings);
    const match = await Match.findOne({ matchId: ball.matchId }).lean();
    const firstInnings = scoreboard.innings.find((item) => item.innings === 1);
    const completed = Boolean(currentInnings && (
      currentInnings.legalBalls >= 120
      || currentInnings.wickets >= 10
      || (ball.innings === 2 && firstInnings && currentInnings.runs > firstInnings.runs)
    ));
    if (completed) await settle(ball.matchId, ball.cycle, ball.innings, ball.over);
    if (currentPredictionCount || completed) await emitLeaderboard(ball.matchId, ball.cycle);
  }

  async function updateScoreboard(ball) {
    const key = `${ball.matchId}:${ball.cycle}`;
    let entry = scoreboards.get(key);
    if (!entry) {
      const matchPrefix = `${ball.matchId}:`;
      for (const existingKey of scoreboards.keys()) {
        if (existingKey.startsWith(matchPrefix) && existingKey !== key) scoreboards.delete(existingKey);
      }
      const previousBalls = await Ball.find({
        matchId: ball.matchId,
        cycle: ball.cycle,
        seq: { $lt: ball.seq },
      }).sort({ seq: 1 }).lean();
      const accumulator = createScoreboardAccumulator(ball.cycle);
      for (const previousBall of previousBalls) accumulator.add(previousBall);
      entry = { accumulator, lastSeq: previousBalls.at(-1)?.seq ?? 0 };
      scoreboards.set(key, entry);
    }

    if (ball.seq > entry.lastSeq) {
      const missedBalls = await Ball.find({
        matchId: ball.matchId,
        cycle: ball.cycle,
        seq: { $gt: entry.lastSeq, $lt: ball.seq },
      }).sort({ seq: 1 }).lean();
      for (const missedBall of missedBalls) {
        entry.accumulator.add(missedBall);
        entry.lastSeq = missedBall.seq;
      }
      entry.accumulator.add(ball);
      entry.lastSeq = ball.seq;
    }

    return entry.accumulator.snapshot();
  }

  async function reconcile(matchId = 'demo') {
    const pendingLocks = await Prediction.find({ matchId, lockedAt: null }).lean();
    for (const over of groupOvers(pendingLocks).values()) {
      const firstDelivery = await Ball.findOne({
        matchId,
        cycle: over.cycle,
        innings: over.innings,
        over: over.over,
      }).sort({ seq: 1 }).lean();
      if (firstDelivery) {
        await Prediction.updateMany({
          matchId, cycle: over.cycle, innings: over.innings, over: over.over, lockedAt: null,
        }, {
          $set: { lockedAt: firstDelivery.createdAt ?? new Date() },
        });
      }
    }

    const pendingScores = await Prediction.find({ matchId, scoredAt: null }).lean();
    let settled = 0;
    for (const over of groupOvers(pendingScores).values()) {
      const hasLaterDelivery = await Ball.exists({
        matchId,
        $or: [
          { cycle: { $gt: over.cycle } },
          { cycle: over.cycle, innings: { $gt: over.innings } },
          { cycle: over.cycle, innings: over.innings, over: { $gt: over.over } },
        ],
      });
      if (hasLaterDelivery || await terminalOverIsComplete(matchId, over)) {
        if (await settle(matchId, over.cycle, over.innings, over.over)) settled += 1;
      }
    }
    return { locked: pendingLocks.length, settled };
  }

  async function settle(matchId, cycle, innings, over) {
    const balls = await Ball.find({ matchId, cycle, innings, over }).sort({ seq: 1 }).lean();
    if (!balls.length) return false;
    const runs = balls.reduce((total, ball) => total + ball.runsOffBat
      + (ball.extras?.wides ?? 0)
      + (ball.extras?.noBalls ?? 0)
      + (ball.extras?.byes ?? 0)
      + (ball.extras?.legByes ?? 0), 0);
    const candidates = await Prediction.find({ matchId, cycle, innings, over, scoredAt: null }).select({ _id: 1, bucket: 1 }).lean();
    if (!candidates.length) return false;
    const scoredAt = new Date();
    await Prediction.bulkWrite(candidates.map((prediction) => ({
      updateOne: {
        filter: { _id: prediction._id, scoredAt: null },
        update: { $set: { points: scorePrediction(prediction.bucket, runs), scoredRuns: runs, scoredAt } },
      },
    })), { ordered: false });
    await emitLeaderboard(matchId, cycle);
    return true;
  }

  async function emitLeaderboard(matchId, cycle) {
    const entries = await leaderboard(matchId);
    if (entries) publishLeaderboard({ type: 'leaderboard', matchId, cycle, entries });
  }

  async function terminalOverIsComplete(matchId, prediction) {
    const cycleBalls = await Ball.find({ matchId, cycle: prediction.cycle }).sort({ seq: 1 }).lean();
    const scoreboard = calculateScoreboard(cycleBalls, prediction.cycle);
    const innings = scoreboard.innings.find((item) => item.innings === prediction.innings);
    if (!innings) return false;
    const firstInnings = scoreboard.innings.find((item) => item.innings === 1);
    const complete = innings.legalBalls >= 120
      || innings.wickets >= 10
      || (prediction.innings === 2 && firstInnings && innings.runs > firstInnings.runs);
    if (!complete) return false;
    const lastDelivery = await Ball.findOne({ matchId, cycle: prediction.cycle, innings: prediction.innings })
      .sort({ seq: -1 }).select({ over: 1 }).lean();
    return lastDelivery?.over === prediction.over;
  }

  return { create, leaderboard, onBall, reconcile, settle };
}

async function nextTarget(match) {
  const latest = await Ball.findOne({ matchId: match.matchId }).sort({ seq: -1 }).lean();
  if (!latest) return { cycle: match.cycle, innings: 1, over: 1 };
  const currentCycleBalls = await Ball.find({ matchId: match.matchId, cycle: latest.cycle }).sort({ seq: 1 }).lean();
  const scoreboard = calculateScoreboard(currentCycleBalls, latest.cycle);
  const innings = scoreboard.innings.find((item) => item.innings === latest.innings);
  const firstInnings = scoreboard.innings.find((item) => item.innings === 1);
  const complete = Boolean(innings && (
    innings.legalBalls >= 120
    || innings.wickets >= 10
    || (latest.innings === 2 && firstInnings && innings.runs > firstInnings.runs)
  ));
  if (complete) {
    return latest.innings === 1
      ? { cycle: latest.cycle, innings: 2, over: 1 }
      : { cycle: latest.cycle + 1, innings: 1, over: 1 };
  }
  return { cycle: latest.cycle, innings: latest.innings, over: Math.min(20, latest.over + 1) };
}

function groupOvers(predictions) {
  const groups = new Map();
  for (const prediction of predictions) {
    const key = `${prediction.cycle}:${prediction.innings}:${prediction.over}`;
    if (!groups.has(key)) {
      groups.set(key, {
        cycle: prediction.cycle,
        innings: prediction.innings,
        over: prediction.over,
      });
    }
  }
  return groups;
}

function publicPrediction(prediction) {
  return {
    id: String(prediction._id),
    matchId: prediction.matchId,
    cycle: prediction.cycle,
    innings: prediction.innings,
    over: prediction.over,
    bucket: prediction.bucket,
    lockedAt: prediction.lockedAt,
  };
}
