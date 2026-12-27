/**
 * Format legal balls into cricket overs notation (e.g. 11 -> "1.5", 12 -> "2.0").
 * @param {number} legalBalls
 * @returns {string}
 */
function formatOvers(legalBalls) {
  const completedOvers = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completedOvers}.${rem}`;
}

/**
 * Determine runs bucket for an over.
 * @param {number} runs
 * @returns {'0-5' | '6-10' | '11+'}
 */
function getOverBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

const BUCKET_ORDER = ['0-5', '6-10', '11+'];

/**
 * Score a prediction: 10 for exact bucket, 3 for adjacent ("next") bucket, 0 otherwise.
 * @param {string} predicted
 * @param {string} actual
 * @returns {number}
 */
function scorePrediction(predicted, actual) {
  const idxP = BUCKET_ORDER.indexOf(predicted);
  const idxA = BUCKET_ORDER.indexOf(actual);
  if (idxP === -1 || idxA === -1) return 0;
  const diff = Math.abs(idxP - idxA);
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}

/**
 * Compute full structured scorecard from a match record and its ordered balls array.
 * Works with Prisma Ball records (camelCase).
 * @param {object} match
 * @param {Array<object>} balls
 */
function computeScorecard(match, balls) {
  const inningsMap = new Map();

  for (const ball of balls) {
    if (!inningsMap.has(ball.innings)) {
      inningsMap.set(ball.innings, {
        innings: ball.innings,
        battingTeam: ball.battingTeam,
        bowlingTeam: ball.bowlingTeam,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        overs: '0.0',
        runRate: 0,
        extras: { total: 0, wide: 0, noball: 0, bye: 0, legbye: 0 },
        batters: new Map(),
        bowlers: new Map(),
        overTotals: new Map(),
        currentStriker: ball.striker,
        currentNonStriker: ball.nonStriker,
        currentBowler: ball.bowler,
      });
    }

    const inn = inningsMap.get(ball.innings);
    inn.runs += ball.totalRuns;
    if (ball.isLegal) inn.legalBalls += 1;
    if (ball.isWicket) inn.wickets += 1;

    inn.currentStriker = ball.striker;
    inn.currentNonStriker = ball.nonStriker;
    inn.currentBowler = ball.bowler;

    if (ball.runsExtras > 0) {
      inn.extras.total += ball.runsExtras;
      if (ball.extraType === 'wide') inn.extras.wide += ball.runsExtras;
      else if (ball.extraType === 'noball') inn.extras.noball += ball.runsExtras;
      else if (ball.extraType === 'bye') inn.extras.bye += ball.runsExtras;
      else if (ball.extraType === 'legbye') inn.extras.legbye += ball.runsExtras;
    }

    inn.overTotals.set(ball.overNum, (inn.overTotals.get(ball.overNum) || 0) + ball.totalRuns);

    if (!inn.batters.has(ball.striker)) {
      inn.batters.set(ball.striker, {
        name: ball.striker,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: 'not out',
      });
    }
    if (!inn.batters.has(ball.nonStriker)) {
      inn.batters.set(ball.nonStriker, {
        name: ball.nonStriker,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        isOut: false,
        dismissal: 'not out',
      });
    }

    const strikerStats = inn.batters.get(ball.striker);
    strikerStats.runs += ball.runsBatter;
    if (ball.extraType !== 'wide') {
      strikerStats.balls += 1;
    }
    if (ball.runsBatter === 4) strikerStats.fours += 1;
    if (ball.runsBatter === 6) strikerStats.sixes += 1;

    if (ball.isWicket && ball.dismissedPlayer) {
      if (!inn.batters.has(ball.dismissedPlayer)) {
        inn.batters.set(ball.dismissedPlayer, {
          name: ball.dismissedPlayer,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          strikeRate: 0,
          isOut: true,
          dismissal: `${ball.wicketKind || 'out'} b ${ball.bowler}`,
        });
      } else {
        const dismissed = inn.batters.get(ball.dismissedPlayer);
        dismissed.isOut = true;
        dismissed.dismissal = `${ball.wicketKind || 'out'} b ${ball.bowler}`;
      }
    }

    if (!inn.bowlers.has(ball.bowler)) {
      inn.bowlers.set(ball.bowler, {
        name: ball.bowler,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        economy: 0,
      });
    }
    const bowlerStats = inn.bowlers.get(ball.bowler);
    if (ball.isLegal) bowlerStats.legalBalls += 1;
    const bowlerRuns =
      ball.extraType === 'bye' || ball.extraType === 'legbye'
        ? ball.runsBatter
        : ball.totalRuns;
    bowlerStats.runs += bowlerRuns;
    if (ball.isWicket && ball.wicketKind !== 'run out') {
      bowlerStats.wickets += 1;
    }
  }

  const inningsList = [];
  for (const inn of inningsMap.values()) {
    inn.overs = formatOvers(inn.legalBalls);
    inn.runRate = inn.legalBalls > 0 ? Number(((inn.runs / inn.legalBalls) * 6).toFixed(2)) : 0;

    const batters = Array.from(inn.batters.values()).map((b) => ({
      ...b,
      strikeRate: b.balls > 0 ? Number(((b.runs / b.balls) * 100).toFixed(1)) : 0,
    }));

    const bowlers = Array.from(inn.bowlers.values()).map((bw) => ({
      ...bw,
      overs: formatOvers(bw.legalBalls),
      economy: bw.legalBalls > 0 ? Number(((bw.runs / bw.legalBalls) * 6).toFixed(2)) : 0,
    }));

    inningsList.push({
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      overs: inn.overs,
      runRate: inn.runRate,
      extras: inn.extras,
      batters,
      bowlers,
      overTotals: Object.fromEntries(inn.overTotals),
      currentStriker: inn.currentStriker,
      currentNonStriker: inn.currentNonStriker,
      currentBowler: inn.currentBowler,
    });
  }

  inningsList.sort((a, b) => a.innings - b.innings);

  const activeInnings =
    inningsList.find((i) => i.innings === match.currentInnings) ||
    inningsList[inningsList.length - 1] ||
    null;

  const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;
  const latestSeq = lastBall ? lastBall.seq : 0;

  let nextPredictableOver = 1;
  if (activeInnings && activeInnings.innings === match.currentInnings) {
    const activeBalls = balls.filter((b) => b.innings === match.currentInnings);
    if (activeBalls.length > 0) {
      const maxStartedOver = activeBalls[activeBalls.length - 1].overNum;
      nextPredictableOver = maxStartedOver + 1;
    }
  }

  let requiredRunRate = null;
  let runsNeeded = null;
  let ballsRemaining = null;
  if (match.target && activeInnings && activeInnings.innings === 2) {
    const totalBalls = match.oversLimit * 6;
    ballsRemaining = Math.max(0, totalBalls - activeInnings.legalBalls);
    runsNeeded = Math.max(0, match.target - activeInnings.runs);
    requiredRunRate =
      ballsRemaining > 0 ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2)) : 0;
  }

  return {
    matchId: match.id,
    title: match.title,
    teamA: match.teamA,
    teamB: match.teamB,
    teamAShort: match.teamAShort,
    teamBShort: match.teamBShort,
    oversLimit: match.oversLimit,
    status: match.status,
    currentInnings: match.currentInnings,
    target: match.target,
    winnerText: match.winnerText,
    latestSeq,
    activeInnings,
    innings: inningsList,
    nextPredictableOver,
    requiredRunRate,
    runsNeeded,
    ballsRemaining,
    recentBalls: balls.slice(-12).reverse(),
  };
}

module.exports = {
  formatOvers,
  getOverBucket,
  scorePrediction,
  computeScorecard,
};
