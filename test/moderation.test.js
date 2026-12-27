import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createModerationService, isLocallyBlocked } from '../server/moderation.js';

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
});