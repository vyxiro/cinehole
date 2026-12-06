import net from 'node:net';
import os from 'node:os';
import { Agent, fetch as undiciFetch } from 'undici';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOW_MEM = Boolean(process.env.RENDER || process.env.LOW_MEM === '1' || os.totalmem() < 1536 * 1024 * 1024);

export const proxyHttpAgent = new Agent({
  connections: LOW_MEM ? 24 : 64,
  pipelining: 1,
  keepAliveTimeout: 30_000,
  keepAliveMaxTimeout: 60_000,
  connect: { timeout: 5000 },
});

const inlinePlaylists = new Map();
const MAX_PLAYLISTS = 60;

// Bounded LRU RAM cache for Zero-Buffer HLS playlists, segments & MP4 head chunks
const MAX_RAM_CACHE_BYTES = (LOW_MEM ? 20 : 80) * 1024 * 1024;
const CACHE_TTL_MS = 120_000;
const ramCache = new Map(); // cacheKey -> { buf: Buffer, contentType, status, contentRange, acceptRanges, createdAt }
let ramCacheBytes = 0;
const inflightPrefetch = new Map();
const hlsNextSegMap = new Map(); // segAbsUrl -> { hParam, next: string[] }

function evictRamIfNeeded(neededBytes) {
  const now = Date.now();
  for (const [k, v] of ramCache.entries()) {
    if (now - v.createdAt > CACHE_TTL_MS) {
      ramCacheBytes -= v.buf.length;
      ramCache.delete(k);
    }
  }
  while (ramCacheBytes + neededBytes > MAX_RAM_CACHE_BYTES && ramCache.size > 0) {
    const oldestKey = ramCache.keys().next().value;
    const oldest = ramCache.get(oldestKey);
    if (oldest) ramCacheBytes -= oldest.buf.length;
    ramCache.delete(oldestKey);
  }
}

function setRamEntry(key, entry) {
  if (!entry?.buf || entry.buf.length > 16 * 1024 * 1024) return;
  const old = ramCache.get(key);
  if (old) {
    ramCacheBytes -= old.buf.length;
    ramCache.delete(key);
  }
  evictRamIfNeeded(entry.buf.length);
  ramCache.set(key, { ...entry, createdAt: Date.now() });
  ramCacheBytes += entry.buf.length;
}

export function getRamEntry(key) {
  const entry = ramCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > CACHE_TTL_MS) {
    ramCacheBytes -= entry.buf.length;
    ramCache.delete(key);
    return null;
  }
  // Touch LRU
  ramCache.delete(key);
  ramCache.set(key, entry);
  return entry;
}

export function getProxyCacheStats() {
  return {
    entries: ramCache.size,
    bytes: ramCacheBytes,
    trackedSegments: hlsNextSegMap.size,
  };
}

export function storeInlineM3u8(content) {
  while (inlinePlaylists.size >= MAX_PLAYLISTS) {
    const oldest = inlinePlaylists.keys().next().value;
    inlinePlaylists.delete(oldest);
  }
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  inlinePlaylists.set(id, content);
  return `/api/inline-m3u8/${id}.m3u8`;
}

export function getInlineM3u8(id) {
  const cleanId = id.replace(/\.m3u8$/i, '');
  return inlinePlaylists.get(cleanId) ?? null;
}

export function isAllowedPublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  if (!host) return false;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false;
  }
  const ipType = net.isIP(host);
  if (ipType === 4) {
    const parts = host.split('.').map(Number);
    if (
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 169 && parts[1] === 254)
    ) {
      return false;
    }
  } else if (ipType === 6) {
    if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) {
      return false;
    }
  }
  return true;
}

