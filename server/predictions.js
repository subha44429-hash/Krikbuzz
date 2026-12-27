import Ball from './models/Ball.js';
import Match from './models/Match.js';
import Prediction from './models/Prediction.js';
import User from './models/User.js';
import { calculateScoreboard } from './scoreboard.js';
import { scorePrediction } from './predictionScoring.js';

export function createPredictionService({ publishLeaderboard = () => {} } = {}) {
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
    const predictions = await Prediction.find({ matchId, cycle: match.cycle })
      .sort({ createdAt: 1 })
      .lean();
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

  async function onBall(ball) {
    const currentPredictions = await Prediction.find({
      matchId: ball.matchId,
      cycle: ball.cycle,
      innings: ball.innings,
      over: ball.over,
    }).select({ _id: 1, lockedAt: 1 }).lean();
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
    for (const prediction of previousInningsPredictions) {
      await settle(ball.matchId, prediction.cycle, prediction.innings, prediction.over);
    }

    const allCycleBalls = await Ball.find({ matchId: ball.matchId, cycle: ball.cycle }).sort({ seq: 1 }).lean();
    const scoreboard = calculateScoreboard(allCycleBalls, ball.cycle);
    const currentInnings = scoreboard.innings.find((item) => item.innings === ball.innings);
    const match = await Match.findOne({ matchId: ball.matchId }).lean();
    const firstInnings = scoreboard.innings.find((item) => item.innings === 1);
    const completed = Boolean(currentInnings && (
      currentInnings.legalBalls >= 120
      || currentInnings.wickets >= 10
      || (ball.innings === 2 && firstInnings && currentInnings.runs > firstInnings.runs)
    ));
    if (completed) await settle(ball.matchId, ball.cycle, ball.innings, ball.over);
    if (currentPredictions.length || completed) await emitLeaderboard(ball.matchId, ball.cycle);
  }

  async function reconcile(matchId = 'demo') {
    const pendingLocks = await Prediction.find({ matchId, lockedAt: null }).lean();
    for (const prediction of pendingLocks) {
      const firstDelivery = await Ball.findOne({
        matchId,
        cycle: prediction.cycle,
        innings: prediction.innings,
        over: prediction.over,
      }).sort({ seq: 1 }).lean();
      if (firstDelivery) {
        await Prediction.updateOne({ _id: prediction._id, lockedAt: null }, {
          $set: { lockedAt: firstDelivery.createdAt ?? new Date() },
        });
      }
    }

    const pendingScores = await Prediction.find({ matchId, scoredAt: null }).lean();
    let settled = 0;
    for (const prediction of pendingScores) {
      const hasLaterDelivery = await Ball.exists({
        matchId,
        $or: [
          { cycle: { $gt: prediction.cycle } },
          { cycle: prediction.cycle, innings: { $gt: prediction.innings } },
          { cycle: prediction.cycle, innings: prediction.innings, over: { $gt: prediction.over } },
        ],
      });
      if (hasLaterDelivery || await terminalOverIsComplete(matchId, prediction)) {
        if (await settle(matchId, prediction.cycle, prediction.innings, prediction.over)) settled += 1;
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
    for (const prediction of candidates) {
      await Prediction.updateOne({ _id: prediction._id, scoredAt: null }, {
        $set: { points: scorePrediction(prediction.bucket, runs), scoredRuns: runs, scoredAt },
      });
    }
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
  if (latest.over === 20) {
    return latest.innings === 1
      ? { cycle: latest.cycle, innings: 2, over: 1 }
      : { cycle: latest.cycle + 1, innings: 1, over: 1 };
  }
  return { cycle: latest.cycle, innings: latest.innings, over: Math.min(20, latest.over + 1) };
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