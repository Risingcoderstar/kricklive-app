const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { computeScorecard } = require('./scorecard');
const { createAuthHandlers } = require('./auth');
const { moderateChatMessage, answerMatchQuestion } = require('./ai');

const VALID_BUCKETS = new Set(['0-5', '6-10', '11+']);

function createApp({ prisma, config, wsHub, simulator }) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const { requireAuth, requireAdmin, signupUser, loginUser } = createAuthHandlers(
    prisma,
    config.jwtSecret
  );

  // Sliding window rate limiter for fan chat: 5 messages per 10 seconds per user
  const chatRateBuckets = new Map(); // userId -> number[] timestamps

  function isChatRateLimited(userId) {
    const now = Date.now();
    const windowMs = 10_000;
    const prev = (chatRateBuckets.get(userId) || []).filter((ts) => now - ts < windowMs);
    chatRateBuckets.set(userId, prev);
    return prev.length >= 5;
  }

  function recordChatTimestamp(userId) {
    const prev = chatRateBuckets.get(userId) || [];
    prev.push(Date.now());
    chatRateBuckets.set(userId, prev);
  }

  // Health
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // Auth
  app.post('/api/auth/signup', async (req, res, next) => {
    try {
      const result = await signupUser(req.body || {});
      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/auth/login', async (req, res, next) => {
    try {
      const result = await loginUser(req.body || {});
      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.status(result.status).json(result.data);
    } catch (err) {
      next(err);
    }
  });

  // Matches list
  app.get('/api/matches', async (req, res, next) => {
    try {
      const matches = await prisma.match.findMany({ orderBy: { createdAt: 'asc' } });
      const enriched = await Promise.all(
        matches.map(async (m) => {
          const balls = await prisma.ball.findMany({
            where: { matchId: m.id },
            orderBy: { seq: 'asc' },
          });
          return {
            ...m,
            scoreboard: computeScorecard(m, balls),
          };
        })
      );
      res.json({ matches: enriched });
    } catch (err) {
      next(err);
    }
  });

  // Match detail + full scoreboard
  app.get('/api/matches/:id', async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const [balls, summaries] = await Promise.all([
        prisma.ball.findMany({ where: { matchId: match.id }, orderBy: { seq: 'asc' } }),
        prisma.inningsSummary.findMany({ where: { matchId: match.id }, orderBy: { innings: 'asc' } }),
      ]);

      res.json({
        match,
        scoreboard: computeScorecard(match, balls),
        inningsSummaries: summaries.map((s) => JSON.parse(s.summaryJson)),
      });
    } catch (err) {
      next(err);
    }
  });

  // Balls replay endpoint: GET /api/matches/:id/balls?since=<seq>
  app.get('/api/matches/:id/balls', async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const sinceRaw = parseInt(String(req.query.since || '0'), 10);
      const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : 0;

      const balls = await prisma.ball.findMany({
        where: { matchId: match.id, seq: { gt: since } },
        orderBy: { seq: 'asc' },
      });

      res.json({ balls });
    } catch (err) {
      next(err);
    }
  });

  // Predictions: POST /api/matches/:id/predictions {innings, over, bucket}
  app.post('/api/matches/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await prisma.match.findUnique({ where: { id: matchId } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const innings = parseInt(String(req.body?.innings), 10);
      const over = parseInt(String(req.body?.over), 10);
      const bucket = String(req.body?.bucket || '');

      if (![1, 2].includes(innings) || !Number.isFinite(over) || over < 1 || over > match.oversLimit) {
        return res.status(400).json({ error: 'Invalid innings or over number' });
      }
      if (!VALID_BUCKETS.has(bucket)) {
        return res.status(400).json({ error: 'Bucket must be 0-5, 6-10, or 11+' });
      }

      if (match.status === 'completed' || innings < match.currentInnings) {
        return res.status(409).json({ error: 'Predictions are locked for completed innings' });
      }

      // Locked as soon as any ball in that over has been bowled
      const overStarted = await prisma.ball.findFirst({
        where: { matchId, innings, overNum: over },
      });
      if (overStarted) {
        return res.status(409).json({ error: `Over ${over} has already started; predictions are locked` });
      }

      const existing = await prisma.prediction.findUnique({
        where: {
          matchId_userId_innings_overNum: {
            matchId,
            userId: req.user.id,
            innings,
            overNum: over,
          },
        },
      });
      if (existing) {
        return res.status(409).json({ error: 'You already predicted this over' });
      }

      const prediction = await prisma.prediction.create({
        data: {
          matchId,
          userId: req.user.id,
          innings,
          overNum: over,
          bucket,
        },
      });

      res.status(201).json({ prediction });
    } catch (err) {
      next(err);
    }
  });

  // Get current user's predictions for a match
  app.get('/api/matches/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const predictions = await prisma.prediction.findMany({
        where: { matchId: req.params.id, userId: req.user.id },
        orderBy: [{ innings: 'desc' }, { overNum: 'desc' }],
      });
      res.json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  // Leaderboard: GET /api/matches/:id/leaderboard
  app.get('/api/matches/:id/leaderboard', async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const predictions = await prisma.prediction.findMany({
        where: { matchId: match.id },
        include: { user: { select: { id: true, name: true } } },
      });

      const byUser = new Map();
      for (const p of predictions) {
        if (!byUser.has(p.userId)) {
          byUser.set(p.userId, {
            userId: p.userId,
            name: p.user.name,
            points: 0,
            correctCount: 0,
            totalPredictions: 0,
          });
        }
        const entry = byUser.get(p.userId);
        entry.totalPredictions += 1;
        entry.points += p.pointsAwarded;
        if (p.pointsAwarded === 10) entry.correctCount += 1;
      }

      const leaderboard = Array.from(byUser.values()).sort(
        (a, b) => b.points - a.points || b.correctCount - a.correctCount || a.name.localeCompare(b.name)
      );

      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  // Fan chat history
  app.get('/api/matches/:id/chat', async (req, res, next) => {
    try {
      const messages = await prisma.chatMessage.findMany({
        where: { matchId: req.params.id },
        orderBy: { id: 'desc' },
        take: 50,
      });
      res.json({ messages: messages.reverse() });
    } catch (err) {
      next(err);
    }
  });

  // Fan chat post: rate limit (5 per 10s) + AI moderation (HTTP 422 on abuse)
  app.post('/api/matches/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      if (isChatRateLimited(req.user.id)) {
        return res.status(429).json({ error: 'Rate limit exceeded: max 5 messages per 10 seconds' });
      }

      const text = String(req.body?.text || '').trim();
      const mod = await moderateChatMessage(text);
      if (!mod.allowed) {
        return res.status(422).json({ error: mod.reason || 'Message blocked by moderation' });
      }

      recordChatTimestamp(req.user.id);

      const message = await prisma.chatMessage.create({
        data: {
          matchId: match.id,
          userId: req.user.id,
          userName: req.user.name,
          text,
        },
      });

      await wsHub.publishEvent({ type: 'chat', matchId: match.id, message });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  // Ask the match: POST /api/matches/:id/ask {question} -> {answer}
  app.post('/api/matches/:id/ask', async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const question = String(req.body?.question || '').trim();
      if (!question) return res.status(400).json({ error: 'Question is required' });

      const balls = await prisma.ball.findMany({
        where: { matchId: match.id },
        orderBy: { seq: 'asc' },
      });
      const scorecard = computeScorecard(match, balls);
      const answer = await answerMatchQuestion(question, match, scorecard, balls);

      res.json({ answer });
    } catch (err) {
      next(err);
    }
  });

  // Admin simulate: POST /api/matches/:id/simulate
  app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, async (req, res, next) => {
    try {
      const match = await prisma.match.findUnique({ where: { id: req.params.id } });
      if (!match) return res.status(404).json({ error: 'Match not found' });

      const result = await simulator.triggerBall(match.id, req.body || {});
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Serve built Frontend (if present) for single-port production runs
  const frontendDist = path.join(__dirname, '..', '..', 'Frontend', 'dist');
  if (fs.existsSync(frontendDist)) {
    app.use(express.static(frontendDist));
    app.get(/^(?!\/api|\/ws).*/, (req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use((err, req, res, next) => {
    console.error('[API Error]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
