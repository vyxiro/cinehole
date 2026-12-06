import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fetch as undiciFetch } from 'undici';
import { DATA_DIR } from './storage.mjs';
import { encodeBase64UrlJson, getRamEntry, isAllowedPublicUrl, proxyHttpAgent, unpackProxyTarget } from './proxy.mjs';

const execFileAsync = promisify(execFile);

const VLC_CACHE_DIR = path.join(DATA_DIR, 'vlc-cache');
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let cachedBins = null;
const probeCache = new Map(); // url -> { at, info }
const inflightProbes = new Map(); // url -> Promise<info>
const activeSessions = new Map(); // sessionId -> { id, dir, proc, rawUrl, durationSec, startSec, lastTouch, killed }
const MAX_ACTIVE_SESSIONS = 3;
const IDLE_TIMEOUT_MS = 45_000;

export async function findFfmpegBins() {
  if (cachedBins) return cachedBins;
  const candidates = [
    { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' },
    {
      ffmpeg: 'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
      ffprobe: 'C:\\ProgramData\\chocolatey\\bin\\ffprobe.exe',
    },
  ];
  for (const c of candidates) {
    try {
      await execFileAsync(c.ffmpeg, ['-version'], { timeout: 2500 });
      cachedBins = c;
      return c;
    } catch {
      // try next
    }
  }
  cachedBins = { ffmpeg: null, ffprobe: null };
  return cachedBins;
}

function buildFfmpegHeadersArg(customHeaders = {}) {
  const merged = {
    'User-Agent': customHeaders['User-Agent'] || customHeaders['user-agent'] || DEFAULT_UA,
    ...customHeaders,
  };
  return (
    Object.entries(merged)
      .filter(([k, v]) => v != null && k.toLowerCase() !== 'host')
      .map(([k, v]) => `${k}: ${String(v)}`)
      .join('\r\n') + '\r\n'
  );
}

const ISO_LANG_LABELS = {
  en: 'English',
  eng: 'English',
  hi: 'Hindi',
  hin: 'Hindi',
  ta: 'Tamil',
  tam: 'Tamil',
  te: 'Telugu',
  tel: 'Telugu',
  ml: 'Malayalam',
  mal: 'Malayalam',
  kn: 'Kannada',
  kan: 'Kannada',
  bn: 'Bengali',
  ben: 'Bengali',
  mr: 'Marathi',
  mar: 'Marathi',
  pa: 'Punjabi',
  pan: 'Punjabi',
  pun: 'Punjabi',
  ja: 'Japanese',
  jpn: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  es: 'Spanish',
  spa: 'Spanish',
  esp: 'Spanish',
  fr: 'French',
  fre: 'French',
  fra: 'French',
  de: 'German',
  ger: 'German',
  deu: 'German',
  it: 'Italian',
  ita: 'Italian',
  pt: 'Portuguese',
  por: 'Portuguese',
  ru: 'Russian',
  rus: 'Russian',
  ar: 'Arabic',
  ara: 'Arabic',
  tr: 'Turkish',
  tur: 'Turkish',
  id: 'Indonesian',
  ind: 'Indonesian',
  zh: 'Chinese',
  zho: 'Chinese',
  chi: 'Chinese',
};

function formatAudioTrackTitle(track, idx) {
  const rawLang = String(track?.tags?.language || track?.tags?.LANGUAGE || '').trim();
  const langLower = rawLang.toLowerCase();
  const langLabel = ISO_LANG_LABELS[langLower] || (rawLang && langLower !== 'und' ? rawLang.toUpperCase() : '');
  const rawTitle = String(track?.tags?.title || track?.tags?.handler_name || '').trim();
  const cleanRawTitle = rawTitle && !/^soundhandler$/i.test(rawTitle) ? rawTitle : '';
  const ch = Number(track?.channels || 0);
  const chTag = ch >= 6 ? '5.1' : ch === 2 ? 'Stereo' : '';
  const codec = track?.codec_name ? String(track.codec_name).toUpperCase() : '';
  const base =
    cleanRawTitle && langLabel && !cleanRawTitle.toLowerCase().includes(langLabel.toLowerCase())
      ? `${langLabel} · ${cleanRawTitle}`
      : cleanRawTitle || langLabel || `Audio Track ${idx + 1}`;
  const suffix = [codec, chTag].filter(Boolean).join(' · ');
  return suffix ? `${base} (${suffix})` : base;
}

function buildLocalTsProxyUrl(absUrl, customHeaders = {}) {
  const port = Number(process.env.PORT || 4747);
  const sp = new URLSearchParams({ url: absUrl });
  if (customHeaders && Object.keys(customHeaders).length > 0) {
    sp.set('h', encodeBase64UrlJson(customHeaders));
  }
  return `http://127.0.0.1:${port}/api/proxy.ts?${sp.toString()}`;
}

function parseMpegTsMediaInfo(buf) {
  if (!buf || buf.length < 376 || buf[0] !== 0x47) return null;
  const AUDIO_CODEC_MAP = {
    0x03: 'mp3',
    0x04: 'mp3',
    0x0f: 'aac',
    0x11: 'aac',
    0x81: 'ac3',
    0x82: 'dts',
    0x87: 'eac3',
  };
  const VIDEO_CODEC_MAP = {
    0x02: 'mpeg2video',
    0x1b: 'h264',
    0x24: 'hevc',
  };

  let pmtPid = -1;
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    if (buf[off] !== 0x47) continue;
    const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
    const pusi = (buf[off + 1] & 0x40) !== 0;
    const afc = (buf[off + 3] >> 4) & 0x03;
    let p = off + 4;
    if (afc === 2 || afc === 0) continue;
    if (afc === 3) {
      if (p >= off + 188) continue;
      p += 1 + buf[p];
    }
    if (pusi) {
      if (p >= off + 188) continue;
      p += 1 + buf[p];
    }
    if (pid === 0 && p + 12 <= off + 188) {
      const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
      const end = Math.min(off + 188, p + 3 + secLen - 4);
      for (let q = p + 8; q + 4 <= end; q += 4) {
        const prog = (buf[q] << 8) | buf[q + 1];
        const mPid = ((buf[q + 2] & 0x1f) << 8) | buf[q + 3];
        if (prog !== 0) {
          pmtPid = mPid;
          break;
        }
      }
    } else if (pid === pmtPid && p + 12 <= off + 188) {
      const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
      const end = Math.min(off + 188, p + 3 + secLen - 4);
      const progInfoLen = ((buf[p + 10] & 0x0f) << 8) | buf[p + 11];
      let q = p + 12 + progInfoLen;
      let videoCodec = '';
      const audioTracks = [];
      while (q + 5 <= end) {
        const st = buf[q];
        const esInfoLen = ((buf[q + 3] & 0x0f) << 8) | buf[q + 4];
        let lang = 'und';
        let d = q + 5;
        const dEnd = Math.min(end, d + esInfoLen);
        while (d + 2 <= dEnd) {
          const tag = buf[d];
          const len = buf[d + 1];
          if (tag === 0x0a && len >= 3 && d + 5 <= dEnd) {
            lang = buf.subarray(d + 2, d + 5).toString('ascii').replace(/\0/g, '') || 'und';
          }
          d += 2 + len;
        }
        if (VIDEO_CODEC_MAP[st] && !videoCodec) {
          videoCodec = VIDEO_CODEC_MAP[st];
        } else if (AUDIO_CODEC_MAP[st]) {
          const idx = audioTracks.length;
          const codec = AUDIO_CODEC_MAP[st];
          const channels = codec === 'aac' || codec === 'mp3' ? 2 : 6;
          audioTracks.push({
            index: idx,
            codec,
            channels,
            lang,
            title: formatAudioTrackTitle({ codec_name: codec, channels, tags: { language: lang } }, idx),
          });
        }
        q += 5 + esInfoLen;
      }
      if (audioTracks.length > 0) {
        return { videoCodec: videoCodec || 'h264', audioTracks };
      }
      break;
    }
  }
  return null;
}

