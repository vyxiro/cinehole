import type {
  AppState,
  Episode,
  ExtensionPlugin,
  MediaItem,
  MediaType,
  SkipSegment,
  StreamSource,
  StremioAddon,
  SubtitleTrack,
} from '../types';

const TMDB_IMG = 'https://image.tmdb.org/t/p';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Invalid response from ${url}`);
  }
  if (!res.ok) {
    const msg = (data as { error?: string })?.error || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const stateApi = {
  get: () => apiJson<AppState>('/api/state'),
  save: (patch: Partial<AppState>) =>
    apiJson<AppState>('/api/state', { method: 'PUT', body: JSON.stringify(patch) }),
};

export function normalizeExtensionItem(
  raw: Record<string, unknown>,
  packageName: string,
): MediaItem {
  const typeRaw = String(raw.type || 'movie').toLowerCase();
  const type: MediaType =
    typeRaw === 'series' || typeRaw === 'tv'
      ? 'series'
      : typeRaw === 'anime'
        ? 'anime'
        : typeRaw === 'livestream'
          ? 'livestream'
          : 'movie';
  const url = String(raw.url || '');
  const title = String(raw.title || 'Untitled');
  const rawEpisodes = Array.isArray(raw.episodes)
    ? (raw.episodes as Array<Record<string, unknown>>).map(
        (ep): Episode => ({
          name: String(ep.name || `Episode ${ep.episode || ''}`),
          url: String(ep.url || ''),
          season: Number(ep.season ?? 1),
          episode: Number(ep.episode ?? 1),
          description: ep.description ? String(ep.description) : undefined,
          posterUrl: ep.posterUrl ? String(ep.posterUrl) : undefined,
          headers: (ep.headers as Record<string, string>) || undefined,
          streams: Array.isArray(ep.streams)
            ? (ep.streams as StreamSource[]).map((s) => ({ ...s, provider: packageName }))
            : undefined,
        }),
      )
    : undefined;

  let resolvedType: MediaType = type;
  let episodes: Episode[] | undefined = rawEpisodes;
  const unwrappedStreams: StreamSource[] = Array.isArray(raw.streams)
    ? (raw.streams as StreamSource[]).map((s) => ({ ...s, provider: packageName }))
    : [];
  let streamTargetUrl: string | undefined;

  if (resolvedType === 'movie' && rawEpisodes && rawEpisodes.length > 0) {
    const looksNumberedSeries =
      rawEpisodes.length > 1 && rawEpisodes.some((e) => (e.episode || 0) > 1 || (e.season || 0) > 1);
    if (looksNumberedSeries) {
      resolvedType = 'series';
    } else {
      for (const ep of rawEpisodes) {
        if (ep.streams?.length) unwrappedStreams.push(...ep.streams);
      }
      streamTargetUrl = rawEpisodes[0]?.url || undefined;
      episodes = undefined;
    }
  }

  return {
    id: `ext:${packageName}:${encodeURIComponent(url || title)}`,
    title,
    url,
    posterUrl: String(raw.posterUrl || ''),
    bannerUrl: raw.bannerUrl ? String(raw.bannerUrl) : undefined,
    logoUrl: raw.logoUrl ? String(raw.logoUrl) : undefined,
    description: raw.description ? String(raw.description) : undefined,
    type: resolvedType,
    year: raw.year ? Number(raw.year) : undefined,
    score: raw.score ? Number(raw.score) : undefined,
    duration: raw.duration ? Number(raw.duration) : undefined,
    status: raw.status ? String(raw.status) : undefined,
    contentRating: raw.contentRating ? String(raw.contentRating) : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : undefined,
    cast: Array.isArray(raw.cast) ? (raw.cast as MediaItem['cast']) : undefined,
    trailers: Array.isArray(raw.trailers) ? (raw.trailers as MediaItem['trailers']) : undefined,
    episodes,
    recommendations: Array.isArray(raw.recommendations)
      ? (raw.recommendations as Array<Record<string, unknown>>).map((r) =>
          normalizeExtensionItem(r, packageName),
        )
      : undefined,
    streams: unwrappedStreams.length > 0 ? unwrappedStreams : undefined,
    streamTargetUrl,
    headers: (raw.headers as Record<string, string>) || undefined,
    sourceOrigin: 'extension',
    extensionPackage: packageName,
  };
}

export function normalizeStremioMeta(
  raw: Record<string, unknown>,
  manifestUrl = 'https://v3-cinemeta.strem.io/manifest.json',
): MediaItem {
  const id = String(raw.id || raw.imdb_id || '');
  const rawType = String(raw.type || 'movie');
  const type: MediaType = rawType === 'series' ? 'series' : 'movie';
  const releaseStr = String(raw.releaseInfo || raw.year || '');
  const yearMatch = releaseStr.match(/\b(19|20)\d{2}\b/);
  const videos = type !== 'movie' && Array.isArray(raw.videos) ? (raw.videos as Array<Record<string, unknown>>) : [];
  const episodes: Episode[] | undefined = videos.length
    ? videos.map((v, idx) => ({
        name: String(v.title || v.name || `Episode ${v.episode ?? idx + 1}`),
        url: String(v.id || `${id}:${v.season ?? 1}:${v.episode ?? idx + 1}`),
        season: Number(v.season ?? 1),
        episode: Number(v.episode ?? idx + 1),
        description: v.overview ? String(v.overview) : undefined,
        posterUrl: v.thumbnail ? String(v.thumbnail) : undefined,
        airDate: v.released ? String(v.released).slice(0, 10) : undefined,
      }))
    : undefined;

  const trailers = Array.isArray(raw.trailers)
    ? (raw.trailers as Array<{ source?: string; type?: string }>)
        .filter((t) => t.source)
        .map((t) => ({
          name: t.type || 'Trailer',
          url: `https://www.youtube.com/watch?v=${t.source}`,
        }))
    : undefined;

  const cast = Array.isArray(raw.cast)
    ? (raw.cast as unknown[]).map((c) =>
        typeof c === 'string' ? { name: c } : (c as { name: string; role?: string; image?: string }),
      )
    : undefined;

  const director = Array.isArray(raw.director)
    ? raw.director.map(String).join(', ')
    : raw.director
      ? String(raw.director)
      : undefined;

  const runtimeMatch = String(raw.runtime || '').match(/\d+/);
  const duration = runtimeMatch ? Number(runtimeMatch[0]) : undefined;
  const imdbId = id.startsWith('tt') ? id : undefined;
  const fallbackPoster = imdbId ? `https://images.metahub.space/poster/medium/${imdbId}/img` : '';
  const fallbackBanner = imdbId ? `https://images.metahub.space/background/medium/${imdbId}/img` : undefined;
  const fallbackLogo = imdbId ? `https://images.metahub.space/logo/medium/${imdbId}/img` : undefined;
  const titleStr = String(raw.name || raw.title || 'Untitled');
  const rawPoster = String(raw.poster || fallbackPoster);
  const rawBanner = raw.background ? String(raw.background) : fallbackBanner;
  const rawLogo = raw.logo ? String(raw.logo) : fallbackLogo;
  const yearVal = raw.releaseInfo ? Number(String(raw.releaseInfo).slice(0, 4)) || undefined : undefined;
  const wrapMetahub = (u: string | undefined, kind: 'poster' | 'banner' | 'logo') =>
    u && u.includes('metahub.space')
      ? `/api/poster?kind=${kind}&url=${encodeURIComponent(u)}&imdb=${encodeURIComponent(imdbId || '')}&title=${encodeURIComponent(titleStr)}&year=${encodeURIComponent(String(yearVal || ''))}`
      : u;

  return {
    id: `stremio:${id}`,
    title: titleStr,
    url: id,
    posterUrl: wrapMetahub(rawPoster, 'poster') || '',
    bannerUrl: wrapMetahub(rawBanner, 'banner'),
    logoUrl: wrapMetahub(rawLogo, 'logo'),
    description: raw.description ? String(raw.description) : undefined,
    type,
    year: yearMatch ? Number(yearMatch[0]) : undefined,
    score: raw.imdbRating ? Number(raw.imdbRating) : undefined,
    duration,
    director,
    contentRating: raw.certification ? String(raw.certification) : undefined,
    tags: Array.isArray(raw.genres) ? raw.genres.map(String) : undefined,
    cast,
    trailers,
    episodes,
    imdbId,
    tmdbId: raw.moviedb_id ? Number(raw.moviedb_id) : undefined,
    sourceOrigin: manifestUrl.includes('cinemeta') ? 'cinemeta' : 'stremio',
    addonManifestUrl: manifestUrl,
  };
}

