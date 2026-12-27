const config = require('./config');

const ABUSE_PATTERNS = [
  /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|whore|slut|retard|faggot|nigger|chutiya|madarchod|behenchod|bhosdike|randi|harami|kamina)\b/i,
  /\b(kill yourself|kys|die in hell|go die)\b/i,
];

/**
 * Call configured LLM provider (Gemini, Groq, or OpenRouter) with a strict timeout.
 * Returns null if no key is configured or on failure.
 */
async function callLLM(systemPrompt, userPrompt, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (config.geminiApiKey) {
      const model = config.llmModel || 'gemini-2.0-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.geminiApiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 220 },
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    }

    if (config.groqApiKey || config.openrouterApiKey) {
      const isGroq = Boolean(config.groqApiKey);
      const url = isGroq
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';
      const apiKey = isGroq ? config.groqApiKey : config.openrouterApiKey;
      const model = config.llmModel || (isGroq ? 'llama-3.1-8b-instant' : 'google/gemini-2.0-flash-001');

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 220,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      return data?.choices?.[0]?.message?.content?.trim() || null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
  return null;
}

/**
 * Deterministic one-line commentary strictly from ball data.
 */
function buildDeterministicCommentary(ball) {
  const overLabel = `${ball.overNum - 1}.${ball.ballInOver}`;
  if (ball.isWicket) {
    return `${overLabel} WICKET! ${ball.bowler} removes ${ball.dismissedPlayer || ball.striker} (${ball.wicketKind || 'out'})!`;
  }
  if (ball.extraType === 'wide') {
    return `${overLabel} Wide ball from ${ball.bowler}, ${ball.totalRuns} extra run${ball.totalRuns > 1 ? 's' : ''} added.`;
  }
  if (ball.extraType === 'noball') {
    return `${overLabel} No-ball by ${ball.bowler}! ${ball.striker} scores ${ball.runsBatter} off the bat (${ball.totalRuns} total).`;
  }
  if (ball.runsBatter === 6) {
    return `${overLabel} SIX! ${ball.striker} launches ${ball.bowler} into the stands!`;
  }
  if (ball.runsBatter === 4) {
    return `${overLabel} FOUR! ${ball.striker} threads the gap off ${ball.bowler}.`;
  }
  if (ball.totalRuns === 0) {
    return `${overLabel} Dot ball, ${ball.bowler} keeps ${ball.striker} quiet.`;
  }
  return `${overLabel} ${ball.striker} takes ${ball.totalRuns} run${ball.totalRuns > 1 ? 's' : ''} off ${ball.bowler}.`;
}

/**
 * Non-blocking AI commentary generator: returns immediate grounded commentary,
 * and if an LLM key is configured, optionally enriches it asynchronously.
 */
function generateBallCommentarySync(ball) {
  return buildDeterministicCommentary(ball);
}

async function generateBallCommentaryAsync(ball) {
  if (!config.geminiApiKey && !config.groqApiKey && !config.openrouterApiKey) {
    return null;
  }
  const sys =
    'You are a cricket commentator. Write ONE crisp sentence of commentary using ONLY the provided ball JSON. Never invent scores, overs, or facts not in the JSON.';
  const text = await callLLM(sys, JSON.stringify(ball), 2500);
  return text ? text.replace(/\s+/g, ' ').slice(0, 220) : null;
}

/**
 * Moderate fan chat message. Returns { allowed: boolean, reason?: string }.
 */
async function moderateChatMessage(text) {
  const cleaned = String(text || '').trim();
  if (!cleaned) {
    return { allowed: false, reason: 'Message cannot be empty' };
  }
  if (cleaned.length > 300) {
    return { allowed: false, reason: 'Message exceeds 300 characters' };
  }
  for (const pattern of ABUSE_PATTERNS) {
    if (pattern.test(cleaned)) {
      return { allowed: false, reason: 'Message blocked for abusive or offensive language' };
    }
  }

  if (config.geminiApiKey || config.groqApiKey || config.openrouterApiKey) {
    const verdict = await callLLM(
      'You are a strict chat moderator for a family-friendly cricket match chat. Reply ONLY "ALLOW" or "BLOCK" (if the message contains abuse, hate speech, harassment, threats, or profanity).',
      cleaned,
      2000
    );
    if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
      return { allowed: false, reason: 'Message blocked by AI moderation' };
    }
  }

  return { allowed: true };
}

/**
 * Build compact grounded stats summary from scorecard and balls for Q&A.
 */
