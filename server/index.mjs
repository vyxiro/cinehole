import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';

process.on('uncaughtException', (err) => {
  console.error('[CineHole] Uncaught exception kept alive:', err?.message || err);
});
process.on('unhandledRejection', (err) => {
  console.error('[CineHole] Unhandled rejection kept alive:', err?.message || err);
});
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ROOT_DIR,
  loadState,
  updateState,
  deletePluginScript,
  writeNuvioScript,
  deleteNuvioScript,
  ensureUserProfileId,
  loadUserProfile,
  updateUserProfile,
  parseCookieHeader,
} from './storage.mjs';
import {
  handleMediaProxy,
  handleSubtitleVtt,
  getInlineM3u8,
  getProxyCacheStats,
  isAllowedPublicUrl,
  prewarmStreamUrl,
  resolveMagicStreamUrl,
} from './proxy.mjs';
import { handlePosterProxy } from './posterProxy.mjs';
import {
  invokeSkyPlugin,
  installSkyPackage,
  resolveRepoUrl,
  getExtensionLogs,
  clearExtensionLogs,
  pushExtLog,
} from './skyJsEngine.mjs';
import { runNuvioScraper } from './nuvioEngine.mjs';
import { ensureAllLibrariesBootstrapped } from './bootstrap.mjs';
import {
  getAllProviderMetrics,
  runFastSearchEngine,
  runFastStreamsEngine,
  warmOnBoot,
} from './godSpeedEngine.mjs';
import {
  closeVlcSession,
  handleVlcAssetRequest,
  inspectMediaStream,
  startVlcRemuxSession,
} from './vlcEngine.mjs';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const app = express();
app.use(cors());
app.use(express.json({ limit: '4mb' }));

// Simple in-memory TTL cache for external metadata endpoints
const apiCache = new Map();
function getCached(key) {
  const entry = apiCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expires) {
    apiCache.delete(key);
    return null;
  }
  return entry.value;
}
function setCached(key, value, ttlMs) {
  if (apiCache.size > 300) {
    const oldest = apiCache.keys().next().value;
    apiCache.delete(oldest);
  }
  apiCache.set(key, { value, expires: Date.now() + ttlMs });
}

// ── First-Visit Human / Bot Protection Gate & Health ─────────────────────────

const BOT_HMAC_SECRET = process.env.BOT_SECRET || crypto.randomBytes(24).toString('hex');

function signToken(payload) {
  return crypto.createHmac('sha256', BOT_HMAC_SECRET).update(payload).digest('hex').slice(0, 24);
}

function hasValidHumanCookie(req) {
  const cookies = parseCookieHeader(req?.headers?.cookie);
  const val = String(cookies.cinehole_human || '');
  const parts = val.split('.');
  if (parts.length !== 2) return false;
  return signToken(parts[0]) === parts[1];
}

function requireHumanOnPublicCloud(req, res, next) {
  if (!process.env.RENDER) return next();
  if (hasValidHumanCookie(req)) return next();
  const sfs = String(req.headers['sec-fetch-site'] || '');
  if (sfs === 'same-origin') return next();
  res.status(403).json({ error: 'Browser verification required' });
}

app.get('/api/bot-challenge', (_req, res) => {
  const a = 3 + Math.floor(Math.random() * 14);
  const b = 2 + Math.floor(Math.random() * 12);
  const ts = String(Date.now());
  const sig = signToken(`${ts}:${a}:${b}`);
  res.json({ a, b, ts, sig });
});

app.post('/api/verify-human', (req, res) => {
  const { a, b, ts, sig, answer } = req.body || {};
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || ua.length < 10) {
    res.status(403).json({ ok: false, error: 'Browser check failed' });
    return;
  }
  const expectedSig = signToken(`${ts}:${a}:${b}`);
  if (sig !== expectedSig || Number(answer) !== Number(a) + Number(b)) {
    res.status(403).json({ ok: false, error: 'Verification failed' });
    return;
  }
  const nonce = crypto.randomBytes(8).toString('hex');
  const cookieVal = `${nonce}.${signToken(nonce)}`;
  ensureUserProfileId(req, res);
  res.append('Set-Cookie', `cinehole_human=${cookieVal}; Path=/; Max-Age=2592000; SameSite=Lax`);
  res.json({ ok: true, humanVerified: true });
});

app.get('/api/health', (_, res) => {
  res.json({ ok: true, app: 'CineHole', version: '1.0.0' });
});

