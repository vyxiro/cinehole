import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Agent, fetch as undiciFetch } from 'undici';
import { DATA_DIR, isAllowedAddon, isAllowedExtension, isAllowedNuvioScraper, loadState } from './storage.mjs';
import { invokeSkyPlugin } from './skyJsEngine.mjs';
import { runNuvioScraper } from './nuvioEngine.mjs';
import {
  encodeBase64UrlJson,
  isAllowedPublicUrl,
  prewarmStreamUrl,
  resolveMagicStreamUrl,
  unpackProxyTarget,
} from './proxy.mjs';

const STATS_FILE = path.join(DATA_DIR, 'provider-stats.json');
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOW_MEM_MODE = Boolean(process.env.RENDER || process.env.LOW_MEM === '1' || os.totalmem() < 1536 * 1024 * 1024);

const probePool = new Agent({
  connections: LOW_MEM_MODE ? 16 : 48,
  pipelining: 1,
  keepAliveTimeout: 30_000,
  connect: { timeout: 3500 },
});

const LANG_MATCHERS = [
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

const SHORT_CODE_LANGS = [
  ['English', /[\[\(]\s*en\s*[\]\)]/i],
  ['Hindi', /[\[\(]\s*hi\s*[\]\)]/i],
  ['Tamil', /[\[\(]\s*ta\s*[\]\)]/i],
  ['Telugu', /[\[\(]\s*te\s*[\]\)]/i],
  ['Malayalam', /[\[\(]\s*ml\s*[\]\)]/i],
  ['Kannada', /[\[\(]\s*kn\s*[\]\)]/i],
  ['Japanese', /[\[\(]\s*ja\s*[\]\)]/i],
  ['Korean', /[\[\(]\s*ko\s*[\]\)]/i],
];

const EMOJI_AUDIO_CODES = [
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

function stripSubtitleMentions(text) {
  return String(text || '')
    .replace(/💬[^•|\n]*/g, ' ')
    .replace(/\b(?:e-?subs?|hard\s*subs?|soft\s*subs?|subtitles?|subs?)\s*[:\-–=]*\s*[^\n|•\]]*/gi, ' ')
    .replace(/\b(?:no\s+subs?|with\s+subs?)\b/gi, ' ');
}

export function detectStreamLanguages(stream) {
  const rawCombined = [
    stream?.audio,
    stream?.language,
    stream?.lang,
    stream?.source,
    stream?.quality,
    stream?.description,
  ]
    .filter(Boolean)
    .join(' ');

  const languages = [];

  // 1. Parse explicit 🔊 emoji audio badge (e.g. "🔊 en", "🔊 hi", "🔊 eng/hin", "🔊 English/Tamil")
  const speakerMatches = rawCombined.match(/🔊[^•|\n]*/g) || [];
  for (const seg of speakerMatches) {
    for (const [label, re] of EMOJI_AUDIO_CODES) {
      if (re.test(seg) && !languages.includes(label)) {
        languages.push(label);
      }
    }
  }

  // 2. Scan cleaned header text (with 💬 and subtitle clauses removed)
  const hay = stripSubtitleMentions(rawCombined).replace(/🔊[^•|\n]*/g, ' ');
  for (const [label, re] of LANG_MATCHERS) {
    if (re.test(hay) && !languages.includes(label)) {
      languages.push(label);
    }
  }
  for (const [label, re] of SHORT_CODE_LANGS) {
    if (re.test(hay) && !languages.includes(label)) {
      languages.push(label);
    }
  }

  const explicitDual = /\b(dual[\s._-]*audio|multi[\s._-]*audio|dual\s*lang|multi\s*lang|multi\s*dub|hin[\s._+&/-]+eng|eng[\s._+&/-]+hin)\b/i.test(
    `${speakerMatches.join(' ')} ${hay}`,
  );
  const isDualAudio = explicitDual || languages.length >= 2;

  return { languages, isDualAudio };
}

// Priority Wave-1 empirically verified zero-lock fast scrapers & extensions
const PRIORITY_NUVIO_IDS = [
  'castle',
  'netmirror',
  'movy',
  'thugtv',
  'bingr',
  '7movies',
  'vixsrc',
  'vidfast',
  'videasy',
  'cinebros',
  'ds-fusion-movies',
  'movienerds',
  'hdhub4u',
  'moviesdrive',
  'uhdmovies',
  '4khdhub',
  'catflix',
  'vidlink',
  'vidrock',
  'yflix',
  'mapple',
  'xpass',
  'einthusan',
  'papadustream',
  'hianime',
  'animepahe',
  'anizone',
  'moviesmod',
  'dahmermovies',
  'moviebox',
];

const PRIORITY_SKY_PACKAGES = [
  'com.netmirror.skystream',
  'com.kaleo.castletv',
  'com.igris.repo.castletv',
  'com.cinezo.skystream',
  'com.hicine.skystream',
  'com.bingr.skystream',
  'com.cinehd.skystream',
  'com.rivestream.plugin',
  'dev.akash.stars.hdhub4u',
  'dev.akash.stars.moviesdrive',
  'dev.akash.stars.4khd',
  'com.vidbox.plugin',
  'com.zxcstream.skystream',
  'com.cinejoy.skystream',
  'com.screenscape.skystream',
  'com.zenix.skystream',
  'com.igris.repo.anilight',
  'com.igris.repo.hianime',
  'com.igris.repo.animesky',
  'com.arranoust.anizone',
  'com.igris.repo.anisuge',
  'com.igris.repo.mplayer',
  'dev.cinehole.archive',
  'dev.cinehole.showcase',
];

const NON_GLOBAL_REPOS = new Set([
  'Arabic Nuvio | الإضافات العربية الشاملة',
  'PT Nuvio Türkçe',
  'Nuvio SubIndo Providers',
  'UK-Providers-Nuvio',
  'BDIX Providers',
]);

// Plugins that accept {"type":"movie"|"tv","id":tmdbId,"title":...} directly in load()
const TMDB_JSON_SKY_PACKAGES = new Set([
  'com.rivestream.plugin',
  'com.cinehd.skystream',
  'com.vidbox.plugin',
  'com.cinezo.skystream',
  'com.bingr.skystream',
  'com.cinejoy.skystream',
  'com.cinefreak.skystream',
  'com.fmoviess.skystream',
  'com.histream.skystream',
  'com.nxsha.skystream',
  'com.play4u.skystream',
  'com.screenscape.skystream',
  'com.zenix.skystream',
  'com.zxcstream.skystream',
]);

// Bounded in-memory caches
function createTtlCache(maxEntries, ttlMs) {
  const map = new Map();
  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      if (Date.now() - entry.at > ttlMs) {
        map.delete(key);
        return null;
      }
      map.delete(key);
      map.set(key, entry);
      return entry.val;
    },
    set(key, val) {
      map.delete(key);
      while (map.size >= maxEntries) map.delete(map.keys().next().value);
      map.set(key, { at: Date.now(), val });
    },
    size() {
      return map.size;
    },
  };
}