export function normalizeTmdbItem(
  raw: Record<string, unknown>,
  forcedType?: 'movie' | 'tv',
): MediaItem {
  const mediaType = forcedType || (raw.media_type === 'tv' || raw.first_air_date ? 'tv' : 'movie');
  const id = Number(raw.id);
  const title = String(raw.title || raw.name || raw.original_title || raw.original_name || 'Untitled');
  const dateStr = String(raw.release_date || raw.first_air_date || '');
  const year = dateStr.length >= 4 ? Number(dateStr.slice(0, 4)) : undefined;
  const posterPath = raw.poster_path ? String(raw.poster_path) : '';
  const backdropPath = raw.backdrop_path ? String(raw.backdrop_path) : '';

  const castRaw = (raw.credits as { cast?: Array<Record<string, unknown>> })?.cast;
  const cast = Array.isArray(castRaw)
    ? castRaw.slice(0, 16).map((c) => ({
        name: String(c.name || ''),
        role: c.character ? String(c.character) : undefined,
        image: c.profile_path ? `${TMDB_IMG}/w185${c.profile_path}` : undefined,
      }))
    : undefined;

  const videosRaw = (raw.videos as { results?: Array<Record<string, unknown>> })?.results;
  const trailers = Array.isArray(videosRaw)
    ? videosRaw
        .filter((v) => v.site === 'YouTube' && v.key)
        .slice(0, 6)
        .map((v) => ({
          name: String(v.name || 'Trailer'),
          url: `https://www.youtube.com/watch?v=${v.key}`,
        }))
    : undefined;

  const genres = Array.isArray(raw.genres)
    ? (raw.genres as Array<{ name: string }>).map((g) => g.name)
    : undefined;

  const recsRaw = (raw.recommendations as { results?: Array<Record<string, unknown>> })?.results;
  const recommendations = Array.isArray(recsRaw)
    ? recsRaw.slice(0, 14).map((r) => normalizeTmdbItem(r, mediaType))
    : undefined;

  const externalIds = raw.external_ids as { imdb_id?: string } | undefined;
  const crewRaw = (raw.credits as { crew?: Array<Record<string, unknown>> })?.crew;
  const director = Array.isArray(crewRaw)
    ? crewRaw
        .filter((c) => c.job === 'Director' && c.name)
        .map((c) => String(c.name))
        .slice(0, 2)
        .join(', ')
    : undefined;
  const logosRaw = (raw.images as { logos?: Array<Record<string, unknown>> })?.logos;
  const bestLogo = Array.isArray(logosRaw)
    ? logosRaw.find((l) => l.iso_639_1 === 'en' && l.file_path) || logosRaw[0]
    : undefined;

  return {
    id: `tmdb:${mediaType}:${id}`,
    title,
    url: `tmdb://${mediaType}/${id}`,
    posterUrl: posterPath ? `${TMDB_IMG}/w500${posterPath}` : '',
    bannerUrl: backdropPath ? `${TMDB_IMG}/w1280${backdropPath}` : undefined,
    logoUrl: bestLogo?.file_path ? `${TMDB_IMG}/w500${bestLogo.file_path}` : undefined,
    description: raw.overview ? String(raw.overview) : undefined,
    type: mediaType === 'tv' ? 'series' : 'movie',
    year: Number.isFinite(year) ? year : undefined,
    score: raw.vote_average ? Number(Number(raw.vote_average).toFixed(1)) : undefined,
    duration: raw.runtime ? Number(raw.runtime) : undefined,
    director: director || undefined,
    status: raw.status ? String(raw.status) : undefined,
    tags: genres,
    cast,
    trailers,
    recommendations,
    tmdbId: id,
    imdbId: externalIds?.imdb_id || undefined,
    sourceOrigin: 'tmdb',
  };
}

