import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search as SearchIcon, Loader2, X, History, Trash2 } from 'lucide-react';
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

interface SavedSearchSnapshot {
  query: string;
  submitted: string;
  typeFilter: SearchTypeFilter;
  sections: SearchSectionView[];
}

const SEARCH_SESSION_KEY = 'cinehole_last_search_v1';
const SEARCH_HISTORY_KEY = 'cinehole_search_history_v1';
const MAX_SEARCH_HISTORY = 12;

let lastSearchMemory: SavedSearchSnapshot | null = null;

function loadLastSearch(): SavedSearchSnapshot | null {
  if (lastSearchMemory) return lastSearchMemory;
  try {
    const raw = sessionStorage.getItem(SEARCH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedSearchSnapshot;
    if (parsed && typeof parsed.query === 'string' && Array.isArray(parsed.sections)) {
      lastSearchMemory = parsed;
      return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function persistLastSearch(snapshot: SavedSearchSnapshot | null) {
  lastSearchMemory = snapshot;
  try {
    if (!snapshot) {
      sessionStorage.removeItem(SEARCH_SESSION_KEY);
    } else {
      sessionStorage.setItem(SEARCH_SESSION_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore quota errors
  }
}

function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX_SEARCH_HISTORY);
  } catch {
    return [];
  }
}

function persistSearchHistory(items: string[]) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(items.slice(0, MAX_SEARCH_HISTORY)));
  } catch {
    // ignore storage errors
  }
}

function friendlySectionTitle(source: string, kind: FastSearchSection['kind']): string {
  if (kind === 'imdb') return 'Top Results';
  if (kind === 'anilist') return 'Anime';
  if (source.startsWith('Movies Catalog')) return 'Movies';
  if (source.startsWith('Series Catalog')) return 'TV Shows';
  return source;
}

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
      out.push({ source: friendlySectionTitle(sec.source, sec.kind), kind: sec.kind, items });
    }
  }
  return out;
}

export function SearchPage() {
  const navigate = useNavigate();
  const initialSnapshotRef = useRef<SavedSearchSnapshot | null | undefined>(undefined);
  if (initialSnapshotRef.current === undefined) {
    initialSnapshotRef.current = loadLastSearch();
  }
  const initial = initialSnapshotRef.current;

  const [query, setQuery] = useState(initial?.query || '');
  const [submitted, setSubmitted] = useState(initial?.submitted || '');
  const [typeFilter, setTypeFilter] = useState<SearchTypeFilter>(initial?.typeFilter || 'all');
  const [loading, setLoading] = useState(false);
  const [sections, setSections] = useState<SearchSectionView[]>(initial?.sections || []);
  const [history, setHistory] = useState<string[]>(() => loadSearchHistory());
  const closeRef = useRef<(() => void) | null>(null);
  const lastRanQueryRef = useRef<string>(initial?.submitted || '');
  const latestQueryRef = useRef<string>(initial?.query || '');
  latestQueryRef.current = query;

  const recordHistory = (term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setHistory((prev) => {
      const next = [clean, ...prev.filter((h) => h.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_SEARCH_HISTORY);
      persistSearchHistory(next);
      return next;
    });
  };

  const removeHistoryItem = (term: string) => {
    setHistory((prev) => {
      const next = prev.filter((h) => h !== term);
      persistSearchHistory(next);
      return next;
    });
  };

  const clearHistory = () => {
    setHistory([]);
    persistSearchHistory([]);
  };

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

  const runSearch = (term: string, saveToHistory = false) => {
    const clean = term.trim();
    closeRef.current?.();
    closeRef.current = null;

    if (!clean) {
      lastRanQueryRef.current = '';
      setSubmitted('');
      setSections([]);
      setLoading(false);
      persistLastSearch(null);
      return;
    }

    lastRanQueryRef.current = clean;
    setSubmitted(clean);
    setLoading(true);
    setSections([]);
    if (saveToHistory) recordHistory(clean);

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
          if (refined.length > 0 && latestQueryRef.current.trim().toLowerCase() === clean.toLowerCase()) {
            recordHistory(clean);
          }
        });
      },
      onError: () => {
        setLoading(false);
      },
    });
  };

  // Persist last search state so pressing Back from DetailsPage restores results in 0ms
  useEffect(() => {
    if (!submitted && sections.length === 0) {
      persistLastSearch(null);
      return;
    }
    persistLastSearch({ query, submitted, typeFilter, sections });
  }, [query, submitted, typeFilter, sections]);

  useEffect(() => {
    const clean = query.trim();
    if (!clean) {
      closeRef.current?.();
      lastRanQueryRef.current = '';
      setSubmitted('');
      setSections([]);
      setLoading(false);
      persistLastSearch(null);
      return;
    }
    // Skip re-searching if we just restored exact results via Back navigation
    if (clean === lastRanQueryRef.current && (sections.length > 0 || submitted === clean)) {
      return;
    }
    const t = setTimeout(() => {
      if (clean.length >= 2) runSearch(clean, false);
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
    if (submitted || query.trim()) recordHistory(submitted || query);
    persistLastSearch({ query: submitted || query, submitted: submitted || query, typeFilter, sections });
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
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          runSearch(query, true);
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
          placeholder='Search movies, TV shows, or anime (e.g. "batman 2022")...'
          style={{ paddingLeft: 44, paddingRight: 44, height: 48, fontSize: 15, borderRadius: 999 }}
          autoFocus={!initial?.submitted}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              closeRef.current?.();
              lastRanQueryRef.current = '';
              setQuery('');
              setSubmitted('');
              setSections([]);
              setLoading(false);
              persistLastSearch(null);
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
      </div>

      {loading && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)', marginBottom: 24 }}>
          <Loader2 size={18} className="spin" style={{ color: 'var(--primary)' }} />
          <span>Searching for “{submitted || query}”...</span>
        </div>
      )}

      {!loading && submitted && sections.length === 0 && (
        <div className="panel" style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)' }}>
          No results found for “{submitted}”. Try another title or add the release year.
        </div>
      )}

      {!submitted && !loading && history.length > 0 && (
        <div className="panel" style={{ maxWidth: 720, marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: 'var(--text-soft)' }}>
              <History size={15} style={{ color: 'var(--primary)' }} />
              Recent Searches
            </div>
            <button
              type="button"
              onClick={clearHistory}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                background: 'transparent',
                border: 'none',
                color: 'var(--text-muted)',
                fontSize: 12,
                cursor: 'pointer',
              }}
            >
              <Trash2 size={12} /> Clear
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {history.map((term) => (
              <div
                key={term}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  borderRadius: 999,
                  background: 'rgba(255,255,255,0.06)',
                  border: '1px solid var(--border)',
                  overflow: 'hidden',
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setQuery(term);
                    runSearch(term, true);
                  }}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text)',
                    padding: '6px 10px 6px 12px',
                    fontSize: 13,
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <SearchIcon size={12} style={{ color: 'var(--text-muted)' }} />
                  {term}
                </button>
                <button
                  type="button"
                  onClick={() => removeHistoryItem(term)}
                  aria-label={`Remove ${term} from search history`}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'var(--text-muted)',
                    padding: '6px 10px 6px 4px',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {!submitted && !loading && (
        <div className="panel" style={{ color: 'var(--text-muted)', maxWidth: 680 }}>
          Search any <strong>Movie</strong>, <strong>TV Show</strong>, or <strong>Anime</strong>. Tip: add the release year (like <code>batman 2022</code>) for exact matching.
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