export function decodeBase64UrlJson(b64) {
  if (!b64) return null;
  try {
    const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(norm, 'base64').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

export function encodeBase64UrlJson(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function buildProxyUrl(targetUrl, headers = null) {
  if (!targetUrl || typeof targetUrl !== 'string') return targetUrl;
  if (targetUrl.startsWith('/api/')) return targetUrl;
  const params = new URLSearchParams({ url: targetUrl });
  if (headers && Object.keys(headers).length > 0) {
    params.set('h', encodeBase64UrlJson(headers));
  }
  return `/api/proxy?${params.toString()}`;
}

export function resolveMagicStreamUrl(url, headers = null) {
  if (!url || typeof url !== 'string') return url;
  if (url.startsWith('magic_m3u8:')) {
    try {
      const b64 = url.slice('magic_m3u8:'.length);
      const m3u8 = Buffer.from(b64, 'base64').toString('utf8');
      return storeInlineM3u8(m3u8);
    } catch {
      return url;
    }
  }
  if (url.startsWith('MAGIC_PROXY_v1') || url.startsWith('MAGIC_PROXY:')) {
    try {
      const prefix = url.startsWith('MAGIC_PROXY_v1') ? 'MAGIC_PROXY_v1' : 'MAGIC_PROXY:';
      const realUrl = Buffer.from(url.slice(prefix.length), 'base64').toString('utf8');
      return buildProxyUrl(realUrl, headers);
    } catch {
      return url;
    }
  }
  if (url.startsWith('MAGIC_PROXY_v2')) {
    try {
      const config = JSON.parse(
        Buffer.from(url.slice('MAGIC_PROXY_v2'.length), 'base64').toString('utf8'),
      );
      return buildProxyUrl(config.url, config.headers || headers);
    } catch {
      return url;
    }
  }
  if (/^https?:\/\//i.test(url)) {
    return buildProxyUrl(url, headers);
  }
  return url;
}

export function unpackProxyTarget(maybeProxiedUrl) {
  if (!maybeProxiedUrl) return { url: '', headers: {} };
  if (maybeProxiedUrl.startsWith('/api/proxy?')) {
    const q = new URLSearchParams(maybeProxiedUrl.slice('/api/proxy?'.length));
    return {
      url: q.get('url') || '',
      headers: decodeBase64UrlJson(q.get('h') || '') || {},
      hParam: q.get('h') || '',
    };
  }
  return { url: maybeProxiedUrl, headers: {}, hParam: '' };
}

function buildUpstreamHeaders(customHeaders = {}, extraRange = null) {
  const headers = {
    'User-Agent': customHeaders['User-Agent'] || customHeaders['user-agent'] || DEFAULT_USER_AGENT,
    Accept: '*/*',
    Connection: 'keep-alive',
  };
  for (const [k, v] of Object.entries(customHeaders || {})) {
    if (v != null && k.toLowerCase() !== 'host') {
      headers[k] = String(v);
    }
  }
  if (extraRange) headers.Range = extraRange;
  return headers;
}

function rewriteM3u8Content(content, baseUrl, headersParam) {
  const orderedSegs = [];
  const orderedVariants = [];
  const orderedAudioPlaylists = [];
  let expectVariantNext = false;

  const resolveAndWrap = (uri, trackAs = 'seg') => {
    const trimmed = uri.trim();
    if (!trimmed || trimmed.startsWith('data:')) return uri;
    try {
      const abs = new URL(trimmed, baseUrl).toString();
      const params = new URLSearchParams({ url: abs });
      if (headersParam) params.set('h', headersParam);
      if (trackAs === 'seg') orderedSegs.push(abs);
      else if (trackAs === 'variant') orderedVariants.push(abs);
      else if (trackAs === 'audio') orderedAudioPlaylists.push(abs);
      return `/api/proxy?${params.toString()}`;
    } catch {
      return uri;
    }
  };

  const rewritten = content
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        expectVariantNext = trimmed.startsWith('#EXT-X-STREAM-INF');
        const isAudioMedia = /^#EXT-X-MEDIA:.*TYPE=AUDIO/i.test(trimmed);
        return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${resolveAndWrap(uri, isAudioMedia ? 'audio' : 'key')}"`);
      }
      const isVariant = expectVariantNext || /\.m3u8(\?|$)/i.test(trimmed);
      expectVariantNext = false;
      return resolveAndWrap(trimmed, isVariant ? 'variant' : 'seg');
    })
    .join('\n');

  // Register lookahead chain for HLS segments (+3 segments ahead)
  if (orderedSegs.length > 0) {
    if (hlsNextSegMap.size > 4000) hlsNextSegMap.clear();
    for (let i = 0; i < orderedSegs.length; i++) {
      hlsNextSegMap.set(orderedSegs[i], {
        hParam: headersParam,
        next: orderedSegs.slice(i + 1, i + 4),
      });
    }
  }

  return { rewritten, orderedSegs, orderedVariants, orderedAudioPlaylists };
}