export function normalizeAnilistItem(raw: Record<string, unknown>): MediaItem {
  const id = Number(raw.id);
  const titleObj = (raw.title || {}) as Record<string, string>;
  const title = titleObj.english || titleObj.romaji || titleObj.native || 'Anime';
  const cover = (raw.coverImage || {}) as Record<string, string>;
  const score = typeof raw.averageScore === 'number' ? Number((raw.averageScore / 10).toFixed(1)) : undefined;
  const trailer = raw.trailer as { id?: string; site?: string } | undefined;

  return {
    id: `anilist:${id}`,
    title,
    url: `anilist://${id}`,
    posterUrl: cover.extraLarge || cover.large || '',
    bannerUrl: raw.bannerImage ? String(raw.bannerImage) : cover.extraLarge || undefined,
    description: raw.description ? String(raw.description).replace(/<[^>]+>/g, '') : undefined,
    type: 'anime',
    year: raw.seasonYear ? Number(raw.seasonYear) : undefined,
    score,
    duration: raw.duration ? Number(raw.duration) : undefined,
    status: raw.status ? String(raw.status) : undefined,
    tags: Array.isArray(raw.genres) ? raw.genres.map(String) : undefined,
    trailers:
      trailer?.site === 'youtube' && trailer.id
        ? [{ name: 'Trailer', url: `https://www.youtube.com/watch?v=${trailer.id}` }]
        : undefined,
    anilistId: id,
    sourceOrigin: 'anilist',
  };
}