async function prepareHlsPlaylistForFfmpeg(absUrl, customHeaders = {}) {
  if (!/(\.m3u8|hls_mps|\/proxy-hls)(\?|$|&)/i.test(absUrl)) return null;
  try {
    const hdrs = {
      'User-Agent': customHeaders['User-Agent'] || customHeaders['user-agent'] || DEFAULT_UA,
      ...customHeaders,
    };
    const fetchText = async (u) => {
      const ramHit = getRamEntry(u);
      if (ramHit?.buf?.length) {
        return { text: ramHit.buf.toString('utf8'), finalUrl: u };
      }
      const r = await undiciFetch(u, {
        dispatcher: proxyHttpAgent,
        headers: hdrs,
        redirect: 'follow',
        signal: AbortSignal.timeout(4000),
      });
      if (!r.ok) return null;
      return { text: await r.text(), finalUrl: r.url || u };
    };

    let res = await fetchText(absUrl);
    if (!res || !res.text.includes('#EXTM3U')) return null;

    if (res.text.includes('#EXT-X-STREAM-INF')) {
      const lines = res.text.split(/\r?\n/);
      let bestBw = -1;
      let bestUri = '';
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line.startsWith('#EXT-X-STREAM-INF')) {
          const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
          const bw = bwMatch ? Number(bwMatch[1]) : 0;
          const nextUri = (lines[i + 1] || '').trim();
          if (nextUri && !nextUri.startsWith('#') && bw >= bestBw) {
            bestBw = bw;
            bestUri = nextUri;
          }
        }
      }
      if (bestUri) {
        const unwrapped = unpackProxyTarget(bestUri);
        const variantAbs = unwrapped.url || new URL(bestUri, res.finalUrl).toString();
        const sub = await fetchText(variantAbs);
        if (sub && sub.text.includes('#EXTM3U')) res = sub;
      }
    }

    let firstSegProxyUrl = '';
    let firstSegAbsUrl = '';
    let durationSec = 0;
    const rewrittenLines = res.text.split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#EXTINF:')) {
        const d = parseFloat(trimmed.slice(8));
        if (Number.isFinite(d)) durationSec += d;
        return line;
      }
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          try {
            const unwrapped = unpackProxyTarget(uri);
            const abs = unwrapped.url || new URL(uri, res.finalUrl).toString();
            return `URI="${buildLocalTsProxyUrl(abs, unwrapped.headers || customHeaders)}"`;
          } catch {
            return _;
          }
        });
      }
      try {
        const unwrapped = unpackProxyTarget(trimmed);
        const segAbs = unwrapped.url || new URL(trimmed, res.finalUrl).toString();
        const proxied = buildLocalTsProxyUrl(segAbs, unwrapped.headers || customHeaders);
        if (!firstSegProxyUrl) {
          firstSegProxyUrl = proxied;
          firstSegAbsUrl = segAbs;
        }
        return proxied;
      } catch {
        return line;
      }
    });

    if (!firstSegProxyUrl) return null;
    return {
      firstSegProxyUrl,
      firstSegAbsUrl,
      rewrittenM3u8Text: rewrittenLines.join('\n'),
      durationSec: Math.round(durationSec),
    };
  } catch {
    return null;
  }
}