export const streamResultCache = createTtlCache(120, 5 * 60_000);
export const searchResultCache = createTtlCache(100, 3 * 60_000);
export const genericHttpCache = createTtlCache(250, 4 * 60_000);

// Adaptive telemetry for provider latency & reliability
let statsLoaded = false;
let providerStats = {};
let saveTimer = null;

async function ensureStatsLoaded() {
  if (statsLoaded) return providerStats;
  statsLoaded = true;
  try {
    const raw = await fs.readFile(STATS_FILE, 'utf8');
    providerStats = JSON.parse(raw) || {};
  } catch {
    providerStats = {};
  }
  return providerStats;
}

function scheduleStatsFlush() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    try {
      await fs.mkdir(DATA_DIR, { recursive: true });
      await fs.writeFile(STATS_FILE, JSON.stringify(providerStats, null, 2), 'utf8');
    } catch {
      // Ignore stats persistence errors
    }
  }, 1500);
}

export async function recordProviderStat(providerKey, { ok, latencyMs, streamCount = 0, bestStreamMs = null }) {
  await ensureStatsLoaded();
  const prev = providerStats[providerKey] || {
    avgMs: 2500,
    bestStreamMs: 9999,
    okCount: 0,
    zeroCount: 0,
    failCount: 0,
    consecutiveFails: 0,
    lastHitAt: 0,
    lastFailAt: 0,
  };
  const now = Date.now();
  const clampedMs = Math.max(20, Math.min(latencyMs || 4000, 12000));
  if (ok && streamCount > 0) {
    prev.okCount += 1;
    prev.zeroCount = 0;
    prev.consecutiveFails = 0;
    prev.lastHitAt = now;
    prev.avgMs = Math.round(prev.avgMs * 0.55 + clampedMs * 0.45);
    if (bestStreamMs && bestStreamMs > 0) {
      prev.bestStreamMs = Math.round((prev.bestStreamMs === 9999 ? bestStreamMs : prev.bestStreamMs * 0.5 + bestStreamMs * 0.5));
    }
  } else if (ok) {
    prev.zeroCount = (prev.zeroCount || 0) + 1;
    prev.avgMs = Math.round(prev.avgMs * 0.7 + clampedMs * 0.3);
  } else {
    prev.failCount += 1;
    prev.consecutiveFails += 1;
    prev.lastFailAt = now;
  }
  providerStats[providerKey] = prev;
  scheduleStatsFlush();
}

function isCoolingDown(providerKey) {
  const st = providerStats[providerKey];
  if (!st) return false;
  if (st.consecutiveFails >= 4 && Date.now() - st.lastFailAt < 3 * 60_000) {
    return true;
  }
  return false;
}

export function getProviderPriorityScore(providerKey, defaultTierIndex = 999) {
  const st = providerStats[providerKey];
  let score = defaultTierIndex < 999 ? 1400 - defaultTierIndex * 24 : 180;
  if (st) {
    if (st.okCount > 0) score += 140 + Math.min(st.okCount * 55, 500);
    score -= Math.min((st.zeroCount || 0) * 45, 450);
    score -= Math.min(st.consecutiveFails * 130, 650);
    score += Math.max(0, 350 - Math.round(st.avgMs / 10));
    if (st.bestStreamMs < 2000) score += Math.max(0, 280 - Math.round(st.bestStreamMs / 4));
  }
  return score;
}

export async function getAllProviderMetrics() {
  await ensureStatsLoaded();
  return providerStats;
}

function parseQualityScore(qStr = '', sourceStr = '') {
  const txt = `${qStr} ${sourceStr}`.toLowerCase();
  if (/2160p|4k|uhd/.test(txt)) return 400;
  if (/1080p|fhd/.test(txt)) return 310;
  if (/720p|hd/.test(txt)) return 220;
  if (/480p|sd/.test(txt)) return 120;
  return 180;
}

export function rankStreamsList(streams) {
  return [...streams].sort((a, b) => {
    const av = a.verified ? 1 : 0;
    const bv = b.verified ? 1 : 0;
    if (av !== bv) return bv - av;

    // Prioritize universally browser-compatible H.264 HLS/.mp4 over HEVC/H.265/MKV!
    const aSpeed = a.latencyMs ?? 3000;
    const bSpeed = b.latencyMs ?? 3000;
    const aQual = parseQualityScore(a.quality, a.source);
    const bQual = parseQualityScore(b.quality, b.source);

    const aRaw = `${a.rawUrl || a.url} ${a.source || ''} ${a.quality || ''}`;
    const bRaw = `${b.rawUrl || b.url} ${b.source || ''} ${b.quality || ''}`;
    const formatBonus = (txt, isHls) => {
      let bonus = isHls || /\.m3u8(\?|$)/i.test(txt) ? 110 : /\.mp4(\?|$)/i.test(txt) ? 45 : /\.(mkv|avi)(\?|$)/i.test(txt) ? -180 : 0;
      if (/\/h265\/|[._-]h265|hevc|x265|10bit/i.test(txt)) bonus -= 420;
      return bonus;
    };
    const aScore = aQual - aSpeed * 0.16 + formatBonus(aRaw, a.isHls);
    const bScore = bQual - bSpeed * 0.16 + formatBonus(bRaw, b.isHls);
    return bScore - aScore;
  });
}