export const extensionsApi = {
  resolveRepo: (url: string, autoInstall = true) =>
    apiJson<{
      url: string;
      name: string;
      description: string;
      repos?: Array<{ url: string; name: string }>;
      plugins: Array<Record<string, unknown>>;
      installedCount?: number;
      failedCount?: number;
      state?: AppState;
    }>('/api/extensions/resolve-repo', {
      method: 'POST',
      body: JSON.stringify({ url, autoInstall }),
    }),
  install: (plugin: Record<string, unknown>, code?: string) =>
    apiJson<{ plugin: ExtensionPlugin; state: AppState }>('/api/extensions/install', {
      method: 'POST',
      body: JSON.stringify({ plugin, code }),
    }),
  uninstall: (packageName: string) =>
    apiJson<AppState>(`/api/extensions/${encodeURIComponent(packageName)}`, { method: 'DELETE' }),
  run: async <T = unknown>(packageName: string, fn: string, args: unknown[] = []): Promise<T> => {
    const res = await apiJson<{ ok: boolean; data: T }>('/api/extensions/run', {
      method: 'POST',
      body: JSON.stringify({ packageName, fn, args }),
    });
    return res.data;
  },
  logs: () =>
    apiJson<{ logs: Array<{ id: string; time: string; level: string; source: string; message: string }> }>(
      '/api/extensions/logs',
    ),
  clearLogs: () => apiJson<{ ok: boolean }>('/api/extensions/logs', { method: 'DELETE' }),
};

export const addonsApi = {
  community: (refresh = false) =>
    apiJson<Array<{ transportUrl: string; manifest: Record<string, unknown> }>>(
      `/api/addons/community${refresh ? '?refresh=1' : ''}`,
    ),
  syncCommunity: () =>
    apiJson<{ installedCount: number; addedCount: number; state: AppState }>('/api/addons/sync-community', {
      method: 'POST',
    }),
  inspectManifest: (url: string) =>
    apiJson<{ manifestUrl: string; manifest: Record<string, unknown> }>('/api/addons/manifest', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  catalog: async (
    manifestUrl: string,
    type: string,
    id: string,
    opts?: { search?: string; genre?: string; skip?: number },
  ): Promise<MediaItem[]> => {
    const params = new URLSearchParams({ manifestUrl, type, id });
    if (opts?.search) params.set('search', opts.search);
    if (opts?.genre) params.set('genre', opts.genre);
    if (opts?.skip) params.set('skip', String(opts.skip));
    const data = await apiJson<{ metas?: Array<Record<string, unknown>> }>(
      `/api/addons/catalog?${params.toString()}`,
    );
    return (data.metas || []).map((m) => normalizeStremioMeta(m, manifestUrl));
  },
  meta: async (manifestUrl: string, type: string, id: string): Promise<MediaItem | null> => {
    const params = new URLSearchParams({ manifestUrl, type, id });
    const data = await apiJson<{ meta?: Record<string, unknown> }>(
      `/api/addons/meta?${params.toString()}`,
    );
    return data.meta ? normalizeStremioMeta(data.meta, manifestUrl) : null;
  },
  streams: (addons: StremioAddon[], type: string, id: string) =>
    apiJson<{ streams: StreamSource[] }>('/api/addons/streams', {
      method: 'POST',
      body: JSON.stringify({ addons, type, id }),
    }),
  subtitles: (addons: StremioAddon[], type: string, id: string) =>
    apiJson<{ subtitles: SubtitleTrack[] }>('/api/addons/subtitles', {
      method: 'POST',
      body: JSON.stringify({ addons, type, id }),
    }),
};

export const tmdbApi = {
  get: <T = Record<string, unknown>>(path: string, apiKey: string, params: Record<string, string | number> = {}) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) sp.set(k, String(v));
    const q = sp.toString();
    return apiJson<T>(`/api/tmdb/${path.replace(/^\/+/, '')}${q ? `?${q}` : ''}`, {
      headers: apiKey ? { 'x-tmdb-key': apiKey } : {},
    });
  },
};