async function prefetchUrlToRam(absUrl, hParam = '', rangeHeader = null) {
  if (!isAllowedPublicUrl(absUrl)) return null;
  const key = rangeHeader ? `${absUrl}|${rangeHeader}` : absUrl;
  const hit = getRamEntry(key);
  if (hit) return hit;
  if (inflightPrefetch.has(key)) return inflightPrefetch.get(key);

  const p = (async () => {
    try {
      const customHeaders = decodeBase64UrlJson(hParam) || {};
      const res = await undiciFetch(absUrl, {
        dispatcher: proxyHttpAgent,
        method: 'GET',
        headers: buildUpstreamHeaders(customHeaders, rangeHeader),
        redirect: 'follow',
        signal: AbortSignal.timeout(5500),
      });
      if (!res.ok) return null;
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const lenHint = Number(res.headers.get('content-length') || 0);
      if (lenHint > 12 * 1024 * 1024) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 12 * 1024 * 1024) return null;

      if (contentType.includes('mpegurl') || /\.m3u8(\?|$)/i.test(res.url || absUrl)) {
        const { rewritten, orderedSegs, orderedVariants, orderedAudioPlaylists } = rewriteM3u8Content(
          buf.toString('utf8'),
          res.url || absUrl,
          hParam,
        );
        const entry = {
          buf: Buffer.from(rewritten, 'utf8'),
          contentType: 'application/vnd.apple.mpegurl; charset=utf-8',
          status: 200,
          contentRange: null,
          acceptRanges: 'none',
        };
        setRamEntry(key, entry);
        // Warm first video variant & audio track sub-playlists for instant language switching
        if (orderedVariants.length > 0) {
          void prefetchUrlToRam(orderedVariants[0], hParam);
        } else if (orderedSegs.length > 0) {
          for (const seg of orderedSegs.slice(0, 2)) {
            void prefetchUrlToRam(seg, hParam);
          }
        }
        for (const audioPl of orderedAudioPlaylists.slice(0, 3)) {
          void prefetchUrlToRam(audioPl, hParam);
        }
        return entry;
      }

      if (rangeHeader && res.status !== 206) {
        return null;
      }

      const entry = {
        buf,
        contentType: res.headers.get('content-type') || 'application/octet-stream',
        status: res.status,
        contentRange: res.headers.get('content-range') || null,
        acceptRanges: res.headers.get('accept-ranges') || 'bytes',
      };
      setRamEntry(key, entry);
      return entry;
    } catch {
      return null;
    } finally {
      inflightPrefetch.delete(key);
    }
  })();

  inflightPrefetch.set(key, p);
  return p;
}

const VLC_BLOCK_SIZE = 2 * 1024 * 1024;

function vlcBlockRange(blockIdx) {
  const start = blockIdx * VLC_BLOCK_SIZE;
  const end = start + VLC_BLOCK_SIZE - 1;
  return `bytes=${start}-${end}`;
}

export async function prewarmStreamUrl(maybeProxiedUrl, customHeaders = null) {
  try {
    const unpacked = unpackProxyTarget(maybeProxiedUrl);
    const targetUrl = unpacked.url || maybeProxiedUrl;
    if (!isAllowedPublicUrl(targetUrl)) return false;
    const hParam = unpacked.hParam || (customHeaders && Object.keys(customHeaders).length ? encodeBase64UrlJson(customHeaders) : '');
    const looksHls = /\.m3u8(\?|$)/i.test(targetUrl);
    if (looksHls) {
      return !!(await prefetchUrlToRam(targetUrl, hParam));
    }
    // VLC Multi-Range Pre-warm: load first 2MB block immediately + start block 1 in parallel
    const b0 = await prefetchUrlToRam(targetUrl, hParam, vlcBlockRange(0));
    if (b0 && b0.status === 206) {
      void prefetchUrlToRam(targetUrl, hParam, vlcBlockRange(1));
    }
    return !!b0;
  } catch {
    return false;
  }
}

