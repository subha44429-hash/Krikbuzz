import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { calculateScoreboard, createScoreboardAccumulator } from '../server/scoreboard.js';

describe('calculateScoreboard', () => {
  it('counts runs and player figures while overs include legal balls only', () => {
    const balls = [
      ball({ seq: 1, runsOffBat: 4 }),
      ball({ seq: 2, runsOffBat: 0, extras: { wides: 1 }, legal: false }),
      ball({ seq: 3, runsOffBat: 2 }),
      ball({ seq: 4, runsOffBat: 0, extras: { byes: 1 } }),
      ball({ seq: 5, runsOffBat: 6 }),
    ];

    const [innings] = calculateScoreboard(balls).innings;
    assert.equal(innings.runs, 14);
    assert.equal(innings.wickets, 0);
    assert.equal(innings.legalBalls, 4);
    assert.equal(innings.overs, '0.4');
    assert.equal(innings.runRate, 21);
    assert.deepEqual(innings.batters[0], {
      name: 'Batter A', runs: 12, balls: 4, fours: 1, sixes: 1, out: false, strikeRate: 300,
    });
    assert.equal(innings.bowlers[0].runs, 13);
    assert.equal(innings.bowlers[0].legalBalls, 4);
    assert.equal(innings.bowlers[0].economy, 19.5);
  });

  it('counts no-balls as batter balls faced, but not as legal balls', () => {
    const innings = calculateScoreboard([
      ball({ seq: 1, runsOffBat: 1, extras: { noBalls: 1 }, legal: false }),
    ]).innings[0];

    assert.equal(innings.runs, 2);
    assert.equal(innings.overs, '0.0');
    assert.equal(innings.batters[0].balls, 1);
    assert.equal(innings.bowlers[0].runs, 2);
    assert.equal(innings.bowlers[0].legalBalls, 0);
  });

  it('credits a run-out to the innings, not the bowler, and limits output to the current cycle', () => {
    const balls = [
      ball({ seq: 1, cycle: 4, runsOffBat: 2, wicket: { kind: 'run out', playerOut: 'Batter A' } }),
      ball({ seq: 2, cycle: 5, runsOffBat: 1 }),
    ];

    const result = calculateScoreboard(balls);
    assert.equal(result.cycle, 5);
    assert.equal(result.innings.length, 1);
    assert.equal(result.innings[0].runs, 1);
    assert.equal(result.innings[0].wickets, 0);
    assert.equal(result.innings[0].bowlers[0].wickets, 0);
  });

  it('matches a full rebuild when deliveries are added incrementally', () => {
    const deliveries = [
      ball({ seq: 1, runsOffBat: 4 }),
      ball({ seq: 2, extras: { wides: 1 }, legal: false }),
      ball({ seq: 3, runsOffBat: 1, wicket: { kind: 'run out', playerOut: 'Batter A' } }),
    ];
    const accumulator = createScoreboardAccumulator(1);
    deliveries.forEach((delivery) => accumulator.add(delivery));
    assert.deepEqual(accumulator.snapshot(), calculateScoreboard(deliveries, 1));
  });
});

function ball(overrides = {}) {
  return {
    matchId: 'demo', seq: 1, cycle: 1, innings: 1, over: 1, ball: 1,
    striker: 'Batter A', nonStriker: 'Batter B', bowler: 'Bowler A',
    runsOffBat: 0, extras: {}, wicket: null, legal: true,
    ...overrides,
  };
}
