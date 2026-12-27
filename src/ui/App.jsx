import { useEffect, useRef, useState } from 'react';
import { requestJson } from './matchApi.js';

const basePanels = [
  { id: 'overview', label: 'Overview' },
  { id: 'predictions', label: 'Predictions' },
  { id: 'leaderboard', label: 'Leaderboard' },
  { id: 'chat', label: 'Fan chat' },
  { id: 'ask', label: 'Ask the match' },
];

export default function App() {
  const feed = useLiveMatch();
  const [activePanel, setActivePanel] = useState('overview');
  const [auth, setAuth] = useState(readSessionAuth);
  const [authOpen, setAuthOpen] = useState(false);
  const panels = auth?.user?.role === 'admin'
    ? [...basePanels, { id: 'admin', label: 'Admin' }]
    : basePanels;

  useEffect(() => {
    if (!authOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setAuthOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [authOpen]);

  function saveAuth(result) {
    const session = { token: result.token, user: result.user };
    window.sessionStorage.setItem('krikbuzz-session', JSON.stringify(session));
    setAuth(session);
    setAuthOpen(false);
  }

  function signOut() {
    window.sessionStorage.removeItem('krikbuzz-session');
    setAuth(null);
    setActivePanel('overview');
  }

  function moveTab(event, index) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? panels.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : panels.length - 1)) % panels.length;
    setActivePanel(panels[nextIndex].id);
    event.currentTarget.parentElement.querySelectorAll('[role="tab"]')[nextIndex]?.focus();
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="Krikbuzz Live home">
          <span className="wordmark-mark" aria-hidden="true">K</span>
          <span>krikbuzz<span className="wordmark-live"> live</span></span>
        </a>
        <div className="topbar-actions">
          <div className={`service-state state-label-${feed.connectionStatus}`} aria-live="polite">
            <span className={`state-dot state-${feed.connectionStatus}`} aria-hidden="true" />
            <span>{connectionLabel(feed.connectionStatus)}</span>
          </div>
          {auth?.user ? (
            <div className="account-control">
              <span className="account-name">{auth.user.name}</span>
              <button className="text-button" type="button" onClick={signOut}>Sign out</button>
            </div>
          ) : (
            <button className="sign-in-button" type="button" onClick={() => setAuthOpen(true)}>Sign in</button>
          )}
        </div>
      </header>

      <main className="workspace-main">
        {feed.loading ? (
          <section className="loading-state" aria-live="polite">
            <span className="loading-mark" aria-hidden="true" />
            <p>Loading match centre</p>
          </section>
        ) : feed.loadError ? (
          <section className="empty-state error-state" role="alert">
            <p className="eyebrow">MATCH CENTRE</p>
            <h1>Score feed unavailable</h1>
            <p>{feed.loadError}</p>
            <button className="action-button" type="button" onClick={feed.retry}>Try again</button>
          </section>
        ) : !feed.match ? (
          <section className="empty-state" aria-live="polite">
            <p className="eyebrow">MATCH CENTRE</p>
            <h1>No live match</h1>
            <p>There is no match available in the live feed right now.</p>
          </section>
        ) : (
          <>
            <section className="match-banner" aria-labelledby="match-heading">
              <div className="match-banner-top">
                <div>
                  <p className="eyebrow">LIVE MATCH CENTRE <span className="eyebrow-slash">/</span> T20</p>
                  <h1 id="match-heading">{feed.match.teams.map((team) => team.name).join(' vs ')}</h1>
                </div>
                <div className="match-badges">
                  <span className="simulation-badge">SIMULATION</span>
                  <span className="cycle-label">CYCLE {feed.match.cycle}</span>
                </div>
              </div>

              <div className="score-grid" aria-live="polite" aria-atomic="false">
                {feed.match.teams.map((team, index) => {
                  const innings = feed.match.innings.find((item) => item.innings === index + 1);
                  return (
                    <section className={`team-score ${index === 0 ? 'team-score-home' : ''}`} key={team.code} aria-label={`${team.name} score`}>
                      <div className="team-heading">
                        <span className="team-code">{team.code}</span>
                        <h2>{team.name}</h2>
                      </div>
                      <div className="score-line">
                        <strong>{innings?.runs ?? 0}<span className="score-divider">/</span>{innings?.wickets ?? 0}</strong>
                        <span className="overs-label">{innings?.overs ?? '0.0'} ov</span>
                      </div>
                      <div className="team-foot">
                        <span>{innings ? `${innings.runRate.toFixed(2)} RUN RATE` : 'INNINGS NOT STARTED'}</span>
                        <span>{innings?.legalBalls ?? 0} LEGAL BALLS</span>
                      </div>
                    </section>
                  );
                })}
              </div>
              <div className="match-ribbon">
                <span className="ribbon-dot" aria-hidden="true" />
                <span>{feed.balls.length ? `Last delivery · ${describeBall(feed.balls.at(-1))}` : 'Waiting for first delivery'}</span>
                <span className="ribbon-sequence">BALL {feed.lastSeq}</span>
              </div>
            </section>

            <nav className="panel-tabs" role="tablist" aria-label="Match centre sections">
              {panels.map((panel, index) => (
                <button
                  key={panel.id}
                  id={`tab-${panel.id}`}
                  className={`panel-tab ${activePanel === panel.id ? 'is-selected' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={activePanel === panel.id}
                  aria-controls={`panel-${panel.id}`}
                  tabIndex={activePanel === panel.id ? 0 : -1}
                  onClick={() => setActivePanel(panel.id)}
                  onKeyDown={(event) => moveTab(event, index)}
                >
                  {panel.label}
                  {panel.id === 'chat' && feed.chatMessages.length > 0 && <span className="tab-count">{feed.chatMessages.length}</span>}
                </button>
              ))}
            </nav>

            <section className="panel-content" id={`panel-${activePanel}`} role="tabpanel" aria-labelledby={`tab-${activePanel}`} tabIndex="0">
              {activePanel === 'overview' && <OverviewPanel match={feed.match} balls={feed.balls} commentaries={feed.commentaries} />}
              {activePanel === 'predictions' && <PredictionsPanel match={feed.match} lastBall={feed.balls.at(-1)} auth={auth} onSignIn={() => setAuthOpen(true)} />}
              {activePanel === 'leaderboard' && <LeaderboardPanel matchId={feed.match.id} liveEntries={feed.leaderboard} />}
              {activePanel === 'chat' && <ChatPanel matchId={feed.match.id} messages={feed.chatMessages} auth={auth} onSignIn={() => setAuthOpen(true)} />}
              {activePanel === 'ask' && <AskPanel matchId={feed.match.id} />}
              {activePanel === 'admin' && <AdminPanel match={feed.match} auth={auth} />}
            </section>
          </>
        )}
      </main>

      <footer className="page-footer">
        <span>KRICKBUZZ LIVE</span>
        <span>REAL-TIME MATCH CENTRE <span className="footer-separator">/</span> INDIA</span>
      </footer>

      {authOpen && <AuthDialog onClose={() => setAuthOpen(false)} onSuccess={saveAuth} />}
    </div>
  );
}

function AdminPanel({ match, auth }) {
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState({ kind: 'idle', text: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    requestJson('/api/admin/overview', { headers: { Authorization: `Bearer ${auth.token}` } })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((error) => {
        if (active) setLoadError(error.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [auth.token, refreshKey]);

  async function advanceDelivery() {
    if (pending || auth?.user?.role !== 'admin') return;
    setPending(true);
    setStatus({ kind: 'loading', text: 'Saving delivery' });
    try {
      const result = await requestJson(`/api/matches/${encodeURIComponent(match.id)}/simulate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({}),
      });
      const ball = result.ball;
      setStatus({
        kind: 'success',
        text: `Saved delivery #${ball.seq} · innings ${ball.innings}, over ${ball.over}.${ball.ball}.`,
      });
    } catch (error) {
      setStatus({ kind: 'error', text: error.message });
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="feature-panel admin-panel" aria-labelledby="admin-heading">
      <div className="section-heading">
        <div><p className="eyebrow">MATCH OPERATIONS</p><h2 id="admin-heading">Admin control room</h2></div>
        <div className="admin-heading-actions">
          <button className="text-button" type="button" onClick={() => setRefreshKey((value) => value + 1)} disabled={loading}>Refresh data</button>
          <span className="admin-role-tag">ADMIN</span>
        </div>
      </div>
      <div className="admin-summary">
        <div><span>Accounts</span><strong>{data?.totals.users ?? '—'}</strong></div>
        <div><span>Fans</span><strong>{data?.totals.fans ?? '—'}</strong></div>
        <div><span>Admins</span><strong>{data?.totals.admins ?? '—'}</strong></div>
        <div><span>Chat messages</span><strong>{data?.totals.messages ?? '—'}</strong></div>
        <div><span>Predictions</span><strong>{data?.totals.predictions ?? '—'}</strong></div>
        <div><span>Scored predictions</span><strong>{data?.totals.scoredPredictions ?? '—'}</strong></div>
      </div>
      <div className="admin-action-card">
        <div>
          <p className="eyebrow">SIMULATOR</p>
          <h3>Advance one delivery</h3>
          <p className="panel-copy">Creates and broadcasts one delivery using the live simulator.</p>
        </div>
        <button className="action-button" type="button" onClick={advanceDelivery} disabled={pending}>
          {pending ? 'Saving delivery' : 'Advance delivery'}
        </button>
      </div>
      {status.text && <p className={`form-message message-${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
      {loading && <p className="panel-state" role="status">Loading account and match records</p>}
      {!loading && loadError && <p className="form-message message-error" role="alert">{loadError}</p>}
      {!loading && data && (
        <div className="admin-record-grid">
          <AdminTable title="Recent accounts" eyebrow="USERS" empty="No accounts have signed up yet." headers={['Account', 'Role', 'Joined']}>
            {data.users.map((user) => <tr key={user.id}><td><strong>{user.name}</strong><small>{user.email}</small></td><td><span className={`admin-record-tag role-${user.role}`}>{user.role}</span></td><td>{formatDateTime(user.createdAt)}</td></tr>)}
          </AdminTable>
          <AdminTable title="Recent chat" eyebrow="FAN CHAT" empty="No chat messages have been saved." headers={['Message', 'Sent']}>
            {data.messages.map((message) => <tr key={message.id}><td><strong>{message.name}</strong><small>{message.text}</small></td><td>{formatDateTime(message.createdAt)}</td></tr>)}
          </AdminTable>
          <AdminTable title="Recent predictions" eyebrow="MATCH PICKS" empty="No predictions have been submitted." headers={['Fan / pick', 'Result']}>
            {data.predictions.map((prediction) => <tr key={prediction.id}><td><strong>{prediction.name}</strong><small>Cycle {prediction.cycle} · innings {prediction.innings} · over {prediction.over} · {prediction.bucket}</small></td><td><span className={`admin-record-tag prediction-${prediction.status}`}>{prediction.status}</span><small>{prediction.status === 'scored' ? `${prediction.scoredRuns} runs · ${prediction.points} pts` : 'Awaiting over result'}</small></td></tr>)}
          </AdminTable>
        </div>
      )}
    </section>
  );
}

function AdminTable({ title, eyebrow, empty, headers, children }) {
  const hasRows = Array.isArray(children) ? children.length > 0 : Boolean(children);
  return (
    <section className="admin-record-section">
      <div className="section-heading"><div><p className="eyebrow">{eyebrow}</p><h3>{title}</h3></div></div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead><tr>{headers.map((header) => <th key={header}>{header}</th>)}</tr></thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {!hasRows && <p className="admin-table-empty">{empty}</p>}
    </section>
  );
}

function OverviewPanel({ match, balls, commentaries }) {
  const currentInnings = balls.at(-1)?.innings ?? match.innings.at(-1)?.innings ?? 1;
  const score = match.innings.find((innings) => innings.innings === currentInnings);
  const recentBalls = balls.slice(-18).reverse();
  const activeBatters = score?.batters.slice(-2) ?? [];
  const activeBowler = score?.bowlers.at(-1);

  return (
    <div className="overview-grid">
      <section className="feed-section" aria-labelledby="feed-heading">
        <div className="section-heading">
          <div><p className="eyebrow">INNINGS {currentInnings}</p><h2 id="feed-heading">Ball-by-ball</h2></div>
          <span className="section-count">{balls.length} DELIVERIES</span>
        </div>
        {recentBalls.length ? (
          <ol className="ball-list" aria-label="Recent deliveries, newest first" aria-live="polite" aria-relevant="additions">
            {recentBalls.map((ball) => (
              <li className="ball-row" key={ball.seq}>
                <span className="ball-over">{ball.over}.{ball.ball}</span>
                <span className={`ball-result ${ball.wicket ? 'result-wicket' : isBoundary(ball) ? 'result-boundary' : ''}`}>
                  {ball.wicket ? 'W' : totalRuns(ball)}
                </span>
                <div className="ball-description">
                  <strong>{describeBall(ball)}</strong>
                  <span>{ball.striker} <span className="muted-separator">·</span> {ball.bowler}</span>
                  {commentaries[ball.seq] && <span className="ball-commentary">{commentaries[ball.seq]}</span>}
                </div>
                <span className="ball-seq">#{ball.seq}</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="panel-empty" role="status"><span className="empty-mark" aria-hidden="true">0</span><p>Ball-by-ball updates will appear here.</p></div>
        )}
      </section>

      <aside className="score-details" aria-label="Player score details">
        <section className="stats-section" aria-labelledby="batting-heading">
          <div className="section-heading compact-heading"><div><p className="eyebrow">AT THE CREASE</p><h2 id="batting-heading">Batting</h2></div></div>
          {activeBatters.length ? (
            <div className="stats-table" role="table" aria-label="Batting figures">
              <div className="stats-head" role="row"><span role="columnheader">BATTER</span><span role="columnheader">R</span><span role="columnheader">B</span><span role="columnheader">4s</span><span role="columnheader">6s</span></div>
              {activeBatters.map((batter) => (
                <div className="stats-row" role="row" key={batter.name}>
                  <span role="cell">{batter.name}{batter.out ? '' : <i className="not-out-mark" aria-label="not out">*</i>}</span>
                  <strong role="cell">{batter.runs}</strong><span role="cell">{batter.balls}</span><span role="cell">{batter.fours}</span><span role="cell">{batter.sixes}</span>
                </div>
              ))}
            </div>
          ) : <p className="inline-empty">No batting figures yet.</p>}
        </section>

        <section className="stats-section" aria-labelledby="bowling-heading">
          <div className="section-heading compact-heading"><div><p className="eyebrow">CURRENT SPELL</p><h2 id="bowling-heading">Bowling</h2></div></div>
          {activeBowler ? (
            <div className="bowler-line">
              <strong>{activeBowler.name}</strong>
              <span>{activeBowler.overs} ov</span>
              <span>{activeBowler.runs} runs</span>
              <b>{activeBowler.wickets}/{activeBowler.runs}</b>
            </div>
          ) : <p className="inline-empty">Bowling figures will appear with the first delivery.</p>}
        </section>

        <section className="innings-note" aria-label="Current innings summary">
          <span className="note-label">RUN RATE</span>
          <strong>{score?.runRate.toFixed(2) ?? '0.00'}</strong>
          <span className="note-subtext">{score?.legalBalls ?? 0} legal balls in innings {currentInnings}</span>
        </section>
      </aside>
    </div>
  );
}

function PredictionsPanel({ match, lastBall, auth, onSignIn }) {
  const [bucket, setBucket] = useState('0-5');
  const [status, setStatus] = useState({ kind: 'idle', text: '' });
  const target = nextPredictionTarget(match, lastBall);
  const nextOver = target?.over ?? lastBall?.over ?? 1;
  const innings = target?.innings ?? lastBall?.innings ?? 1;

  async function submit(event) {
    event.preventDefault();
    if (!target) return;
    if (!auth?.token) {
      onSignIn();
      return;
    }
    setStatus({ kind: 'loading', text: 'Saving prediction' });
    try {
      await requestJson(`/api/matches/${match.id}/predictions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({ innings, over: nextOver, bucket }),
      });
      setStatus({ kind: 'success', text: `Prediction saved for over ${nextOver}.` });
    } catch (error) {
      setStatus({ kind: 'error', text: error.message });
    }
  }

  return (
    <section className="feature-panel" aria-labelledby="predictions-heading">
      <div className="section-heading"><div><p className="eyebrow">YOUR CALL</p><h2 id="predictions-heading">Predict the next over</h2></div><span className="target-over">INNINGS {innings} <b>·</b> OVER {nextOver}</span></div>
      <p className="panel-copy">{target ? 'Choose the total runs scored in the next over.' : 'The final over is still in progress. Predictions reopen when the innings ends.'}</p>
      <form className="prediction-form" onSubmit={submit}>
        <fieldset className="bucket-fieldset">
          <legend>Runs in over {nextOver}</legend>
          <div className="bucket-options">
            {['0-5', '6-10', '11+'].map((option) => (
              <label className={`bucket-option ${bucket === option ? 'is-chosen' : ''}`} key={option}>
                <input type="radio" name="bucket" value={option} checked={bucket === option} onChange={() => setBucket(option)} />
                <span>{option}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="form-footer">
          <p className="form-hint">One prediction per over. It locks when the first ball is delivered.</p>
          <button className="action-button" type="submit" disabled={status.kind === 'loading' || !target}>{!target ? 'Waiting for innings' : auth?.user ? 'Submit prediction' : 'Sign in to predict'}</button>
        </div>
      </form>
      {status.text && <p className={`form-message message-${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
    </section>
  );
}

function LeaderboardPanel({ matchId, liveEntries }) {
  const [entries, setEntries] = useState(liveEntries ?? []);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    requestJson(`/api/matches/${matchId}/leaderboard`)
      .then((result) => {
        if (!active) return;
        setEntries(Array.isArray(result) ? result : result.leaderboard ?? []);
        setStatus('ready');
      })
      .catch((failure) => {
        if (!active) return;
        setError(failure.message);
        setStatus('error');
      });
    return () => { active = false; };
  }, [matchId]);

  useEffect(() => {
    if (liveEntries?.length) {
      setEntries(liveEntries);
      setStatus('ready');
    }
  }, [liveEntries]);

  return (
    <section className="feature-panel" aria-labelledby="leaderboard-heading">
      <div className="section-heading"><div><p className="eyebrow">FAN STANDINGS</p><h2 id="leaderboard-heading">Leaderboard</h2></div><span className="section-count">CYCLE SCORES</span></div>
      {status === 'loading' ? <p className="panel-state" role="status">Loading leaderboard</p>
        : status === 'error' ? <p className="panel-state error-text" role="alert">{error}</p>
          : entries.length ? (
            <ol className="leaderboard-list">
              {entries.map((entry, index) => (
                <li className="leaderboard-row" key={entry.userId ?? entry.id ?? entry.name ?? index}>
                  <span className="leader-rank">{String(index + 1).padStart(2, '0')}</span>
                  <strong>{entry.name ?? entry.user?.name ?? 'Fan'}</strong>
                  <span className="leader-points">{entry.points ?? entry.score ?? 0}<small> PTS</small></span>
                </li>
              ))}
            </ol>
          ) : <div className="panel-empty" role="status"><span className="empty-mark" aria-hidden="true">—</span><p>No scores on the board yet.</p></div>}
    </section>
  );
}

function ChatPanel({ matchId, messages, auth, onSignIn }) {
  const [text, setText] = useState('');
  const [status, setStatus] = useState({ kind: 'idle', text: '' });
  const [history, setHistory] = useState([]);
  const [historyStatus, setHistoryStatus] = useState('loading');
  const [historyError, setHistoryError] = useState('');

  useEffect(() => {
    let active = true;
    requestJson(`/api/matches/${matchId}/chat`)
      .then((result) => {
        if (!active) return;
        setHistory(result.messages ?? []);
        setHistoryStatus('ready');
      })
      .catch((error) => {
        if (!active) return;
        setHistoryError(error.message);
        setHistoryStatus('error');
      });
    return () => { active = false; };
  }, [matchId]);

  const visibleMessages = [...new Map([...history, ...messages].map((message, index) => [
    message.id ?? `${message.userId}-${message.createdAt}-${index}`,
    message,
  ])).values()];

  async function submit(event) {
    event.preventDefault();
    if (!auth?.token) {
      onSignIn();
      return;
    }
    const cleanText = text.trim();
    if (!cleanText) return;
    setStatus({ kind: 'loading', text: 'Sending message' });
    try {
      await requestJson(`/api/matches/${matchId}/chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
        body: JSON.stringify({ text: cleanText }),
      });
      setText('');
      setStatus({ kind: 'success', text: 'Message sent.' });
    } catch (error) {
      setStatus({ kind: 'error', text: error.message });
    }
  }

  return (
    <section className="feature-panel" aria-labelledby="chat-heading">
      <div className="section-heading"><div><p className="eyebrow">FAN CHAT</p><h2 id="chat-heading">The conversation</h2></div><span className="section-count">LIVE</span></div>
      {historyStatus === 'loading' && <p className="panel-state" role="status">Loading fan chat</p>}
      {historyStatus === 'error' && <p className="panel-state error-text" role="alert">{historyError}</p>}
      {historyStatus !== 'loading' && historyStatus !== 'error' && <ol className="chat-list" aria-live="polite" aria-relevant="additions text">
        {visibleMessages.map((message, index) => (
          <li className="chat-message" key={message.id ?? `${message.userId}-${message.createdAt}-${index}`}>
            <span className="chat-avatar" aria-hidden="true">{(message.name ?? 'F').slice(0, 1).toUpperCase()}</span>
            <div><strong>{message.name ?? 'Fan'}</strong><p>{message.text}</p></div>
            {message.createdAt && <time dateTime={message.createdAt}>{formatTime(message.createdAt)}</time>}
          </li>
        ))}
      </ol>}
      {historyStatus === 'ready' && !visibleMessages.length && <div className="panel-empty" role="status"><span className="empty-mark" aria-hidden="true">···</span><p>No fan messages yet.</p></div>}
      <form className="chat-form" onSubmit={submit}>
        <label className="visually-hidden" htmlFor="chat-text">Write a fan chat message</label>
        <input id="chat-text" value={text} onChange={(event) => setText(event.target.value)} maxLength={240} placeholder="Add to the conversation" />
        <button className="action-button" type="submit" disabled={status.kind === 'loading' || !text.trim()}>{auth?.user ? 'Send' : 'Sign in'}</button>
      </form>
      {status.text && <p className={`form-message message-${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
    </section>
  );
}

function AskPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState('idle');
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    const cleanQuestion = question.trim();
    if (!cleanQuestion) return;
    setStatus('loading');
    setError('');
    try {
      const result = await requestJson(`/api/matches/${matchId}/ask`, {
        method: 'POST',
        body: JSON.stringify({ question: cleanQuestion }),
      });
      setAnswer(result.answer);
      setStatus('ready');
    } catch (failure) {
      setError(failure.message);
      setStatus('error');
    }
  }

  return (
    <section className="feature-panel ask-panel" aria-labelledby="ask-heading">
      <div className="section-heading"><div><p className="eyebrow">MATCH DATA, ANSWERED</p><h2 id="ask-heading">Ask the match</h2></div></div>
      <p className="panel-copy">Ask about the score, a player, or what happened in an over.</p>
      <form className="ask-form" onSubmit={submit}>
        <label htmlFor="match-question">Your question</label>
        <textarea id="match-question" rows="3" maxLength="300" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Who has scored the most runs?" />
        <div className="form-footer"><span className="form-hint">{question.length}/300</span><button className="action-button" type="submit" disabled={status === 'loading' || !question.trim()}>{status === 'loading' ? 'Checking match data' : 'Ask'}</button></div>
      </form>
      {status === 'error' && <p className="form-message message-error" role="alert">{error}</p>}
      {answer && <div className="answer-block" role="status"><p className="eyebrow">ANSWER</p><p>{answer}</p></div>}
    </section>
  );
}

function AuthDialog({ onClose, onSuccess }) {
  const dialogRef = useRef(null);
  const [mode, setMode] = useState('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const previousFocus = document.activeElement;
    dialogRef.current?.querySelector('input')?.focus();
    return () => {
      if (previousFocus instanceof HTMLElement && document.contains(previousFocus)) previousFocus.focus();
    };
  }, []);

  function keepFocusInside(event) {
    if (event.key !== 'Tab') return;
    const controls = [...dialogRef.current.querySelectorAll('button:not([disabled]), input:not([disabled])')];
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  async function submit(event) {
    event.preventDefault();
    setPending(true);
    setError('');
    try {
      const payload = { email, password };
      if (mode === 'signup') payload.name = name;
      const result = await requestJson(`/api/auth/${mode}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      onSuccess(result);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="dialog-backdrop">
      <section ref={dialogRef} className="auth-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-title" onKeyDown={keepFocusInside}>
        <div className="dialog-heading"><div><p className="eyebrow">FAN ACCOUNT</p><h2 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Join the match'}</h2></div><button className="close-button" type="button" onClick={onClose} aria-label="Close sign in">×</button></div>
        <div className="auth-switch" role="group" aria-label="Account action">
          <button type="button" aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setError(''); }}>Sign in</button>
          <button type="button" aria-pressed={mode === 'signup'} onClick={() => { setMode('signup'); setError(''); }}>Create account</button>
        </div>
        <form className="auth-form" onSubmit={submit}>
          {mode === 'signup' && <label>Name<input autoComplete="name" required maxLength={80} value={name} onChange={(event) => setName(event.target.value)} /></label>}
          <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label>Password<input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={mode === 'signup' ? 8 : undefined} required value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <p className="form-message message-error" role="alert">{error}</p>}
          <button className="action-button auth-submit" type="submit" disabled={pending}>{pending ? 'Working…' : mode === 'login' ? 'Sign in' : 'Create fan account'}</button>
        </form>
      </section>
    </div>
  );
}

function useLiveMatch() {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [chatMessages, setChatMessages] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [commentaries, setCommentaries] = useState({});
  const lastSeq = useRef(0);

  useEffect(() => {
    let active = true;
    let socket;
    let reconnectTimer;
    let stableTimer;
    let retryCount = 0;
    let matchRequestVersion = 0;
    let messageQueue = Promise.resolve();

    async function refreshMatch() {
      const requestVersion = ++matchRequestVersion;
      const matches = await requestJson('/api/matches');
      if (active && requestVersion === matchRequestVersion) setMatch(matches[0] ?? null);
    }

    async function receiveBall(ball) {
      if (!Number.isSafeInteger(ball.seq) || ball.seq <= lastSeq.current) return;
      while (ball.seq > lastSeq.current + 1) {
        const cursor = lastSeq.current;
        const missed = await requestJson(`/api/matches/${encodeURIComponent(ball.matchId)}/balls?since=${cursor}&limit=500`);
        appendBalls(missed.balls);
        if (!missed.balls.length || lastSeq.current === cursor) break;
      }
      if (ball.seq > lastSeq.current) appendBalls([ball]);
      refreshMatch().catch(() => {});
    }

    function appendBalls(deliveries) {
      const ordered = [...deliveries].sort((left, right) => left.seq - right.seq);
      const unseen = ordered.filter((ball) => ball.seq > lastSeq.current);
      if (!unseen.length) return;
      lastSeq.current = unseen.at(-1).seq;
      setBalls((previous) => [...previous, ...unseen].slice(-1000));
    }

    function connect() {
      if (!active) return;
      setConnectionStatus(retryCount ? 'reconnecting' : 'connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(`${protocol}//${window.location.host}/ws?matchId=demo&since=${lastSeq.current}`);
      socket.onopen = () => {
        if (active) setConnectionStatus('live');
        stableTimer = setTimeout(() => { retryCount = 0; }, 10_000);
      };
      socket.onmessage = (event) => {
        messageQueue = messageQueue.then(async () => {
          let message;
          try { message = JSON.parse(event.data); } catch { return; }
          if (message.type === 'ball') await receiveBall(message);
          if (message.type === 'commentary' && Number.isSafeInteger(message.seq)) {
            setCommentaries((previous) => ({ ...previous, [message.seq]: message.text }));
          }
          if (message.type === 'chat') setChatMessages((previous) => [...previous, message.message ?? message].slice(-100));
          if (message.type === 'leaderboard') setLeaderboard(message.entries ?? []);
        }).catch(() => {});
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        clearTimeout(stableTimer);
        if (!active) return;
        setConnectionStatus('reconnecting');
        const wait = Math.min(30_000, 500 * (2 ** retryCount));
        const jitter = 0.8 + Math.random() * 0.4;
        retryCount += 1;
        reconnectTimer = setTimeout(connect, Math.round(wait * jitter));
      };
    }

    async function load() {
      setLoading(true);
      setLoadError('');
      try {
        await requestJson('/api/health');
        const matches = await requestJson('/api/matches');
        const latestSeq = matches[0]?.lastSeq ?? 0;
        const historySince = Math.max(0, latestSeq - 1000);
        const history = await requestJson(`/api/matches/demo/balls?since=${historySince}&limit=1000`);
        if (!active) return;
        setMatch(matches[0] ?? null);
        appendBalls(history.balls);
        setLoading(false);
        if (matches[0]) connect();
        else setConnectionStatus('offline');
      } catch (error) {
        if (!active) return;
        setLoadError(error.message);
        setLoading(false);
        setConnectionStatus('offline');
      }
    }

    load();
    return () => {
      active = false;
      clearTimeout(reconnectTimer);
      clearTimeout(stableTimer);
      socket?.close();
    };
  }, []);

  function retry() {
    window.location.reload();
  }

  return { match, balls, lastSeq: lastSeq.current, loading, loadError, connectionStatus, chatMessages, leaderboard, commentaries, retry };
}

function readSessionAuth() {
  try {
    const value = window.sessionStorage.getItem('krikbuzz-session');
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function totalRuns(ball) {
  const extras = ball.extras ?? {};
  return ball.runsOffBat + (extras.wides ?? 0) + (extras.noBalls ?? 0) + (extras.byes ?? 0) + (extras.legByes ?? 0);
}

function describeBall(ball) {
  if (ball.wicket) return `Wicket · ${ball.wicket.kind}`;
  const extras = ball.extras ?? {};
  if (extras.wides) return `${extras.wides} wide${extras.wides === 1 ? '' : 's'}`;
  if (extras.noBalls) return `No-ball · ${totalRuns(ball)} run${totalRuns(ball) === 1 ? '' : 's'}`;
  if (extras.byes) return `${extras.byes} bye${extras.byes === 1 ? '' : 's'}`;
  if (extras.legByes) return `${extras.legByes} leg-bye${extras.legByes === 1 ? '' : 's'}`;
  const runs = ball.runsOffBat;
  if (runs === 0) return 'Dot ball';
  if (runs === 4) return 'Four';
  if (runs === 6) return 'Six';
  return `${runs} run${runs === 1 ? '' : 's'}`;
}

function isBoundary(ball) {
  return ball.runsOffBat === 4 || ball.runsOffBat === 6;
}

function connectionLabel(status) {
  if (status === 'live') return 'Live feed';
  if (status === 'reconnecting') return 'Reconnecting';
  if (status === 'offline') return 'Feed offline';
  return 'Connecting';
}

function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function nextPredictionTarget(match, lastBall) {
  if (!lastBall || lastBall.cycle !== match.cycle) return { innings: 1, over: 1 };
  const score = match.innings.find((innings) => innings.innings === lastBall.innings);
  const firstInnings = match.innings.find((innings) => innings.innings === 1);
  const completed = Boolean(score && (
    score.legalBalls >= 120
    || score.wickets >= 10
    || (lastBall.innings === 2 && firstInnings && score.runs > firstInnings.runs)
  ));
  if (completed) {
    return lastBall.innings === 1 ? { innings: 2, over: 1 } : { innings: 1, over: 1 };
  }
  if (lastBall.over === 20) return null;
  return { innings: lastBall.innings, over: Math.min(20, lastBall.over + 1) };
}
