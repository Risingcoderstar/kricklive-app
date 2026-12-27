import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

const MATCH_ID = 'demo';
const CACHE_KEY = 'krikbuzz_cached_match_demo';
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
const apiUrl = (path) => `${API_BASE}${path}`;

function ballBadgeText(b) {
  if (b.isWicket) return 'W';
  if (b.extraType === 'wide') return `${b.totalRuns}wd`;
  if (b.extraType === 'noball') return `${b.totalRuns}nb`;
  return String(b.totalRuns);
}

function ballBadgeClass(b) {
  if (b.isWicket) return 'ball-chip wicket';
  if (b.runsBatter === 6) return 'ball-chip six';
  if (b.runsBatter === 4) return 'ball-chip four';
  return 'ball-chip';
}

export default function App() {
  const [scoreboard, setScoreboard] = useState(() => {
    try {
      const cached = localStorage.getItem(CACHE_KEY);
      return cached ? JSON.parse(cached) : null;
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState([]);
  const [summaries, setSummaries] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chatMessages, setChatMessages] = useState([]);
  const [myPredictions, setMyPredictions] = useState([]);

  const [loading, setLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [wsStatus, setWsStatus] = useState('connecting');
  const [errorBanner, setErrorBanner] = useState('');

  const [activeTab, setActiveTab] = useState('feed');
  const [notifEnabled, setNotifEnabled] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted'
  );

  // Auth state
  const [token, setToken] = useState(() => localStorage.getItem('krikbuzz_token') || '');
  const [user, setUser] = useState(() => {
    try {
      const raw = localStorage.getItem('krikbuzz_user');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [authModal, setAuthModal] = useState(null); // 'login' | 'signup' | null
  const [authForm, setAuthForm] = useState({ email: '', password: '', name: '' });
  const [authError, setAuthError] = useState('');

  // Predictions, Chat, Ask state
  const [predStatus, setPredStatus] = useState('');
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState('');
  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);

  const fetchMatchSnapshot = useCallback(async () => {
    try {
      const [matchRes, ballsRes, lbRes, chatRes] = await Promise.all([
        fetch(apiUrl(`/api/matches/${MATCH_ID}`)),
        fetch(apiUrl(`/api/matches/${MATCH_ID}/balls?since=0`)),
        fetch(apiUrl(`/api/matches/${MATCH_ID}/leaderboard`)),
        fetch(apiUrl(`/api/matches/${MATCH_ID}/chat`)),
      ]);
      if (!matchRes.ok) throw new Error('Failed to load match');

      const matchData = await matchRes.json();
      const ballsData = await ballsRes.json();
      const lbData = await lbRes.json();
      const chatData = await chatRes.json();

      setScoreboard(matchData.scoreboard);
      localStorage.setItem(CACHE_KEY, JSON.stringify(matchData.scoreboard));
      setSummaries(matchData.inningsSummaries || []);
      setBalls([...(ballsData.balls || [])].reverse());
      if (ballsData.balls?.length > 0) {
        lastSeqRef.current = ballsData.balls[ballsData.balls.length - 1].seq;
      } else {
        lastSeqRef.current = 0;
      }
      setLeaderboard(lbData.leaderboard || []);
      setChatMessages(chatData.messages || []);
      setErrorBanner('');
      setIsOffline(false);
    } catch {
      setIsOffline(true);
      setErrorBanner('Network unavailable — showing cached scorecard.');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchMyPredictions = useCallback(async () => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/predictions/me`), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setMyPredictions(data.predictions || []);
      }
    } catch {
      // ignore offline
    }
  }, [token]);

  useEffect(() => {
    fetchMatchSnapshot();
  }, [fetchMatchSnapshot]);

  useEffect(() => {
    fetchMyPredictions();
  }, [fetchMyPredictions]);

  // Online/offline listeners
  useEffect(() => {
    const onOnline = () => {
      setIsOffline(false);
      fetchMatchSnapshot();
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [fetchMatchSnapshot]);

  // WebSocket connection with automatic reconnect + since=<seq> replay
  useEffect(() => {
    let closedByUser = false;
    let reconnectTimer = null;

    function connect() {
      const wsBase = import.meta.env.VITE_WS_URL
        ? import.meta.env.VITE_WS_URL.replace(/\/$/, '')
        : API_BASE
          ? API_BASE.replace(/^http/, 'ws')
          : `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}`;
      const url = `${wsBase}/ws?matchId=${MATCH_ID}&since=${lastSeqRef.current}`;
      setWsStatus('connecting');
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsStatus('live');
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg.type === 'ball') {
            if (msg.seq > lastSeqRef.current) {
              lastSeqRef.current = msg.seq;
              setBalls((prev) => [msg, ...prev.filter((b) => b.seq !== msg.seq)].slice(0, 120));
              // Refresh scoreboard & handle wicket push notification
              fetch(apiUrl(`/api/matches/${MATCH_ID}`))
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => {
                  if (d?.scoreboard) {
                    setScoreboard(d.scoreboard);
                    localStorage.setItem(CACHE_KEY, JSON.stringify(d.scoreboard));
                  }
                })
                .catch(() => {});

              if (msg.isWicket && notifEnabled && typeof Notification !== 'undefined') {
                new Notification('WICKET! — Krikbuzz Live', {
                  body: msg.commentary,
                });
              }
            }
          } else if (msg.type === 'commentary_update') {
            setBalls((prev) =>
              prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
            );
          } else if (msg.type === 'chat') {
            setChatMessages((prev) => [...prev.slice(-49), msg.message]);
          } else if (msg.type === 'prediction_result') {
            fetch(apiUrl(`/api/matches/${MATCH_ID}/leaderboard`))
              .then((r) => r.json())
              .then((d) => setLeaderboard(d.leaderboard || []))
              .catch(() => {});
            fetchMyPredictions();
          } else if (msg.type === 'innings_summary') {
            setSummaries((prev) => [...prev.filter((s) => s.innings !== msg.innings), msg.summary]);
          } else if (msg.type === 'match_reset') {
            lastSeqRef.current = 0;
            setBalls([]);
            setSummaries([]);
            fetchMatchSnapshot();
            fetchMyPredictions();
          }
        } catch {
          // ignore malformed WS frames
        }
      };

      ws.onclose = () => {
        if (!closedByUser) {
          setWsStatus('reconnecting');
          reconnectTimer = setTimeout(connect, 1500);
        }
      };
    }

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) wsRef.current.close();
    };
  }, [fetchMatchSnapshot, fetchMyPredictions, notifEnabled]);

  async function toggleWicketNotifications() {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      setNotifEnabled((v) => !v);
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifEnabled(perm === 'granted');
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    setAuthError('');
    const endpoint = apiUrl(authModal === 'signup' ? '/api/auth/signup' : '/api/auth/login');
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authForm),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Authentication failed');
        return;
      }
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('krikbuzz_token', data.token);
      localStorage.setItem('krikbuzz_user', JSON.stringify(data.user));
      setAuthModal(null);
      setAuthForm({ email: '', password: '', name: '' });
    } catch {
      setAuthError('Network error');
    }
  }

  function logout() {
    setToken('');
    setUser(null);
    localStorage.removeItem('krikbuzz_token');
    localStorage.removeItem('krikbuzz_user');
  }

  async function submitPrediction(bucket) {
    if (!token) {
      setAuthModal('login');
      return;
    }
    if (!scoreboard) return;
    setPredStatus('Submitting...');
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/predictions`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: scoreboard.currentInnings,
          over: scoreboard.nextPredictableOver,
          bucket,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredStatus(data.error || 'Prediction failed');
        return;
      }
      setPredStatus(`Locked in "${bucket}" for Over ${scoreboard.nextPredictableOver}!`);
      fetchMyPredictions();
    } catch {
      setPredStatus('Network error submitting prediction');
    }
  }

  async function submitChat(e) {
    e.preventDefault();
    if (!token) {
      setAuthModal('login');
      return;
    }
    const text = chatInput.trim();
    if (!text) return;
    setChatError('');
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/chat`), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error || 'Could not send message');
        return;
      }
      setChatInput('');
    } catch {
      setChatError('Network error sending message');
    }
  }

  async function askMatch(questionText) {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAskLoading(true);
    setAskAnswer('');
    try {
      const res = await fetch(apiUrl(`/api/matches/${MATCH_ID}/ask`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: q }),
      });
      const data = await res.json();
      setAskAnswer(data.answer || data.error || 'No answer available.');
    } catch {
      setAskAnswer('Unable to reach match assistant right now.');
    } finally {
      setAskLoading(false);
    }
  }

  function startVoiceAsk() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setAskAnswer('Voice input is not supported in this browser.');
      return;
    }
    const recognition = new SR();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setAskInput(transcript);
      askMatch(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  async function adminSimulateBall() {
    if (!token) return;
    await fetch(apiUrl(`/api/matches/${MATCH_ID}/simulate`), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
  }

  const activeInn = scoreboard?.activeInnings;
  const currentPredForNextOver = useMemo(() => {
    if (!scoreboard) return null;
    return myPredictions.find(
      (p) => p.innings === scoreboard.currentInnings && p.overNum === scoreboard.nextPredictableOver
    );
  }, [myPredictions, scoreboard]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span>Krikbuzz Live</span>
          <span className="live-pill" aria-live="polite">
            <span className="live-dot" />
            {wsStatus === 'live' ? 'Live' : wsStatus}
          </span>
        </div>
        <div className="topbar-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={toggleWicketNotifications}
            aria-pressed={notifEnabled}
          >
            {notifEnabled ? 'Wicket Alerts: ON' : 'Wicket Alerts'}
          </button>
          {user?.role === 'admin' && (
            <button type="button" className="btn btn-sm btn-primary" onClick={adminSimulateBall}>
              + Ball
            </button>
          )}
          {user ? (
            <button type="button" className="btn btn-sm" onClick={logout}>
              {user.name} (Log out)
            </button>
          ) : (
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setAuthModal('login')}>
              Log in
            </button>
          )}
        </div>
      </header>

      {isOffline && (
        <div className="banner banner-warn" role="status">
          Offline mode — displaying cached scorecard. Live updates will resume when reconnected.
        </div>
      )}
      {errorBanner && !isOffline && (
        <div className="banner banner-error" role="alert">
          {errorBanner}
        </div>
      )}

      <main className="main-container">
        {/* Live Scoreboard */}
        <section className="card scoreboard-hero" aria-label="Live Scoreboard" aria-live="polite">
          {loading && !scoreboard ? (
            <p className="muted">Loading live match centre...</p>
          ) : scoreboard ? (
            <>
              <div className="match-title-row">
                <h1 className="match-title">
                  {scoreboard.title} • {scoreboard.oversLimit} Overs
                </h1>
                {scoreboard.winnerText ? (
                  <span className="meta-pill">{scoreboard.winnerText}</span>
                ) : (
                  <span className="meta-pill">Innings {scoreboard.currentInnings}</span>
                )}
              </div>

              <div className="score-main">
                <div>
                  <span className="score-big">
                    {activeInn ? `${activeInn.battingTeam} ${activeInn.runs}/${activeInn.wickets}` : `${scoreboard.teamA} 0/0`}
                  </span>
                  <span className="score-overs">
                    ({activeInn ? activeInn.overs : '0.0'} ov)
                  </span>
                </div>

                <div className="meta-pills">
                  <span className="meta-pill">CRR: {activeInn ? activeInn.runRate : '0.00'}</span>
                  {scoreboard.target && (
                    <span className="meta-pill">
                      Target: {scoreboard.target} (Need {scoreboard.runsNeeded} off {scoreboard.ballsRemaining}b, RRR {scoreboard.requiredRunRate})
                    </span>
                  )}
                </div>
              </div>

              {activeInn && (
                <div className="players-strip">
                  <div>
                    <div className="muted">Batting</div>
                    {activeInn.batters
                      .filter((b) => !b.isOut)
                      .slice(-2)
                      .map((b) => (
                        <div key={b.name}>
                          <strong>{b.name}{b.name === activeInn.currentStriker ? '*' : ''}</strong>: {b.runs} ({b.balls})
                        </div>
                      ))}
                  </div>
                  <div>
                    <div className="muted">Bowling</div>
                    {activeInn.bowlers
                      .filter((bw) => bw.name === activeInn.currentBowler)
                      .map((bw) => (
                        <div key={bw.name}>
                          <strong>{bw.name}</strong>: {bw.wickets}-{bw.runs} ({bw.overs})
                        </div>
                      ))}
                  </div>
                </div>
              )}

              <div className="recent-balls" aria-label="Recent deliveries">
                <span className="muted">Recent:</span>
                {balls.slice(0, 10).map((b) => (
                  <span key={b.seq} className={ballBadgeClass(b)} title={b.commentary}>
                    {ballBadgeText(b)}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className="muted">No match data available.</p>
          )}
        </section>

        {/* Mobile Tabs */}
        <nav className="mobile-tabs" aria-label="Match sections">
          {[
            ['feed', 'Commentary'],
            ['predict', 'Predict'],
            ['chat', 'Fan Chat'],
            ['ask', 'Ask Match'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`tab-btn ${activeTab === key ? 'active' : ''}`}
              onClick={() => setActiveTab(key)}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Dashboard Grid */}
        <div className="dashboard-grid">
          {/* Commentary Feed + Innings Summaries */}
          <section
            className={`card ${activeTab !== 'feed' ? 'panel-hidden-mobile' : ''}`}
            aria-label="Ball-by-ball commentary"
          >
            <h2 className="section-title">
              Ball-by-Ball
              <span className="muted">Seq #{lastSeqRef.current}</span>
            </h2>

            {summaries.map((sum) => (
              <div key={sum.innings} className="answer-box" style={{ marginBottom: '0.75rem' }}>
                <strong>Innings {sum.innings} Summary — {sum.battingTeam} {sum.score}</strong>
                <ul style={{ margin: '0.4rem 0 0', paddingLeft: '1.1rem' }}>
                  {sum.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            ))}

            {balls.length === 0 ? (
              <p className="muted">Waiting for the first delivery...</p>
            ) : (
              <div className="feed-list">
                {balls.map((b) => (
                  <article key={b.seq} className="feed-item">
                    <span className="feed-over">
                      {b.overNum - 1}.{b.ballInOver}
                    </span>
                    <span className={ballBadgeClass(b)}>{ballBadgeText(b)}</span>
                    <div>{b.commentary}</div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Predictions & Leaderboard */}
          <section
            className={`card ${activeTab !== 'predict' ? 'panel-hidden-mobile' : ''}`}
            aria-label="Over predictions and leaderboard"
          >
            <h2 className="section-title">
              Predict Next Over
              {scoreboard && (
                <span className="muted">
                  Inn {scoreboard.currentInnings} • Over {scoreboard.nextPredictableOver}
                </span>
              )}
            </h2>
            <p className="muted" style={{ marginTop: 0 }}>
              10 pts for exact bucket, 3 pts for adjacent bucket. Locks when the over starts.
            </p>

            {currentPredForNextOver ? (
              <div className="answer-box">
                You predicted <strong>{currentPredForNextOver.bucket}</strong> for Over{' '}
                {currentPredForNextOver.overNum}.
              </div>
            ) : (
              <div className="bucket-grid">
                {['0-5', '6-10', '11+'].map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    className="bucket-btn"
                    onClick={() => submitPrediction(bucket)}
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>
            )}
            {predStatus && <div className="muted">{predStatus}</div>}

            <h3 className="section-title" style={{ marginTop: '1.1rem' }}>
              Leaderboard
            </h3>
            {leaderboard.length === 0 ? (
              <p className="muted">No predictions scored yet.</p>
            ) : (
              <ul className="list-clean">
                {leaderboard.slice(0, 8).map((row, idx) => (
                  <li key={row.userId} className="lb-row">
                    <span>
                      #{idx + 1} {row.name}
                    </span>
                    <strong>{row.points} pts</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Fan Chat + Ask the Match */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <section
              className={`card ${activeTab !== 'chat' ? 'panel-hidden-mobile' : ''}`}
              aria-label="Fan chat"
            >
              <h2 className="section-title">
                Fan Chat
                <span className="muted">AI Moderated</span>
              </h2>
              <div className="chat-box">
                {chatMessages.length === 0 ? (
                  <p className="muted">No chat messages yet. Say hi!</p>
                ) : (
                  chatMessages.map((m) => (
                    <div key={m.id} className="chat-msg">
                      <span className="chat-author">{m.userName}:</span>
                      <span>{m.text}</span>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={submitChat} className="input-row">
                <input
                  type="text"
                  className="input"
                  placeholder={user ? 'Cheer for your team...' : 'Log in to chat...'}
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  aria-label="Chat message"
                />
                <button type="submit" className="btn btn-primary">
                  Send
                </button>
              </form>
              {chatError && <div className="error-text" role="alert">{chatError}</div>}
            </section>

            <section
              className={`card ${activeTab !== 'ask' ? 'panel-hidden-mobile' : ''}`}
              aria-label="Ask the match"
            >
              <h2 className="section-title">
                Ask the Match
                <span className="muted">Grounded AI</span>
              </h2>
              <div className="chip-row">
                {['Who is the top scorer?', 'Current run rate?', 'Most wickets?'].map((q) => (
                  <button
                    key={q}
                    type="button"
                    className="chip-btn"
                    onClick={() => {
                      setAskInput(q);
                      askMatch(q);
                    }}
                  >
                    {q}
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  askMatch();
                }}
                className="input-row"
              >
                <input
                  type="text"
                  className="input"
                  placeholder="Ask about scores, batters, bowlers..."
                  value={askInput}
                  onChange={(e) => setAskInput(e.target.value)}
                  aria-label="Ask a question about the match"
                />
                <button type="button" className="btn" onClick={startVoiceAsk} title="Voice Ask">
                  {listening ? 'Listening...' : 'Voice'}
                </button>
                <button type="submit" className="btn btn-primary" disabled={askLoading}>
                  {askLoading ? '...' : 'Ask'}
                </button>
              </form>
              {askAnswer && (
                <div className="answer-box" aria-live="polite">
                  {askAnswer}
                </div>
              )}
            </section>
          </div>
        </div>
      </main>

      {/* Auth Modal */}
      {authModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Authentication">
          <div className="modal-card">
            <h2 className="section-title">
              {authModal === 'signup' ? 'Create Fan Account' : 'Log In'}
              <button type="button" className="btn btn-sm" onClick={() => setAuthModal(null)}>
                ✕
              </button>
            </h2>
            <form onSubmit={handleAuthSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {authModal === 'signup' && (
                <input
                  type="text"
                  className="input"
                  placeholder="Display name"
                  value={authForm.name}
                  onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  required
                />
              )}
              <input
                type="email"
                className="input"
                placeholder="Email"
                value={authForm.email}
                onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                required
              />
              <input
                type="password"
                className="input"
                placeholder="Password (min 6 chars)"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                required
              />
              {authError && <div className="error-text">{authError}</div>}
              <button type="submit" className="btn btn-primary">
                {authModal === 'signup' ? 'Sign Up' : 'Log In'}
              </button>
            </form>
            <p className="muted" style={{ marginTop: '0.8rem', marginBottom: 0 }}>
              {authModal === 'signup' ? 'Already have an account? ' : 'New fan? '}
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setAuthError('');
                  setAuthModal(authModal === 'signup' ? 'login' : 'signup');
                }}
              >
                {authModal === 'signup' ? 'Log In' : 'Sign Up'}
              </button>
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
