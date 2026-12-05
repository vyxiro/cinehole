import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Film, Search as SearchIcon, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { addonsApi, anilistApi, normalizeAnilistItem, normalizeTmdbItem, tmdbApi } from '../api/client';
import { useApp } from '../context/AppContext';
import type { MediaItem } from '../types';
import { HeroCarousel } from '../components/HeroCarousel';
import { MediaCard, MediaRow } from '../components/MediaRow';

const LANGUAGES = [
  { code: 'en-US', label: 'English' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'ta-IN', label: 'Tamil' },
  { code: 'te-IN', label: 'Telugu' },
];

const CINEMETA_GENRES = [
  'Action',
  'Adventure',
  'Animation',
  'Comedy',
  'Crime',
  'Documentary',
  'Drama',
  'Fantasy',
  'Horror',
  'Mystery',
  'Romance',
  'Sci-Fi',
  'Thriller',
];

const ANIME_GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Fantasy', 'Horror', 'Mecha', 'Mystery', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports'];

export function ExplorePage() {
  const navigate = useNavigate();
  const { state } = useApp();
  const [mode, setMode] = useState<'cinema' | 'anime'>('cinema');
  const [genre, setGenre] = useState<string>('');
  const [year, setYear] = useState<string>('');
  const [language, setLanguage] = useState<string>('en-US');
  const [filterOpen, setFilterOpen] = useState(false);
  const [sections, setSections] = useState<Array<{ title: string; items: MediaItem[] }>>([]);
  const [loading, setLoading] = useState(true);
  const [viewAll, setViewAll] = useState<{ title: string; items: MediaItem[] } | null>(null);

  const tmdbKey = state?.settings.tmdbApiKey || '';

  useEffect(() => {
    let cancelled = false;
    async function loadExplore() {
      setLoading(true);
      const out: Array<{ title: string; items: MediaItem[] }> = [];

      try {
        if (mode === 'anime') {
          const gql = `query ($sort: [MediaSort], $genre: String, $seasonYear: Int) {
            Page(page: 1, perPage: 20) {
              media(type: ANIME, sort: $sort, genre: $genre, seasonYear: $seasonYear, isAdult: false) {
                id title { romaji english native } coverImage { large extraLarge } bannerImage
                description averageScore seasonYear status genres duration trailer { id site }
              }
            }
          }`;
          const baseVars: Record<string, unknown> = {};
          if (genre) baseVars.genre = genre;
          if (year) baseVars.seasonYear = Number(year);

          const [trending, popular, topRated] = await Promise.allSettled([
            anilistApi.query<{ Page: { media: Array<Record<string, unknown>> } }>(gql, {
              ...baseVars,
              sort: ['TRENDING_DESC'],
            }),
            anilistApi.query<{ Page: { media: Array<Record<string, unknown>> } }>(gql, {
              ...baseVars,
              sort: ['POPULARITY_DESC'],
            }),
            anilistApi.query<{ Page: { media: Array<Record<string, unknown>> } }>(gql, {
              ...baseVars,
              sort: ['SCORE_DESC'],
            }),
          ]);
          if (trending.status === 'fulfilled') {
            out.push({ title: 'Trending Anime', items: trending.value.data.Page.media.map(normalizeAnilistItem) });
          }
          if (popular.status === 'fulfilled') {
            out.push({ title: 'All-Time Popular', items: popular.value.data.Page.media.map(normalizeAnilistItem) });
          }
          if (topRated.status === 'fulfilled') {
            out.push({ title: 'Top Rated Anime', items: topRated.value.data.Page.media.map(normalizeAnilistItem) });
          }
        } else if (tmdbKey) {
          const params: Record<string, string | number> = { language };
          if (year) params.primary_release_year = year;
          const [trendRes, popRes, topRes, tvRes] = await Promise.allSettled([
            tmdbApi.get<{ results: Array<Record<string, unknown>> }>('/trending/all/day', tmdbKey, { language }),
            tmdbApi.get<{ results: Array<Record<string, unknown>> }>('/discover/movie', tmdbKey, {
              ...params,
              sort_by: 'popularity.desc',
            }),
            tmdbApi.get<{ results: Array<Record<string, unknown>> }>('/discover/movie', tmdbKey, {
              ...params,
              sort_by: 'vote_average.desc',
              'vote_count.gte': 150,
            }),
            tmdbApi.get<{ results: Array<Record<string, unknown>> }>('/discover/tv', tmdbKey, {
              language,
              sort_by: 'popularity.desc',
              ...(year ? { first_air_date_year: year } : {}),
            }),
          ]);
          if (trendRes.status === 'fulfilled') {
            out.push({ title: 'Trending Today', items: trendRes.value.results.map((r) => normalizeTmdbItem(r)) });
          }
          if (popRes.status === 'fulfilled') {
            out.push({ title: 'Popular Movies', items: popRes.value.results.map((r) => normalizeTmdbItem(r, 'movie')) });
          }
          if (topRes.status === 'fulfilled') {
            out.push({ title: 'Top Rated Movies', items: topRes.value.results.map((r) => normalizeTmdbItem(r, 'movie')) });
          }
          if (tvRes.status === 'fulfilled') {
            out.push({ title: 'Popular TV Shows', items: tvRes.value.results.map((r) => normalizeTmdbItem(r, 'tv')) });
          }
        } else {
          const [moviesTop, seriesTop, moviesImdb] = await Promise.allSettled([
            addonsApi.catalog('https://v3-cinemeta.strem.io/manifest.json', 'movie', 'top', {
              genre: genre || undefined,
            }),
            addonsApi.catalog('https://v3-cinemeta.strem.io/manifest.json', 'series', 'top', {
              genre: genre || undefined,
            }),
            addonsApi.catalog('https://v3-cinemeta.strem.io/manifest.json', 'movie', 'imdbRating', {
              genre: genre || undefined,
            }),
          ]);
          if (moviesTop.status === 'fulfilled') {
            out.push({ title: genre ? `Popular ${genre} Movies` : 'Popular Movies', items: moviesTop.value.slice(0, 24) });
          }
          if (seriesTop.status === 'fulfilled') {
            out.push({ title: genre ? `Popular ${genre} Series` : 'Popular Series', items: seriesTop.value.slice(0, 24) });
          }
          if (moviesImdb.status === 'fulfilled') {
            out.push({ title: 'Top Rated Cinema', items: moviesImdb.value.slice(0, 24) });
          }
        }
      } finally {
        if (!cancelled) {
          setSections(out);
          setLoading(false);
        }
      }
    }

    void loadExplore();
    return () => {
      cancelled = true;
    };
  }, [mode, genre, year, language, tmdbKey]);

  const openDetails = (item: MediaItem) => {
    navigate(`/details/${encodeURIComponent(item.id)}`, { state: { item } });
  };

  return (
    <div>
      {loading ? (
        <div className="sky-hero skeleton" />
      ) : (
        <>
          <HeroCarousel
            items={sections[0]?.items || []}
            onOpenDetails={openDetails}
            topLeft={
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <span style={{ fontSize: 22, fontWeight: 800, color: '#fff', textShadow: '0 2px 10px rgba(0,0,0,0.6)' }}>
                  Discover
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`pill-btn ${mode === 'cinema' ? 'primary' : 'ghost'}`}
                    style={{ padding: '5px 12px', fontSize: 12 }}
                    onClick={() => {
                      setMode('cinema');
                      setGenre('');
                    }}
                  >
                    <Film size={13} /> Movies & TV
                  </button>
                  <button
                    type="button"
                    className={`pill-btn ${mode === 'anime' ? 'primary' : 'ghost'}`}
                    style={{ padding: '5px 12px', fontSize: 12 }}
                    onClick={() => {
                      setMode('anime');
                      setGenre('');
                    }}
                  >
                    <Sparkles size={13} /> Anime
                  </button>
                </div>
              </div>
            }
            topRight={
              <>
                <button type="button" className="glass-circle" onClick={() => setFilterOpen(true)} title="Filters">
                  <SlidersHorizontal size={16} />
                </button>
                <button type="button" className="glass-circle" onClick={() => navigate('/search')} title="Search">
                  <SearchIcon size={17} />
                </button>
              </>
            }
          />

          <div className="content-pad">
            {sections.map((s) => (
              <MediaRow
                key={s.title}
                title={s.title}
                items={s.items}
                onSelect={openDetails}
                onViewAll={() => setViewAll(s)}
              />
            ))}
          </div>
        </>
      )}

      {filterOpen && (
        <div className="modal-backdrop" onClick={() => setFilterOpen(false)}>
          <div className="modal-card" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <h2 style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>Discover Filters</h2>
              <button type="button" className="icon-circle" onClick={() => setFilterOpen(false)}>
                <X size={18} />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Genre
                <select className="input" value={genre} onChange={(e) => setGenre(e.target.value)}>
                  <option value="">All Genres</option>
                  {(mode === 'anime' ? ANIME_GENRES : CINEMETA_GENRES).map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Release Year
                <input
                  className="input"
                  type="number"
                  min="1950"
                  max="2027"
                  placeholder="e.g. 2024"
                  value={year}
                  onChange={(e) => setYear(e.target.value)}
                />
              </label>

              {mode === 'cinema' && tmdbKey && (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Language (TMDB)
                  <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
                    {LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => {
                    setGenre('');
                    setYear('');
                    setLanguage('en-US');
                  }}
                >
                  Reset
                </button>
                <button type="button" className="pill-btn primary" onClick={() => setFilterOpen(false)}>
                  Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {viewAll && (
        <div className="modal-backdrop" onClick={() => setViewAll(null)}>
          <div className="modal-card" style={{ maxWidth: 1040 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
              <h2 style={{ margin: 0, fontSize: 22, fontWeight: 700 }}>{viewAll.title}</h2>
              <button type="button" className="icon-circle" onClick={() => setViewAll(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="media-grid">
              {viewAll.items.map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  onClick={(it) => {
                    setViewAll(null);
                    openDetails(it);
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
