import { useEffect, useState } from 'react';

export default function App() {
  const [serviceStatus, setServiceStatus] = useState('checking');

  useEffect(() => {
    let active = true;
    fetch('/api/health')
      .then((response) => {
        if (!response.ok) throw new Error('Health check failed');
        return response.json();
      })
      .then((health) => {
        if (active) setServiceStatus(health.status === 'ok' ? 'online' : 'offline');
      })
      .catch(() => {
        if (active) setServiceStatus('offline');
      });
    return () => { active = false; };
  }, []);

  return (
    <main className="match-centre">
      <header className="topbar">
        <a className="wordmark" href="/" aria-label="Krikbuzz Live home">
          <span className="wordmark-mark" aria-hidden="true">K</span>
          <span>krikbuzz<span className="wordmark-live"> live</span></span>
        </a>
        <div className="service-state" aria-live="polite">
          <span className={`state-dot state-${serviceStatus}`} aria-hidden="true" />
          <span>{serviceStatus === 'checking' ? 'Connecting' : serviceStatus === 'online' ? 'Service online' : 'Connection unavailable'}</span>
        </div>
      </header>

      <section className="empty-match" aria-labelledby="match-title">
        <div className="section-index"><span>01</span><span className="index-rule" /></div>
        <p className="eyebrow">LIVE MATCH CENTRE</p>
        <h1 id="match-title">Cricket, in<br /><span>the moment.</span></h1>
        <p className="intro">The match centre is coming online. Live scores and ball-by-ball updates will appear here as soon as the first match is available.</p>
        <div className="match-status" role="status" aria-live="polite">
          <span className="status-symbol" aria-hidden="true">—</span>
          <span>No live match</span>
          <span className="status-divider" aria-hidden="true" />
          <span className="status-muted">Waiting for the feed</span>
        </div>
      </section>

      <footer className="page-footer">
        <span>KRICKBUZZ LIVE</span>
        <span>MATCH CENTRE <span className="footer-separator">/</span> INDIA</span>
      </footer>
    </main>
  );
}