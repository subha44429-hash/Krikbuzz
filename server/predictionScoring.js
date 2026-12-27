const bucketOrder = ['0-5', '6-10', '11+'];

export function bucketForRuns(runs) {
  if (!Number.isSafeInteger(runs) || runs < 0) throw new RangeError('Runs must be a non-negative integer');
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predictedBucket, actualRuns) {
  const predictedIndex = bucketOrder.indexOf(predictedBucket);
  if (predictedIndex < 0) throw new RangeError('Unknown prediction bucket');
  const actualBucket = bucketForRuns(actualRuns);
  const distance = Math.abs(predictedIndex - bucketOrder.indexOf(actualBucket));
  return distance === 0 ? 10 : distance === 1 ? 3 : 0;
}