export function srtToVtt(srtText) {
  const normalized = String(srtText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const converted = normalized
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    .replace(/^\d+\n(?=\d{2}:\d{2}:\d{2}\.\d{3})/gm, '');
  return `WEBVTT\n\n${converted.trim()}\n`;
}

function sendBufferEntry(res, entry, rangeHeader) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-CineHole-Cache', 'HIT');

  // If caller asked for Range=bytes=A-B and we cached 0-(1.5MB-1), slice exact range!
  if (rangeHeader && entry.buf.length > 0 && /^bytes=\d+-\d*$/i.test(rangeHeader) && entry.status === 206 && entry.contentRange) {
    const m = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
    const crMatch = entry.contentRange.match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
    if (m && crMatch) {
      const reqStart = Number(m[1]);
      const cStart = Number(crMatch[1]);
      const cEnd = Number(crMatch[2]);
      const total = crMatch[3];
      if (reqStart >= cStart && reqStart <= cEnd) {
        const reqEnd = m[2] ? Math.min(Number(m[2]), cEnd) : cEnd;
        const slice = entry.buf.subarray(reqStart - cStart, reqEnd - cStart + 1);
        res.status(206);
        res.setHeader('Content-Type', entry.contentType);
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Content-Range', `bytes ${reqStart}-${reqEnd}/${total}`);
        res.setHeader('Content-Length', String(slice.length));
        res.send(slice);
        return true;
      }
    }
    return false;
  }

  res.status(entry.status || 200);
  if (entry.contentType) res.setHeader('Content-Type', entry.contentType);
  if (entry.contentRange) res.setHeader('Content-Range', entry.contentRange);
  if (entry.acceptRanges) res.setHeader('Accept-Ranges', entry.acceptRanges);
  res.setHeader('Content-Length', String(entry.buf.length));
  res.send(entry.buf);
  return true;
}