async function probeSingleStream(stream) {
  const targetInfo = unpackProxyTarget(stream.url);
  const absUrl = targetInfo.url || stream.rawUrl || stream.url;
  if (!absUrl || absUrl.startsWith('/api/inline-m3u8/')) {
    return {
      ...stream,
      verified: true,
      latencyMs: 5,
      speedLabel: '⚡ Instant',
    };
  }
  if (!isAllowedPublicUrl(absUrl)) return null;

  const headers = {
    'User-Agent': DEFAULT_UA,
    ...(stream.headers || targetInfo.headers || {}),
    Range: 'bytes=0-32767',
  };
  const probeTimeoutMs = LOW_MEM_MODE ? 2600 : 2000;
  const t0 = Date.now();
  try {
    let res = await undiciFetch(absUrl, {
      dispatcher: probePool,
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(probeTimeoutMs),
    });
    // Retry once without Range header if edge CDN rejects Range probes (405/416)
    if (res.status === 405 || res.status === 416) {
      await res.body?.cancel?.().catch(() => {});
      const { Range: _dropRange, ...noRangeHeaders } = headers;
      res = await undiciFetch(absUrl, {
        dispatcher: probePool,
        method: 'GET',
        headers: noRangeHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(probeTimeoutMs),
      });
    }
    const latencyMs = Date.now() - t0;
    if (res.status >= 400) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    // Peek tiny prefix to eliminate HTML error pages masking as video
    const reader = res.body?.getReader?.();
    let sample = Buffer.alloc(0);
    if (reader) {
      const { value } = await reader.read().catch(() => ({ value: null }));
      await reader.cancel().catch(() => {});
      if (value) sample = Buffer.from(value).subarray(0, 256);
    }
    const textHead = sample.toString('utf8').trimStart();
    if (
      ct.includes('text/html') &&
      !/#EXTM3U/i.test(textHead)
    ) {
      return null;
    }
    if (/^(<!doctype html|<html)/i.test(textHead)) {
      return null;
    }

    const isHls =
      ct.includes('mpegurl') ||
      /\.m3u8(\?|$)/i.test(res.url || absUrl) ||
      textHead.startsWith('#EXTM3U');

    // Always route through /api/proxy so CORS, headers & RAM lookahead apply
    const finalHeaders = stream.headers || targetInfo.headers || null;
    const proxiedUrl = stream.url.startsWith('/api/')
      ? stream.url
      : resolveMagicStreamUrl(absUrl, finalHeaders);
    const langMeta = detectStreamLanguages({ ...stream, rawUrl: absUrl });

    const normalizedSubs = Array.isArray(stream.subtitles)
      ? stream.subtitles
          .map((sub, i) => {
            if (!sub || typeof sub !== 'object') return null;
            const u = String(sub.url || sub.file || sub.src || sub.link || '').trim();
            if (!u) return null;
            return {
              id: String(sub.id || `sub_${i}`),
              url: u,
              lang: String(sub.lang || sub.language || 'en'),
              label: String(sub.label || sub.name || sub.lang || `Subtitle ${i + 1}`),
            };
          })
          .filter(Boolean)
      : undefined;

    return {
      ...stream,
      url: proxiedUrl,
      rawUrl: absUrl,
      subtitles: normalizedSubs,
      isHls,
      languages: stream.languages?.length ? stream.languages : langMeta.languages,
      isDualAudio: Boolean(stream.isDualAudio || langMeta.isDualAudio),
      verified: true,
      latencyMs,
      speedLabel:
        latencyMs <= 300
          ? `⚡ ${latencyMs}ms`
          : latencyMs <= 800
            ? `${latencyMs}ms`
            : `${(latencyMs / 1000).toFixed(1)}s`,
    };
  } catch {
    return null;
  }
}

export async function probeStreamsBatch(streams, concurrency = 10) {
  if (!Array.isArray(streams) || streams.length === 0) return [];
  const results = new Array(streams.length).fill(null);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, streams.length) }, async () => {
    while (idx < streams.length) {
      const i = idx++;
      results[i] = await probeSingleStream(streams[i]);
    }
  });
  await Promise.all(workers);
  return rankStreamsList(results.filter(Boolean));
}

export async function ensureMediaIds({ title, imdbId, tmdbId, type }) {
  const out = {
    title: String(title || '').trim(),
    imdbId: imdbId ? String(imdbId) : '',
    tmdbId: tmdbId ? String(tmdbId) : '',
    year: undefined,
    type: type === 'series' || type === 'tv' ? 'series' : type === 'anime' ? 'anime' : 'movie',
  };
  if (out.tmdbId && out.imdbId) return out;

  const cType = out.type === 'series' || out.type === 'anime' ? 'series' : 'movie';
  try {
    if (out.imdbId && out.imdbId.startsWith('tt') && !out.tmdbId) {
      const cacheKey = `cm_meta:${cType}:${out.imdbId}`;
      let meta = genericHttpCache.get(cacheKey);
      if (!meta) {
        const res = await undiciFetch(`https://v3-cinemeta.strem.io/meta/${cType}/${encodeURIComponent(out.imdbId)}.json`, {
          dispatcher: probePool,
          signal: AbortSignal.timeout(2500),
        });
        if (res.ok) {
          const j = await res.json();
          meta = j.meta;
          if (meta) genericHttpCache.set(cacheKey, meta);
        }
      }
      if (meta?.moviedb_id) out.tmdbId = String(meta.moviedb_id);
      if (!out.title && meta?.name) out.title = meta.name;
      if (meta?.year) out.year = parseInt(String(meta.year).slice(0, 4), 10);
    } else if (!out.imdbId && out.title) {
      const cacheKey = `cm_search:${cType}:${out.title.toLowerCase()}`;
      let first = genericHttpCache.get(cacheKey);
      if (!first) {
        const res = await undiciFetch(
          `https://v3-cinemeta.strem.io/catalog/${cType}/top/search=${encodeURIComponent(out.title)}.json`,
          { dispatcher: probePool, signal: AbortSignal.timeout(2500) },
        );
        if (res.ok) {
          const j = await res.json();
          first = (j.metas || [])[0];
          if (first) genericHttpCache.set(cacheKey, first);
        }
      }
      if (first?.imdb_id || first?.id) {
        out.imdbId = first.imdb_id || first.id;
        return ensureMediaIds(out);
      }
    }
  } catch {
    // Non-fatal ID enrichment
  }
  return out;
}

function normalizeSkyStreamList(rawStreams, plugin) {
  if (!Array.isArray(rawStreams)) return [];
  return rawStreams
    .filter((s) => s && s.url && !String(s.url).startsWith('magnet:'))
    .map((s) => ({
      url: resolveMagicStreamUrl(String(s.url), s.headers || null),
      rawUrl: String(s.rawUrl || s.url),
      source: s.source || plugin.name,
      quality: s.quality || 'Auto',
      headers: s.headers || null,
      subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
      provider: plugin.name,
      providerKey: `sky:${plugin.packageName}`,
    }));
}

