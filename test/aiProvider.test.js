import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGroqClient } from '../server/aiProvider.js';

describe('queued Groq client', () => {
  it('serializes requests and parses the moderation response shape', async () => {
    let active = 0;
    let maxActive = 0;
    const client = createGroqClient({
      apiKey: 'test-key',
      minIntervalMs: 0,
      fetchImpl: async (_url, options) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        const requestBody = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: JSON.stringify({ text: requestBody.messages[1].content }) } }] }),
        };
      },
    });
    const [first, second] = await Promise.all([
      client.complete({ system: 'Return JSON', user: 'first' }),
      client.complete({ system: 'Return JSON', user: 'second' }),
    ]);
    assert.equal(maxActive, 1);
    assert.equal(JSON.parse(first).text, 'first');
    assert.equal(JSON.parse(second).text, 'second');
  });

  it('uses JSON-only classification and treats non-OK model responses as errors', async () => {
    const client = createGroqClient({
      apiKey: 'test-key',
      minIntervalMs: 0,
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        assert.deepEqual(body.response_format, { type: 'json_object' });
        return { ok: true, json: async () => ({ choices: [{ message: { content: '{"abusive":true}' } }] }) };
      },
    });
    assert.equal(await client.checkModeration('text'), true);
    const unavailable = createGroqClient({ apiKey: 'test-key', fetchImpl: async () => ({ ok: false, status: 429 }) });
    await assert.rejects(unavailable.complete({ system: 'test', user: 'test' }), /429/);
  });

  it('rejects unconfigured calls, handles empty provider payloads, and recovers its queue after errors', async () => {
    const unconfigured = createGroqClient({ minIntervalMs: 0 });
    await assert.rejects(unconfigured.complete({ system: 'test', user: 'test' }), /not configured/u);

    let attempts = 0;
    const client = createGroqClient({
      apiKey: 'test-key',
      minIntervalMs: 0,
      fetchImpl: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('network down');
        return { ok: true, json: async () => ({ choices: [{ message: {} }] }) };
      },
    });
    await assert.rejects(client.complete({ system: 'test', user: 'test' }), /network down/u);
    assert.equal(await client.complete({ system: 'test', user: 'test' }), '');
  });

  it('aborts a provider request after its configured timeout', async () => {
    let signal;
    const client = createGroqClient({
      apiKey: 'test-key',
      minIntervalMs: 0,
      timeoutMs: 5,
      fetchImpl: (_url, options) => {
        signal = options.signal;
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    });
    await assert.rejects(client.complete({ system: 'test', user: 'test' }), /aborted/u);
    assert.equal(signal.aborted, true);
  });

  it('rejects calls beyond the configured queue bound and resumes after work completes', async () => {
    let release;
    let calls = 0;
    const client = createGroqClient({
      apiKey: 'test-key',
      minIntervalMs: 0,
      maxQueuedRequests: 1,
      fetchImpl: () => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { release = resolve; });
        return Promise.resolve({ ok: true, json: async () => ({ choices: [{ message: { content: 'done' } }] }) });
      },
    });
    const first = client.complete({ system: 'test', user: 'first' });
    await Promise.resolve();
    await assert.rejects(client.complete({ system: 'test', user: 'overflow' }), /queue is full/u);
    release({ ok: true, json: async () => ({ choices: [{ message: { content: 'done' } }] }) });
    assert.equal(await first, 'done');
    assert.equal(await client.complete({ system: 'test', user: 'after recovery' }), 'done');
  });

  it('rejects invalid queue and timeout settings', () => {
    assert.throws(() => createGroqClient({ maxQueuedRequests: 0 }), RangeError);
    assert.throws(() => createGroqClient({ timeoutMs: 0 }), RangeError);
  });
});
