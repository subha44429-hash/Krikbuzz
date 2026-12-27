import { TEAMS } from './matchData.js';

const genericSentenceOpeners = new Set([
  'a', 'an', 'the', 'another', 'that', 'this', 'what', 'with', 'as', 'after',
  'before', 'under', 'from', 'in', 'on', 'at', 'no', 'one', 'brilliant', 'sharp',
  'clean', 'crisp', 'smart', 'steady', 'excellent', 'beautiful', 'quick', 'patient',
  'pressure', 'moment', 'play', 'well', 'there', 'now', 'but', 'and', 'it', 'he', 'she',
]);

export function createCommentaryService({
  generate,
  publish = () => {},
  minIntervalMs = 2500,
  timeoutMs = 1900,
  now = Date.now,
} = {}) {
  const queue = [];
  let processing = false;
  let lastStartedAt = 0;

  function enqueue(ball) {
    return new Promise((resolve) => {
      queue.push({ ball: publicBallData(ball), resolve });
      processQueue().catch(() => {});
    });
  }

  async function processQueue() {
    if (processing) return;
    processing = true;
    try {
      while (queue.length) {
        const item = queue.shift();
        const waitMs = Math.max(0, lastStartedAt + minIntervalMs - now());
        if (waitMs) await delay(waitMs);
        lastStartedAt = now();
        let text = fallbackCommentary(item.ball);
        if (typeof generate === 'function') {
          let timeout;
          try {
            const output = await Promise.race([
              generate(item.ball),
              new Promise((_resolve, reject) => {
                timeout = setTimeout(() => reject(new Error('Commentary generation timed out')), timeoutMs);
              }),
            ]);
            if (isValidCommentary(output, item.ball)) text = output.trim();
          } catch {
            text = fallbackCommentary(item.ball);
          } finally {
            clearTimeout(timeout);
          }
        }
        const event = { type: 'commentary', matchId: item.ball.matchId, seq: item.ball.seq, text };
        try { publish(event); } catch {}
        item.resolve(event);
      }
    } finally {
      processing = false;
      if (queue.length) processQueue().catch(() => {});
    }
  }

  return { enqueue };
}

export function isValidCommentary(text, ball) {
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 240 || /[\r\n\d]/u.test(text)) return false;
  const allowedNames = new Set([ball.striker, ball.nonStriker, ball.bowler, ball.wicket?.playerOut]
    .filter(Boolean).map(normalizeName));
  const knownNames = TEAMS.flatMap((team) => [team.name, ...team.players]);
  for (const player of knownNames) {
    if (containsWholePhrase(text, player) && !allowedNames.has(normalizeName(player))) return false;
  }

  const capitalized = [...text.matchAll(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/gu)].map((match) => match[0]);
  for (const phrase of capitalized) {
    if (allowedNames.has(normalizeName(phrase))) continue;
    const words = phrase.split(/\s+/u);
    const first = words[0].toLocaleLowerCase('en-US');
    if (genericSentenceOpeners.has(first) && words.length === 1) continue;
    const candidate = genericSentenceOpeners.has(first) ? words.slice(1).join(' ') : phrase;
    if (allowedNames.has(normalizeName(candidate))) continue;
    if (!candidate && genericSentenceOpeners.has(first)) continue;
    return false;
  }
  return !text.includes('\n');
}

export function fallbackCommentary(ball) {
  const extras = ball.extras ?? {};
  if (ball.wicket?.kind === 'run out') return `A sharp piece of fielding sends ${ball.wicket.playerOut} back to the pavilion.`;
  if (ball.wicket) return `The breakthrough sends ${ball.wicket.playerOut} back to the pavilion.`;
  if (extras.wides) return `A wide from ${ball.bowler} gives the batting side a little extra.`;
  if (extras.noBalls) return `A no-ball from ${ball.bowler} brings another delivery.`;
  if (extras.byes) return `Quick running turns the delivery into byes for ${ball.striker}.`;
  if (extras.legByes) return `The ball runs away for leg-byes as ${ball.bowler} resets.`;
  if (ball.runsOffBat === 4) return `A crisp stroke from ${ball.striker} reaches the rope.`;
  if (ball.runsOffBat === 6) return `A clean strike from ${ball.striker} clears the boundary.`;
  if (ball.runsOffBat > 0) return `Smart running from ${ball.striker} keeps the board moving.`;
  return `A probing delivery from ${ball.bowler} keeps the pressure on.`;
}

function publicBallData(ball) {
  return {
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    striker: ball.striker,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    wicket: ball.wicket,
    legal: ball.legal,
  };
}

function containsWholePhrase(text, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'iu').test(text);
}

function normalizeName(name) {
  return name.normalize('NFKC').toLocaleLowerCase('en-US').replace(/\s+/g, ' ').trim();
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}