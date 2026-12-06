import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { Sidebar } from './components/Sidebar';
import { ToastOverlay } from './components/ToastOverlay';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { ExplorePage } from './pages/ExplorePage';
import { LibraryPage } from './pages/LibraryPage';
import { DetailsPage } from './pages/DetailsPage';
import { PlayerPage } from './pages/PlayerPage';

const HUMAN_LOCAL_KEY = 'cinehole_human_verified_v1';

function BotProtectionGate({ onVerified }: { onVerified: () => void }) {
  const [status, setStatus] = useState<'checking' | 'ready' | 'error'>('checking');
  const [challenge, setChallenge] = useState<{ a: number; b: number; ts: string; sig: string } | null>(null);

  const runCheck = async (manual = false) => {
    setStatus('checking');
    try {
      const ch =
        challenge ||
        (await fetch('/api/bot-challenge').then((r) => {
          if (!r.ok) throw new Error('Challenge unavailable');
          return r.json();
        }));
      if (!challenge) setChallenge(ch);
      if (!manual) await new Promise((r) => setTimeout(r, 420));
      const res = await fetch('/api/verify-human', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...ch, answer: Number(ch.a) + Number(ch.b) }),
      });
      if (!res.ok) throw new Error('Verification failed');
      try {
        localStorage.setItem(HUMAN_LOCAL_KEY, '1');
      } catch {
        // ignore
      }
      setStatus('ready');
      onVerified();
    } catch {
      setStatus('error');
    }
  };

  useEffect(() => {
    void runCheck(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--bg)' }}>
      <div
        className="panel"
        style={{
          maxWidth: 420,
          width: '100%',
          textAlign: 'center',
          padding: 32,
          borderRadius: 20,
        }}
      >
        <img src="/logo.png" alt="CineHole" width={82} height={82} style={{ marginBottom: 14, objectFit: 'contain' }} />
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <ShieldCheck size={20} style={{ color: '#10b981' }} />
          <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800 }}>Security Check</h2>
        </div>
        <p style={{ margin: '0 0 18px', fontSize: 13.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          {status === 'checking'
            ? 'Checking your browser to protect stream speed from automated bots...'
            : 'Click below to confirm you are a real visitor and enter CineHole.'}
        </p>
        <button
          type="button"
          className="pill-btn primary"
          style={{ width: '100%', justifyContent: 'center', padding: '11px 18px' }}
          disabled={status === 'checking'}
          onClick={() => void runCheck(true)}
        >
          {status === 'checking' ? 'Verifying Browser...' : 'Enter CineHole'}
        </button>
      </div>
    </div>
  );
}

function AppRoutes() {
  const { state, loading } = useApp();
  const defaultLanding = state?.settings.defaultHomeScreen || '/home';
  const [humanOk, setHumanOk] = useState<boolean>(() => {
    try {
      return localStorage.getItem(HUMAN_LOCAL_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if ((state as (typeof state & { humanVerified?: boolean }) | null)?.humanVerified) {
      setHumanOk(true);
      try {
        localStorage.setItem(HUMAN_LOCAL_KEY, '1');
      } catch {
        // ignore
      }
    }
  }, [state]);

  if (loading && !state) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <img src="/logo.png" alt="CineHole" width={88} height={88} style={{ marginBottom: 12, objectFit: 'contain' }} />
          <div style={{ fontWeight: 700, fontSize: 18 }}>Loading CineHole...</div>
        </div>
      </div>
    );
  }

  if (!humanOk) {
    return <BotProtectionGate onVerified={() => setHumanOk(true)} />;
  }

  return (
    <div className="app-shell">
      <Sidebar />
      <main className="main-viewport">
        <Routes>
          <Route path="/" element={<Navigate to={defaultLanding} replace />} />
          <Route path="/home" element={<HomePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/explore" element={<ExplorePage />} />
          <Route path="/library" element={<LibraryPage />} />
          <Route path="/details/:id" element={<DetailsPage />} />
          <Route path="/watch" element={<PlayerPage />} />
          <Route path="*" element={<Navigate to="/home" replace />} />
        </Routes>
      </main>
      <ToastOverlay />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppProvider>
        <AppRoutes />
      </AppProvider>
    </BrowserRouter>
  );
}