export function scoreTitleMatch(candidateTitle, targetTitle, candidateYear = null, targetYear = null) {
  const stripBrackets = (s) =>
    String(s || '')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/\([^)]*\b(?:full\s*movie|hindi|english|tamil|telugu|malayalam|kannada|dubbed|dual\s*audio)\b[^)]*\)/gi, ' ');
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const targetHasBrackets = /\[/.test(String(targetTitle || ''));
  const a = norm(targetHasBrackets ? candidateTitle : stripBrackets(candidateTitle));
  const b = norm(targetHasBrackets ? targetTitle : stripBrackets(targetTitle));
  if (!a || !b) return 0;

  let base = 0;
  if (a === b) {
    base = 100;
  } else {
    const aTokens = a.split(' ').filter(Boolean);
    const bTokens = b.split(' ').filter(Boolean);
    const aSet = new Set(aTokens);
    const bSet = new Set(bTokens);
    let overlap = 0;
    for (const t of bSet) {
      if (aSet.has(t)) overlap++;
    }
    const f1 = (2 * overlap) / Math.max(1, aSet.size + bSet.size);
    if (f1 >= 0.99) base = 96;
    else if (a.includes(b) || b.includes(a)) base = Math.round(f1 * 90);
    else base = Math.round(f1 * 80);
  }

  // Year guard: reject remakes / unrelated titles with mismatched release years
  const cYear = Number(String(candidateYear || '').match(/\b(19|20)\d{2}\b/)?.[0] || 0);
  const tYear = Number(String(targetYear || '').match(/\b(19|20)\d{2}\b/)?.[0] || 0);
  if (cYear && tYear) {
    const diff = Math.abs(cYear - tYear);
    if (diff === 0) base += 18;
    else if (diff === 1) base += 8;
    else if (diff >= 2) base -= 55;
  }

  return base;
}

async function resolveSingleSkyHitStreams(plugin, hit, season, episode, prefs) {
  let loaded = await invokeSkyPlugin(plugin, 'load', [hit.url], null, { timeoutMs: 4800, preferences: prefs }).catch(() => null);
  let rawStreams = [];
  if (!loaded) {
    rawStreams = await invokeSkyPlugin(plugin, 'loadStreams', [hit.url], null, { timeoutMs: 4800, preferences: prefs }).catch(() => []);
  } else if (Array.isArray(loaded.streams) && loaded.streams.length > 0) {
    rawStreams = loaded.streams;
  } else {
    const eps = Array.isArray(loaded.episodes) ? loaded.episodes : [];
    const targetEp =
      season && episode
        ? eps.find((e) => Number(e.season) === Number(season) && Number(e.episode) === Number(episode)) || eps[0]
        : eps[0];
    if (targetEp?.streams?.length) {
      rawStreams = targetEp.streams;
    } else if (targetEp?.url) {
      rawStreams = await invokeSkyPlugin(plugin, 'loadStreams', [targetEp.url], null, { timeoutMs: 4800, preferences: prefs }).catch(() => []);
    }
  }

  const normalized = normalizeSkyStreamList(rawStreams, plugin);
  const hitLangs = detectStreamLanguages({ source: hit.title }).languages;
  if (hitLangs.length === 0) return normalized;

  const langTag = hitLangs.join('/');
  return normalized.map((s) => {
    const existing = detectStreamLanguages(s).languages;
    const mergedLangs = existing.length > 0 ? existing : hitLangs;
    const hasTagInSource = hitLangs.every((l) => String(s.source || '').toLowerCase().includes(l.toLowerCase()));
    return {
      ...s,
      source: hasTagInSource ? s.source : `${s.source} [${langTag}]`,
      languages: mergedLangs,
      isDualAudio: mergedLangs.length >= 2,
    };
  });
}

async function runSingleSkyStreamLookup(plugin, media, season, episode, prefsMap) {
  const t0 = Date.now();
  const key = `sky:${plugin.packageName}`;
  const prefs = prefsMap?.[plugin.packageName] || {};
  try {
    const mediaType = media.type === 'series' || media.type === 'anime' ? 'tv' : 'movie';
    let loaded = null;

    // Fast path: TMDB JSON plugins skip redundant search round-trip when tmdbId is known!
    if (TMDB_JSON_SKY_PACKAGES.has(plugin.packageName) && media.tmdbId && /^\d+$/.test(media.tmdbId)) {
      const directPayload = JSON.stringify({
        type: mediaType,
        id: Number(media.tmdbId),
        title: media.title,
      });
      loaded = await invokeSkyPlugin(plugin, 'load', [directPayload], null, { timeoutMs: 3600, preferences: prefs }).catch(() => null);
    }

    if (!loaded) {
      const hits = await invokeSkyPlugin(plugin, 'search', [media.title], null, { timeoutMs: 3200, preferences: prefs });
      if (!Array.isArray(hits) || hits.length === 0) {
        await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: 0 });
        return [];
      }
      const scored = hits
        .map((hit) => {
          const score = scoreTitleMatch(hit.title, media.title, hit.year, media.year);
          const langs = detectStreamLanguages({ source: hit.title }).languages;
          // Prefer English/original first, clean " [Lang]" formatting over cluttered "Title[Lang] [Full movie]" reuploads
          const langPref = langs.length === 0 || langs.includes('English') ? 2 : 0;
          const cleanSpacing = /\s\[[A-Za-z]+\]$/.test(String(hit.title || '').trim()) ? 1 : 0;
          return { hit, score, langKey: langs.sort().join(',') || 'default', langPref, cleanSpacing };
        })
        .filter((x) => x.score >= 70)
        .sort((a, b) => b.score - a.score || b.langPref - a.langPref || b.cleanSpacing - a.cleanSpacing);

      if (scored.length === 0) {
        await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: 0 });
        return [];
      }

      // Deduplicate by language variant so multi-language uploads (e.g. NetMirror English/Hindi/Tamil/Telugu) all load cleanly!
      const selectedHits = [];
      const seenLangKeys = new Set();
      for (const entry of scored) {
        if (seenLangKeys.has(entry.langKey)) continue;
        seenLangKeys.add(entry.langKey);
        selectedHits.push(entry.hit);
        if (selectedHits.length >= 5) break;
      }

      const settledLists = await Promise.allSettled(
        selectedHits.map((h) => resolveSingleSkyHitStreams(plugin, h, season, episode, prefs)),
      );
      const combined = [];
      for (const s of settledLists) {
        if (s.status === 'fulfilled' && Array.isArray(s.value)) {
          combined.push(...s.value);
        }
      }
      await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: combined.length });
      return combined;
    }

    if (Array.isArray(loaded.streams) && loaded.streams.length > 0) {
      const list = normalizeSkyStreamList(loaded.streams, plugin);
      await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: list.length });
      return list;
    }

    const eps = Array.isArray(loaded.episodes) ? loaded.episodes : [];
    const targetEp =
      season && episode
        ? eps.find((e) => Number(e.season) === Number(season) && Number(e.episode) === Number(episode)) || eps[0]
        : eps[0];
    if (!targetEp?.url) {
      await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: 0 });
      return [];
    }

    if (Array.isArray(targetEp.streams) && targetEp.streams.length > 0) {
      const list = normalizeSkyStreamList(targetEp.streams, plugin);
      await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: list.length });
      return list;
    }

    const finalStreams = await invokeSkyPlugin(plugin, 'loadStreams', [targetEp.url], null, { timeoutMs: 3800, preferences: prefs });
    const list = normalizeSkyStreamList(finalStreams, plugin);
    await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: list.length });
    return list;
  } catch {
    await recordProviderStat(key, { ok: false, latencyMs: Date.now() - t0, streamCount: 0 });
    return [];
  }
}

