# Krikbuzz Live

Real-time cricket match centre built with **Express + WebSockets (`ws`) + Prisma (`^5.22.0`) + Neon PostgreSQL** on the backend and **React + Vite (PWA)** on the frontend.

---

## Setup

### 1. Backend
```bash
cd Backend
cp .env.example .env
# Fill in your Neon DATABASE_URL and DIRECT_URL in Backend/.env
npm install
npx prisma generate
npx prisma db push
npm run dev
```

### 2. Frontend
```bash
cd Frontend
npm install
npm run dev
```
The Vite dev server runs on `http://localhost:5173` and proxies `/api` and `/ws` to `http://localhost:4000`.

### 3. Production Deployment
- **Backend (Render)**: Uses [Backend/render.yaml](Backend/render.yaml) (`npm install && npx prisma generate` → `npm start`). Set `DATABASE_URL`, `DIRECT_URL`, and `JWT_SECRET`.
- **Frontend (Netlify)**: Uses [netlify.toml](netlify.toml) (`npm run build`, publish `dist`). Set `VITE_API_URL` to your Render backend URL and trigger **Clear cache and deploy site**.

### 4. Tests
```bash
cd Backend
npm test
```

---

## Environment Variables (`.env.example`)

- **Backend**: See [Backend/.env.example](Backend/.env.example)
  - `DATABASE_URL` *(required)*: Neon pooled PostgreSQL connection string
  - `DIRECT_URL` *(required)*: Neon direct PostgreSQL connection string (used by Prisma)
  - `JWT_SECRET` *(recommended)*: Secret for signing 7-day Bearer JWTs
  - `PORT` *(default `4000`)*, `SIMULATOR_INTERVAL_MS` *(default `2500`)*, `DISABLE_SIMULATOR` *(default `false`)*
  - `REDIS_URL` *(optional)*: Enables multi-instance WebSocket pub/sub
  - `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` *(optional)*: Enables live LLM commentary, moderation, and Q&A
- **Frontend**: See [Frontend/.env.example](Frontend/.env.example)
  - `VITE_API_URL` *(optional in dev, required when hosted separately)*: Hosted backend base URL
  - `VITE_WS_URL` *(optional)*: Override WebSocket URL if hosted separately from `VITE_API_URL`

---

## Test Logins

| Role | Email | Password | Capabilities |
| :--- | :--- | :--- | :--- |
| **Admin** (seeded) | `admin@krikbuzz.live` | `admin123` | All fan features + `+ Ball` button / `POST /api/matches/:id/simulate` |
| **Fan** | Sign up via UI or `POST /api/auth/signup` | Any (min 6 chars) | Over predictions, leaderboard, moderated fan chat |

---

## Feature Status

| ID | Feature | Status | Implementation |
| :--- | :--- | :--- | :--- |
| **M1** | Auth & server-enforced roles (`fan`, `admin`) | Implemented | `Backend/src/auth.js` |
| **M2** | Sequenced live feed & legal-ball scorecard | Implemented | `Backend/src/scorecard.js`, `Backend/src/simulator.js` |
| **M3** | Sub-second WebSocket fan-out & `since=<seq>` replay | Implemented | `Backend/src/wsHub.js` (verified with 50 concurrent WS clients) |
| **M4** | Over predictions (`0-5`, `6-10`, `11+`), locking, `10`/`3`/`0` scoring, leaderboard | Implemented | `Backend/src/app.js`, `Backend/src/simulator.js` |
| **M5** | Realtime fan chat, 5 msgs/10s rate limit (`429`), AI moderation (`422`) | Implemented | `Backend/src/app.js`, `Backend/src/ai.js` |
| **M6** | Non-blocking 1-line commentary + grounded "Ask the match" with refusals | Implemented | `Backend/src/ai.js` |
| **M7** | Mobile-first responsive UI, loading/empty/error states, accessibility | Implemented | `Frontend/src/App.jsx`, `Frontend/src/index.css` |
| **G1** | Horizontal WS scaling via Redis Pub/Sub (`REDIS_URL`) | Implemented | `Backend/src/pubsub.js` |
| **G2** | AI innings summary with 3 highlights at innings end | Implemented | `Backend/src/ai.js`, `Backend/src/simulator.js` |
| **Bonus** | Wicket push notifications, offline PWA scorecard, Voice "Ask the match" | Implemented | `Frontend/public/sw.js`, `Frontend/public/manifest.webmanifest`, `Frontend/src/App.jsx` |

---

## AI Usage Log

All AI features live in [Backend/src/ai.js](Backend/src/ai.js) and support **Gemini**, **Groq**, or **OpenRouter** with deterministic grounded fallbacks when no API key is configured:

1. **Non-blocking Ball Commentary (`generateBallCommentarySync` / `generateBallCommentaryAsync`)**:
   - Immediately generates a grounded one-line description from the ball's fields so the live feed is never delayed.
   - If an LLM key is set, asynchronously enriches commentary in the background and pushes a `commentary_update` WS event.
2. **Chat Moderation (`moderateChatMessage`)**:
   - Runs a fast regex/lexicon check plus an optional LLM moderation check (`ALLOW` / `BLOCK`) and rejects abusive messages with HTTP `422`.
3. **Grounded Match Q&A (`answerMatchQuestion`)**:
   - Aggregates exact stats (`buildGroundedStats`) from Neon PostgreSQL (`balls` + `computeScorecard`) and instructs the LLM to answer using **only** that JSON—never inventing numbers and refusing unanswerable topics (weather, pitch, salaries, future outcomes).
4. **Innings Summaries (`generateInningsSummary`)**:
   - Produces 3 grounded highlights (score/run rate, top batter, top bowler) when an innings ends.