export const anilistApi = {
  query: async <T = Record<string, unknown>>(query: string, variables: Record<string, unknown> = {}) =>
    apiJson<{ data: T }>('/api/anilist', {
      method: 'POST',
      body: JSON.stringify({ query, variables }),
    }),
};

export const nuvioApi = {
  fetchRepo: (url: string) =>
    apiJson<{ url: string; name: string; scrapers: Array<Record<string, unknown>> }>('/api/nuvio/fetch-repo', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  install: (plugin: Record<string, unknown>) =>
    apiJson<{ state: AppState }>('/api/nuvio/install', {
      method: 'POST',
      body: JSON.stringify({ plugin }),
    }),
  uninstall: (id: string) => apiJson<AppState>(`/api/nuvio/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  streams: (payload: { tmdbId: number; mediaType: 'movie' | 'tv'; season?: number; episode?: number }, tmdbKey?: string) =>
    apiJson<{ streams: StreamSource[] }>('/api/nuvio/streams', {
      method: 'POST',
      headers: tmdbKey ? { 'x-tmdb-key': tmdbKey } : {},
      body: JSON.stringify(payload),
    }),
};

export const skipApi = {
  getSegments: (imdbId?: string, season?: number, episode?: number) => {
    if (!imdbId || !season || !episode) return Promise.resolve({ segments: [] as SkipSegment[] });
    const sp = new URLSearchParams({ imdbId, season: String(season), episode: String(episode) });
    return apiJson<{ segments: SkipSegment[] }>(`/api/skip?${sp.toString()}`);
  },
};

export const subtitleApi = {
  search: (params: { query?: string; imdbId?: string; tmdbId?: number; season?: number; episode?: number; language?: string }) => {
    const sp = new URLSearchParams();
    if (params.query) sp.set('query', params.query);
    if (params.imdbId) sp.set('imdbId', params.imdbId);
    if (params.tmdbId) sp.set('tmdbId', String(params.tmdbId));
    if (params.season) sp.set('season', String(params.season));
    if (params.episode) sp.set('episode', String(params.episode));
    if (params.language) sp.set('language', params.language);
    return apiJson<{ subtitles: SubtitleTrack[] }>(`/api/subtitles/search?${sp.toString()}`);
  },
  downloadOpenSubtitles: (fileId: number) =>
    apiJson<{ url: string }>('/api/subtitles/opensubtitles/download', {
      method: 'POST',
      body: JSON.stringify({ fileId }),
    }),
};

export interface FastSearchSection {
  source: string;
  priority: number;
  fastBadge?: string;
  kind: 'imdb' | 'cinemeta' | 'anilist' | 'extension';
  metaType?: 'movie' | 'series';
  packageName?: string;
  items: Array<Record<string, unknown>>;
}

export const godSpeedApi = {
  fastStreams: (params: {
    title: string;
    imdbId?: string;
    tmdbId?: number;
    type?: string;
    season?: number;
    episode?: number;
    description?: string;
  }) =>
    apiJson<{ ok: boolean; media: Record<string, unknown>; streams: StreamSource[]; cached?: boolean }>(
      '/api/streams/fast',
      { method: 'POST', body: JSON.stringify(params) },
    ),

  prewarm: (payload: {
    url?: string;
    headers?: Record<string, string> | null;
    title?: string;
    imdbId?: string;
    tmdbId?: number;
    type?: string;
    season?: number;
    episode?: number;
  }) =>
    fetch('/api/streams/prewarm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {}),

  subscribeLiveStreams: (
    params: {
      title: string;
      imdbId?: string;
      tmdbId?: number;
      type?: string;
      season?: number;
      episode?: number;
      description?: string;
    },
    handlers: {
      onMeta?: (media: { tmdbId?: string; imdbId?: string; title?: string }) => void;
      onStreams: (streams: StreamSource[], cached?: boolean) => void;
      onDone?: (total: number) => void;
      onError?: () => void;
    },
  ): (() => void) => {
    const sp = new URLSearchParams({ title: params.title, type: params.type || 'movie' });
    if (params.imdbId) sp.set('imdbId', params.imdbId);
    if (params.tmdbId) sp.set('tmdbId', String(params.tmdbId));
    if (params.season) sp.set('season', String(params.season));
    if (params.episode) sp.set('episode', String(params.episode));
    if (params.description) sp.set('description', params.description.slice(0, 200));

    const es = new EventSource(`/api/streams/live?${sp.toString()}`);
    es.addEventListener('meta', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (d.media) handlers.onMeta?.(d.media);
      } catch {
        // ignore parse failure
      }
    });
    es.addEventListener('streams', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (Array.isArray(d.streams)) handlers.onStreams(d.streams, d.cached);
      } catch {
        // ignore
      }
    });
    es.addEventListener('done', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        handlers.onDone?.(Number(d.total || 0));
      } catch {
        handlers.onDone?.(0);
      }
      es.close();
    });
    es.onerror = () => {
      es.close();
      handlers.onError?.();
    };
    return () => es.close();
  },

  subscribeLiveSearch: (
    query: string,
    handlers: {
      onSection: (orderedSections: FastSearchSection[]) => void;
      onDone: (sections: FastSearchSection[]) => void;
      onError?: () => void;
    },
  ): (() => void) => {
    const collected: FastSearchSection[] = [];
    const es = new EventSource(`/api/search/live?q=${encodeURIComponent(query)}`);
    es.addEventListener('section', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data) as {
          section?: FastSearchSection;
          orderedSections?: FastSearchSection[];
        };
        if (Array.isArray(d.orderedSections)) {
          handlers.onSection(d.orderedSections);
        } else if (d.section) {
          collected.push(d.section);
          collected.sort((a, b) => b.priority - a.priority);
          handlers.onSection([...collected]);
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('done', (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data) as { sections?: FastSearchSection[] };
        const finalList = Array.isArray(d.sections) ? [...d.sections].sort((a, b) => b.priority - a.priority) : [...collected];
        handlers.onDone(finalList);
      } catch {
        handlers.onDone([...collected]);
      }
      es.close();
    });
    es.onerror = () => {
      es.close();
      handlers.onError?.();
    };
    return () => es.close();
  },
};

export interface VlcProbeInfo {
  ok?: boolean;
  available: boolean;
  formatName?: string;
  durationSec?: number;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  audioTracks?: Array<{ index: number; codec: string; lang: string; title: string }>;
  copyableVideo?: boolean;
  needsRemux?: boolean;
}

export interface VlcRemuxSession {
  ok: boolean;
  sessionId: string;
  playlistUrl: string;
  durationSec: number;
  startSec: number;
  videoCodec: string;
  audioCodec: string;
  width?: number;
  height?: number;
  audioTracks?: Array<{ index: number; codec: string; lang: string; title: string }>;
}

export const vlcApi = {
  inspect: (url: string, headers?: Record<string, string> | null) =>
    apiJson<VlcProbeInfo>('/api/vlc/inspect', {
      method: 'POST',
      body: JSON.stringify({ url, headers }),
    }),
  startRemux: (params: {
    url: string;
    headers?: Record<string, string> | null;
    startSec?: number;
    forceTranscode?: boolean;
    audioIndex?: number;
  }) =>
    apiJson<VlcRemuxSession>('/api/vlc/remux', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  closeSession: (sessionId: string) =>
    fetch(`/api/vlc/session/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }).catch(() => {}),
};

