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
});