export async function handleMediaProxy(req, res) {
  const targetUrl = String(req.query.url || '');
  if (!isAllowedPublicUrl(targetUrl)) {
    res.status(400).json({ error: 'Invalid or disallowed proxy URL' });
    return;
  }

  const hParam = typeof req.query.h === 'string' ? req.query.h : '';
  const customHeaders = decodeBase64UrlJson(hParam) || {};
  const rangeHeader = req.headers.range ? String(req.headers.range) : null;

  // Trigger predictive HLS lookahead when serving any tracked segment
  const chainInfo = hlsNextSegMap.get(targetUrl);
  if (chainInfo?.next?.length) {
    for (const nextUrl of chainInfo.next) {
      void prefetchUrlToRam(nextUrl, chainInfo.hParam || hParam);
    }
  }

  // VLC Multi-Connection Sliding Range Reader for MP4 / MKV / Direct HTTP streams
  const rangeMatch = rangeHeader?.match(/^bytes=(\d+)-(\d*)$/i);
  if (rangeMatch && !/\.m3u8(\?|$)/i.test(targetUrl)) {
    const reqStart = Number(rangeMatch[1]);
    const reqEnd = rangeMatch[2] ? Number(rangeMatch[2]) : null;
    const reqLen = reqEnd !== null ? reqEnd - reqStart + 1 : 0;
    const blockIdx = Math.floor(reqStart / VLC_BLOCK_SIZE);
    const curBlockKey = `${targetUrl}|${vlcBlockRange(blockIdx)}`;

    // Serve immediately from cached 2MB sliding window block OR prefetch current + 3 ahead in parallel!
    let blockEntry = getRamEntry(curBlockKey);
    if (!blockEntry && (reqEnd === null || reqLen <= VLC_BLOCK_SIZE)) {
      blockEntry = await prefetchUrlToRam(targetUrl, hParam, vlcBlockRange(blockIdx));
    }
    if (blockEntry && blockEntry.status === 206) {
      // Saturate next 3 x 2MB windows (6MB ahead) in background so player never waits on seek/buffering
      for (let ahead = 1; ahead <= 3; ahead++) {
        void prefetchUrlToRam(targetUrl, hParam, vlcBlockRange(blockIdx + ahead));
      }
      if (sendBufferEntry(res, blockEntry, rangeHeader)) {
        return;
      }
    }
  }

  // Check exact RAM cache hit
  const directCacheHit =
    getRamEntry(rangeHeader ? `${targetUrl}|${rangeHeader}` : targetUrl) ||
    (!rangeHeader ? getRamEntry(targetUrl) : null);

  if (directCacheHit && sendBufferEntry(res, directCacheHit, rangeHeader)) {
    return;
  }

  const headers = buildUpstreamHeaders(customHeaders, rangeHeader);
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const upstream = await undiciFetch(targetUrl, {
      dispatcher: proxyHttpAgent,
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: controller.signal,
    });

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
    const isPlaylist =
      contentType.includes('mpegurl') ||
      contentType.includes('x-mpegurl') ||
      /\.m3u8(\?|$)/i.test(upstream.url || targetUrl);

    if (isPlaylist && upstream.ok) {
      const text = await upstream.text();
      const { rewritten, orderedSegs, orderedVariants, orderedAudioPlaylists } = rewriteM3u8Content(
        text,
        upstream.url || targetUrl,
        hParam,
      );
      const outBuf = Buffer.from(rewritten, 'utf8');
      setRamEntry(targetUrl, {
        buf: outBuf,
        contentType: 'application/vnd.apple.mpegurl; charset=utf-8',
        status: 200,
        contentRange: null,
        acceptRanges: 'none',
      });
      if (orderedVariants.length > 0) {
        void prefetchUrlToRam(orderedVariants[0], hParam);
      } else if (orderedSegs.length > 0) {
        for (const seg of orderedSegs.slice(0, 2)) {
          void prefetchUrlToRam(seg, hParam);
        }
      }
      for (const audioPl of orderedAudioPlaylists.slice(0, 3)) {
        void prefetchUrlToRam(audioPl, hParam);
      }

      res.status(200);
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      res.send(outBuf);
      return;
    }

    res.status(upstream.status);
    const forwardHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ];
    for (const h of forwardHeaders) {
      const val = upstream.headers.get(h);
      if (val) res.setHeader(h, val);
    }
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (!upstream.body) {
      res.end();
      return;
    }

    const contentLength = Number(upstream.headers.get('content-length') || 0);
    const shouldCacheSegment =
      upstream.ok && !rangeHeader && contentLength > 0 && contentLength <= 8 * 1024 * 1024;
    const chunks = shouldCacheSegment ? [] : null;

    const reader = upstream.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      if (chunks) chunks.push(buf);
      if (!res.writableEnded) res.write(buf);
    }
    res.end();

    if (chunks && chunks.length > 0) {
      setRamEntry(targetUrl, {
        buf: Buffer.concat(chunks),
        contentType: upstream.headers.get('content-type') || 'application/octet-stream',
        status: upstream.status,
        contentRange: upstream.headers.get('content-range') || null,
        acceptRanges: upstream.headers.get('accept-ranges') || 'bytes',
      });
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
    if (!res.headersSent) {
      res.status(502).json({ error: `Proxy fetch failed: ${err?.message || err}` });
    }
  }
}

export async function handleSubtitleVtt(req, res) {
  const targetUrl = String(req.query.url || '');
  if (!isAllowedPublicUrl(targetUrl)) {
    res.status(400).send('Invalid subtitle URL');
    return;
  }
  const hParam = typeof req.query.h === 'string' ? req.query.h : '';
  const customHeaders = decodeBase64UrlJson(hParam) || {};
  try {
    const upstream = await undiciFetch(targetUrl, {
      dispatcher: proxyHttpAgent,
      headers: buildUpstreamHeaders(customHeaders),
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) {
      res.status(upstream.status).send('Subtitle unavailable');
      return;
    }
    const text = await upstream.text();
    const vtt = text.trimStart().startsWith('WEBVTT') ? text : srtToVtt(text);
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(vtt);
  } catch (err) {
    res.status(502).send(`Subtitle error: ${err?.message || err}`);
  }
}
