import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSlidingWindowLimiter } from '../server/rateLimit.js';

describe('sliding-window chat limiter', () => {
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
});