const CLIENT_LANG_MATCHERS: Array<[string, RegExp]> = [
  ['English', /(?:\benglish\b|[\[\(\s|/+_-]eng(?=$|[\s\])|/+_-]))/i],
  ['Hindi', /(?:\bhindi\b|[\[\(\s|/+_-]hin(?=$|[\s\])|/+_-]))/i],
  ['Tamil', /(?:\btamil\b|[\[\(\s|/+_-]tam(?=$|[\s\])|/+_-]))/i],
  ['Telugu', /(?:\btelugu\b|[\[\(\s|/+_-]tel(?=$|[\s\])|/+_-]))/i],
  ['Malayalam', /(?:\bmalayalam\b|[\[\(]\s*mal\s*[\]\)])/i],
  ['Kannada', /(?:\bkannada\b|[\[\(\s|/+_-]kan(?=$|[\s\])|/+_-]))/i],
  ['Bengali', /(?:\bbengali\b|\bbangla\b|[\[\(]\s*ben\s*[\]\)])/i],
  ['Punjabi', /(?:\bpunjabi\b|[\[\(]\s*(?:pun|pan)\s*[\]\)])/i],
  ['Marathi', /(?:\bmarathi\b|[\[\(]\s*mar\s*[\]\)])/i],
  ['Japanese', /(?:\bjapanese\b|[\[\(\s|/+_-](?:jpn|jap)(?=$|[\s\])|/+_-]))/i],
  ['Korean', /(?:\bkorean\b|[\[\(\s|/+_-]kor(?=$|[\s\])|/+_-]))/i],
  ['Spanish', /(?:\bspanish\b|\blatino\b|\bcastellano\b|[\[\(]\s*(?:esp|spa)\s*[\]\)])/i],
  ['French', /(?:\bfrench\b|\bvostfr\b|[\[\(]\s*(?:fre|fra|vf)\s*[\]\)])/i],
  ['German', /(?:\bgerman\b|\bdeutsch\b|[\[\(]\s*(?:ger|deu)\s*[\]\)])/i],
  ['Italian', /(?:\bitalian\b|[\[\(]\s*ita\s*[\]\)])/i],
  ['Portuguese', /(?:\bportuguese\b|\bdublado\b|[\[\(]\s*por\s*[\]\)])/i],
  ['Arabic', /(?:\barabic\b|[\[\(]\s*ara\s*[\]\)])/i],
  ['Indonesian', /\b(?:indonesian|sub[\s._-]*indo)\b/i],
  ['Turkish', /(?:\bturkish\b|[\[\(]\s*tur\s*[\]\)])/i],
  ['Russian', /(?:\brussian\b|[\[\(]\s*rus\s*[\]\)])/i],
];

