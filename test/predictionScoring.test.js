import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bucketForRuns, scorePrediction } from '../server/predictionScoring.js';

describe('prediction scoring', () => {
  it('maps total runs into the required inclusive buckets', () => {
    assert.equal(bucketForRuns(0), '0-5');
    assert.equal(bucketForRuns(5), '0-5');
    assert.equal(bucketForRuns(6), '6-10');
    assert.equal(bucketForRuns(10), '6-10');
    assert.equal(bucketForRuns(11), '11+');
  });

  it('awards exact, adjacent, and non-adjacent scores', () => {
    assert.equal(scorePrediction('6-10', 8), 10);
    assert.equal(scorePrediction('0-5', 9), 3);
    assert.equal(scorePrediction('11+', 7), 3);
    assert.equal(scorePrediction('0-5', 18), 0);
  });

  it('rejects invalid runs and buckets', () => {
    assert.throws(() => bucketForRuns(-1), RangeError);
    assert.throws(() => scorePrediction('5-10', 5), RangeError);
  });
});