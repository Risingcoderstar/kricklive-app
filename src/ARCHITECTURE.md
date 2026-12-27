# Krikbuzz Live — Architecture

## 1. System Diagram

```mermaid
flowchart TD
  Client["Mobile / Desktop PWA (React + Vite)"]
  API["Express REST API (/api/*)"]
  WS["WebSocket Hub (/ws?matchId&since)"]
  Sim["Ball Simulator (2.5s loop for demo)"]
  AI["AI Service (Commentary, Moderation, Q&A, Summaries)"]
  PubSub["Pub/Sub (Redis when REDIS_URL set, else EventEmitter)"]
  DB[("Neon PostgreSQL (Prisma 5.22.0)")]

  Client -- "HTTP (Auth, Predict, Chat, Ask)" --> API
  Client <-- "WebSocket (Live + Replay)" --> WS
  API --> DB
  API --> AI
  API -- "publish chat" --> PubSub
  Sim -- "save ball / score predictions" --> DB
  Sim -- "non-blocking commentary" --> AI
  Sim -- "publish ball / summary" --> PubSub
  PubSub --> WS
  WS -- "replay seq > since" --> DB
```

### Reconnect Replay Sequence

```mermaid
sequenceDiagram
  participant Fan as Browser (lastSeq=12)
  participant Hub as wsHub (/ws)
  participant DB as Neon PostgreSQL

  Fan->>Hub: Connect /ws?matchId=demo&since=12
  Hub->>DB: SELECT balls WHERE seq > 12 ORDER BY seq ASC
  Note over Hub: Any live ball arriving now goes to _liveBuffer
  DB-->>Hub: Balls 13, 14
  Hub-->>Fan: ball (seq 13), ball (seq 14)
  Hub-->>Fan: Flush _liveBuffer (seq > 14)
  Hub-->>Fan: synced (lastSeq=14)
```

---

## 2. Data Model (`Backend/prisma/schema.prisma`)

```mermaid
erDiagram
  User ||--o{ Prediction : submits
  User ||--o{ ChatMessage : posts
  Match ||--o{ Ball : has
  Match ||--o{ Prediction : receives
  Match ||--o{ ChatMessage : hosts
  Match ||--o{ InningsSummary : generates

  User {
    string id PK
    string email UK
    string passwordHash
    string name
    string role
  }
  Match {
    string id PK
    string title
    string teamA
    string teamB
    int oversLimit
    string status
    int currentInnings
    int target
  }
  Ball {
    int id PK
    string matchId FK
    int seq
    int innings
    int overNum
    int ballInOver
    boolean isLegal
    int totalRuns
    boolean isWicket
    string commentary
  }
  Prediction {
    int id PK
    string matchId FK
    string userId FK
    int innings
    int overNum
    string bucket
    int pointsAwarded
    boolean resolved
  }
  ChatMessage {
    int id PK
    string matchId FK
    string userId FK
    string userName
    string text
  }
  InningsSummary {
    int id PK
    string matchId FK
    int innings
    string summaryJson
  }
```

- **Unique Constraints**:
  - `Ball`: `@@unique([matchId, seq])` guarantees a strict, gap-free delivery order per match.
  - `Prediction`: `@@unique([matchId, userId, innings, overNum])` enforces one prediction per fan per over at the database level.
  - `InningsSummary`: `@@unique([matchId, innings])` stores one 3-highlight summary per completed innings.

---

## 3. Key Trade-offs & Scaling

| Decision | Trade-off | Rationale |
| :--- | :--- | :--- |
| **Native `ws` + `since=<seq>` replay** vs Socket.IO rooms | Slightly more custom reconnect code | Lightweight framing, standard `?since=<seq>` URL contract, deterministic DB replay + `_liveBuffer` deduplication. |
| **Sync grounded commentary + async LLM enrichment** vs waiting for LLM | Initial ball uses template when LLM is slow | Guarantees the live ball feed is never blocked by external LLM latency. |
| **Scorecard computed from `balls`** vs mutable `scoreboard` column | Scans match balls on read | Single source of truth—wides, no-balls, strike rates, and economy can never drift out of sync with deliveries. |
| **Neon `DATABASE_URL` (pooled) + `DIRECT_URL`** | Two env vars required | Prevents connection exhaustion at runtime while allowing Prisma schema pushes/migrations over direct TLS. |
| **Redis Pub/Sub (`REDIS_URL`) with `EventEmitter` fallback** | Extra infra only when scaling out | Runs zero-dependency on a single instance, and scales horizontally across multiple WS instances with one env var. |

### What Breaks First at 100,000 Fans?
1. **Single-node WebSocket fan-out**: One Node process hits socket/CPU serialization limits broadcasting to 100k connections. **Fix**: Scale multiple WS gateway instances behind a load balancer using Redis Pub/Sub (`REDIS_URL`).
2. **Repeated DB reads on `GET /api/matches/:id`**: Re-querying all `balls` for every fan who refreshes or reconnects saturates PostgreSQL. **Fix**: Cache the computed `scoreboard` and recent balls in Redis/edge cache, invalidating only on new `seq`.