const CLIENT_SHORT_CODE_LANGS: Array<[string, RegExp]> = [
  ['English', /[\[\(]\s*en\s*[\]\)]/i],
  ['Hindi', /[\[\(]\s*hi\s*[\]\)]/i],
  ['Tamil', /[\[\(]\s*ta\s*[\]\)]/i],
  ['Telugu', /[\[\(]\s*te\s*[\]\)]/i],
  ['Malayalam', /[\[\(]\s*ml\s*[\]\)]/i],
  ['Kannada', /[\[\(]\s*kn\s*[\]\)]/i],
  ['Japanese', /[\[\(]\s*ja\s*[\]\)]/i],
  ['Korean', /[\[\(]\s*ko\s*[\]\)]/i],
];

const CLIENT_EMOJI_AUDIO_CODES: Array<[string, RegExp]> = [
  ['English', /\b(?:en|eng|english)\b/i],
  ['Hindi', /\b(?:hi|hin|hindi)\b/i],
  ['Tamil', /\b(?:ta|tam|tamil)\b/i],
  ['Telugu', /\b(?:te|tel|telugu)\b/i],
  ['Malayalam', /\b(?:ml|mal|malayalam)\b/i],
  ['Kannada', /\b(?:kn|kan|kannada)\b/i],
  ['Bengali', /\b(?:bn|ben|bengali|bangla)\b/i],
  ['Punjabi', /\b(?:pa|pan|pun|punjabi)\b/i],
  ['Marathi', /\b(?:mr|mar|marathi)\b/i],
  ['Japanese', /\b(?:ja|jpn|jap|japanese)\b/i],
  ['Korean', /\b(?:ko|kor|korean)\b/i],
  ['Spanish', /\b(?:es|spa|esp|spanish|latino|castellano)\b/i],
  ['French', /\b(?:fr|fre|fra|french|vf|vostfr)\b/i],
  ['German', /\b(?:de|ger|deu|german|deutsch)\b/i],
  ['Italian', /\b(?:it|ita|italian)\b/i],
  ['Portuguese', /\b(?:pt|por|portuguese|dublado)\b/i],
  ['Arabic', /\b(?:ar|ara|arab|arabic)\b/i],
  ['Indonesian', /\b(?:id|ind|indo|indonesian)\b/i],
  ['Turkish', /\b(?:tr|tur|turkish)\b/i],
  ['Russian', /\b(?:ru|rus|russian)\b/i],
];

