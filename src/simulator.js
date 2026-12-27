const { computeScorecard, getOverBucket, scorePrediction } = require('./scorecard');
const {
  generateBallCommentarySync,
  generateBallCommentaryAsync,
  generateInningsSummary,
} = require('./ai');

const LINEUPS = {
  India: {
    batters: [
      'Rohit Sharma',
      'Yashasvi Jaiswal',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Rishabh Pant',
      'Hardik Pandya',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
  },
  Australia: {
    batters: [
      'Travis Head',
      'Mitchell Marsh',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Matthew Wade',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
      'Spencer Johnson',
    ],
    bowlers: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell'],
  },
};

const WICKET_KINDS = ['caught', 'bowled', 'lbw', 'caught behind', 'run out'];

function pickRandomOutcome() {
  const r = Math.random();
  if (r < 0.28) return { runsBatter: 0, runsExtras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.58) return { runsBatter: 1, runsExtras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.70) return { runsBatter: 2, runsExtras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.84) return { runsBatter: 4, runsExtras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.91) return { runsBatter: 6, runsExtras: 0, extraType: null, isLegal: true, isWicket: false };
  if (r < 0.94) return { runsBatter: 0, runsExtras: 1, extraType: 'wide', isLegal: false, isWicket: false };
  if (r < 0.96) return { runsBatter: 1, runsExtras: 1, extraType: 'noball', isLegal: false, isWicket: false };
  return {
    runsBatter: 0,
    runsExtras: 0,
    extraType: null,
    isLegal: true,
    isWicket: true,
    wicketKind: WICKET_KINDS[Math.floor(Math.random() * WICKET_KINDS.length)],
  };
}

function createSimulator({ prisma, wsHub, intervalMs = 2500 }) {
  let timer = null;
  let inFlight = false;

  async function resetDemoMatch(matchId) {
    await prisma.$transaction([
      prisma.ball.deleteMany({ where: { matchId } }),
      prisma.prediction.deleteMany({ where: { matchId } }),
      prisma.inningsSummary.deleteMany({ where: { matchId } }),
      prisma.match.update({
        where: { id: matchId },
        data: { status: 'live', currentInnings: 1, target: null, winnerText: null },
      }),
    ]);
    await wsHub.publishEvent({ type: 'match_reset', matchId });
  }

  async function triggerBall(matchId = 'demo', override = {}) {
    const match = await prisma.match.findUnique({ where: { id: matchId } });
    if (!match) throw new Error(`Match ${matchId} not found`);

    if (match.status === 'completed') {
      if (matchId === 'demo' && !override.noReset) {
        await resetDemoMatch(matchId);
        return triggerBall(matchId, override);
      }
      return { match, ball: null, completed: true };
    }

    const balls = await prisma.ball.findMany({
      where: { matchId },
      orderBy: { seq: 'asc' },
    });

    const lastBall = balls.length > 0 ? balls[balls.length - 1] : null;
    const nextSeq = lastBall ? lastBall.seq + 1 : 1;

    const innings = match.currentInnings;
    const battingTeam = innings === 1 ? match.teamA : match.teamB;
    const bowlingTeam = innings === 1 ? match.teamB : match.teamA;

    const innBalls = balls.filter((b) => b.innings === innings);
    const legalBallsSoFar = innBalls.filter((b) => b.isLegal).length;
    const wicketsSoFar = innBalls.filter((b) => b.isWicket).length;

    const overNum = Math.floor(legalBallsSoFar / 6) + 1;
    const outcome = {
      ...pickRandomOutcome(),
      ...override,
    };

    const isLegal = outcome.isLegal !== undefined ? Boolean(outcome.isLegal) : true;
    const ballInOver = isLegal ? (legalBallsSoFar % 6) + 1 : (legalBallsSoFar % 6);

    const battingLineup = LINEUPS[battingTeam]?.batters || LINEUPS.India.batters;
    const bowlingLineup = LINEUPS[bowlingTeam]?.bowlers || LINEUPS.Australia.bowlers;

    // Determine striker and non-striker from previous ball in this innings
    let striker = battingLineup[0];
    let nonStriker = battingLineup[1];

    if (innBalls.length > 0) {
      const prev = innBalls[innBalls.length - 1];
      striker = prev.striker;
      nonStriker = prev.nonStriker;

      // Replace dismissed batter from previous ball
      if (prev.isWicket && prev.dismissedPlayer) {
        const nextBatterIdx = Math.min(wicketsSoFar + 1, battingLineup.length - 1);
        const incoming = battingLineup[nextBatterIdx] || `Batter ${wicketsSoFar + 2}`;
        if (prev.dismissedPlayer === striker) striker = incoming;
        else nonStriker = incoming;
      }

      // Rotate strike on odd runs of previous ball
      if ((prev.runsBatter + (prev.extraType === 'bye' || prev.extraType === 'legbye' ? prev.runsExtras : 0)) % 2 === 1) {
        [striker, nonStriker] = [nonStriker, striker];
      }

      // Rotate strike at start of new over
      if (prev.overNum !== overNum) {
        [striker, nonStriker] = [nonStriker, striker];
      }
    }

    const bowler = override.bowler || bowlingLineup[(overNum - 1) % bowlingLineup.length];
    const runsBatter = Number(outcome.runsBatter || 0);
    const runsExtras = Number(outcome.runsExtras || 0);
    const totalRuns = runsBatter + runsExtras;
    const isWicket = Boolean(outcome.isWicket);
    const dismissedPlayer = isWicket ? outcome.dismissedPlayer || striker : null;

    const draftBall = {
      matchId,
      seq: nextSeq,
      innings,
      overNum,
      ballInOver,
      isLegal,
      battingTeam,
      bowlingTeam,
      striker,
      nonStriker,
      bowler,
      runsBatter,
      runsExtras,
      extraType: outcome.extraType || null,
      totalRuns,
      isWicket,
      wicketKind: isWicket ? outcome.wicketKind || 'caught' : null,
      dismissedPlayer,
      commentary: '',
    };

    draftBall.commentary = override.commentary || generateBallCommentarySync(draftBall);

    const savedBall = await prisma.ball.create({ data: draftBall });

    // Broadcast immediately (non-blocking)
    await wsHub.publishEvent({ type: 'ball', ...savedBall });

    // Async AI commentary enrichment if LLM key is configured (never blocks feed)
    if (!override.commentary) {
      generateBallCommentaryAsync(savedBall)
        .then(async (enriched) => {
          if (enriched) {
            await prisma.ball.update({
              where: { id: savedBall.id },
              data: { commentary: enriched },
            });
            await wsHub.publishEvent({
              type: 'commentary_update',
              matchId,
              seq: savedBall.seq,
              commentary: enriched,
            });
          }
        })
        .catch(() => {});
    }

    const updatedBalls = [...balls, savedBall];
    const newLegalBalls = legalBallsSoFar + (isLegal ? 1 : 0);
    const newWickets = wicketsSoFar + (isWicket ? 1 : 0);
    const newInningsRuns = innBalls.reduce((s, b) => s + b.totalRuns, 0) + totalRuns;

    // Resolve predictions if this ball completed an over
    if (isLegal && newLegalBalls % 6 === 0) {
      const overBalls = updatedBalls.filter((b) => b.innings === innings && b.overNum === overNum);
      const overRuns = overBalls.reduce((s, b) => s + b.totalRuns, 0);
      const actualBucket = getOverBucket(overRuns);

      const pendingPredictions = await prisma.prediction.findMany({
        where: { matchId, innings, overNum, resolved: false },
      });

      for (const pred of pendingPredictions) {
        const points = scorePrediction(pred.bucket, actualBucket);
        await prisma.prediction.update({
          where: { id: pred.id },
          data: { pointsAwarded: points, resolved: true },
        });
      }

      await wsHub.publishEvent({
        type: 'prediction_result',
        matchId,
        innings,
        over: overNum,
        runs: overRuns,
        actualBucket,
      });
    }

    // Check innings / match completion
    const oversDone = newLegalBalls >= match.oversLimit * 6;
    const allOut = newWickets >= 10;
    const targetChased = innings === 2 && match.target !== null && newInningsRuns >= match.target;

    if (oversDone || allOut || targetChased) {
      const scorecard = computeScorecard(match, updatedBalls);
      const completedInnings = scorecard.innings.find((i) => i.innings === innings);
      if (completedInnings) {
        const summary = await generateInningsSummary(completedInnings);
        await prisma.inningsSummary.upsert({
          where: { matchId_innings: { matchId, innings } },
          update: { summaryJson: JSON.stringify(summary) },
          create: { matchId, innings, summaryJson: JSON.stringify(summary) },
        });
        await wsHub.publishEvent({ type: 'innings_summary', matchId, innings, summary });
      }

      if (innings === 1) {
        const target = newInningsRuns + 1;
        await prisma.match.update({
          where: { id: matchId },
          data: { currentInnings: 2, target },
        });
      } else {
        let winnerText = 'Match Tied!';
        if (targetChased) {
          winnerText = `${battingTeam} won by ${10 - newWickets} wickets!`;
        } else if (match.target !== null && newInningsRuns < match.target - 1) {
          winnerText = `${bowlingTeam} won by ${match.target - 1 - newInningsRuns} runs!`;
        }
        await prisma.match.update({
          where: { id: matchId },
          data: { status: 'completed', winnerText },
        });
      }
    }

    const latestMatch = await prisma.match.findUnique({ where: { id: matchId } });
    const latestScorecard = computeScorecard(latestMatch, updatedBalls);
    return { match: latestMatch, ball: savedBall, scoreboard: latestScorecard };
  }

  function start() {
    if (timer) return;
    timer = setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        await triggerBall('demo');
      } catch (err) {
        console.error('[Simulator Error]', err.message);
      } finally {
        inFlight = false;
      }
    }, intervalMs);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, triggerBall, resetDemoMatch };
}

module.exports = { createSimulator };
