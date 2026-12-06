import os from 'node:os';
import { Agent, fetch as undiciFetch } from 'undici';
import { isAllowedPublicUrl } from './proxy.mjs';

const LOW_MEM = Boolean(process.env.RENDER || process.env.LOW_MEM === '1' || os.totalmem() < 1536 * 1024 * 1024);

const posterPool = new Agent({
  connections: LOW_MEM ? 16 : 32,
  keepAliveTimeout: 20_000,
  connect: { timeout: 3500 },
});

const posterCache = new Map();
const MAX_POSTER_CACHE = LOW_MEM ? 120 : 600;
const POSTER_TTL_MS = 12 * 3600 * 1000;

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildFallbackSvg(title, year) {
  const cleanTitle = String(title || 'CineHole').trim().slice(0, 64);
  const words = cleanTitle.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > 15 && line) {
      lines.push(line.trim());
      line = w;
      if (lines.length >= 3) break;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line && lines.length < 4) lines.push(line.trim());

  const startY = 195 - (lines.length - 1) * 14;
  const textEls = lines
    .map(
      (l, i) =>
        `<text x="150" y="${startY + i * 28}" text-anchor="middle" fill="#f4f6fb" font-family="system-ui,-apple-system,Segoe UI,sans-serif" font-size="20" font-weight="700">${escapeXml(l)}</text>`,
    )
    .join('');

  const yearEl = year
    ? `<rect x="114" y="348" width="72" height="26" rx="13" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.16)"/><text x="150" y="366" text-anchor="middle" fill="#a6b2c8" font-family="system-ui,sans-serif" font-size="13" font-weight="600">${escapeXml(String(year))}</text>`
    : '';

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450" viewBox="0 0 300 450">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#171c28"/>
      <stop offset="55%" stop-color="#0f131d"/>
      <stop offset="100%" stop-color="#1a1224"/>
    </linearGradient>
  </defs>
  <rect width="300" height="450" fill="url(#bg)"/>
  <circle cx="150" cy="112" r="24" fill="none" stroke="rgba(99,179,237,0.45)" stroke-width="2.5"/>
  <polygon points="144,102 162,112 144,122" fill="rgba(99,179,237,0.75)"/>
  ${textEls}
  ${yearEl}
</svg>`,
    'utf8',
  );
}

const TRANSPARENT_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=',
  'base64',
);

function cacheSet(key, value) {
  if (posterCache.size >= MAX_POSTER_CACHE) {
    const first = posterCache.keys().next().value;
    if (first !== undefined) posterCache.delete(first);
  }
  posterCache.set(key, { ...value, ts: Date.now() });
}

async function fetchImageBytes(url, timeoutMs = 1700) {
  if (!url || !isAllowedPublicUrl(url)) return null;
  try {
    const res = await undiciFetch(url, {
      dispatcher: posterPool,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    const ab = await res.arrayBuffer();
    if (!ab || ab.byteLength < 256) return null;
    return { contentType: ct.split(';')[0], buffer: Buffer.from(ab) };
  } catch {
    return null;
  }
}

async function fetchImdbSuggestionPoster(imdbId) {
  if (!imdbId || !/^tt\d{5,12}$/.test(imdbId)) return null;
  try {
    const prefix = imdbId[0] || 't';
    const r = await undiciFetch(`https://v3.sg.media-imdb.com/suggestion/${prefix}/${imdbId}.json`, {
      dispatcher: posterPool,
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(1700),
    });
    if (!r.ok) return null;
    const data = await r.json();
    const imgUrl = data?.d?.[0]?.i?.imageUrl;
    if (!imgUrl) return null;
    const sized = String(imgUrl).replace(/_V1_\./i, '_V1_SX420.');
    return await fetchImageBytes(sized, 1700);
  } catch {
    return null;
  }
}

export async function handlePosterProxy(req, res) {
  const rawUrl = String(req.query.url || '').trim();
  const rawImdb = String(req.query.imdb || '').trim();
  const imdbId = /^tt\d{5,12}$/.test(rawImdb) ? rawImdb : '';
  const title = String(req.query.title || '').trim();
  const year = String(req.query.year || '').trim();
  const kind = req.query.kind === 'logo' || req.query.kind === 'banner' ? req.query.kind : 'poster';
  const metaPath = kind === 'banner' ? 'background' : kind;

  if (rawUrl && !isAllowedPublicUrl(rawUrl)) {
    res.status(400).json({ error: 'Blocked poster URL' });
    return;
  }

  const cacheKey = `${kind}|${rawUrl}|${imdbId}|${title}`;
  const cached = posterCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < POSTER_TTL_MS) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-CineHole-Poster', cached.source || 'CACHE');
    res.send(cached.buffer);
    return;
  }

  // Race primary + metahub medium + IMDb CDN concurrently so fast posters arrive in ~150-400ms
  const raceAttempts = [];
  if (rawUrl) {
    raceAttempts.push(
      fetchImageBytes(rawUrl, 1600).then((r) => {
        if (!r) throw new Error('miss');
        return { ...r, source: 'UPSTREAM' };
      }),
    );
  }
  if (imdbId) {
    const metaAlt = `https://images.metahub.space/${metaPath}/medium/${imdbId}/img`;
    if (metaAlt !== rawUrl) {
      raceAttempts.push(
        fetchImageBytes(metaAlt, 1600).then((r) => {
          if (!r) throw new Error('miss');
          return { ...r, source: 'METAHUB_ALT' };
        }),
      );
    }
    if (kind !== 'logo') {
      raceAttempts.push(
        fetchImdbSuggestionPoster(imdbId).then((r) => {
          if (!r) throw new Error('miss');
          return { ...r, source: 'IMDB_AMAZON' };
        }),
      );
    }
  }

  let resolved = null;
  if (raceAttempts.length > 0) {
    resolved = await Promise.any(raceAttempts).catch(() => null);
  }

  // For missing logo/banner return 200 1x1 transparent PNG (client swaps to crisp heading);
  // for missing poster return 200 SVG card — Chrome DevTools NEVER sees 404s!
  if (!resolved) {
    if (kind === 'logo' || kind === 'banner') {
      resolved = {
        contentType: 'image/png',
        buffer: TRANSPARENT_1X1_PNG,
        source: 'EMPTY_PNG',
      };
    } else {
      resolved = {
        contentType: 'image/svg+xml; charset=utf-8',
        buffer: buildFallbackSvg(title || imdbId || 'CineHole', year),
        source: 'SVG_FALLBACK',
      };
    }
  }

  cacheSet(cacheKey, resolved);
  res.setHeader('Content-Type', resolved.contentType);
  res.setHeader(
    'Cache-Control',
    resolved.source === 'SVG_FALLBACK' || resolved.source === 'EMPTY_PNG'
      ? 'public, max-age=3600'
      : 'public, max-age=86400',
  );
  res.setHeader('X-CineHole-Poster', resolved.source);
  res.send(resolved.buffer);
}