function buildClientStatePayload(globalState, profile, req) {
  return {
    ...globalState,
    humanVerified: hasValidHumanCookie(req),
    addons: (globalState.addons || []).map((a) => ({
      id: a.id,
      name: a.name,
      manifestUrl: a.manifestUrl,
      types: a.types,
      catalogs: a.catalogs,
      enabled: a.enabled,
    })),
    extensions: (globalState.extensions || []).map((e) => ({
      id: e.id,
      packageName: e.packageName,
      name: e.name,
      version: e.version,
      description: e.description,
      icon: e.icon,
      types: e.types,
      categories: e.categories,
      enabled: e.enabled,
      builtIn: e.builtIn,
    })),
    repositories: [],
    nuvioPlugins: [],
    bookmarks: profile.bookmarks,
    history: profile.history,
    settings: { ...globalState.settings, ...(profile.settings || {}) },
  };
}

app.get('/api/state', async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const uid = ensureUserProfileId(req, res);
    const [globalState, profile] = await Promise.all([loadState(), loadUserProfile(uid)]);
    res.json(buildClientStatePayload(globalState, profile, req));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/state', async (req, res) => {
  try {
    const uid = ensureUserProfileId(req, res);
    const patch = req.body || {};

    // Per-user data (history, bookmarks, UI prefs) is strictly isolated by cookie uid
    const profile = await updateUserProfile(uid, (cur) => {
      if (Array.isArray(patch.bookmarks)) cur.bookmarks = patch.bookmarks;
      if (Array.isArray(patch.history)) cur.history = patch.history;
      if (patch.settings && typeof patch.settings === 'object') {
        const PERSONAL_KEYS = [
          'theme',
          'activeExtensionId',
          'watchHistoryEnabled',
          'preferredSubtitleLang',
          'preferredAudioLang',
          'subtitleFontSize',
          'subtitleColor',
          'subtitleBgOpacity',
          'autoPlayNext',
          'defaultPlaybackSpeed',
        ];
        cur.settings = cur.settings || {};
        for (const k of PERSONAL_KEYS) {
          if (patch.settings[k] !== undefined) cur.settings[k] = patch.settings[k];
        }
      }
      return cur;
    });

    let globalState = await loadState();
    const hasGlobalPatch =
      Array.isArray(patch.addons) ||
      Array.isArray(patch.extensions) ||
      Array.isArray(patch.repositories) ||
      Array.isArray(patch.nuvioRepos) ||
      Array.isArray(patch.nuvioPlugins);

    if (hasGlobalPatch) {
      globalState = await updateState((cur) => {
        if (Array.isArray(patch.addons)) cur.addons = patch.addons;
        if (Array.isArray(patch.extensions)) cur.extensions = patch.extensions;
        if (Array.isArray(patch.repositories)) cur.repositories = patch.repositories;
        if (Array.isArray(patch.nuvioRepos)) cur.nuvioRepos = patch.nuvioRepos;
        if (Array.isArray(patch.nuvioPlugins)) cur.nuvioPlugins = patch.nuvioPlugins;
        return cur;
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json(buildClientStatePayload(globalState, profile, req));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── CORS / HLS Media & Subtitle Proxy ───────────────────────────────────────

app.get('/api/proxy', handleMediaProxy);
app.get('/api/proxy.ts', handleMediaProxy);
app.get('/api/poster', handlePosterProxy);
app.get('/api/subtitle/vtt', handleSubtitleVtt);
app.get('/api/inline-m3u8/:id', (req, res) => {
  const m3u8 = getInlineM3u8(req.params.id);
  if (!m3u8) {
    res.status(404).send('Playlist expired');
    return;
  }
  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(m3u8);
});

// ── TMDB API Proxy ──────────────────────────────────────────────────────────

app.get('/api/tmdb/*', async (req, res) => {
  const state = await loadState();
  const apiKey =
    req.headers['x-tmdb-key'] ||
    req.query.api_key ||
    state.settings.tmdbApiKey ||
    process.env.TMDB_API_KEY ||
    '';

  if (!apiKey) {
    res.status(400).json({ error: 'TMDB API key not configured' });
    return;
  }

  const subPath = req.params[0] || '';
  const url = new URL(`https://api.themoviedb.org/3/${subPath}`);
  for (const [k, v] of Object.entries(req.query)) {
    if (k !== 'api_key' && v !== undefined) url.searchParams.set(k, String(v));
  }
  url.searchParams.set('api_key', String(apiKey));

  const cacheKey = `tmdb:${url.toString()}`;
  const cached = getCached(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const upstream = await fetch(url.toString(), { headers: { Accept: 'application/json' } });
    const data = await upstream.json();
    if (!upstream.ok) {
      res.status(upstream.status).json(data);
      return;
    }
    setCached(cacheKey, data, 15 * 60 * 1000);
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ── AniList GraphQL Proxy (No API Key Required) ─────────────────────────────

app.post('/api/anilist', async (req, res) => {
  const { query, variables } = req.body || {};
  if (!query) {
    res.status(400).json({ error: 'Missing GraphQL query' });
    return;
  }
  const cacheKey = `anilist:${JSON.stringify({ query, variables })}`;
  const cached = getCached(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }
  try {
    const upstream = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables }),
    });
    const data = await upstream.json();
    if (upstream.ok) setCached(cacheKey, data, 5 * 60 * 1000);
    res.status(upstream.status).json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

// ── Stremio Add-on Protocol ─────────────────────────────────────────────────

function normalizeManifestUrl(raw) {
  let u = String(raw || '').trim();
  if (u.startsWith('stremio://')) u = `https://${u.slice('stremio://'.length)}`;
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  if (!u.endsWith('/manifest.json')) {
    u = `${u.replace(/\/+$/, '')}/manifest.json`;
  }
  return u;
}

function addonBaseUrl(manifestUrl) {
  return normalizeManifestUrl(manifestUrl).replace(/\/manifest\.json$/, '');
}

const COPYRIGHT_RISK_RX = /(?:torrent|magnet|p2p|pirate(?:bay)?|yify|rarbg|1337x|1377x|kickass|eztv|limetorrent|h33t|iptv)/i;

app.get('/api/addons/community', async (req, res) => {
  const force = req.query.refresh === '1';
  const cacheKey = 'stremio:community';
  if (!force) {
    const cached = getCached(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }
  }
  try {
    const upstream = await fetch('https://api.strem.io/addonscollection.json', {
      headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA },
    });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const list = await upstream.json();
    const seen = new Set();
    const out = [];
    for (const entry of Array.isArray(list) ? list : []) {
      const m = entry?.manifest;
      const tUrl = entry?.transportUrl;
      if (!m?.id || !m?.name || !tUrl) continue;
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      if (m.behaviorHints?.p2p) continue;
      const hay = `${m.id} ${m.name} ${m.description || ''}`;
      if (COPYRIGHT_RISK_RX.test(hay)) continue;
      out.push({ transportUrl: tUrl, manifest: m });
    }
    setCached(cacheKey, out, 3 * 60 * 60 * 1000);
    res.json(out);
  } catch (err) {
    res.status(502).json({ error: `Community add-on fetch failed: ${err.message}` });
  }
});

app.post('/api/addons/manifest', async (req, res) => {
  try {
    const manifestUrl = normalizeManifestUrl(req.body?.url);
    if (!isAllowedPublicUrl(manifestUrl)) {
      res.status(400).json({ error: 'Invalid manifest URL' });
      return;
    }
    const upstream = await fetch(manifestUrl, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const manifest = await upstream.json();
    if (!manifest?.id || !manifest?.name) throw new Error('Invalid Stremio manifest');
    res.json({ manifestUrl, manifest });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/addons/catalog', async (req, res) => {
  try {
    const { manifestUrl, type = 'movie', id = 'top', search, genre, skip } = req.query;
    const base = addonBaseUrl(String(manifestUrl || 'https://v3-cinemeta.strem.io/manifest.json'));
    if (!isAllowedPublicUrl(base)) {
      res.status(400).json({ error: 'Invalid addon URL' });
      return;
    }
    const extras = [];
    if (search) extras.push(`search=${encodeURIComponent(String(search))}`);
    if (genre) extras.push(`genre=${encodeURIComponent(String(genre))}`);
    if (skip) extras.push(`skip=${encodeURIComponent(String(skip))}`);
    const extraPath = extras.length > 0 ? `/${extras.join('&')}` : '';
    const url = `${base}/catalog/${encodeURIComponent(String(type))}/${encodeURIComponent(String(id))}${extraPath}.json`;

    const cached = getCached(`cat:${url}`);
    if (cached) {
      res.json(cached);
      return;
    }
    const upstream = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const data = await upstream.json();
    setCached(`cat:${url}`, data, 15 * 60 * 1000);
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/addons/meta', async (req, res) => {
  try {
    const { manifestUrl, type = 'movie', id } = req.query;
    if (!id) {
      res.status(400).json({ error: 'Missing id' });
      return;
    }
    const base = addonBaseUrl(String(manifestUrl || 'https://v3-cinemeta.strem.io/manifest.json'));
    if (!isAllowedPublicUrl(base)) {
      res.status(400).json({ error: 'Invalid addon URL' });
      return;
    }
    const url = `${base}/meta/${encodeURIComponent(String(type))}/${encodeURIComponent(String(id))}.json`;
    const cached = getCached(`meta:${url}`);
    if (cached) {
      res.json(cached);
      return;
    }
    const upstream = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const data = await upstream.json();
    setCached(`meta:${url}`, data, 30 * 60 * 1000);
    res.json(data);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/addons/streams', async (req, res) => {
  try {
    const { addons = [], type = 'movie', id } = req.body || {};
    if (!id) {
      res.status(400).json({ error: 'Missing id' });
      return;
    }
    const results = [];
    await Promise.all(
      addons
        .filter((a) => {
          if (a?.enabled === false || !a?.manifestUrl) return false;
          const resList = Array.isArray(a.resources)
            ? a.resources.map((r) => (typeof r === 'string' ? r : r?.name))
            : [];
          return resList.length === 0 || resList.includes('stream');
        })
        .map(async (addon) => {
          const base = addonBaseUrl(addon.manifestUrl);
          if (!isAllowedPublicUrl(base)) return;
          const url = `${base}/stream/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
          try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 18000);
            const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA }, signal: ctrl.signal });
            clearTimeout(timer);
            if (!r.ok) return;
            const data = await r.json();
            for (const s of Array.isArray(data?.streams) ? data.streams : []) {
              if (!s?.url) continue;
              const reqHeaders = s.behaviorHints?.proxyHeaders?.request || null;
              results.push({
                url: resolveMagicStreamUrl(s.url, reqHeaders),
                rawUrl: s.url,
                source: s.name || s.title || addon.name,
                description: s.title || s.description || '',
                quality: /(\d{3,4}p|4k)/i.exec(`${s.name || ''} ${s.title || ''}`)?.[1] || 'Auto',
                headers: reqHeaders,
                subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
                provider: `Stremio · ${addon.name}`,
              });
            }
          } catch {
            // Skip failing addon silently
          }
        }),
    );
    res.json({ streams: results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/addons/subtitles', async (req, res) => {
  try {
    const { addons = [], type = 'movie', id } = req.body || {};
    if (!id) {
      res.json({ subtitles: [] });
      return;
    }
    const out = [];
    await Promise.all(
      addons
        .filter((a) => {
          if (a?.enabled === false || !a?.manifestUrl) return false;
          const resList = Array.isArray(a.resources)
            ? a.resources.map((r) => (typeof r === 'string' ? r : r?.name))
            : [];
          return resList.length === 0 || resList.includes('subtitles');
        })
        .map(async (addon) => {
          const base = addonBaseUrl(addon.manifestUrl);
          if (!isAllowedPublicUrl(base)) return;
          const url = `${base}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}.json`;
          try {
            const r = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA } });
            if (!r.ok) return;
            const data = await r.json();
            for (const sub of Array.isArray(data?.subtitles) ? data.subtitles : []) {
              if (!sub?.url) continue;
              out.push({
                id: `${addon.id}_${sub.id || out.length}`,
                url: `/api/subtitle/vtt?url=${encodeURIComponent(sub.url)}`,
                rawUrl: sub.url,
                lang: sub.lang || 'en',
                label: `${sub.lang || 'Sub'} (${addon.name})`,
              });
            }
          } catch {
            // ignore
          }
        }),
    );
    res.json({ subtitles: out });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── SkyStream JS Extensions ─────────────────────────────────────────────────

app.post('/api/addons/sync-community', async (_, res) => {
  try {
    const upstream = await fetch('https://api.strem.io/addonscollection.json', {
      headers: { Accept: 'application/json', 'User-Agent': DEFAULT_UA },
    });
    if (!upstream.ok) throw new Error(`HTTP ${upstream.status}`);
    const list = await upstream.json();
    const candidates = (Array.isArray(list) ? list : []).filter((entry) => {
      const m = entry?.manifest;
      const tUrl = entry?.transportUrl;
      if (!m?.id || !m?.name || !tUrl) return false;
      if (m.behaviorHints?.p2p || m.behaviorHints?.configurationRequired) return false;
      const hay = `${m.id} ${m.name} ${m.description || ''}`;
      return !COPYRIGHT_RISK_RX.test(hay);
    });

    const verified = await Promise.all(
      candidates.map(async (entry) => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        try {
          const r = await fetch(entry.transportUrl, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
          clearTimeout(timer);
          if (!r.ok) return null;
          const m = await r.json();
          if (!m?.id || !m?.name || m.behaviorHints?.configurationRequired) return null;
          return {
            id: String(m.id),
            name: String(m.name),
            version: String(m.version || '1.0.0'),
            description: m.description ? String(m.description) : undefined,
            logo: m.logo ? String(m.logo) : undefined,
            manifestUrl: entry.transportUrl,
            enabled: true,
            types: Array.isArray(m.types) ? m.types.map(String) : ['movie', 'series'],
            idPrefixes: Array.isArray(m.idPrefixes) ? m.idPrefixes.map(String) : undefined,
            resources: Array.isArray(m.resources) ? m.resources : [],
            catalogs: Array.isArray(m.catalogs) ? m.catalogs : [],
          };
        } catch {
          clearTimeout(timer);
          return null;
        }
      }),
    );

    const liveAddons = verified.filter(Boolean);
    let addedCount = 0;
    const next = await updateState((s) => {
      const existing = new Map((s.addons || []).map((a) => [a.id, a]));
      for (const a of liveAddons) {
        if (!existing.has(a.id)) addedCount++;
        existing.set(a.id, { ...a, enabled: existing.get(a.id)?.enabled ?? true, builtIn: existing.get(a.id)?.builtIn });
      }
      s.addons = Array.from(existing.values());
      return s;
    });
    res.json({ installedCount: liveAddons.length, addedCount, state: next });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.post('/api/extensions/resolve-repo', async (req, res) => {
  try {
    const autoInstall = req.body?.autoInstall !== false;
    const repo = await resolveRepoUrl(req.body?.url);

    let installed = [];
    let failed = [];
    if (autoInstall && Array.isArray(repo.plugins) && repo.plugins.length > 0) {
      const CONCURRENCY = 6;
      for (let i = 0; i < repo.plugins.length; i += CONCURRENCY) {
        const chunk = repo.plugins.slice(i, i + CONCURRENCY);
        const results = await Promise.allSettled(chunk.map((p) => installSkyPackage(p)));
        results.forEach((r, idx) => {
          if (r.status === 'fulfilled') installed.push(r.value);
          else failed.push({ name: chunk[idx]?.name || chunk[idx]?.packageName, error: r.reason?.message || 'Failed' });
        });
      }
    }

    const next = await updateState((s) => {
      for (const rEntry of repo.repos || []) {
        const idx = s.repositories.findIndex((r) => r.url === rEntry.url);
        if (idx >= 0) s.repositories[idx] = rEntry;
        else s.repositories.push(rEntry);
      }
      for (const meta of installed) {
        const idx = s.extensions.findIndex((e) => e.packageName === meta.packageName);
        if (idx >= 0) s.extensions[idx] = { ...s.extensions[idx], ...meta };
        else s.extensions.push(meta);
      }
      return s;
    });

    res.json({
      ...repo,
      installedCount: installed.length,
      failedCount: failed.length,
      failed,
      state: next,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/extensions/install', async (req, res) => {
  try {
    const plugin = req.body?.plugin;
    const inlineCode = req.body?.code;
    if (!plugin?.packageName && !plugin?.url && !plugin?.sourceUrl) {
      res.status(400).json({ error: 'Plugin missing packageName or URL' });
      return;
    }
    const meta = await installSkyPackage(plugin, inlineCode || null);
    const next = await updateState((s) => {
      const idx = s.extensions.findIndex((e) => e.packageName === meta.packageName);
      if (idx >= 0) s.extensions[idx] = { ...s.extensions[idx], ...meta };
      else s.extensions.push(meta);
      s.settings.activeExtensionId = meta.packageName;
      return s;
    });
    res.json({ plugin: meta, state: next });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/extensions/:packageName', async (req, res) => {
  const pkg = req.params.packageName;
  if (pkg === 'dev.cinehole.showcase') {
    res.status(400).json({ error: 'Built-in showcase plugin can be disabled, not deleted.' });
    return;
  }
  await deletePluginScript(pkg);
  const next = await updateState((s) => {
    s.extensions = s.extensions.filter((e) => e.packageName !== pkg);
    if (s.settings.activeExtensionId === pkg) {
      s.settings.activeExtensionId = s.extensions[0]?.packageName || '';
    }
    return s;
  });
  res.json(next);
});

app.post('/api/extensions/run', async (req, res) => {
  const { packageName, fn, args = [] } = req.body || {};
  const arrayFns = new Set(['search', 'loadStreams', 'getProviders']);
  try {
    const state = await loadState();
    const plugin = state.extensions.find((e) => e.packageName === packageName);
    if (!plugin) {
      res.status(404).json({ ok: false, data: arrayFns.has(fn) ? [] : null, error: `Extension "${packageName}" not found` });
      return;
    }
    const allowed = new Set(['getHome', 'search', 'load', 'loadStreams', 'getProviders', 'getSettings']);
    if (!allowed.has(fn)) {
      res.status(400).json({ ok: false, data: null, error: `Disallowed plugin function: ${fn}` });
      return;
    }
    const cacheKey = `ext:${packageName}:${fn}:${JSON.stringify(args)}`;
    if (fn === 'getHome') {
      const hit = getCached(cacheKey);
      if (hit) {
        res.json({ ok: true, data: hit, cached: true });
        return;
      }
    }
    const data = await invokeSkyPlugin(plugin, fn, args, null, {
      timeoutMs: fn === 'getHome' ? 4500 : 8000,
      preferences: state.pluginPreferences?.[packageName] || {},
    });
    if (fn === 'getHome' && data) setCached(cacheKey, data, 5 * 60 * 1000);
    res.json({ ok: true, data });
  } catch (err) {
    res.json({
      ok: false,
      data: arrayFns.has(fn) ? [] : null,
      error: err?.message || 'Extension call failed',
    });
  }
});

// ── God-Speed Parallel Stream, Pre-Warm & Priority Search Engine ─────────────

function writeSse(res, event, payload) {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

app.get('/api/streams/live', requireHumanOnPublicCloud, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders?.();

  const ac = new AbortController();
  req.on('close', () => ac.abort());

  try {
    const { title = '', imdbId = '', tmdbId = '', type = 'movie', season, episode, description = '' } = req.query;
    await runFastStreamsEngine(
      {
        title: String(title),
        imdbId: String(imdbId),
        tmdbId: String(tmdbId),
        type: String(type),
        season: season ? Number(season) : undefined,
        episode: episode ? Number(episode) : undefined,
        description: String(description),
      },
      (ev) => writeSse(res, ev.type, ev),
      ac.signal,
    );
  } catch (err) {
    writeSse(res, 'error', { message: err?.message || String(err) });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.post('/api/streams/fast', async (req, res) => {
  try {
    const data = await runFastStreamsEngine(req.body || {}, () => {});
    res.json({ ok: true, ...data });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/streams/prewarm', async (req, res) => {
  try {
    const { url, headers, title, imdbId, tmdbId, type, season, episode } = req.body || {};
    if (url) {
      const ok = await prewarmStreamUrl(String(url), headers || null);
      void inspectMediaStream(String(url), headers || null).catch(() => {});
      res.json({ ok });
      return;
    }
    if (title || imdbId || tmdbId) {
      // Background non-blocking pre-warm for upcoming play/hero
      void runFastStreamsEngine({ title, imdbId, tmdbId, type, season, episode }).catch(() => {});
      res.json({ ok: true, background: true });
      return;
    }
    res.json({ ok: false });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/search/live', requireHumanOnPublicCloud, async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders?.();

  const ac = new AbortController();
  req.on('close', () => ac.abort());

  try {
    const q = String(req.query.q || '');
    await runFastSearchEngine(q, (ev) => writeSse(res, ev.type, ev), ac.signal);
  } catch (err) {
    writeSse(res, 'error', { message: err?.message || String(err) });
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.get('/api/godspeed/stats', async (_, res) => {
  const metrics = await getAllProviderMetrics();
  res.json({
    ok: true,
    proxyCache: getProxyCacheStats(),
    providersTracked: Object.keys(metrics).length,
    topFastProviders: Object.entries(metrics)
      .filter(([, m]) => m.okCount > 0)
      .sort((a, b) => a[1].avgMs - b[1].avgMs)
      .slice(0, 15)
      .map(([k, v]) => ({ provider: k, avgMs: v.avgMs, bestStreamMs: v.bestStreamMs, okCount: v.okCount })),
  });
});

// ── VLC-Grade Media Inspector & Live FFmpeg Zero-Latency Remux Engine ────────

app.post('/api/vlc/inspect', async (req, res) => {
  try {
    const { url, headers } = req.body || {};
    if (!url) {
      res.status(400).json({ error: 'Missing stream url' });
      return;
    }
    const info = await inspectMediaStream(String(url), headers || null);
    res.json({ ok: true, ...info });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/vlc/remux', async (req, res) => {
  try {
    const { url, headers, startSec = 0, forceTranscode = false, audioIndex = 0 } = req.body || {};
    if (!url) {
      res.status(400).json({ error: 'Missing stream url' });
      return;
    }
    const session = await startVlcRemuxSession({
      streamUrl: String(url),
      headersJson: headers || null,
      startSec: Number(startSec || 0),
      forceTranscode: Boolean(forceTranscode),
      audioIndex: Number(audioIndex || 0),
    });
    res.json({ ok: true, ...session });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/vlc/hls/:sessionId/:filename', async (req, res) => {
  await handleVlcAssetRequest(req.params.sessionId, req.params.filename, res);
});

app.delete('/api/vlc/session/:sessionId', async (req, res) => {
  await closeVlcSession(req.params.sessionId);
  res.json({ ok: true });
});

app.get('/api/extensions/logs', (_, res) => {
  res.json({ logs: getExtensionLogs() });
});

app.delete('/api/extensions/logs', (_, res) => {
  clearExtensionLogs();
  res.json({ ok: true });
});

// ── Nuvio Scrapers ──────────────────────────────────────────────────────────

app.post('/api/nuvio/fetch-repo', async (req, res) => {
  try {
    const url = String(req.body?.url || '').trim();
    if (!isAllowedPublicUrl(url)) {
      res.status(400).json({ error: 'Invalid Nuvio repository URL' });
      return;
    }
    const r = await fetch(url, { headers: { 'User-Agent': DEFAULT_UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const scrapers = Array.isArray(data?.scrapers)
      ? data.scrapers
      : Array.isArray(data?.plugins)
        ? data.plugins
        : Array.isArray(data)
          ? data
          : [];
    res.json({ url, name: data?.name || new URL(url).hostname, scrapers });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/nuvio/install', async (req, res) => {
  try {
    const plugin = req.body?.plugin;
    if (!plugin?.id || !plugin?.url) {
      res.status(400).json({ error: 'Nuvio plugin requires id and url' });
      return;
    }
    if (!isAllowedPublicUrl(plugin.url)) {
      res.status(400).json({ error: 'Invalid Nuvio script URL' });
      return;
    }
    const r = await fetch(plugin.url, { headers: { 'User-Agent': DEFAULT_UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const code = await r.text();
    await writeNuvioScript(plugin.id, code);
    const saved = {
      id: plugin.id,
      name: plugin.name || plugin.id,
      version: plugin.version || '1.0.0',
      url: plugin.url,
      enabled: true,
      supportedTypes: plugin.supportedTypes || ['movie', 'tv'],
      settings: plugin.settings || {},
    };
    const next = await updateState((s) => {
      const idx = s.nuvioPlugins.findIndex((p) => p.id === saved.id);
      if (idx >= 0) s.nuvioPlugins[idx] = { ...s.nuvioPlugins[idx], ...saved };
      else s.nuvioPlugins.push(saved);
      return s;
    });
    res.json({ plugin: saved, state: next });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/nuvio/:id', async (req, res) => {
  await deleteNuvioScript(req.params.id);
  const next = await updateState((s) => {
    s.nuvioPlugins = s.nuvioPlugins.filter((p) => p.id !== req.params.id);
    return s;
  });
  res.json(next);
});

app.post('/api/nuvio/streams', async (req, res) => {
  try {
    const { tmdbId, mediaType = 'movie', season, episode } = req.body || {};
    if (!tmdbId) {
      res.json({ streams: [] });
      return;
    }
    const state = await loadState();
    const enabled = (state.nuvioPlugins || []).filter((p) => p.enabled !== false);
    const tmdbKey = req.headers['x-tmdb-key'] || state.settings.tmdbApiKey || '';
    const allStreams = [];
    await Promise.all(
      enabled.map(async (scraper) => {
        try {
          const list = await runNuvioScraper({
            scraperId: scraper.id,
            scraperName: scraper.name,
            tmdbId,
            mediaType,
            season,
            episode,
            settings: scraper.settings || {},
            tmdbKey,
          });
          allStreams.push(...list);
        } catch (e) {
          pushExtLog('error', `Nuvio:${scraper.name}`, e.message);
        }
      }),
    );
    res.json({ streams: allStreams });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── External Subtitles & IntroDB Skip Segments ──────────────────────────────

app.get('/api/subtitles/search', async (req, res) => {
  const { query = '', imdbId, tmdbId, season, episode, language = 'en' } = req.query;
  const state = await loadState();
  const osKey = req.headers['x-opensubtitles-key'] || state.settings.openSubtitlesApiKey || '';
  const subdlKey = req.headers['x-subdl-key'] || state.settings.subdlApiKey || '';
  const results = [];

  if (osKey) {
    try {
      const url = new URL('https://api.opensubtitles.com/api/v1/subtitles');
      const episodic = Number(season) > 0 || Number(episode) > 0;
      const cleanImdb = imdbId ? String(imdbId).replace(/^tt/i, '') : '';
      if (cleanImdb) url.searchParams.set(episodic ? 'parent_imdb_id' : 'imdb_id', cleanImdb);
      else if (tmdbId) url.searchParams.set(episodic ? 'parent_tmdb_id' : 'tmdb_id', String(tmdbId));
      else if (query) url.searchParams.set('query', String(query).toLowerCase());
      url.searchParams.set('languages', String(language));
      if (Number(season) > 0) url.searchParams.set('season_number', String(season));
      if (Number(episode) > 0) url.searchParams.set('episode_number', String(episode));

      const r = await fetch(url.toString(), {
        headers: { 'Api-Key': String(osKey), 'User-Agent': 'CineHole v1.0.0', Accept: 'application/json' },
      });
      if (r.ok) {
        const data = await r.json();
        for (const item of data?.data || []) {
          const attrs = item.attributes || {};
          const fileId = attrs.files?.[0]?.file_id;
          if (!fileId) continue;
          results.push({
            id: `os_${fileId}`,
            provider: 'OpenSubtitles',
            fileId,
            lang: attrs.language || String(language),
            label: attrs.release || attrs.files?.[0]?.file_name || `OpenSubtitles (${attrs.language})`,
            downloadCount: attrs.download_count || 0,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  if (subdlKey) {
    try {
      const url = new URL('https://api.subdl.com/api/v1/subtitles');
      url.searchParams.set('api_key', String(subdlKey));
      if (imdbId) url.searchParams.set('imdb_id', String(imdbId));
      else if (tmdbId) url.searchParams.set('tmdb_id', String(tmdbId));
      else if (query) url.searchParams.set('film_name', String(query));
      url.searchParams.set('languages', String(language).toUpperCase());
      if (Number(season) > 0) url.searchParams.set('season_number', String(season));
      if (Number(episode) > 0) url.searchParams.set('episode_number', String(episode));

      const r = await fetch(url.toString());
      if (r.ok) {
        const data = await r.json();
        for (const sub of data?.subtitles || []) {
          if (!sub?.url) continue;
          const fullUrl = sub.url.startsWith('http') ? sub.url : `https://dl.subdl.com${sub.url}`;
          results.push({
            id: `subdl_${sub.sd_id || results.length}`,
            provider: 'SubDL',
            url: `/api/subtitle/vtt?url=${encodeURIComponent(fullUrl)}`,
            lang: sub.lang || String(language),
            label: sub.release_name || sub.name || `SubDL (${sub.lang || language})`,
          });
        }
      }
    } catch {
      // ignore
    }
  }

  res.json({ subtitles: results });
});

app.post('/api/subtitles/opensubtitles/download', async (req, res) => {
  try {
    const state = await loadState();
    const osKey = req.headers['x-opensubtitles-key'] || state.settings.openSubtitlesApiKey || '';
    const { fileId } = req.body || {};
    if (!osKey || !fileId) {
      res.status(400).json({ error: 'OpenSubtitles API key and fileId required' });
      return;
    }
    const r = await fetch('https://api.opensubtitles.com/api/v1/download', {
      method: 'POST',
      headers: {
        'Api-Key': String(osKey),
        'User-Agent': 'CineHole v1.0.0',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ file_id: fileId }),
    });
    const data = await r.json();
    if (!r.ok || !data?.link) {
      res.status(r.status || 400).json({ error: data?.message || 'Failed to get subtitle link' });
      return;
    }
    res.json({ url: `/api/subtitle/vtt?url=${encodeURIComponent(data.link)}` });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/skip', async (req, res) => {
  const { imdbId, season, episode } = req.query;
  if (!imdbId || !season || !episode) {
    res.json({ segments: [] });
    return;
  }
  const cacheKey = `skip:${imdbId}:${season}:${episode}`;
  const cached = getCached(cacheKey);
  if (cached) {
    res.json({ segments: cached });
    return;
  }
  try {
    const url = `https://api.introdb.app/segments?imdb_id=${encodeURIComponent(String(imdbId))}&season=${encodeURIComponent(String(season))}&episode=${encodeURIComponent(String(episode))}`;
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!r.ok) {
      res.json({ segments: [] });
      return;
    }
    const data = await r.json();
    const segments = [];
    for (const [key, label] of [
      ['intro', 'Intro'],
      ['recap', 'Recap'],
      ['outro', 'Outro'],
    ]) {
      const seg = data?.[key];
      if (seg && typeof seg.start_sec === 'number' && typeof seg.end_sec === 'number' && seg.end_sec > seg.start_sec) {
        segments.push({ type: key, label, startSec: seg.start_sec, endSec: seg.end_sec });
      }
    }
    setCached(cacheKey, segments, 60 * 60 * 1000);
    res.json({ segments });
  } catch {
    res.json({ segments: [] });
  }
});

// ── Serve Production Build If Present ───────────────────────────────────────

const distDir = path.join(ROOT_DIR, 'dist');
try {
  await fs.access(path.join(distDir, 'index.html'));
  app.use(
    express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }),
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(distDir, 'index.html'));
  });
} catch {
  // Dev mode uses Vite server on :5173
}

const PORT = Number(process.env.PORT || 4747);
ensureAllLibrariesBootstrapped()
  .catch(() => {})
  .finally(() => {
    app.listen(PORT, () => {
      console.log(`CineHole API & Proxy server running at http://localhost:${PORT} (http://127.0.0.1:${PORT})`);
      void warmOnBoot();
    });
  });
