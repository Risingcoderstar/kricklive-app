const { WebSocketServer, WebSocket } = require('ws');
const url = require('url');

/**
 * Create WebSocket hub at /ws?matchId=<id>&since=<seq>.
 * Guarantees:
 * - Reconnecting client sends since=<seq> and receives every missed ball in strict seq order
 *   before any live balls, with zero duplicates and zero gaps.
 * - Fans out every live event to all connected clients of that match within < 1s.
 */
function createWsHub({ server, prisma, pubsub }) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const matchClients = new Map(); // matchId -> Set<ws>

  function addClient(matchId, ws) {
    if (!matchClients.has(matchId)) {
      matchClients.set(matchId, new Set());
    }
    matchClients.get(matchId).add(ws);
  }

  function removeClient(matchId, ws) {
    const set = matchClients.get(matchId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) matchClients.delete(matchId);
    }
  }

  function sendJson(ws, data) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  // Subscribe to pub/sub broadcast channel for match events
  pubsub.subscribe('match:events', (event) => {
    if (!event || !event.matchId) return;
    const clients = matchClients.get(event.matchId);
    if (!clients || clients.size === 0) return;

    const serialized = JSON.stringify(event);
    for (const ws of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;

      if (event.type === 'ball') {
        if (!ws._replayDone) {
          // Buffer live balls until DB replay finishes to preserve strict seq order
          ws._liveBuffer.push(event);
          continue;
        }
        if (event.seq <= ws._lastSentSeq) {
          continue; // Deduplicate
        }
        ws._lastSentSeq = event.seq;
      }
      ws.send(serialized);
    }
  });

  wss.on('connection', async (ws, req) => {
    const parsed = url.parse(req.url, true);
    const matchId = String(parsed.query.matchId || 'demo');
    const sinceRaw = parseInt(String(parsed.query.since || '0'), 10);
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? sinceRaw : 0;

    ws._matchId = matchId;
    ws._lastSentSeq = since;
    ws._replayDone = false;
    ws._liveBuffer = [];

    addClient(matchId, ws);

    ws.on('close', () => {
      removeClient(matchId, ws);
    });

    ws.on('error', () => {
      removeClient(matchId, ws);
    });

    try {
      // Replay missed balls in strict seq order
      const missedBalls = await prisma.ball.findMany({
        where: { matchId, seq: { gt: since } },
        orderBy: { seq: 'asc' },
      });

      for (const ball of missedBalls) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (ball.seq > ws._lastSentSeq) {
          sendJson(ws, { type: 'ball', ...ball });
          ws._lastSentSeq = ball.seq;
        }
      }

      // Flush any live balls that arrived during async replay
      ws._liveBuffer.sort((a, b) => a.seq - b.seq);
      for (const buffered of ws._liveBuffer) {
        if (ws.readyState !== WebSocket.OPEN) break;
        if (buffered.seq > ws._lastSentSeq) {
          sendJson(ws, buffered);
          ws._lastSentSeq = buffered.seq;
        }
      }
      ws._liveBuffer = [];
      ws._replayDone = true;

      sendJson(ws, { type: 'synced', matchId, lastSeq: ws._lastSentSeq });
    } catch (err) {
      ws._replayDone = true;
      sendJson(ws, { type: 'error', message: 'Failed to replay missed balls' });
    }
  });

  async function publishEvent(event) {
    await pubsub.publish('match:events', event);
  }

  return {
    wss,
    publishEvent,
    getClientCount(matchId) {
      return matchClients.get(matchId)?.size || 0;
    },
    close() {
      wss.close();
    },
  };
}

module.exports = { createWsHub };