async function runSingleStremioStreamLookup(addon, media, season, episode) {
  const t0 = Date.now();
  const key = `stremio:${addon.id}`;
  const stremioType = media.type === 'series' ? 'series' : 'movie';
  const baseUrl = addon.manifestUrl.replace(/\/manifest\.json$/i, '');
  let id = media.imdbId || (media.tmdbId ? `tmdb:${media.tmdbId}` : '');
  if (!id) return [];
  if (stremioType === 'series' && season && episode) {
    id = `${id}:${season}:${episode}`;
  }

  try {
    const res = await undiciFetch(`${baseUrl}/stream/${encodeURIComponent(stremioType)}/${encodeURIComponent(id)}.json`, {
      dispatcher: probePool,
      signal: AbortSignal.timeout(4500),
      headers: { 'User-Agent': 'CineHole/1.0' },
    });
    if (!res.ok) {
      await recordProviderStat(key, { ok: false, latencyMs: Date.now() - t0 });
      return [];
    }
    const data = await res.json();
    // Filter out torrent-only infoHash & unconfigured debrid placeholder videos
    const FAKE_INFO_RX = /real-?debrid|alldebrid|premiumize|torbox|debrid|not[\s._-]*configured|configure|api[\s._-]*key|invalid[\s._-]*token|no[\s._-]*streams/i;
    const playable = (data.streams || [])
      .filter((s) => {
        if (!s.url || !/^https?:\/\//i.test(s.url)) return false;
        const metaTxt = `${s.name || ''} ${s.title || ''} ${s.description || ''} ${s.url || ''}`;
        return !FAKE_INFO_RX.test(metaTxt);
      })
      .map((s) => {
        const hdrs = s.behaviorHints?.proxyHeaders?.request || null;
        return {
          url: resolveMagicStreamUrl(s.url, hdrs),
          rawUrl: s.url,
          source: s.name || s.title || addon.name,
          description: s.description || s.title || '',
          quality: /2160|4k/i.test(`${s.name}${s.title}`) ? '4K' : /1080/i.test(`${s.name}${s.title}`) ? '1080p' : /720/i.test(`${s.name}${s.title}`) ? '720p' : 'Auto',
          headers: hdrs,
          subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
          provider: addon.name,
          providerKey: key,
        };
      });
    await recordProviderStat(key, { ok: true, latencyMs: Date.now() - t0, streamCount: playable.length });
    return playable;
  } catch {
    await recordProviderStat(key, { ok: false, latencyMs: Date.now() - t0 });
    return [];
  }
}

function buildStreamCacheKey({ tmdbId, imdbId, title, type, season, episode }) {
  return `streams:${type}:${imdbId || tmdbId || title}:${season || 0}:${episode || 0}`;
}

const activeStreamRaces = new Map();

export async function runFastStreamsEngine(params, onEvent = () => {}, signal = null) {
  await ensureStatsLoaded();
  const state = await loadState();
  const enriched = await ensureMediaIds(params);
  const season = params.season ? Number(params.season) : undefined;
  const episode = params.episode ? Number(params.episode) : undefined;
  const tmdbKey = params.tmdbKey || state.settings?.tmdbApiKey || '';

  const cacheKey = buildStreamCacheKey({ ...enriched, season, episode });
  const cached = streamResultCache.get(cacheKey);
  if (cached && cached.length > 0) {
    void prewarmStreamUrl(cached[0].url, cached[0].headers);
    onEvent({ type: 'meta', media: enriched });
    onEvent({ type: 'streams', streams: cached, cached: true });
    onEvent({ type: 'done', total: cached.length, cached: true });
    return { media: enriched, streams: cached, cached: true };
  }

  onEvent({ type: 'meta', media: enriched });

  // Coalesce concurrent requests/prewarms for the exact same title into ONE race!
  const existingRace = activeStreamRaces.get(cacheKey);
  if (existingRace) {
    existingRace.listeners.add(onEvent);
    if (existingRace.latest.length > 0) {
      onEvent({ type: 'streams', streams: existingRace.latest });
    }
    const doneRes = await existingRace.promise;
    existingRace.listeners.delete(onEvent);
    return doneRes;
  }

  const raceEntry = {
    listeners: new Set([onEvent]),
    latest: [],
    promise: null,
  };
  const broadcast = (ev) => {
    for (const fn of raceEntry.listeners) {
      try {
        fn(ev);
      } catch {
        // ignore listener errors
      }
    }
  };

  raceEntry.promise = (async () => {

  // Gather ALL enabled Movie/TV/Anime providers sorted by God-Speed score
  const tasks = [];

  // 1. Nuvio Scrapers (fast HTTP direct extractors)
  if (enriched.tmdbId) {
    const nuvioType = enriched.type === 'series' ? 'tv' : enriched.type === 'anime' ? 'tv' : 'movie';
    const eligibleNuvio = (state.nuvioPlugins || []).filter((p) => {
      if (p.enabled === false) return false;
      if (!isAllowedNuvioScraper(p)) return false;
      if (isCoolingDown(`nuvio:${p.id}`)) return false;
      if (/^hans-(?:[3-9]|\d{2})$/.test(p.id)) return false;
      const inPriority = PRIORITY_NUVIO_IDS.includes(p.id);
      if (!inPriority && NON_GLOBAL_REPOS.has(p.repoName || '')) return false;
      const types = p.supportedTypes || ['movie', 'tv'];
      if (enriched.type === 'movie') return types.includes('movie');
      return types.includes('tv') || types.includes('series') || types.includes('anime');
    });

    for (const p of eligibleNuvio) {
      const idx = PRIORITY_NUVIO_IDS.indexOf(p.id);
      const priority = getProviderPriorityScore(`nuvio:${p.id}`, idx === -1 ? 999 : idx);
      tasks.push({
        key: `nuvio:${p.id}`,
        name: p.name,
        priority,
        run: async () => {
          const t0 = Date.now();
          try {
            const list = await runNuvioScraper({
              scraperId: p.id,
              scraperName: p.name,
              tmdbId: enriched.tmdbId,
              mediaType: nuvioType,
              season,
              episode,
              settings: p.settings || {},
              tmdbKey,
              metaHint: { ...enriched, description: params.description },
              timeoutMs: LOW_MEM_MODE ? 3600 : 4200,
            });
            const formatted = list.map((s) => ({ ...s, providerKey: `nuvio:${p.id}` }));
            await recordProviderStat(`nuvio:${p.id}`, { ok: true, latencyMs: Date.now() - t0, streamCount: formatted.length });
            return formatted;
          } catch {
            await recordProviderStat(`nuvio:${p.id}`, { ok: false, latencyMs: Date.now() - t0 });
            return [];
          }
        },
      });
    }
  }

  // 2. SkyStream Extensions (priority top 18 + anime filter if anime)
  const skyList = (state.extensions || [])
    .filter((e) => e.enabled !== false && isAllowedExtension(e) && e.packageName !== 'dev.cinehole.showcase' && !isCoolingDown(`sky:${e.packageName}`));

  for (const ext of skyList) {
    const idx = PRIORITY_SKY_PACKAGES.indexOf(ext.packageName);
    const cats = (ext.categories || []).map((c) => String(c).toLowerCase());
    const isAnimeOnly = cats.length > 0 && cats.every((c) => c.includes('anime'));
    if (enriched.type !== 'anime' && isAnimeOnly) continue;
    if (enriched.type === 'anime' && !isAnimeOnly && idx === -1) continue;

    const priority = getProviderPriorityScore(`sky:${ext.packageName}`, idx === -1 ? 999 : idx);
    tasks.push({
      key: `sky:${ext.packageName}`,
      name: ext.name,
      priority,
      run: () => runSingleSkyStreamLookup(ext, enriched, season, episode, state.pluginPreferences),
    });
  }

  // 3. Stremio HTTP-stream add-ons
  const streamAddons = (state.addons || []).filter((a) => {
    if (a.enabled === false || !isAllowedAddon(a)) return false;
    return (a.resources || []).some((r) => (typeof r === 'string' ? r === 'stream' : r?.name === 'stream'));
  });
  for (const addon of streamAddons.slice(0, 6)) {
    tasks.push({
      key: `stremio:${addon.id}`,
      name: addon.name,
      priority: getProviderPriorityScore(`stremio:${addon.id}`, 10),
      run: () => runSingleStremioStreamLookup(addon, enriched, season, episode),
    });
  }

  // Interleave top Nuvio, SkyStream & Stremio providers so Wave 1 hits all families simultaneously!
  const nuvioTasks = tasks.filter((t) => t.key.startsWith('nuvio:')).sort((a, b) => b.priority - a.priority);
  const skyTasks = tasks.filter((t) => t.key.startsWith('sky:')).sort((a, b) => b.priority - a.priority);
  const stremioTasks = tasks.filter((t) => t.key.startsWith('stremio:')).sort((a, b) => b.priority - a.priority);
  const orderedTasks = [];
  let ni = 0, si = 0, ai = 0;
  while (ni < nuvioTasks.length || si < skyTasks.length || ai < stremioTasks.length) {
    for (let k = 0; k < 2 && ni < nuvioTasks.length; k++) orderedTasks.push(nuvioTasks[ni++]);
    if (si < skyTasks.length) orderedTasks.push(skyTasks[si++]);
    if (ai < stremioTasks.length) orderedTasks.push(stremioTasks[ai++]);
  }

  const wave1 = orderedTasks.slice(0, LOW_MEM_MODE ? 14 : 20);
  const wave2 = orderedTasks.slice(LOW_MEM_MODE ? 14 : 20, LOW_MEM_MODE ? 28 : 36);
  const wave3 = orderedTasks.slice(LOW_MEM_MODE ? 28 : 36, LOW_MEM_MODE ? 42 : 48);

  const seenUrls = new Set();
  const rawFallbackCandidates = [];
  let accumulated = [];
  let prewarmedTopUrl = '';

  const processBatch = async (rawList) => {
    if (!rawList || rawList.length === 0) return;
    const unique = [];
    for (const s of rawList) {
      const k = s.rawUrl || s.url;
      if (!k || seenUrls.has(k)) continue;
      seenUrls.add(k);
      unique.push(s);
      if (rawFallbackCandidates.length < 8 && /^https?:\/\//i.test(k) && !/\.(html|php)(\?|$)/i.test(k)) {
        const langMeta = detectStreamLanguages({ ...s, rawUrl: k });
        rawFallbackCandidates.push({
          ...s,
          url: s.url?.startsWith('/api/') ? s.url : resolveMagicStreamUrl(k, s.headers || null),
          rawUrl: k,
          isHls: /\.m3u8(\?|$)/i.test(k),
          languages: s.languages?.length ? s.languages : langMeta.languages,
          isDualAudio: Boolean(s.isDualAudio || langMeta.isDualAudio),
          verified: false,
          latencyMs: 2800,
          speedLabel: 'Mirror',
        });
      }
    }
    if (unique.length === 0) return;

    // Emit EACH verified mirror the exact millisecond its individual probe succeeds (never wait on slow siblings!)
    const candidates = unique.slice(0, LOW_MEM_MODE ? 6 : 8);
    let recordedFastest = false;
    await Promise.allSettled(
      candidates.map(async (item) => {
        const hit = await probeSingleStream(item);
        if (!hit) return;

        if (!recordedFastest && hit.providerKey) {
          recordedFastest = true;
          void recordProviderStat(hit.providerKey, {
            ok: true,
            latencyMs: hit.latencyMs,
            streamCount: 1,
            bestStreamMs: hit.latencyMs,
          });
        }

        accumulated = rankStreamsList([...accumulated, hit]);
        raceEntry.latest = accumulated;

        if (accumulated[0] && accumulated[0].url !== prewarmedTopUrl) {
          prewarmedTopUrl = accumulated[0].url;
          void prewarmStreamUrl(accumulated[0].url, accumulated[0].headers);
        }

        broadcast({ type: 'streams', streams: accumulated });
      }),
    );
  };

  const runBounded = (list, capMs) => {
    const deadline = Date.now() + capMs;
    const workerCount = Math.min(LOW_MEM_MODE ? 6 : 10, list.length);
    let idx = 0;
    const workers = Array.from({ length: workerCount }, async () => {
      while (idx < list.length && Date.now() < deadline) {
        const t = list[idx++];
        const rem = Math.max(500, deadline - Date.now());
        const raw = await Promise.race([
          t.run().catch(() => []),
          new Promise((r) => setTimeout(() => r([]), Math.min(rem, 3800))),
        ]);
        await processBatch(raw);
      }
    });
    return Promise.race([Promise.allSettled(workers), new Promise((r) => setTimeout(r, capMs))]);
  };

  // Launch Wave 1 cleanly
  await runBounded(wave1, LOW_MEM_MODE ? 6000 : 5400);

  // Run Wave 2 if Wave 1 didn't hit at least 5 verified fast mirrors
  if (accumulated.length < 5 && wave2.length > 0) {
    await runBounded(wave2, LOW_MEM_MODE ? 4600 : 4200);
  }

  // Deep Wave 3 fallback if title is rare / classic & still had 0 streams
  if (accumulated.length === 0 && wave3.length > 0) {
    await runBounded(wave3, 4200);
  }

  // Rescue unverified valid video/HLS candidates if probes timed out on strict CDNs
  if (accumulated.length === 0 && rawFallbackCandidates.length > 0) {
    accumulated = rankStreamsList(rawFallbackCandidates.slice(0, 6));
    raceEntry.latest = accumulated;
    broadcast({ type: 'streams', streams: accumulated });
  }

  if (accumulated.length > 0) {
    streamResultCache.set(cacheKey, accumulated);
  }
  broadcast({ type: 'done', total: accumulated.length });
  return { media: enriched, streams: accumulated };
  })();

  activeStreamRaces.set(cacheKey, raceEntry);
  try {
    return await raceEntry.promise;
  } finally {
    activeStreamRaces.delete(cacheKey);
    raceEntry.listeners.clear();
  }
}

export async function runFastSearchEngine(query, onEvent = () => {}, signal = null) {
  await ensureStatsLoaded();
  const clean = String(query || '').trim();
  if (!clean) {
    onEvent({ type: 'done', sections: [] });
    return [];
  }

  const cached = searchResultCache.get(clean.toLowerCase());
  if (cached) {
    for (const sec of cached) onEvent({ type: 'section', section: sec });
    onEvent({ type: 'done', sections: cached, cached: true });
    return cached;
  }

  const yearMatch = clean.match(/\b(19\d{2}|20\d{2})\b/);
  const targetYear = yearMatch ? Number(yearMatch[1]) : null;
  const strippedQuery = yearMatch ? clean.replace(yearMatch[0], '').replace(/\s+/g, ' ').trim() : clean;
  const titleQuery = strippedQuery.length >= 2 ? strippedQuery : clean;
  const normText = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const normQuery = normText(titleQuery);
  const queryTokens = normQuery.split(' ').filter((w) => w.length >= 2);

  const scoreCatalogHit = (item, idx) => {
    const title = normText(item.name || item.title || '');
    const yr = Number(String(item.releaseInfo || item.year || '').slice(0, 4)) || 0;
    let sc = Math.max(0, 260 - idx * 14);
    if (title === normQuery) sc += 900;
    else if (title.startsWith(normQuery)) sc += 320;
    else if (title.includes(normQuery)) sc += 160;
    else if (queryTokens.length > 0 && queryTokens.every((tok) => title.includes(tok))) sc += 140;
    if (targetYear && yr) {
      if (yr === targetYear) sc += 1200;
      else if (Math.abs(yr - targetYear) <= 1) sc += 320;
    }
    if (item._qid === 'movie' || item._qid === 'tvSeries' || item._qid === 'tvMiniSeries') sc += 160;
    else if (item._qid === 'short' || item._qid === 'video') sc -= 280;
    if (item.poster) sc += 90;
    return sc;
  };

  const state = await loadState();
  const sections = [];

  const emitSection = (section) => {
    if (!section?.items?.length || signal?.aborted) return;
    sections.push(section);
    sections.sort((a, b) => b.priority - a.priority);
    onEvent({ type: 'section', section, orderedSections: sections });
  };

  const tasks = [];

  // Tier -1: Authoritative IMDb Suggestion API (~250ms, popularity-sorted exact hits + Amazon CDN posters)
  tasks.push(
    undiciFetch(`https://v3.sg.media-imdb.com/suggestion/x/${encodeURIComponent(titleQuery)}.json`, {
      dispatcher: probePool,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const list = Array.isArray(j?.d) ? j.d : [];
        const validQids = new Set(['movie', 'tvSeries', 'tvMiniSeries', 'tvMovie', 'tvSpecial', 'short', 'video']);
        const mapped = list
          .filter((d) => typeof d?.id === 'string' && d.id.startsWith('tt') && d?.l && (!d.qid || validQids.has(d.qid)))
          .map((d, idx) => {
            const isSeries = d.qid === 'tvSeries' || d.qid === 'tvMiniSeries';
            const rawImg = d?.i?.imageUrl ? String(d.i.imageUrl).replace(/_V1_\./i, '_V1_SX420.') : '';
            return {
              id: d.id,
              imdb_id: d.id,
              name: String(d.l),
              type: isSeries ? 'series' : 'movie',
              releaseInfo: d.y ? String(d.y) : undefined,
              poster: rawImg || undefined,
              cast: d.s ? String(d.s).split(',').map((s) => s.trim()).filter(Boolean) : undefined,
              _qid: d.qid || '',
              _imdbRank: idx,
            };
          })
          .sort((a, b) => {
            const sa = scoreCatalogHit(a, a._imdbRank) + (a.id === clean ? 2000 : 0);
            const sb = scoreCatalogHit(b, b._imdbRank) + (b.id === clean ? 2000 : 0);
            return sb - sa;
          })
          .slice(0, 18);

        if (mapped.length > 0) {
          emitSection({
            source: 'Best Exact Matches · IMDb',
            priority: 9500,
            fastBadge: targetYear ? `🎯 ${targetYear} Match` : '🎯 Best Match',
            kind: 'imdb',
            items: mapped,
          });
        }
      })
      .catch(() => {}),
  );

  // Tier 0 Ultra-Fast Catalogs (~100-250ms, directly stream-capable via all Nuvio + SkyStream repos!)
  tasks.push(
    undiciFetch(`https://v3-cinemeta.strem.io/catalog/movie/top/search=${encodeURIComponent(titleQuery)}.json`, {
      dispatcher: probePool,
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.metas?.length) {
          const withPoster = j.metas.filter((m) => Boolean(m.poster));
          const pool = withPoster.length >= 4 ? withPoster : j.metas;
          const ranked = [...pool]
            .map((m, idx) => ({ m, sc: scoreCatalogHit(m, idx) }))
            .sort((a, b) => b.sc - a.sc)
            .slice(0, 18)
            .map((x) => x.m);
          emitSection({
            source: 'Movies Catalog · Direct Play',
            priority: 8800,
            fastBadge: '⚡ Instant',
            kind: 'cinemeta',
            metaType: 'movie',
            items: ranked,
          });
        }
      })
      .catch(() => {}),

    undiciFetch(`https://v3-cinemeta.strem.io/catalog/series/top/search=${encodeURIComponent(titleQuery)}.json`, {
      dispatcher: probePool,
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.metas?.length) {
          const withPoster = j.metas.filter((m) => Boolean(m.poster));
          const pool = withPoster.length >= 4 ? withPoster : j.metas;
          const ranked = [...pool]
            .map((m, idx) => ({ m, sc: scoreCatalogHit(m, idx) }))
            .sort((a, b) => b.sc - a.sc)
            .slice(0, 18)
            .map((x) => x.m);
          emitSection({
            source: 'Series Catalog · Direct Play',
            priority: 8600,
            fastBadge: '⚡ Instant',
            kind: 'cinemeta',
            metaType: 'series',
            items: ranked,
          });
        }
      })
      .catch(() => {}),

    // AniList fast GraphQL Anime search
    undiciFetch('https://graphql.anilist.co', {
      dispatcher: probePool,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query ($search: String) {
          Page(page: 1, perPage: 16) {
            media(search: $search, type: ANIME, sort: POPULARITY_DESC) {
              id title { romaji english native } coverImage { large extraLarge } bannerImage
              description averageScore seasonYear status genres duration
            }
          }
        }`,
        variables: { search: titleQuery },
      }),
      signal: AbortSignal.timeout(3500),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const list = j?.data?.Page?.media;
        if (list?.length) {
          emitSection({
            source: 'Anime · AniList',
            priority: 8200,
            fastBadge: '⚡ Fast',
            kind: 'anilist',
            items: list,
          });
        }
      })
      .catch(() => {}),
  );

  // Top SkyStream Extensions ordered by Historical Play Speed (Priority Queue Top 14!)
  const skySearchList = (state.extensions || [])
    .filter((e) => e.enabled !== false && isAllowedExtension(e) && !isCoolingDown(`sky:${e.packageName}`))
    .map((e) => {
      const idx = PRIORITY_SKY_PACKAGES.indexOf(e.packageName);
      return {
        ext: e,
        score: getProviderPriorityScore(`sky:${e.packageName}`, idx === -1 ? 999 : idx),
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 14);

  for (const { ext, score } of skySearchList) {
    tasks.push(
      (async () => {
        const t0 = Date.now();
        try {
          const res = await invokeSkyPlugin(ext, 'search', [titleQuery], null, {
            timeoutMs: 4200,
            preferences: state.pluginPreferences?.[ext.packageName] || {},
          });
          const ms = Date.now() - t0;
          const relevant = Array.isArray(res)
            ? res.filter((it) => {
                const t = normText(it?.title || it?.name || '');
                return queryTokens.length === 0 || queryTokens.some((tok) => t.includes(tok));
              })
            : [];
          if (relevant.length > 0) {
            void recordProviderStat(`sky:${ext.packageName}`, { ok: true, latencyMs: ms, streamCount: relevant.length });
            emitSection({
              source: ext.name,
              priority: score + Math.max(0, 400 - Math.round(ms / 10)),
              fastBadge: ms < 900 ? `⚡ ${ms}ms` : `${(ms / 1000).toFixed(1)}s`,
              kind: 'extension',
              packageName: ext.packageName,
              items: relevant.slice(0, 18),
            });
          } else {
            void recordProviderStat(`sky:${ext.packageName}`, { ok: true, latencyMs: ms, streamCount: 0 });
          }
        } catch {
          void recordProviderStat(`sky:${ext.packageName}`, { ok: false, latencyMs: Date.now() - t0 });
        }
      })(),
    );
  }

  await Promise.allSettled(tasks);
  if (sections.length > 0) {
    searchResultCache.set(clean.toLowerCase(), sections);
  }
  onEvent({ type: 'done', sections });
  return sections;
}

export async function warmOnBoot() {
  if (LOW_MEM_MODE) {
    // Keep 512MB cloud container boot memory near idle until first user navigation
    await ensureStatsLoaded().catch(() => {});
    return;
  }
  await new Promise((r) => setTimeout(r, 1500));
  try {
    await ensureStatsLoaded();
    const res = await undiciFetch('https://v3-cinemeta.strem.io/catalog/movie/top.json', {
      dispatcher: probePool,
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return;
    const data = await res.json();
    const topItem = data?.metas?.[0];
    if (topItem?.name) {
      await runFastStreamsEngine({
        title: topItem.name,
        imdbId: topItem.imdb_id || topItem.id,
        tmdbId: topItem.moviedb_id ? String(topItem.moviedb_id) : undefined,
        type: 'movie',
      }).catch(() => {});
    }
  } catch {
    // Non-fatal boot warmup
  }
}
