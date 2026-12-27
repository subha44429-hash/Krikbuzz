const bowlerWicketKinds = new Set(['bowled', 'caught', 'lbw', 'stumped', 'hit wicket']);

export function createScoreboardAccumulator(cycle) {
  const inningsMap = new Map();

  function add(delivery) {
    if (delivery.cycle !== cycle) return;
    let innings = inningsMap.get(delivery.innings);
    if (!innings) {
      innings = createInnings(delivery.innings);
      inningsMap.set(delivery.innings, innings);
    }
    const extras = normalizeExtras(delivery.extras);
    const totalRuns = delivery.runsOffBat + Object.values(extras).reduce((sum, value) => sum + value, 0);
    innings.runs += totalRuns;
    innings.legalBalls += delivery.legal ? 1 : 0;
    innings.wickets += delivery.wicket ? 1 : 0;

    const batter = getPlayer(innings.batters, delivery.striker);
    batter.runs += delivery.runsOffBat;
    batter.balls += extras.wides ? 0 : 1;
    batter.fours += delivery.runsOffBat === 4 ? 1 : 0;
    batter.sixes += delivery.runsOffBat === 6 ? 1 : 0;
    if (delivery.wicket?.playerOut === delivery.striker) batter.out = true;

    const bowler = getPlayer(innings.bowlers, delivery.bowler);
    bowler.runs += delivery.runsOffBat + extras.wides + extras.noBalls;
    bowler.legalBalls += delivery.legal ? 1 : 0;
    if (delivery.wicket && bowlerWicketKinds.has(delivery.wicket.kind)) bowler.wickets += 1;
  }

  function snapshot() {
    return {
      cycle,
      innings: [...inningsMap.values()].map((innings) => serializeInnings(innings)),
    };
  }

  return { add, snapshot };
}

export function calculateScoreboard(balls, cycle) {
  const latestCycle = cycle ?? balls.reduce((latest, item) => Math.max(latest, item.cycle ?? 1), 1);
  const accumulator = createScoreboardAccumulator(latestCycle);
  const deliveries = balls.filter((item) => item.cycle === latestCycle).sort((left, right) => left.seq - right.seq);
  for (const delivery of deliveries) accumulator.add(delivery);
  return accumulator.snapshot();
}

function createInnings(number) {
  return { number, runs: 0, wickets: 0, legalBalls: 0, batters: new Map(), bowlers: new Map() };
}

function getPlayer(players, name) {
  if (!players.has(name)) {
    players.set(name, { name, runs: 0, balls: 0, fours: 0, sixes: 0, legalBalls: 0, wickets: 0, out: false });
  }
  return players.get(name);
}

function normalizeExtras(extras = {}) {
  return {
    wides: extras.wides ?? 0,
    noBalls: extras.noBalls ?? 0,
    byes: extras.byes ?? 0,
    legByes: extras.legByes ?? 0,
  };
}

function serializeInnings(innings) {
  const batters = [...innings.batters.values()].map(({ name, runs, balls, fours, sixes, out }) => ({
    name, runs, balls, fours, sixes, out,
    strikeRate: balls ? round((runs / balls) * 100) : 0,
  }));
  const bowlers = [...innings.bowlers.values()].map(({ name, runs, legalBalls, wickets }) => ({
    name,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    economy: legalBalls ? round((runs * 6) / legalBalls) : 0,
  }));
  return {
    innings: innings.number,
    runs: innings.runs,
    wickets: innings.wickets,
    legalBalls: innings.legalBalls,
    overs: formatOvers(innings.legalBalls),
    runRate: innings.legalBalls ? round((innings.runs * 6) / innings.legalBalls) : 0,
    batters,
    bowlers,
  };
}

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function round(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
