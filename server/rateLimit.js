export function createSlidingWindowLimiter({ limit = 5, windowMs = 10_000, now = Date.now } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError('Rate limit and window must be positive integers');
  }
  const requestsByKey = new Map();
  let operations = 0;
  let sweepCursor;

  function consume(key) {
    const currentTime = now();
    operations += 1;
    if (operations % 256 === 0) sweepExpiredKeys(currentTime);
    const recent = (requestsByKey.get(key) ?? []).filter((timestamp) => timestamp > currentTime - windowMs);
    if (recent.length >= limit) {
      requestsByKey.set(key, recent);
      return { allowed: false, retryAfterMs: Math.max(1, recent[0] + windowMs - currentTime) };
    }
    recent.push(currentTime);
    requestsByKey.set(key, recent);
    return { allowed: true, remaining: limit - recent.length };
  }

  function sweepExpiredKeys(currentTime) {
    // Bound synchronous cleanup so a large, mostly idle user map cannot pause
    // chat requests for a full-map scan. Continue the sweep across requests.
    sweepCursor ??= requestsByKey.keys();
    for (let visited = 0; visited < 32; visited += 1) {
      const next = sweepCursor.next();
      if (next.done) {
        sweepCursor = undefined;
        return;
      }
      const timestamps = requestsByKey.get(next.value);
      if (!timestamps) continue;
      const fresh = timestamps.filter((timestamp) => timestamp > currentTime - windowMs);
      if (fresh.length) requestsByKey.set(next.value, fresh);
      else requestsByKey.delete(next.value);
    }
  }

  return { consume };
}
