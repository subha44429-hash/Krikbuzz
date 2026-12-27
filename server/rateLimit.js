export function createSlidingWindowLimiter({ limit = 5, windowMs = 10_000, now = Date.now } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1) {
    throw new RangeError('Rate limit and window must be positive integers');
  }
  const requestsByKey = new Map();
  let operations = 0;

  function consume(key) {
    const currentTime = now();
    operations += 1;
    if (operations % 256 === 0) {
      for (const [storedKey, timestamps] of requestsByKey) {
        const fresh = timestamps.filter((timestamp) => timestamp > currentTime - windowMs);
        if (fresh.length) requestsByKey.set(storedKey, fresh);
        else requestsByKey.delete(storedKey);
      }
    }
    const recent = (requestsByKey.get(key) ?? []).filter((timestamp) => timestamp > currentTime - windowMs);
    if (recent.length >= limit) {
      requestsByKey.set(key, recent);
      return { allowed: false, retryAfterMs: Math.max(1, recent[0] + windowMs - currentTime) };
    }
    recent.push(currentTime);
    requestsByKey.set(key, recent);
    return { allowed: true, remaining: limit - recent.length };
  }

  return { consume };
}