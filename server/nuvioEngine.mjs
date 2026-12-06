import vm from 'node:vm';
import crypto from 'node:crypto';
import bufferMod from 'node:buffer';
import utilMod from 'node:util';
import eventsMod from 'node:events';
import streamMod from 'node:stream';
import urlMod from 'node:url';
import qsMod from 'node:querystring';
import stringDecoderMod from 'node:string_decoder';
import assertMod from 'node:assert';
import pathMod from 'node:path';
import zlibMod from 'node:zlib';
import * as cheerio from 'cheerio';
import CryptoJS from 'crypto-js';
import { Agent, fetch as undiciFetch } from 'undici';
import { isAllowedPublicUrl, resolveMagicStreamUrl } from './proxy.mjs';
import { pushExtLog } from './skyJsEngine.mjs';
import { readNuvioScript } from './storage.mjs';

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const httpPool = new Agent({
  connections: 64,
  pipelining: 1,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  connect: { timeout: 5000 },
});

const nuvioCodeCache = new Map();
const MAX_NUVIO_CODE_CACHE = 24;
const cinemetaHintCache = new Map();

export function invalidateNuvioCodeCache(scraperId) {
  if (scraperId) nuvioCodeCache.delete(scraperId);
  else nuvioCodeCache.clear();
}

async function getNuvioCode(scraperId) {
  let code = nuvioCodeCache.get(scraperId);
  if (typeof code === 'string') {
    nuvioCodeCache.delete(scraperId);
    nuvioCodeCache.set(scraperId, code);
    return code;
  }
  code = await readNuvioScript(scraperId);
  if (nuvioCodeCache.size >= MAX_NUVIO_CODE_CACHE) {
    const oldest = nuvioCodeCache.keys().next().value;
    if (oldest !== undefined) nuvioCodeCache.delete(oldest);
  }
  nuvioCodeCache.set(scraperId, code);
  return code;
}

async function resolveImdbFromHintOrCinemeta(metaHint, mediaType) {
  if (metaHint?.imdbId) return metaHint;
  const key = `${mediaType}:${metaHint?.tmdbId || metaHint?.title || ''}`;
  if (cinemetaHintCache.has(key)) return { ...metaHint, ...cinemetaHintCache.get(key) };

  if (metaHint?.title) {
    try {
      const cType = mediaType === 'tv' || mediaType === 'series' ? 'series' : 'movie';
      const url = `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(metaHint.title)}.json`;
      const res = await undiciFetch(url, {
        dispatcher: httpPool,
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const j = await res.json();
        const match = (j.metas || [])[0];
        if (match?.imdb_id || match?.id) {
          const found = {
            imdbId: match.imdb_id || match.id,
            title: match.name || metaHint.title,
            year: match.releaseInfo ? parseInt(String(match.releaseInfo).slice(0, 4), 10) : metaHint.year,
          };
          cinemetaHintCache.set(key, found);
          return { ...metaHint, ...found };
        }
      }
    } catch {
      // Best-effort hint lookup
    }
  }
  return metaHint || {};
}

async function synthesizeTmdbResponse(targetUrl, metaHint, mediaType, tmdbId) {
  const u = new URL(targetUrl);
  const p = u.pathname;
  const resolved = await resolveImdbFromHintOrCinemeta({ ...metaHint, tmdbId }, mediaType);
  const yearNum = resolved.year || 2024;
  const dateStr = `${yearNum}-01-01`;
  const title = resolved.title || 'Movie';
  const imdbId = resolved.imdbId || (String(tmdbId).startsWith('tt') ? String(tmdbId) : '');
  const numericId = Number(tmdbId) || 0;
  const genres = Array.isArray(resolved.genres)
    ? resolved.genres.map((name, i) => ({ id: i + 1, name }))
    : [];

  let payload;
  if (p.includes('/external_ids')) {
    payload = { id: numericId, imdb_id: imdbId || null, tvdb_id: null };
  } else if (p.includes('/find/')) {
    const item = {
      id: numericId,
      imdb_id: imdbId || p.split('/find/')[1]?.split('/')[0] || null,
      title,
      name: title,
      release_date: dateStr,
      first_air_date: dateStr,
      overview: resolved.description || '',
    };
    payload = {
      movie_results: mediaType === 'tv' || mediaType === 'series' ? [] : [item],
      tv_results: mediaType === 'tv' || mediaType === 'series' ? [item] : [],
    };
  } else {
    payload = {
      id: numericId,
      imdb_id: imdbId || null,
      title,
      original_title: title,
      name: title,
      original_name: title,
      original_language: resolved.originalLanguage || 'en',
      release_date: dateStr,
      first_air_date: dateStr,
      runtime: resolved.duration || 120,
      overview: resolved.description || '',
      genres,
      number_of_seasons: 10,
      seasons: Array.from({ length: 10 }, (_, idx) => ({ season_number: idx + 1, episode_count: 24 })),
      external_ids: { imdb_id: imdbId || null },
    };
  }

  const text = JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    url: targetUrl,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => payload,
    arrayBuffer: async () => Buffer.from(text).buffer,
  };
}

