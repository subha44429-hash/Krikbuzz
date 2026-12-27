import Ball from './models/Ball.js';
import Match from './models/Match.js';
import { calculateScoreboard } from './scoreboard.js';

export const ASK_INTENTS = new Set([
  'score', 'top_scorer', 'player_runs', 'wickets', 'run_rate', 'best_bowler', 'last_over', 'fours_sixes',
]);

export function createAskService({ mapQuestion } = {}) {
  async function answer(matchId, question) {
    const match = await Match.findOne({ matchId }).lean();
    if (!match) return { status: 404, body: { error: 'Match not found' } };
    const balls = await Ball.find({ matchId, cycle: match.cycle }).sort({ seq: 1 }).lean();
    if (!balls.length) return answerResult(cannotAnswer());

    let intent;
    try {
      intent = typeof mapQuestion === 'function' ? await mapQuestion(question, match.teams) : null;
    } catch {
      intent = null;
    }
    if (!isValidIntent(intent)) intent = keywordIntent(question, match.teams);
    if (!isValidIntent(intent)) return answerResult(cannotAnswer());
    return answerResult(computeAnswer(intent, match, balls));
  }

  return { answer };
}

export function isValidIntent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (!keys.includes('intent') || keys.some((key) => !['intent', 'playerName'].includes(key))) return false;
  if (typeof value.intent !== 'string' || !ASK_INTENTS.has(value.intent)) return false;
  if (value.playerName !== undefined && (typeof value.playerName !== 'string' || value.playerName.length > 100)) return false;
  if (value.intent === 'player_runs') return typeof value.playerName === 'string' && Boolean(value.playerName.trim());
  return value.playerName === undefined || typeof value.playerName === 'string';
}

export function keywordIntent(question, teams = []) {
  const normalized = normalizeQuestion(question);
  const players = teams.flatMap((team) => team.players ?? [])
    .sort((left, right) => right.length - left.length);
  const playerName = players.find((name) => normalized.includes(normalizeQuestion(name)));
  if (playerName && /\b(runs?|scored|score|batting|how many)\b/u.test(normalized)) {
    return { intent: 'player_runs', playerName };
  }
  if (/\b(top scorer|most runs|leading batter|highest scorer)\b/u.test(normalized)) return { intent: 'top_scorer' };
  if (/\b(best bowler|most wickets|leading bowler)\b/u.test(normalized)) return { intent: 'best_bowler' };
  if (/\b(run rate|scoring rate)\b/u.test(normalized)) return { intent: 'run_rate' };
  if (/\b(wickets?|dismissals?)\b/u.test(normalized)) return { intent: 'wickets' };
  if (/\b(fours?|sixes?|boundaries)\b/u.test(normalized)) return { intent: 'fours_sixes' };
  if (/\b(last over|previous over|recent over)\b/u.test(normalized)) return { intent: 'last_over' };
  if (/\b(score|total|runs?)\b/u.test(normalized)) return { intent: 'score' };
  return null;
}

function computeAnswer(intent, match, balls) {
  const scoreboard = calculateScoreboard(balls, match.cycle);
  if (!scoreboard.innings.length) return cannotAnswer();
  const currentInnings = scoreboard.innings.at(-1);
  const battingTeam = match.teams[(currentInnings.innings - 1) % match.teams.length];

  if (intent.intent === 'score') {
    const lines = scoreboard.innings.map((innings) => {
      const team = match.teams[(innings.innings - 1) % match.teams.length];
      return `${team.name} are ${innings.runs} for ${innings.wickets} after ${innings.overs} overs`;
    });
    return `${lines.join('; ')}.`;
  }
  if (intent.intent === 'top_scorer') {
    const batters = scoreboard.innings.flatMap((innings) => innings.batters);
    const leader = batters.sort((left, right) => right.runs - left.runs || left.name.localeCompare(right.name))[0];
    return leader ? `${leader.name} leads the scoring with ${leader.runs} runs.` : cannotAnswer();
  }
  if (intent.intent === 'player_runs') {
    const knownPlayer = match.teams.some((team) => team.players.some((player) => normalizeQuestion(player) === normalizeQuestion(intent.playerName)));
    if (!knownPlayer) return cannotAnswer();
    const batter = scoreboard.innings.flatMap((innings) => innings.batters)
      .find((item) => normalizeQuestion(item.name) === normalizeQuestion(intent.playerName));
    return batter ? `${batter.name} has scored ${batter.runs} runs.` : cannotAnswer();
  }
  if (intent.intent === 'wickets') {
    const wickets = scoreboard.innings.reduce((sum, innings) => sum + innings.wickets, 0);
    return `There have been ${wickets} ${wickets === 1 ? 'wicket' : 'wickets'} in this cycle.`;
  }
  if (intent.intent === 'run_rate') {
    return `${battingTeam.name}'s current run rate is ${currentInnings.runRate.toFixed(2)}.`;
  }
  if (intent.intent === 'best_bowler') {
    const bowlers = scoreboard.innings.flatMap((innings) => innings.bowlers);
    const leader = bowlers.sort((left, right) => right.wickets - left.wickets || left.runs - right.runs || left.name.localeCompare(right.name))[0];
    return leader ? `${leader.name} leads the bowling with ${leader.wickets} wickets for ${leader.runs} runs.` : cannotAnswer();
  }
  if (intent.intent === 'last_over') {
    const latest = balls.at(-1);
    const overBalls = balls.filter((ball) => ball.innings === latest.innings && ball.over === latest.over);
    const runs = overBalls.reduce((total, ball) => total + ball.runsOffBat + extrasTotal(ball.extras), 0);
    const team = match.teams[(latest.innings - 1) % match.teams.length];
    return `${team.name} scored ${runs} ${runs === 1 ? 'run' : 'runs'} in their latest over.`;
  }
  if (intent.intent === 'fours_sixes') {
    const batters = scoreboard.innings.flatMap((innings) => innings.batters);
    const fours = batters.reduce((sum, batter) => sum + batter.fours, 0);
    const sixes = batters.reduce((sum, batter) => sum + batter.sixes, 0);
    return `There have been ${fours} ${fours === 1 ? 'four' : 'fours'} and ${sixes} ${sixes === 1 ? 'six' : 'sixes'} in this cycle.`;
  }
  return cannotAnswer();
}

function answerResult(answer) {
  return { status: 200, body: { answer } };
}

function cannotAnswer() {
  return 'I cannot answer that from the available match data.';
}

function extrasTotal(extras = {}) {
  return (extras.wides ?? 0) + (extras.noBalls ?? 0) + (extras.byes ?? 0) + (extras.legByes ?? 0);
}

function normalizeQuestion(value) {
  return String(value).normalize('NFKC').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}