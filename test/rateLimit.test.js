import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSlidingWindowLimiter } from '../server/rateLimit.js';

describe('sliding-window chat limiter', () => {
  it('rejects zero and non-integer limits', () => {
    assert.throws(() => createSlidingWindowLimiter({ limit: 0 }), RangeError);
    assert.throws(() => createSlidingWindowLimiter({ windowMs: 1.5 }), RangeError);
  });

  it('allows five messages per user and resets as individual timestamps expire', () => {
    let time = 1000;
    const limiter = createSlidingWindowLimiter({ limit: 5, windowMs: 10_000, now: () => time });
    for (let count = 0; count < 5; count += 1) assert.equal(limiter.consume('fan-a').allowed, true);
    const blocked = limiter.consume('fan-a');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterMs, 10_000);
    assert.equal(limiter.consume('fan-b').allowed, true);
    time += 10_001;
    assert.equal(limiter.consume('fan-a').allowed, true);
  });

  it('expires a timestamp at the exact sliding-window boundary', () => {
    let time = 500;
    const limiter = createSlidingWindowLimiter({ limit: 1, windowMs: 1000, now: () => time });
    assert.equal(limiter.consume('fan-a').allowed, true);
    time += 1000;
    assert.equal(limiter.consume('fan-a').allowed, true);
  });

  it('sweeps expired idle keys in bounded batches while preserving active limits', () => {
    let time = 1000;
    const limiter = createSlidingWindowLimiter({ limit: 2, windowMs: 10_000, now: () => time });
    for (let index = 0; index < 80; index += 1) limiter.consume(`idle-${index}`);
    assert.equal(limiter.consume('active').allowed, true);
    time += 10_001;
    for (let index = 0; index < 512; index += 1) limiter.consume(`active-${index % 4}`);
    assert.equal(limiter.consume('active').allowed, true);
    assert.equal(limiter.consume('active').allowed, true);
    assert.equal(limiter.consume('active').allowed, false);
    for (let index = 0; index < 256; index += 1) limiter.consume('active');
  });
});