function buildGroundedStats(match, scorecard, balls) {
  const allBatters = [];
  const allBowlers = [];
  for (const inn of scorecard.innings) {
    for (const b of inn.batters) {
      allBatters.push({ innings: inn.innings, team: inn.battingTeam, ...b });
    }
    for (const bw of inn.bowlers) {
      allBowlers.push({ innings: inn.innings, team: inn.bowlingTeam, ...bw });
    }
  }

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topWicketTaker =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;

  return {
    match: {
      id: match.id,
      title: match.title,
      status: match.status,
      oversLimit: match.oversLimit,
      currentInnings: match.currentInnings,
      target: match.target,
      winnerText: match.winnerText,
      totalBallsRecorded: balls.length,
    },
    innings: scorecard.innings.map((inn) => ({
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      score: `${inn.runs}/${inn.wickets}`,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      extras: inn.extras,
      batters: inn.batters,
      bowlers: inn.bowlers,
    })),
    topScorer,
    topWicketTaker,
    lastBall: balls.length > 0 ? balls[balls.length - 1] : null,
  };
}

/**
 * Deterministic grounded Q&A fallback (never invents stats, refuses unanswerable questions).
 */
function answerFromGroundedData(question, stats) {
  const q = String(question || '').toLowerCase().trim();
  if (!q) {
    return 'Please ask a question about the current match.';
  }

  if (stats.match.totalBallsRecorded === 0) {
    return 'No balls have been bowled yet in this match, so there are no recorded match stats yet.';
  }

  const currentInn =
    stats.innings.find((i) => i.innings === stats.match.currentInnings) ||
    stats.innings[stats.innings.length - 1];

  // Out-of-scope / ungrounded topics
  const outOfScope = /(weather|rain|pitch|stadium|umpire|salary|net worth|contract|age|birthday|wife|coach|prediction|who will win|toss|crowd|ticket|injured)/i;
  if (outOfScope.test(q)) {
    return 'I cannot answer that because the stored match data only contains ball-by-ball deliveries, scores, batters, and bowlers—no external details like weather, pitch, or future outcomes.';
  }

  if (/(top scorer|highest scorer|most runs|leading run|best batter|best batsman)/i.test(q)) {
    if (!stats.topScorer) return 'No batting data is recorded yet.';
    const t = stats.topScorer;
    return `The top scorer is ${t.name} (${t.team}) with ${t.runs} runs off ${t.balls} balls (${t.fours} fours, ${t.sixes} sixes, SR ${t.strikeRate}).`;
  }

  if (/(most wickets|top bowler|leading wicket|best bowler|highest wicket)/i.test(q)) {
    if (!stats.topWicketTaker) return 'No bowling data is recorded yet.';
    const bw = stats.topWicketTaker;
    if (bw.wickets === 0) {
      return `No wickets have fallen yet. ${bw.name} (${bw.team}) has bowled ${bw.overs} overs for ${bw.runs} runs (Econ ${bw.economy}).`;
    }
    return `The leading wicket-taker is ${bw.name} (${bw.team}) with ${bw.wickets} wicket${bw.wickets > 1 ? 's' : ''} for ${bw.runs} runs in ${bw.overs} overs (Econ ${bw.economy}).`;
  }

  if (/(run rate|crr|rrr|required)/i.test(q)) {
    let ans = `${currentInn.battingTeam} is scoring at a current run rate of ${currentInn.runRate} (${currentInn.score} in ${currentInn.overs} overs).`;
    if (stats.match.target) {
      ans += ` Target is ${stats.match.target}.`;
    }
    return ans;
  }

  if (/(target|need|chase)/i.test(q)) {
    if (!stats.match.target) {
      return `This is the first innings (${currentInn.battingTeam} ${currentInn.score} in ${currentInn.overs} overs), so a target has not been set yet.`;
    }
    const needed = Math.max(0, stats.match.target - currentInn.runs);
    return `${currentInn.battingTeam} needs ${needed} more run${needed === 1 ? '' : 's'} to reach the target of ${stats.match.target} (currently ${currentInn.score} in ${currentInn.overs} overs).`;
  }

  if (/(six|sixes|four|fours|boundar)/i.test(q)) {
    const totalFours = stats.innings.reduce(
      (sum, i) => sum + i.batters.reduce((s, b) => s + b.fours, 0),
      0
    );
    const totalSixes = stats.innings.reduce(
      (sum, i) => sum + i.batters.reduce((s, b) => s + b.sixes, 0),
      0
    );
    return `Across the match so far, batters have hit ${totalFours} four${totalFours === 1 ? '' : 's'} and ${totalSixes} six${totalSixes === 1 ? '' : 'es'}.`;
  }

  if (/(extra|wide|noball|no ball|bye)/i.test(q)) {
    return `${currentInn.battingTeam} has received ${currentInn.extras.total} extras in the current innings (wides: ${currentInn.extras.wide}, no-balls: ${currentInn.extras.noball}, byes: ${currentInn.extras.bye}, leg-byes: ${currentInn.extras.legbye}).`;
  }

  if (/(last ball|previous ball|latest ball|recent)/i.test(q) && stats.lastBall) {
    return `Latest ball (#${stats.lastBall.seq}): ${stats.lastBall.commentary}`;
  }

  // Check if user asked about a specific player in the match
  for (const inn of stats.innings) {
    for (const b of inn.batters) {
      const lastName = b.name.split(' ').pop().toLowerCase();
      if (q.includes(b.name.toLowerCase()) || (lastName.length >= 4 && q.includes(lastName))) {
        return `${b.name} (${inn.battingTeam}) has ${b.runs} runs off ${b.balls} balls (${b.fours} fours, ${b.sixes} sixes, SR ${b.strikeRate}) — ${b.dismissal}.`;
      }
    }
    for (const bw of inn.bowlers) {
      const lastName = bw.name.split(' ').pop().toLowerCase();
      if (q.includes(bw.name.toLowerCase()) || (lastName.length >= 4 && q.includes(lastName))) {
        return `${bw.name} (${inn.bowlingTeam}) has bowled ${bw.overs} overs, conceded ${bw.runs} runs, and taken ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} (Econ ${bw.economy}).`;
      }
    }
  }

  if (/(score|status|summary|how many runs|wickets|overs)/i.test(q)) {
    const parts = stats.innings.map(
      (i) => `${i.battingTeam}: ${i.score} (${i.overs} ov, RR ${i.runRate})`
    );
    return `Current match score — ${parts.join(' | ')}.`;
  }

  return 'I cannot answer that from the stored match data. Try asking about the score, top scorer, leading wicket-taker, run rate, boundaries, extras, or a specific player in this match.';
}

