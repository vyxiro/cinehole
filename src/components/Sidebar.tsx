import { useState } from 'react';
import { Home, Info, Search, LayoutGrid, Library, Sun, Moon } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { DisclaimerModal } from './DisclaimerModal';

const DESTINATIONS = [
  { path: '/home', label: 'Home', icon: Home },
  { path: '/search', label: 'Search', icon: Search },
  { path: '/explore', label: 'Discover', icon: LayoutGrid },
  { path: '/library', label: 'Library', icon: Library },
];

export function Sidebar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { state, updateSettings } = useApp();
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const isDark = (state?.settings.theme || 'dark') === 'dark';

  const isActive = (path: string) => {
    if (path === '/home' && location.pathname === '/') return true;
    return location.pathname === path || location.pathname.startsWith(`${path}/`);
  };

  return (
    <>
      <aside className="sidebar-rail" aria-label="Primary Navigation">
        <button
          type="button"
          onClick={() => navigate('/home')}
          title="CineHole"
          style={{
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            padding: 4,
          }}
        >
          <img src="/logo.png" alt="CineHole" width={38} height={38} style={{ objectFit: 'contain', display: 'block' }} />
        </button>

        <nav className="sidebar-nav-list">
          {DESTINATIONS.map(({ path, label, icon: Icon }) => {
            const active = isActive(path);
            return (
              <button
                key={path}
                type="button"
                className={`rail-item${active ? ' active' : ''}`}
                onClick={() => navigate(path)}
                aria-label={label}
              >
                <span className="rail-icon-pill">
                  <Icon size={19} strokeWidth={active ? 2.3 : 1.8} />
                </span>
                <span className="rail-label">{label}</span>
              </button>
            );
          })}
        </nav>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, alignItems: 'center' }}>
          <button
            type="button"
            className="icon-circle"
            onClick={() => void updateSettings({ theme: isDark ? 'light' : 'dark' })}
            title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
            aria-label="Toggle color theme"
          >
            {isDark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            className="icon-circle"
            onClick={() => setDisclaimerOpen(true)}
            title="Disclaimer"
            aria-label="Disclaimer"
          >
            <Info size={16} />
          </button>
        </div>
      </aside>

      <DisclaimerModal open={disclaimerOpen} onClose={() => setDisclaimerOpen(false)} />

      <nav className="bottom-nav" aria-label="Mobile Navigation">
        {DESTINATIONS.map(({ path, label, icon: Icon }) => {
          const active = isActive(path);
          return (
            <button
              key={path}
              type="button"
              className={`bottom-nav-btn${active ? ' active' : ''}`}
              onClick={() => navigate(path)}
              aria-label={label}
            >
              <Icon size={19} strokeWidth={active ? 2.3 : 1.8} />
              <span>{label}</span>
            </button>
          );
        })}
        <button
          type="button"
          className="bottom-nav-btn"
          onClick={() => void updateSettings({ theme: isDark ? 'light' : 'dark' })}
          aria-label="Toggle color theme"
        >
          {isDark ? <Sun size={18} /> : <Moon size={18} />}
          <span>{isDark ? 'Light' : 'Dark'}</span>
        </button>
      </nav>
    </>
  );
}