function stripSubMentions(text: string): string {
  return text
    .replace(/💬[^•|\n]*/g, ' ')
    .replace(/\b(?:e-?subs?|hard\s*subs?|soft\s*subs?|subtitles?|subs?)\s*[:\-–=]*\s*[^\n|•\]]*/gi, ' ')
    .replace(/\b(?:no\s+subs?|with\s+subs?)\b/gi, ' ');
}

export function enrichStreamLanguages(stream: StreamSource, _titleHint?: string): StreamSource {
  const rec = stream as unknown as Record<string, unknown>;
  const rawCombined = [
    rec.audio,
    rec.language,
    rec.lang,
    stream.source,
    stream.quality,
    stream.description,
  ]
    .filter(Boolean)
    .join(' ');

  const speakerMatches = rawCombined.match(/🔊[^•|\n]*/g) || [];
  const hay = stripSubMentions(rawCombined).replace(/🔊[^•|\n]*/g, ' ');

  // Always recompute cleanly from cleaned metadata (never keep polluted subtitle matches)
  const found = new Set<string>();
  for (const seg of speakerMatches) {
    for (const [label, re] of CLIENT_EMOJI_AUDIO_CODES) {
      if (re.test(seg)) found.add(label);
    }
  }
  for (const [label, re] of CLIENT_LANG_MATCHERS) {
    if (re.test(hay)) found.add(label);
  }
  for (const [label, re] of CLIENT_SHORT_CODE_LANGS) {
    if (re.test(hay)) found.add(label);
  }
  if (found.size === 0 && Array.isArray(stream.languages)) {
    for (const l of stream.languages) found.add(l);
  }
  const explicitDual =
    /\b(dual[\s._-]*audio|multi[\s._-]*audio|dual\s*lang|multi\s*lang|multi\s*dub|hin[\s._+&/-]+eng|eng[\s._+&/-]+hin)\b/i.test(
      `${speakerMatches.join(' ')} ${hay}`,
    );
  const languages = Array.from(found);
  return {
    ...stream,
    languages,
    isDualAudio: Boolean(explicitDual || languages.length >= 2),
  };
}

export interface WatchSessionSnapshot {
  item: MediaItem;
  episode?: Episode;
  stream: StreamSource;
  allStreams?: StreamSource[];
  preferredLanguage?: string;
  activeAudioIndex?: number;
  resumeSec?: number;
  savedAt: number;
}

const LAST_WATCH_SESSION_KEY = 'cinehole_last_watch_session_v1';

export function saveLastWatchSession(session: Omit<WatchSessionSnapshot, 'savedAt'>) {
  try {
    const compact: WatchSessionSnapshot = {
      ...session,
      allStreams: session.allStreams ? session.allStreams.slice(0, 25) : undefined,
      savedAt: Date.now(),
    };
    localStorage.setItem(LAST_WATCH_SESSION_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLastWatchSession(): WatchSessionSnapshot | null {
  try {
    const raw = localStorage.getItem(LAST_WATCH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WatchSessionSnapshot;
    if (!parsed || !parsed.item || !parsed.stream?.url) return null;
    return parsed;
  } catch {
    return null;
  }
}
