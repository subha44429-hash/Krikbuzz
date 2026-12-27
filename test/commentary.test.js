import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createCommentaryService, fallbackCommentary, isValidCommentary } from '../server/commentary.js';

describe('ball commentary', () => {
  it('creates a delivery-only fallback line for every delivery type', () => {
    assert.match(fallbackCommentary(ball({ runsOffBat: 4 })), /Shubman Gill/);
    assert.match(fallbackCommentary(ball({ runsOffBat: 6 })), /Shubman Gill/);
    assert.match(fallbackCommentary(ball({ extras: { wides: 1 } })), /Jasprit Bumrah/);
    assert.match(fallbackCommentary(ball({ wicket: { kind: 'run out', playerOut: 'Shubman Gill' } })), /Shubman Gill/);
    assert.equal(isValidCommentary(fallbackCommentary(ball({ runsOffBat: 4 })), ball({ runsOffBat: 4 })), true);
  });

  it('rejects digits, line breaks, and player names not present in the delivery', () => {
    const delivery = ball();
    assert.equal(isValidCommentary('A calm over from the bowler.', delivery), true);
    assert.equal(isValidCommentary('Gill finds 4 runs.', delivery), false);
    assert.equal(isValidCommentary('Virat Kohli changes the field.', delivery), false);
    assert.equal(isValidCommentary('A Virat Kohli cameo turns the match.', delivery), false);
    assert.equal(isValidCommentary('A calm line.\nAnother line.', delivery), false);
    assert.equal(isValidCommentary('Suryakumar Yadav drives away.', delivery), false);
  });

  it('queues deliveries in order and falls back on invalid output and model failure', async () => {
    const events = [];
    let active = 0;
    let maxActive = 0;
    const commentary = createCommentaryService({
      minIntervalMs: 0,
      generate: async (delivery) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        if (delivery.seq === 1) return 'A clean stroke from Shubman Gill reaches the rope.';
        if (delivery.seq === 2) return 'Virat Kohli launches a six.';
        throw new Error('provider unavailable');
      },
      publish: (event) => events.push(event),
    });
    const results = await Promise.all([commentary.enqueue(ball({ seq: 1 })), commentary.enqueue(ball({ seq: 2 })), commentary.enqueue(ball({ seq: 3 }))]);

    assert.equal(maxActive, 1);
    assert.deepEqual(results.map((event) => event.seq), [1, 2, 3]);
    assert.equal(results[0].text, 'A clean stroke from Shubman Gill reaches the rope.');
    assert.equal(results[1].text, fallbackCommentary(ball({ seq: 2 })));
    assert.equal(results[2].text, fallbackCommentary(ball({ seq: 3})));
    assert.deepEqual(events.map((event) => event.seq), [1, 2, 3]);
    assert.ok(events.every((event) => !/\d/u.test(event.text)));
  });

  it('uses the template if generation exceeds the timeout', async () => {
    const commentary = createCommentaryService({ minIntervalMs: 0, timeoutMs: 15, generate: () => new Promise(() => {}) });
    const result = await commentary.enqueue(ball({ runsOffBat: 6 }));
    assert.equal(result.text, fallbackCommentary(ball({ runsOffBat: 6 })));
  });
});

function ball(overrides = {}) {
  return {
    matchId: 'demo', seq: 1, innings: 1, over: 1, ball: 1,
    striker: 'Shubman Gill', nonStriker: 'Abhishek Sharma', bowler: 'Jasprit Bumrah',
    runsOffBat: 0, extras: {}, wicket: null, legal: true,
    ...overrides,
  };
}