import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Bookmark, History, Trash2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { ContinueWatchingCard, MediaCard } from '../components/MediaRow';
import type { MediaItem } from '../types';

export function LibraryPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const initialTab = params.get('tab') === 'history' ? 'history' : 'bookmarks';
  const [tab, setTab] = useState<'bookmarks' | 'history'>(initialTab);
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const { state, removeHistoryItem, clearHistory, toggleBookmark } = useApp();

  const openDetails = (item: MediaItem) => {
    navigate(`/details/${encodeURIComponent(item.id)}`, { state: { item } });
  };

  const bookmarks = (state?.bookmarks || []).filter(
    (b) => typeFilter === 'all' || b.type === typeFilter,
  );
  const history = (state?.history || []).filter(
    (h) => typeFilter === 'all' || h.item.type === typeFilter,
  );

  return (
    <div className="page-pad">
      <header className="top-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700 }}>Library</h1>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className={`pill-btn${tab === 'bookmarks' ? ' primary' : ''}`}
              onClick={() => {
                setTab('bookmarks');
                setParams({});
              }}
            >
              <Bookmark size={15} /> Bookmarks ({state?.bookmarks.length || 0})
            </button>
            <button
              type="button"
              className={`pill-btn${tab === 'history' ? ' primary' : ''}`}
              onClick={() => {
                setTab('history');
                setParams({ tab: 'history' });
              }}
            >
              <History size={15} /> History ({state?.history.length || 0})
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {(['all', 'movie', 'series', 'anime'] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`pill-btn${typeFilter === t ? ' primary' : ''}`}
              style={{ padding: '6px 12px', fontSize: 13, textTransform: 'capitalize' }}
              onClick={() => setTypeFilter(t)}
            >
              {t}
            </button>
          ))}
          {tab === 'history' && history.length > 0 && (
            <button type="button" className="pill-btn" onClick={() => void clearHistory()}>
              <Trash2 size={14} /> Clear History
            </button>
          )}
        </div>
      </header>

      {tab === 'bookmarks' &&
        (bookmarks.length === 0 ? (
          <div className="panel" style={{ padding: 42, textAlign: 'center', color: 'var(--text-muted)' }}>
            No bookmarked titles yet. Save movies, shows, or anime from any details page.
          </div>
        ) : (
          <div className="media-grid">
            {bookmarks.map((item) => (
              <div key={item.id} style={{ position: 'relative' }}>
                <MediaCard item={item} onClick={openDetails} />
                <button
                  type="button"
                  onClick={() => void toggleBookmark(item)}
                  title="Remove bookmark"
                  className="icon-circle"
                  style={{
                    position: 'absolute',
                    top: 8,
                    left: 8,
                    width: 28,
                    height: 28,
                    zIndex: 4,
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        ))}

      {tab === 'history' &&
        (history.length === 0 ? (
          <div className="panel" style={{ padding: 42, textAlign: 'center', color: 'var(--text-muted)' }}>
            Nothing in your watch history yet. Start watching a title to track resume progress here.
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14 }}>
            {history.map((h) => (
              <ContinueWatchingCard
                key={h.id}
                entry={h}
                onOpen={openDetails}
                onRemove={(id) => void removeHistoryItem(id)}
              />
            ))}
          </div>
        ))}
    </div>
  );
}