/**
 * Ask the match Q&A (M6b): strictly grounded in stored DB stats, never invents numbers.
 */
async function answerMatchQuestion(question, match, scorecard, balls) {
  const stats = buildGroundedStats(match, scorecard, balls);

  if (config.geminiApiKey || config.groqApiKey || config.openrouterApiKey) {
    const sys = [
      'You are Krikbuzz Live Match Assistant.',
      'Answer the user question using ONLY the exact numbers and facts in the provided JSON match data.',
      'NEVER invent, estimate, or extrapolate any statistic, player, weather, pitch, or future outcome.',
      'If the data does not contain the answer, clearly state that the stored match data does not have that information.',
      'Keep your answer concise (1-3 sentences).',
    ].join(' ');
    const userPrompt = `Match Data JSON:\n${JSON.stringify(stats)}\n\nQuestion: ${question}`;
    const llmAnswer = await callLLM(sys, userPrompt, 4500);
    if (llmAnswer) return llmAnswer;
  }

  return answerFromGroundedData(question, stats);
}

/**
 * G2: Generate an AI innings summary with 3 grounded highlights when an innings ends.
 */
async function generateInningsSummary(inningsData) {
  const topBatter = [...inningsData.batters].sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...inningsData.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const totalFours = inningsData.batters.reduce((s, b) => s + b.fours, 0);
  const totalSixes = inningsData.batters.reduce((s, b) => s + b.sixes, 0);

  const fallback = {
    innings: inningsData.innings,
    battingTeam: inningsData.battingTeam,
    score: `${inningsData.runs}/${inningsData.wickets} (${inningsData.overs} ov)`,
    highlights: [
      `${inningsData.battingTeam} posted ${inningsData.runs}/${inningsData.wickets} in ${inningsData.overs} overs at a run rate of ${inningsData.runRate}.`,
      topBatter
        ? `Top scorer: ${topBatter.name} smashed ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
        : `Total boundaries hit: ${totalFours} fours and ${totalSixes} sixes.`,
      topBowler
        ? `Pick of the bowlers: ${topBowler.name} finished with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs.`
        : `Extras conceded: ${inningsData.extras.total}.`,
    ],
  };

  if (config.geminiApiKey || config.groqApiKey || config.openrouterApiKey) {
    const sys =
      'Summarize this completed cricket innings in JSON with {"highlights": [string, string, string]} using ONLY the provided stats. Exactly 3 concise bullet highlights.';
    const raw = await callLLM(sys, JSON.stringify(inningsData), 3500);
    if (raw) {
      try {
        const matchJson = raw.match(/\{[\s\S]*\}/);
        if (matchJson) {
          const parsed = JSON.parse(matchJson[0]);
          if (Array.isArray(parsed.highlights) && parsed.highlights.length === 3) {
            return { ...fallback, highlights: parsed.highlights.map(String) };
          }
        }
      } catch {
        // fall back to deterministic grounded highlights
      }
    }
  }

  return fallback;
}

module.exports = {
  generateBallCommentarySync,
  generateBallCommentaryAsync,
  moderateChatMessage,
  answerMatchQuestion,
  generateInningsSummary,
  buildGroundedStats,
};