export async function inspectMediaStream(maybeProxiedUrl, customHeaders = null) {
  const unpacked = unpackProxyTarget(maybeProxiedUrl);
  const absUrl = unpacked.url || maybeProxiedUrl;
  const hdrs = customHeaders || unpacked.headers || {};

  if (!absUrl || absUrl.startsWith('/api/')) {
    return { available: false, needsRemux: false };
  }
  if (!isAllowedPublicUrl(absUrl)) {
    throw new Error('Disallowed stream URL');
  }

  const cached = probeCache.get(absUrl);
  if (cached && Date.now() - cached.at < 10 * 60_000) {
    return cached.info;
  }
  if (inflightProbes.has(absUrl)) {
    return inflightProbes.get(absUrl);
  }

  const probePromise = (async () => {
    // 1. Ultra-fast pure JS MPEG-TS PMT probe (0ms from RAM cache or single 64KB Range read)
    const hlsPrep = await prepareHlsPlaylistForFfmpeg(absUrl, hdrs);
    if (hlsPrep?.firstSegAbsUrl) {
      try {
        let segBuf = getRamEntry(hlsPrep.firstSegAbsUrl)?.buf || null;
        if (!segBuf) {
          const r = await undiciFetch(hlsPrep.firstSegAbsUrl, {
            dispatcher: proxyHttpAgent,
            headers: {
              'User-Agent': hdrs['User-Agent'] || hdrs['user-agent'] || DEFAULT_UA,
              ...hdrs,
              Range: 'bytes=0-65535',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(3000),
          });
          if (r.ok || r.status === 206) {
            segBuf = Buffer.from(await r.arrayBuffer());
          }
        }
        const tsInfo = parseMpegTsMediaInfo(segBuf);
        if (tsInfo && tsInfo.audioTracks.length > 0) {
          const info = {
            available: true,
            formatName: 'hls',
            durationSec: hlsPrep.durationSec || 0,
            videoCodec: tsInfo.videoCodec,
            audioCodec: tsInfo.audioTracks[0].codec,
            width: 0,
            height: 0,
            audioTracks: tsInfo.audioTracks,
            copyableVideo: ['h264', 'avc', 'hevc', 'h265'].includes(tsInfo.videoCodec),
            needsRemux: false,
          };
          probeCache.set(absUrl, { at: Date.now(), info });
          return info;
        }
      } catch {
        // Fall through cleanly to ffprobe
      }
    }

    const { ffprobe } = await findFfmpegBins();
    if (!ffprobe) {
      return { available: false, needsRemux: /\.(mkv|avi|flv|wmv|ts)(\?|$)/i.test(absUrl) };
    }

    const probeTarget = hlsPrep?.firstSegProxyUrl || absUrl;
    const args = [
      '-v',
      'quiet',
      '-print_format',
      'json',
      '-analyzeduration',
      '800000',
      '-probesize',
      '786432',
      '-show_format',
      '-show_streams',
      ...(hlsPrep ? [] : ['-headers', buildFfmpegHeadersArg(hdrs)]),
      '-rw_timeout',
      '4500000',
      probeTarget,
    ];

    try {
      const { stdout } = await execFileAsync(ffprobe, args, { timeout: 6000, maxBuffer: 2 * 1024 * 1024 });
      const parsed = JSON.parse(stdout || '{}');
      const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
      const video = streams.find((s) => s.codec_type === 'video');
      const audioTracks = streams.filter((s) => s.codec_type === 'audio');
      const audio = audioTracks[0];
      const fmt = String(parsed.format?.format_name || '').toLowerCase();
      const durationSec =
        hlsPrep?.durationSec > 0
          ? hlsPrep.durationSec
          : parsed.format?.duration
            ? Number(parsed.format.duration)
            : 0;

      const vCodec = String(video?.codec_name || '').toLowerCase();
      const aCodec = String(audio?.codec_name || '').toLowerCase();
      const isHls = Boolean(hlsPrep) || fmt.includes('hls') || fmt.includes('applehttp');
      const unsupportedAudio =
        Boolean(aCodec) && !['aac', 'mp3', 'opus', 'vorbis', 'flac'].includes(aCodec);
      const copyableVideo = ['h264', 'avc', 'hevc', 'h265'].includes(vCodec);

      const needsRemux =
        !isHls &&
        (unsupportedAudio ||
          fmt.includes('avi') ||
          fmt.includes('flv') ||
          fmt.includes('asf') ||
          (fmt.includes('matroska') && (unsupportedAudio || vCodec === 'hevc' || vCodec === 'h265' || audioTracks.length > 1)));

      const formattedTracks = audioTracks.map((a, idx) => ({
        index: idx,
        codec: a.codec_name || 'audio',
        channels: Number(a.channels || 0),
        lang: a.tags?.language || a.tags?.LANGUAGE || 'und',
        title: formatAudioTrackTitle(a, idx),
      }));

      const info = {
        available: true,
        formatName: isHls ? 'hls' : fmt,
        durationSec: Number.isFinite(durationSec) ? Math.floor(durationSec) : 0,
        videoCodec: vCodec || 'unknown',
        audioCodec: aCodec || 'unknown',
        width: Number(video?.width || 0),
        height: Number(video?.height || 0),
        audioTracks: formattedTracks,
        copyableVideo,
        needsRemux,
      };
      if (formattedTracks.length > 0 || vCodec) {
        probeCache.set(absUrl, { at: Date.now(), info });
      }
      return info;
    } catch {
      return {
        available: true,
        needsRemux: /\.(mkv|avi|flv|wmv)(\?|$)/i.test(absUrl),
        copyableVideo: true,
        durationSec: 0,
      };
    } finally {
      inflightProbes.delete(absUrl);
    }
  })();

  inflightProbes.set(absUrl, probePromise);
  return probePromise;
}

async function stopSession(sessionId) {
  const sess = activeSessions.get(sessionId);
  if (!sess) return;
  activeSessions.delete(sessionId);
  sess.killed = true;
  try {
    sess.proc?.kill('SIGKILL');
  } catch {
    // already exited
  }
  await fs.rm(sess.dir, { recursive: true, force: true }).catch(() => {});
}

// Reap idle VLC ffmpeg sessions periodically
setInterval(() => {
  const now = Date.now();
  for (const [id, s] of activeSessions.entries()) {
    if (now - s.lastTouch > IDLE_TIMEOUT_MS) {
      void stopSession(id);
    }
  }
}, 15_000).unref();

const cleanupAll = () => {
  for (const s of activeSessions.values()) {
    try {
      s.proc?.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
};
process.once('exit', cleanupAll);

async function waitForFile(filePath, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const st = await fs.stat(filePath);
      if (st.size > 0) return true;
    } catch {
      // not written yet
    }
    await new Promise((r) => setTimeout(r, 65));
  }
  return false;
}

export async function startVlcRemuxSession({
  streamUrl,
  headersJson = null,
  startSec = 0,
  forceTranscode = false,
  audioIndex = 0,
}) {
  const { ffmpeg } = await findFfmpegBins();
  if (!ffmpeg) {
    throw new Error('FFmpeg binary not available for VLC live remux');
  }

  const unpacked = unpackProxyTarget(streamUrl);
  const absUrl = unpacked.url || streamUrl;
  if (!isAllowedPublicUrl(absUrl)) {
    throw new Error('Invalid or disallowed stream URL for VLC remux');
  }

  const customHeaders = headersJson || unpacked.headers || {};
  const [probe, hlsPrep] = await Promise.all([
    inspectMediaStream(absUrl, customHeaders).catch(() => ({
      copyableVideo: true,
      durationSec: 0,
      videoCodec: 'h264',
    })),
    prepareHlsPlaylistForFfmpeg(absUrl, customHeaders),
  ]);

  // Enforce session cap cleanly
  while (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    const oldest = activeSessions.keys().next().value;
    await stopSession(oldest);
  }

  await fs.mkdir(VLC_CACHE_DIR, { recursive: true });
  const id = `vlc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const dir = path.join(VLC_CACHE_DIR, id);
  await fs.mkdir(dir, { recursive: true });

  let inputTarget = absUrl;
  let isLocalHlsFile = false;
  if (hlsPrep?.rewrittenM3u8Text) {
    const localInputPath = path.join(dir, 'input_source.m3u8');
    await fs.writeFile(localInputPath, hlsPrep.rewrittenM3u8Text, 'utf8');
    inputTarget = localInputPath;
    isLocalHlsFile = true;
  }

  const playlistPath = path.join(dir, 'index.m3u8');
  const segPattern = path.join(dir, 'seg_%05d.ts');

  const safeIdx = Math.max(0, Number(audioIndex) || 0);
  const targetTrack = probe.audioTracks?.[safeIdx];
  const canCopy = !forceTranscode && probe.videoCodec !== 'hevc' && probe.videoCodec !== 'h265' && probe.copyableVideo !== false;
  const canCopyAudio = !forceTranscode && targetTrack?.codec === 'aac' && (!targetTrack.channels || targetTrack.channels <= 2);

  const vCodecArgs = canCopy
    ? ['-c:v', 'copy']
    : ['-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '22', '-pix_fmt', 'yuv420p'];
  const aCodecArgs = canCopyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k'];

  const seekSec = Math.max(0, Math.floor(Number(startSec) || 0));
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    ...(isLocalHlsFile
      ? ['-protocol_whitelist', 'file,http,https,tcp,tls,crypto']
      : ['-headers', buildFfmpegHeadersArg(customHeaders), '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '3']),
    '-rw_timeout',
    '8000000',
    '-fflags',
    '+genpts+discardcorrupt+nobuffer',
    '-analyzeduration',
    '1500000',
    '-probesize',
    '1500000',
    ...(seekSec > 0 ? ['-ss', String(seekSec)] : []),
    '-i',
    inputTarget,
    '-map',
    '0:v:0?',
    '-map',
    `0:a:${safeIdx}?`,
    ...vCodecArgs,
    ...aCodecArgs,
    '-sn',
    '-f',
    'hls',
    '-hls_time',
    '2',
    '-hls_list_size',
    '0',
    '-hls_flags',
    'append_list+independent_segments+temp_file',
    '-hls_segment_filename',
    segPattern,
    playlistPath,
  ];

  const proc = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  const stderrLines = [];
  proc.stderr?.on('data', (chunk) => {
    stderrLines.push(chunk.toString('utf8').trim());
    if (stderrLines.length > 10) stderrLines.shift();
  });

  const session = {
    id,
    dir,
    proc,
    rawUrl: absUrl,
    durationSec: probe.durationSec || 0,
    startSec: seekSec,
    videoCodec: canCopy ? probe.videoCodec || 'copy' : 'h264 (transcode)',
    audioCodec: 'aac',
    width: probe.width || 0,
    height: probe.height || 0,
    audioTracks: probe.audioTracks || [],
    lastTouch: Date.now(),
    killed: false,
  };
  activeSessions.set(id, session);

  proc.on('exit', () => {
    session.exited = true;
  });

  // Wait until at least first 2-sec segment & playlist appear on disk (~400-900ms!)
  const firstSegReady = await waitForFile(path.join(dir, 'seg_00000.ts'), 8500);
  const playlistReady = firstSegReady && (await waitForFile(playlistPath, 2000));
  if (!playlistReady) {
    const errMsg = stderrLines.join(' | ') || 'VLC remux failed to initialize stream';
    await stopSession(id);
    throw new Error(errMsg);
  }

  return {
    sessionId: id,
    playlistUrl: `/api/vlc/hls/${id}/index.m3u8`,
    durationSec: session.durationSec,
    startSec: seekSec,
    videoCodec: session.videoCodec,
    audioCodec: session.audioCodec,
    width: session.width,
    height: session.height,
    audioTracks: session.audioTracks,
  };
}

export async function handleVlcAssetRequest(sessionId, filename, res) {
  const sess = activeSessions.get(sessionId);
  if (!sess || sess.killed) {
    res.status(404).send('VLC session expired');
    return;
  }
  sess.lastTouch = Date.now();

  if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
    res.status(400).send('Invalid segment name');
    return;
  }
  const filePath = path.join(sess.dir, filename);

  // Wait briefly if player requested seg_N slightly before ffmpeg finished writing it
  if (!(await waitForFile(filePath, 6000))) {
    res.status(404).send('Segment unavailable');
    return;
  }

  res.setHeader('Access-Control-Allow-Origin', '*');
  if (filename.endsWith('.m3u8')) {
    const txt = await fs.readFile(filePath, 'utf8');
    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(txt);
    return;
  }
  res.setHeader('Content-Type', 'video/mp2t');
  res.setHeader('Cache-Control', 'public, max-age=120');
  const buf = await fs.readFile(filePath);
  res.send(buf);
}

export async function closeVlcSession(sessionId) {
  await stopSession(sessionId);
}
