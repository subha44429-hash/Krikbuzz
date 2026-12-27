import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createGroqModerationCheck, createModerationService, isLocallyBlocked } from '../server/moderation.js';

describe('chat moderation', () => {
  it('normalizes punctuation and blocks common English, Hindi, and Hinglish abuse', () => {
    assert.equal(isLocallyBlocked('That was BULLSHIT!'), true);
    assert.equal(isLocallyBlocked('yeh chutiya call tha'), true);
    assert.equal(isLocallyBlocked('behen-chod'), true);
    assert.equal(isLocallyBlocked('What a beautiful cover drive'), false);
  });

  it('rejects model-flagged messages but allows when the model fails and local rules pass', async () => {
    const flagged = createModerationService({ modelCheck: async () => true });
    const unavailable = createModerationService({ modelCheck: async () => { throw new Error('offline'); } });
    assert.equal(await flagged.isAbusive('Targeted harmful message'), true);
    assert.equal(await unavailable.isAbusive('Excellent shot through cover'), false);
    assert.equal(await unavailable.isAbusive('This is bullshit'), true);
  });

  it('returns on the configured model timeout and keeps local moderation active', async () => {
    const moderation = createModerationService({ modelCheck: () => new Promise(() => {}), timeoutMs: 15 });
    const started = Date.now();
    assert.equal(await moderation.isAbusive('Wonderful match'), false);
    assert.ok(Date.now() - started < 250);
    assert.equal(await moderation.isAbusive('Bullshit'), true);
  });

  it('builds an authenticated JSON moderation request and parses its classification', async () => {
    let request;
    const modelCheck = createGroqModerationCheck({
      apiKey: 'test-key',
      fetchImpl: async (...args) => {
        request = args;
        return {
          ok: true,
          json: async () => ({ choices: [{ message: { content: '{"abusive":true}' } }] }),
        };
      },
    });
    assert.equal(await modelCheck('test message'), true);
    assert.equal(request[0], 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(request[1].headers.Authorization, 'Bearer test-key');
    assert.deepEqual(JSON.parse(request[1].body).messages[1], {
      role: 'user', content: JSON.stringify({ text: 'test message' }),
    });
  });

  it('leaves moderation offline without a key and rejects provider or JSON failures', async () => {
    assert.equal(createGroqModerationCheck({}), undefined);
    const unavailable = createGroqModerationCheck({
      apiKey: 'test-key',
      fetchImpl: async () => ({ ok: false, status: 429 }),
    });
    await assert.rejects(unavailable('test message'), /unavailable/u);
    const malformed = createGroqModerationCheck({
      apiKey: 'test-key',
      fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) }),
    });
    await assert.rejects(malformed('test message'), SyntaxError);
  });
});
