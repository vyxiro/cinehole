import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search as SearchIcon, Loader2, X, Zap } from 'lucide-react';
import {
  godSpeedApi,
  normalizeAnilistItem,
  normalizeExtensionItem,
  normalizeStremioMeta,
  type FastSearchSection,
} from '../api/client';
import { filterAndRankWithWasm } from '../lib/wasmEngine';
import type { MediaItem } from '../types';
import { MediaRow } from '../components/MediaRow';

interface SearchSectionView {
  source: string;
  kind: FastSearchSection['kind'];
  badge?: string;
  items: MediaItem[];
}

type SearchTypeFilter = 'all' | 'movie' | 'series' | 'anime';

function mapFastSections(raw: FastSearchSection[]): SearchSectionView[] {
  const out: SearchSectionView[] = [];
  for (const sec of raw) {
    let items: MediaItem[] = [];
    if (sec.kind === 'imdb' || sec.kind === 'cinemeta') {
      const mUrl = 'https://v3-cinemeta.strem.io/manifest.json';
      items = sec.items.map((m) => normalizeStremioMeta({ ...m, type: m.type || sec.metaType }, mUrl));
    } else if (sec.kind === 'anilist') {
      items = sec.items.map((m) => normalizeAnilistItem(m));
    } else if (sec.kind === 'extension' && sec.packageName) {
      items = sec.items.map((m) => normalizeExtensionItem(m, sec.packageName!));
    }
    if (items.length > 0) {
      out.push({ source: sec.source, kind: sec.kind, badge: sec.fastBadge, items });
    }
  }
  return out;
}

export function SearchPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [typeFilter, setTypeFilter] = useState<SearchTypeFilter>('all');
  const [loading, setLoading] = useState(false);
  const [sections, setSections] = useState<SearchSectionView[]>([]);
  const closeRef = useRef<(() => void) | null>(null);

  const refineSections = async (clean: string, mapped: SearchSectionView[]) => {
    return Promise.all(
      mapped.map(async (sec) => {
        if (sec.kind === 'extension') {
          return { ...sec, items: await filterAndRankWithWasm(clean, sec.items) };
        }
        return sec;
      }),
    );
  };

  const runSearch = (term: string) => {
    const clean = term.trim();
    closeRef.current?.();
    closeRef.current = null;

    if (!clean) {
      setSections([]);
      setLoading(false);
      return;
    }

    setSubmitted(clean);
    setLoading(true);
    setSections([]);

    closeRef.current = godSpeedApi.subscribeLiveSearch(clean, {
      onSection: (ordered) => {
        const mapped = mapFastSections(ordered);
        setSections(mapped);
        void refineSections(clean, mapped).then((refined) => setSections(refined));
      },
      onDone: (finalList) => {
        const mapped = mapFastSections(finalList);
        void refineSections(clean, mapped).then((refined) => {
          setSections(refined);
          setLoading(false);
        });
      },
      onError: () => {
        setLoading(false);
      },
    });
  };

  useEffect(() => {
    const t = setTimeout(() => {
      if (query.trim().length >= 2) runSearch(query);
      else if (!query.trim()) {
        closeRef.current?.();
        setSubmitted('');
        setSections([]);
        setLoading(false);
      }
    }, 320);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  useEffect(() => {
    return () => {
      closeRef.current?.();
    };
  }, []);

  const openDetails = (item: MediaItem) => {
    godSpeedApi.prewarm({
      title: item.title,
      imdbId: item.imdbId,
      tmdbId: item.tmdbId,
      type: item.type,
    });
    navigate(`/details/${encodeURIComponent(item.id)}`, { state: { item } });
  };

  return (
    <div className="page-pad">
      <div className="top-bar" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>Search</h1>
        <span className="pill-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <Zap size={13} style={{ color: 'var(--primary)' }} /> Fastest Playable Ranked First
        </span>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query);
        }}
        style={{ position: 'relative', maxWidth: 720, marginBottom: 14 }}
      >
        <SearchIcon
          size={18}
          style={{
            position: 'absolute',
            left: 16,
            top: '50%',
            transform: 'translateY(-50%)',
            color: 'var(--text-muted)',
          }}
        />
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder='Search exact title, "title 2024", or IMDb ID (tt...) across all libraries...'
          style={{ paddingLeft: 44, paddingRight: 44, height: 48, fontSize: 15, borderRadius: 999 }}
          autoFocus
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              closeRef.current?.();
              setQuery('');
              setSubmitted('');
              setSections([]);
              setLoading(false);
            }}
            style={{
              position: 'absolute',
              right: 12,
              top: '50%',
              transform: 'translateY(-50%)',
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted)',
              cursor: 'pointer',
            }}
            aria-label="Clear search"
          >
            <X size={18} />
          </button>
        )}
      </form>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 24 }}>
        {(
          [
            { key: 'all', label: 'All' },
            { key: 'movie', label: 'Movies' },
            { key: 'series', label: 'TV Series' },
            { key: 'anime', label: 'Anime' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            className={`pill-btn${typeFilter === tab.key ? ' primary' : ''}`}
            style={{ padding: '6px 14px', fontSize: 13 }}
            onClick={() => setTypeFilter(tab.key)}
          >
            {tab.label}
          </button>
        ))}
        <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 4 }}>
          Tip: Include release year (e.g. <code>batman 2022</code>) for exact pinpointing
        </span>
      </div>

      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)', marginBottom: 24 }}>
          <Loader2 size={18} className="spin" style={{ color: 'var(--primary)' }} />
          <span>Racing IMDb, Cinemeta, Anime, Nuvio &amp; SkyStream for “{submitted || query}”...</span>
        </div>
      )}

      {!loading && submitted && sections.length === 0 && (
        <div className="panel" style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
          No results found for “{submitted}”. Try another title or add the release year.
        </div>
      )}

      {!submitted && !loading && (
        <div className="panel" style={{ color: 'var(--text-muted)', maxWidth: 680 }}>
          Start typing to search <strong>IMDb Popularity Hits</strong>, <strong>Movies</strong>, <strong>TV Series</strong>,{' '}
          <strong>Anime</strong>, <strong>Nuvio</strong>, and <strong>SkyStream</strong> — with exact title &amp; year ranking.
        </div>
      )}

      {sections
        .map((sec) => ({
          ...sec,
          items:
            typeFilter === 'all'
              ? sec.items
              : sec.items.filter((it) => {
                  if (typeFilter === 'anime') return sec.kind === 'anilist' || it.type === 'anime';
                  return it.type === typeFilter;
                }),
        }))
        .filter((sec) => sec.items.length > 0)
        .map((sec) => (
          <MediaRow
            key={sec.source}
            title={sec.source}
            badge={sec.badge}
            items={sec.items}
            onSelect={openDetails}
          />
        ))}
    </div>
  );
}