export async function runNuvioScraper({
  scraperId,
  scraperName,
  tmdbId,
  mediaType,
  season,
  episode,
  settings = {},
  tmdbKey = '',
  mode = 'streams',
  metaHint = null,
  timeoutMs = 7500,
}) {
  const code = await getNuvioCode(scraperId);

  const safeHttpStub = {
    get: () => { throw new Error('Direct socket http module unsupported; use fetch'); },
    request: () => { throw new Error('Direct socket http module unsupported; use fetch'); },
    Agent: class {},
  };

  const moduleObj = { exports: {} };
  const sandbox = {
    globalThis: null,
    global: null,
    window: null,
    self: null,
    module: moduleObj,
    exports: moduleObj.exports,
    SCRAPER_ID: scraperId,
    NUVIO_SCRAPER_ID: scraperId,
    SCRAPER_SETTINGS: settings,
    NUVIO_SETTINGS: settings,
    SETTINGS: settings,
    settings,
    getScraperSetting: (key, fallback) => (settings[key] !== undefined ? settings[key] : fallback),
    TMDB_API_KEY: tmdbKey,
    TMDB_KEY: tmdbKey,
    process: {
      env: { TMDB_API_KEY: tmdbKey },
      platform: 'linux',
      version: 'v22.0.0',
      argv: [],
      nextTick: (fn, ...a) => Promise.resolve().then(() => fn(...a)),
    },
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Headers,
    AbortController,
    AbortSignal,
    atob: (s) => Buffer.from(String(s), 'base64').toString('binary'),
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    CryptoJS,
    crypto: crypto.webcrypto || crypto,
    console: {
      log: (...a) => pushExtLog('info', `Nuvio:${scraperName}`, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      info: (...a) => pushExtLog('info', `Nuvio:${scraperName}`, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      warn: (...a) => pushExtLog('warn', `Nuvio:${scraperName}`, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
      error: (...a) => pushExtLog('error', `Nuvio:${scraperName}`, a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
    },
    require: (mod) => {
      const m = String(mod).replace(/^node:/, '');
      if (m === 'cheerio' || m === 'cheerio-without-node-native') return cheerio;
      if (m === 'crypto-js') return CryptoJS;
      if (m === 'crypto') return crypto;
      if (m === 'buffer') return bufferMod;
      if (m === 'util') return utilMod;
      if (m === 'util/types') return utilMod.types;
      if (m === 'events') return eventsMod;
      if (m === 'stream') return streamMod;
      if (m === 'url') return urlMod;
      if (m === 'querystring') return qsMod;
      if (m === 'string_decoder') return stringDecoderMod;
      if (m === 'assert') return assertMod;
      if (m === 'path') return pathMod;
      if (m === 'zlib') return zlibMod;
      if (m === 'timers') return { setTimeout, clearTimeout, setInterval, clearInterval };
      if (m === 'http' || m === 'https' || m === 'http2') return safeHttpStub;
      if (m === 'net' || m === 'tls' || m === 'diagnostics_channel' || m === 'async_hooks') return {};
      throw new Error(`Unsupported require("${mod}") in Nuvio sandbox`);
    },
    fetch: async (url, init = {}) => {
      const target = String(url);
      if (target.startsWith('https://api.themoviedb.org/3/') && (!tmdbKey || target.includes('api_key=&') || target.endsWith('api_key='))) {
        return synthesizeTmdbResponse(target, metaHint, mediaType, tmdbId);
      }
      if (!isAllowedPublicUrl(target)) {
        return { ok: false, status: 0, statusText: 'Blocked URL', url: target, headers: new Headers(), text: async () => '', json: async () => null };
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, 6500));
      try {
        const headers = { 'User-Agent': DEFAULT_UA, ...(init.headers || {}) };
        const res = await undiciFetch(target, {
          dispatcher: httpPool,
          method: init.method || 'GET',
          headers,
          body: init.body,
          redirect: 'follow',
          signal: ctrl.signal,
        });
        const buf = Buffer.from(await res.arrayBuffer());
        let text = buf.toString('utf8');

        // Verify Einthusan search HTML actually contains a matching title (never return unrelated "Spyder" for "Spider-Man: Brand New Day")
        if (target.includes('einthusan-relay.onrender.com/search') && metaHint?.title && res.ok) {
          const $ = cheerio.load(text);
          const normTitle = (s) =>
            String(s || '')
              .toLowerCase()
              .replace(/['’]/g, '')
              .replace(/[^a-z0-9\s]/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
          const targetNorm = normTitle(metaHint.title);
          const targetTokens = new Set(targetNorm.split(' ').filter(Boolean));
          let matchedHref = '';
          $('a[href*="/movie/watch/"]').each((_, el) => {
            if (matchedHref) return;
            const href = $(el).attr('href') || '';
            const txt = normTitle($(el).text());
            if (!txt || txt.length < 2) return;
            const candTokens = new Set(txt.split(' ').filter(Boolean));
            let overlap = 0;
            for (const t of targetTokens) {
              if (candTokens.has(t)) overlap++;
            }
            const f1 = (2 * overlap) / Math.max(1, targetTokens.size + candTokens.size);
            if (txt === targetNorm || f1 >= 0.72) {
              matchedHref = href;
            }
          });
          text = matchedHref ? `<a href="${matchedHref}">${metaHint.title}</a>` : '';
        }

        return {
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          url: res.url,
          headers: res.headers,
          text: async () => text,
          json: async () => JSON.parse(text),
          arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        };
      } catch (e) {
        return { ok: false, status: 0, statusText: e.message, url: target, headers: new Headers(), text: async () => '', json: async () => null };
      } finally {
        clearTimeout(timer);
      }
    },
  };

  sandbox.globalThis = sandbox;
  sandbox.global = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { timeout: 900 });

  const exported = moduleObj.exports || sandbox.exports;
  if (mode === 'settings') {
    const onSettings = exported?.onSettings || sandbox.onSettings;
    if (typeof onSettings !== 'function') return [];
    const layout = await Promise.resolve(onSettings());
    return Array.isArray(layout) ? layout : [];
  }

  const getStreams = exported?.getStreams || sandbox.getStreams;
  if (typeof getStreams !== 'function') {
    throw new Error(`Nuvio scraper "${scraperName}" does not export getStreams()`);
  }

  const normalizedType = mediaType === 'series' ? 'tv' : String(mediaType || 'movie');
  const rawStreams = await Promise.race([
    Promise.resolve(getStreams(String(tmdbId), normalizedType, season ?? undefined, episode ?? undefined)),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${scraperName} timed out`)), timeoutMs)),
  ]);

  if (!Array.isArray(rawStreams)) return [];
  return rawStreams
    .filter((s) => s && typeof s === 'object' && s.url && !String(s.url).startsWith('magnet:'))
    .map((s) => ({
      url: resolveMagicStreamUrl(String(s.url), s.headers || null),
      rawUrl: String(s.url),
      source: s.name || s.title || s.server || scraperName,
      quality: s.quality || s.resolution || 'Auto',
      headers: s.headers || null,
      subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
      provider: `Nuvio · ${scraperName}`,
    }));
}
