import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  ArrowLeft,
  Captions,
  FastForward,
  Gauge,
  Languages,
  Layers,
  ListVideo,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Ratio,
  RotateCcw,
  RotateCw,
  Unlock,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import {
  addonsApi,
  enrichStreamLanguages,
  godSpeedApi,
  loadLastWatchSession,
  saveLastWatchSession,
  skipApi,
  subtitleApi,
  vlcApi,
} from '../api/client';
import { useApp } from '../context/AppContext';
import type { Episode, MediaItem, SkipSegment, StreamSource, SubtitleTrack } from '../types';

interface PlayerRouteState {
  item: MediaItem;
  episode?: Episode;
  stream: StreamSource;
  allStreams?: StreamSource[];
  preferredLanguage?: string;
  activeAudioIndex?: number;
  resumeSec?: number;
}

type EngineMode = 'hls' | 'mpegts' | 'direct' | 'remux';
type AspectMode = 'contain' | 'cover' | 'cinema' | 'fill';

const ASPECT_LABELS: Record<AspectMode, string> = {
  contain: 'Fit',
  cover: 'Fill / Zoom',
  cinema: '21:9 Cinema',
  fill: 'Stretch',
};

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`
    : `${m}:${String(rem).padStart(2, '0')}`;
}

const LANGUAGE_ALIASES: Record<string, string[]> = {
  hindi: ['hindi', 'hin', 'hi'],
  english: ['english', 'eng', 'en'],
  tamil: ['tamil', 'tam', 'ta'],
  telugu: ['telugu', 'tel', 'te'],
  kannada: ['kannada', 'kan', 'kn'],
  malayalam: ['malayalam', 'mal', 'ml'],
  bengali: ['bengali', 'bangla', 'ben', 'bn'],
  marathi: ['marathi', 'mar', 'mr'],
  punjabi: ['punjabi', 'pan', 'pa'],
  japanese: ['japanese', 'jpn', 'ja', 'jap'],
  korean: ['korean', 'kor', 'ko'],
  spanish: ['spanish', 'spa', 'es', 'latino', 'castellano'],
  french: ['french', 'fra', 'fre', 'fr'],
  german: ['german', 'deu', 'ger', 'de'],
  italian: ['italian', 'ita', 'it'],
  russian: ['russian', 'rus', 'ru'],
  arabic: ['arabic', 'ara', 'ar'],
  chinese: ['chinese', 'zho', 'chi', 'zh', 'mandarin'],
};

function findMatchingAudioTrack<T extends { index: number; title: string; lang: string }>(
  tracks: T[],
  targetLang?: string,
): T | undefined {
  if (!targetLang || targetLang === 'all' || targetLang === 'Dual Audio') return undefined;
  const key = targetLang.toLowerCase();
  const aliases = LANGUAGE_ALIASES[key] || [key, key.slice(0, 3), key.slice(0, 2)];
  return tracks.find((t) => {
    const titleL = (t.title || '').toLowerCase();
    const langL = (t.lang || '').toLowerCase();
    return aliases.some(
      (a) =>
        langL === a ||
        langL.startsWith(`${a}-`) ||
        langL.startsWith(`${a}_`) ||
        titleL.includes(a),
    );
  });
}

function extractCanonicalLanguage(title?: string, langCode?: string): string {
  const titleL = (title || '').toLowerCase();
  const langL = (langCode || '').toLowerCase();
  for (const [key, aliases] of Object.entries(LANGUAGE_ALIASES)) {
    if (
      aliases.some(
        (a) =>
          langL === a ||
          langL.startsWith(`${a}-`) ||
          langL.startsWith(`${a}_`) ||
          titleL.includes(a),
      )
    ) {
      return key.charAt(0).toUpperCase() + key.slice(1);
    }
  }
  return '';
}

function getEngineLabel(mode: EngineMode): string {
  switch (mode) {
    case 'hls':
      return 'Adaptive HD';
    case 'mpegts':
      return 'Live Stream';
    case 'remux':
      return 'Compatibility Mode';
    default:
      return 'Direct Stream';
  }
}

export function PlayerPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const rawRouteState = location.state as PlayerRouteState | null;
  const fallbackSessionRef = useRef(rawRouteState?.item && rawRouteState?.stream ? null : loadLastWatchSession());
  const savedFallback = fallbackSessionRef.current;
  const fallbackExpired = Boolean(savedFallback && Date.now() - savedFallback.savedAt > 6 * 3600 * 1000);
  const effectiveState: PlayerRouteState | null =
    rawRouteState?.item && rawRouteState?.stream
      ? rawRouteState
      : savedFallback && !fallbackExpired
        ? savedFallback
        : null;
  const { state, recordWatchProgress, updateSettings, notify } = useApp();

  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const vlcSessionIdRef = useRef<string | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioGainRef = useRef<GainNode | null>(null);
  const audioSourceConnectedRef = useRef(false);

  const hideTimerRef = useRef<number | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const failedUrlsRef = useRef<Set<string>>(new Set());
  const nextEpWarmedRef = useRef<string>('');
  const remuxOffsetRef = useRef<number>(0);
  const switchResumeSecRef = useRef<number | null>(null);

  const [activeStream, setActiveStream] = useState<StreamSource | null>(effectiveState?.stream || null);
  const [activeEpisode, setActiveEpisode] = useState<Episode | undefined>(effectiveState?.episode);
  const [engineMode, setEngineMode] = useState<EngineMode>('direct');
  const [buffering, setBuffering] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volumeGain, setVolumeGain] = useState(1); // 0 .. 2 (200% VLC boost!)
  const [aspectMode, setAspectMode] = useState<AspectMode>('contain');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [hudVisible, setHudVisible] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [unlockHint, setUnlockHint] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPiP, setIsPiP] = useState(false);
  const [speed, setSpeed] = useState(state?.settings.defaultPlaybackSpeed || 1);
  const unlockTimerRef = useRef<number | null>(null);

  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
  const [subOffsetSec, setSubOffsetSec] = useState<number>(0);
  const [skipSegments, setSkipSegments] = useState<SkipSegment[]>([]);

  const [audioTracks, setAudioTracks] = useState<Array<{ index: number; codec: string; lang: string; title: string }>>([]);
  const [audioProbeStatus, setAudioProbeStatus] = useState<'idle' | 'scanning' | 'done' | 'error'>('idle');
  const [activeAudioIndex, setActiveAudioIndex] = useState(effectiveState?.activeAudioIndex ?? 0);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ index: number; title: string; lang: string }>>([]);
  const [activeHlsAudioIndex, setActiveHlsAudioIndex] = useState(0);
  const [selectedPreferredLang, setSelectedPreferredLang] = useState<string>(
    effectiveState?.preferredLanguage ||
      (state?.settings.preferredAudioLang && state.settings.preferredAudioLang !== 'Original'
        ? state.settings.preferredAudioLang
        : ''),
  );
  const selectedPreferredLangRef = useRef(selectedPreferredLang);
  selectedPreferredLangRef.current = selectedPreferredLang;
  const manualAudioOverrideRef = useRef(false);
  const prevStreamUrlRef = useRef(activeStream?.url || '');
  const [codecSummary, setCodecSummary] = useState<{ video?: string; audio?: string; res?: string }>({});
  const [showStats, setShowStats] = useState(false);
  const [osdText, setOsdText] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'none' | 'sources' | 'episodes' | 'subtitles' | 'quality' | 'audio'>('none');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [remuxTrigger, setRemuxTrigger] = useState<{ startSec: number; forceTranscode: boolean; nonce: number } | null>(
    effectiveState?.activeAudioIndex && effectiveState.activeAudioIndex > 0
      ? { startSec: Math.floor(effectiveState?.resumeSec || 0), forceTranscode: false, nonce: Date.now() }
      : null,
  );

  const item = effectiveState?.item;
  const allStreams = useMemo(() => {
    const raw = effectiveState?.allStreams || (activeStream ? [activeStream] : []);
    return raw.map((s) => enrichStreamLanguages(s, item?.title));
  }, [effectiveState?.allStreams, activeStream, item?.title]);

  const activeStreamEnriched = useMemo(
    () => (activeStream ? enrichStreamLanguages(activeStream, item?.title) : null),
    [activeStream, item?.title],
  );

  const languageOptions = useMemo(() => {
    const map = new Map<string, StreamSource>();
    const pickBetter = (prev: StreamSource | undefined, next: StreamSource, lang: string) => {
      if (!prev) return next;
      const prevPure = !prev.isDualAudio && prev.languages?.[0] === lang;
      const nextPure = !next.isDualAudio && next.languages?.[0] === lang;
      if (nextPure && !prevPure) return next;
      return prev;
    };
    for (const s of allStreams) {
      if (s.isDualAudio && !map.has('Dual Audio')) map.set('Dual Audio', s);
      for (const l of s.languages || []) {
        map.set(l, pickBetter(map.get(l), s, l));
      }
    }
    const entries = Array.from(map.entries()).map(([lang, bestStream]) => ({ lang, bestStream }));
    const specificCount = entries.filter((e) => e.lang !== 'Dual Audio').length;
    const hasDistinctMirror = activeStream ? entries.some((e) => e.bestStream.url !== activeStream.url) : false;
    const hasEmbeddedMulti = hlsAudioTracks.length > 1 || audioTracks.length > 1;
    // Never show fake language options when the probed stream only has 1 track and no distinct language mirrors exist
    if (audioTracks.length === 1 && !hasEmbeddedMulti && !hasDistinctMirror) {
      return [];
    }
    if (!hasEmbeddedMulti && !hasDistinctMirror && specificCount < 2) {
      return [];
    }
    return entries;
  }, [allStreams, activeStream, hlsAudioTracks.length, audioTracks.length]);

  const activeAudioDisplay = useMemo(() => {
    if (hlsAudioTracks.length > 1) {
      const t = hlsAudioTracks.find((x) => x.index === activeHlsAudioIndex)?.title || `Audio (${hlsAudioTracks.length})`;
      return t.replace(/\s*\([^)]*\)$/, '').trim();
    }
    if (audioTracks.length > 1) {
      const t = audioTracks.find((x) => x.index === activeAudioIndex)?.title || `Audio (${audioTracks.length})`;
      return t.replace(/\s*\([^)]*\)$/, '').trim();
    }
    if (selectedPreferredLang && selectedPreferredLang !== 'all' && languageOptions.length > 0) {
      return selectedPreferredLang;
    }
    if (activeStreamEnriched?.languages?.length === 1 && !activeStreamEnriched.isDualAudio) {
      return activeStreamEnriched.languages[0];
    }
    return 'Language';
  }, [hlsAudioTracks, activeHlsAudioIndex, audioTracks, activeAudioIndex, selectedPreferredLang, languageOptions.length, activeStreamEnriched]);

  const switchToStream = (nextStream: StreamSource, osdMsg?: string) => {
    const cur = Math.floor(currentTime);
    if (cur > 3) switchResumeSecRef.current = cur;
    remuxOffsetRef.current = 0;
    setRemuxTrigger(null);
    setActiveStream(nextStream);
    if (osdMsg) showOsd(osdMsg);
  };

  const switchHlsAudioImmediately = (idx: number, label: string) => {
    manualAudioOverrideRef.current = true;
    if (hlsRef.current) {
      hlsRef.current.audioTrack = idx;
      setActiveHlsAudioIndex(idx);
      const v = videoRef.current;
      if (v && v.readyState >= 2 && v.currentTime > 0.3) {
        // Flush any pre-buffered audio frames cleanly so the newly selected track plays right away
        const t = v.currentTime;
        window.setTimeout(() => {
          if (videoRef.current) videoRef.current.currentTime = Math.max(0, t - 0.02);
        }, 90);
      }
      showOsd(`Audio: ${label}`);
      return;
    }
    if (videoRef.current) {
      const nativeTracks = (videoRef.current as unknown as {
        audioTracks?: ArrayLike<{ enabled: boolean }>;
      }).audioTracks;
      if (nativeTracks) {
        for (let i = 0; i < nativeTracks.length; i++) {
          nativeTracks[i].enabled = i === idx;
        }
      }
      setActiveHlsAudioIndex(idx);
      showOsd(`Audio: ${label}`);
    }
  };

  const applyLanguageSelection = async (lang: string, persistDefault = false) => {
    const clean = lang === 'Original' ? '' : lang;
    setSelectedPreferredLang(clean);
    selectedPreferredLangRef.current = clean;
    if (persistDefault) {
      void updateSettings({ preferredAudioLang: lang || 'Original' });
    }
    if (!clean) {
      showOsd('Default Audio: Original');
      return;
    }

    // 1. Embedded HLS track match
    if (hlsAudioTracks.length > 1) {
      const match = findMatchingAudioTrack(hlsAudioTracks, clean);
      if (match) {
        switchHlsAudioImmediately(match.index, match.title || clean);
        setDrawer('none');
        return;
      }
    }

    // 2. Embedded container audio tracks match (MP4/MKV)
    if (audioTracks.length > 1) {
      const match = findMatchingAudioTrack(audioTracks, clean);
      if (match) {
        manualAudioOverrideRef.current = true;
        if (match.index !== activeAudioIndex || engineMode !== 'remux') {
          setActiveAudioIndex(match.index);
          setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
        }
        showOsd(`Audio: ${match.title || clean}`);
        setDrawer('none');
        return;
      }
    }

    // 3. Switch to an alternate-language stream mirror if active stream doesn't carry that language
    const pureMirror = allStreams.find(
      (s) => !s.isDualAudio && s.languages?.includes(clean) && !failedUrlsRef.current.has(s.url),
    );
    const anyMirror = allStreams.find((s) => s.languages?.includes(clean) && !failedUrlsRef.current.has(s.url));
    const bestMirror = pureMirror || anyMirror;
    if (bestMirror && activeStream && bestMirror.url !== activeStream.url) {
      manualAudioOverrideRef.current = false;
      switchToStream(bestMirror, `Audio: ${clean}`);
      setDrawer('none');
      return;
    }

    // 4. Probe current direct stream on demand if ffprobe tracks weren't scanned yet
    if (activeStream && audioTracks.length === 0) {
      try {
        const probe = await vlcApi.inspect(activeStream.rawUrl || activeStream.url, activeStream.headers || null);
        const tracks = probe.audioTracks || [];
        if (tracks.length > 0) setAudioTracks(tracks);
        const matched = findMatchingAudioTrack(tracks, clean);
        if (matched && tracks.length > 1) {
          manualAudioOverrideRef.current = true;
          setActiveAudioIndex(matched.index);
          setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
          showOsd(`Audio: ${matched.title || clean}`);
          setDrawer('none');
          return;
        }
      } catch {
        // ignore probe error
      }
    }

    showOsd(persistDefault ? `Default Audio: ${lang}` : `${clean} not in this source`);
  };

  const showOsd = (msg: string) => {
    setOsdText(msg);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsdText(null), 1600);
  };

  const clearStallTimer = () => {
    if (stallTimerRef.current) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  };

  const destroyInstances = () => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mpegtsRef.current) {
      try {
        mpegtsRef.current.pause();
        mpegtsRef.current.unload();
        mpegtsRef.current.detachMediaElement();
        mpegtsRef.current.destroy();
      } catch {
        // ignore mpegts teardown errors
      }
      mpegtsRef.current = null;
    }
    if (vlcSessionIdRef.current) {
      void vlcApi.closeSession(vlcSessionIdRef.current);
      vlcSessionIdRef.current = null;
    }
  };

  const ensureAudioGainBoost = (gainVal: number) => {
    const video = videoRef.current;
    if (!video) return;
    if (gainVal <= 1) {
      video.volume = Math.max(0, gainVal);
      if (audioGainRef.current) audioGainRef.current.gain.value = 1;
      return;
    }
    video.volume = 1;
    try {
      if (!audioSourceConnectedRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const srcNode = ctx.createMediaElementSource(video);
        const gainNode = ctx.createGain();
        srcNode.connect(gainNode);
        gainNode.connect(ctx.destination);
        audioCtxRef.current = ctx;
        audioGainRef.current = gainNode;
        audioSourceConnectedRef.current = true;
      }
      if (audioCtxRef.current?.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      if (audioGainRef.current) {
        audioGainRef.current.gain.value = gainVal;
      }
    } catch {
      // Fall back gracefully if CORS restricts Web Audio gain
    }
  };

  const applyVolumeGain = (val: number) => {
    const clamped = Math.max(0, Math.min(2, Math.round(val * 20) / 20));
    setVolumeGain(clamped);
    if (videoRef.current) {
      videoRef.current.muted = clamped === 0;
    }
    setMuted(clamped === 0);
    ensureAudioGainBoost(clamped);
    showOsd(clamped === 0 ? 'Muted' : `Volume ${Math.round(clamped * 100)}%${clamped > 1 ? ' (Boost)' : ''}`);
  };

  const tryFailoverOrRemux = (_reason: string) => {
    clearStallTimer();
    if (!activeStream) return false;
    failedUrlsRef.current.add(activeStream.url);
    const nextBackup = allStreams.find((s) => s.url && !failedUrlsRef.current.has(s.url));
    // Prefer switching instantly to another clean H.264/HLS mirror before heavy FFmpeg remux
    if (nextBackup) {
      godSpeedApi.prewarm({ url: nextBackup.url, headers: nextBackup.headers });
      remuxOffsetRef.current = 0;
      setRemuxTrigger(null);
      setActiveStream(nextBackup);
      return true;
    }
    // Last resort: try Compatibility Mode (FFmpeg live remux) if all direct backups failed
    if (engineMode === 'direct' && !remuxTrigger) {
      showOsd('Switching to compatibility mode...');
      setRemuxTrigger({ startSec: Math.floor(currentTime || effectiveState?.resumeSec || 0), forceTranscode: false, nonce: Date.now() });
      return true;
    }
    return false;
  };

  const wakeHud = () => {
    if (isLocked) {
      setUnlockHint(true);
      if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = window.setTimeout(() => setUnlockHint(false), 2400);
      return;
    }
    setHudVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (drawer === 'none' && playing) setHudVisible(false);
    }, 2800);
  };

  // Automatically hide controls smoothly after 2.8s whenever playing cleanly
  useEffect(() => {
    if (playing && hudVisible && drawer === 'none' && !playerError && !isLocked) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = window.setTimeout(() => {
        setHudVisible(false);
      }, 2800);
    }
    return () => {
      if (hideTimerRef.current) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [playing, hudVisible, drawer, playerError, isLocked]);

  // Sync fullscreen state & unlock screen orientation cleanly when leaving fullscreen (Android/Desktop)
  useEffect(() => {
    const onFsChange = () => {
      const fs = Boolean(document.fullscreenElement);
      setIsFullscreen(fs);
      if (!fs) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {
          // ignore orientation unlock failure
        }
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    const nextUrl = activeStream?.url || '';
    if (prevStreamUrlRef.current === nextUrl) return;
    prevStreamUrlRef.current = nextUrl;
    setAudioTracks([]);
    setAudioProbeStatus('idle');
    setHlsAudioTracks([]);
    setActiveAudioIndex(0);
    setActiveHlsAudioIndex(0);
  }, [activeStream?.url]);

  // Automatically inspect embedded audio tracks if user opens Language drawer while tracks weren't probed yet
  useEffect(() => {
    if (drawer !== 'audio' || !activeStream?.url) return;
    if (hlsAudioTracks.length > 1 || audioTracks.length > 0 || audioProbeStatus === 'scanning') return;
    let cancelled = false;
    setAudioProbeStatus('scanning');
    void vlcApi
      .inspect(activeStream.rawUrl || activeStream.url, activeStream.headers || null)
      .then((probe) => {
        if (cancelled) return;
        if (probe.audioTracks?.length) setAudioTracks(probe.audioTracks);
        setAudioProbeStatus('done');
      })
      .catch(() => {
        if (!cancelled) setAudioProbeStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [drawer, activeStream?.url, activeStream?.rawUrl, activeStream?.headers, hlsAudioTracks.length, audioTracks.length, audioProbeStatus]);

  // Load media cleanly via optimal VLC Web Engine (HLS Worker / MPEG-TS MSE / Parallel Direct / VLC FFmpeg Remux)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeStream?.url) return;

    let cancelled = false;
    setPlayerError(null);
    setBuffering(true);
    setHlsLevels([]);
    setActiveLevel(-1);
    clearStallTimer();
    destroyInstances();

    const rawOrProxy = activeStream.url;
    const rawUrl = activeStream.rawUrl || rawOrProxy;
    const looksLikeHls = /\.m3u8(\?|$)/i.test(rawOrProxy) || /\.m3u8(\?|$)/i.test(rawUrl) || rawOrProxy.includes('/api/inline-m3u8/');
    const looksLikeTsOrFlv = /\.(ts|flv)(\?|$)/i.test(rawUrl);
    const looksLikeMkvOrAvi = /\.(mkv|avi|wmv)(\?|$)/i.test(rawUrl);

    // Pre-warm #2 backup mirror in RAM silently for instant failover
    const backup = allStreams.find((s) => s.url && s.url !== rawOrProxy && !failedUrlsRef.current.has(s.url));
    if (backup) godSpeedApi.prewarm({ url: backup.url, headers: backup.headers });

    const startPlayWithHls = (playlistUrl: string, resumeAtSec: number, isRemux: boolean) => {
      if (cancelled) return;
      if (!Hls.isSupported()) {
        video.src = playlistUrl;
        video.onloadedmetadata = () => {
          setBuffering(false);
          // Support native Safari / iOS audioTracks on HLS master playlists
          const nativeTracks = (video as unknown as {
            audioTracks?: ArrayLike<{ enabled: boolean; label?: string; language?: string }>;
          }).audioTracks;
          if (nativeTracks && nativeTracks.length > 0) {
            const list: Array<{ index: number; title: string; lang: string }> = [];
            let activeIdx = 0;
            for (let i = 0; i < nativeTracks.length; i++) {
              const t = nativeTracks[i];
              if (t.enabled) activeIdx = i;
              list.push({
                index: i,
                title: t.label || t.language || `Audio Track ${i + 1}`,
                lang: t.language || 'und',
              });
            }
            setHlsAudioTracks(list);
            const prefLang = selectedPreferredLangRef.current;
            if (!manualAudioOverrideRef.current && prefLang && list.length > 1) {
              const match = findMatchingAudioTrack(list, prefLang);
              if (match) {
                for (let i = 0; i < nativeTracks.length; i++) {
                  nativeTracks[i].enabled = i === match.index;
                }
                activeIdx = match.index;
              }
            }
            setActiveHlsAudioIndex(activeIdx);
          }
          if (!isRemux && resumeAtSec > 2 && (!video.duration || video.duration > resumeAtSec + 4)) {
            video.currentTime = resumeAtSec;
          }
          switchResumeSecRef.current = null;
          video.playbackRate = speed;
          void video.play().catch(() => {});
        };
        return;
      }

      setEngineMode(isRemux ? 'remux' : 'hls');
      setHlsAudioTracks([]);
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        maxBufferLength: 60,
        maxMaxBufferLength: 150,
        backBufferLength: 35,
        abrEwmaDefaultEstimate: 10_000_000,
        fragLoadingMaxRetry: 5,
        fragLoadingRetryDelay: 220,
        manifestLoadingTimeOut: 8500,
      });
      hlsRef.current = hls;
      const syncHlsAudio = () => {
        const list = (hls.audioTracks || []).map((t, i) => ({
          index: i,
          title: t.name || t.lang || `Audio Track ${i + 1}`,
          lang: t.lang || 'und',
        }));
        setHlsAudioTracks(list);
        const prefLang = selectedPreferredLangRef.current;
        if (!manualAudioOverrideRef.current && prefLang && list.length > 1) {
          const match = findMatchingAudioTrack(list, prefLang);
          if (match && hls.audioTrack !== match.index) {
            hls.audioTrack = match.index;
            setActiveHlsAudioIndex(match.index);
            return;
          }
        }
        setActiveHlsAudioIndex(hls.audioTrack >= 0 ? hls.audioTrack : 0);
      };
      hls.loadSource(playlistUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        if (!cancelled) syncHlsAudio();
      });
      hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_, data) => {
        if (!cancelled) setActiveHlsAudioIndex(data.id);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        syncHlsAudio();
        const levels = hls.levels.map((lvl, idx) => ({
          index: idx,
          label: lvl.height ? `${lvl.height}p` : `${Math.round(lvl.bitrate / 1000)} kbps`,
        }));
        setHlsLevels(levels);
        if (levels[0] && !codecSummary.res) {
          setCodecSummary((prev) => ({ ...prev, res: levels[levels.length - 1]?.label }));
        }
        clearStallTimer();
        setBuffering(false);
        if (!isRemux && resumeAtSec > 2 && (!video.duration || video.duration > resumeAtSec + 4)) {
          video.currentTime = resumeAtSec;
        }
        switchResumeSecRef.current = null;
        video.playbackRate = speed;
        void video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal && !cancelled) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !playlistUrl.startsWith('/api/')) {
            const proxied = `/api/proxy?url=${encodeURIComponent(rawUrl)}`;
            setActiveStream({ ...activeStream, url: proxied });
          } else if (!tryFailoverOrRemux(`HLS error (${data.details})`)) {
            setPlayerError(`Playback error (${data.details}). Try switching stream source.`);
          }
        }
      });
    };

    const boot = async () => {
      // Path A: Explicit VLC FFmpeg Live Remux (triggered manually, via scrub-seek, or on MKV/AC3)
      if (remuxTrigger) {
        try {
          setEngineMode('remux');
          const res = await vlcApi.startRemux({
            url: rawOrProxy,
            headers: activeStream.headers || null,
            startSec: remuxTrigger.startSec,
            forceTranscode: remuxTrigger.forceTranscode,
            audioIndex: activeAudioIndex,
          });
          if (cancelled) {
            void vlcApi.closeSession(res.sessionId);
            return;
          }
          vlcSessionIdRef.current = res.sessionId;
          remuxOffsetRef.current = res.startSec || 0;
          if (res.durationSec > 0) setDuration(res.durationSec);
          if (res.audioTracks?.length) {
            setAudioTracks(res.audioTracks);
            const prefLang = selectedPreferredLangRef.current;
            if (!manualAudioOverrideRef.current && prefLang && res.audioTracks.length > 1) {
              const matchedTrack = findMatchingAudioTrack(res.audioTracks, prefLang);
              if (matchedTrack && matchedTrack.index !== activeAudioIndex) {
                setActiveAudioIndex(matchedTrack.index);
                setRemuxTrigger({
                  startSec: Math.floor(res.startSec || 0),
                  forceTranscode: false,
                  nonce: Date.now(),
                });
                return;
              }
            }
          }
          setCodecSummary({
            video: res.videoCodec,
            audio: res.audioCodec,
            res: res.height ? `${res.height}p` : undefined,
          });
          startPlayWithHls(res.playlistUrl, 0, true);
          return;
        } catch (err) {
          if (!tryFailoverOrRemux((err as Error).message || 'Compatibility playback unavailable')) {
            setBuffering(false);
            setPlayerError(`Playback compatibility error: ${(err as Error).message}`);
          }
          return;
        }
      }

      // Path B: Adaptive HLS (.m3u8)
      const desiredResume = switchResumeSecRef.current ?? (effectiveState?.resumeSec || 0);
      if (looksLikeHls) {
        remuxOffsetRef.current = 0;
        startPlayWithHls(rawOrProxy, desiredResume, false);
        // Inspect muxed TS segments in background (essential for hls_mps multi-audio playlists without #EXT-X-MEDIA tags!)
        setAudioProbeStatus('scanning');
        void vlcApi
          .inspect(rawOrProxy, activeStream.headers)
          .then((probe) => {
            if (cancelled) return;
            if (probe.durationSec && !duration) setDuration(probe.durationSec);
            if (probe.audioTracks?.length) {
              setAudioTracks(probe.audioTracks);
              setAudioProbeStatus('done');
              const prefLang = selectedPreferredLangRef.current;
              if (!manualAudioOverrideRef.current && prefLang && probe.audioTracks.length > 1) {
                const matchedTrack = findMatchingAudioTrack(probe.audioTracks, prefLang);
                if (matchedTrack && matchedTrack.index !== activeAudioIndex) {
                  setActiveAudioIndex(matchedTrack.index);
                  setRemuxTrigger({
                    startSec: Math.floor(videoRef.current?.currentTime || desiredResume || 0),
                    forceTranscode: false,
                    nonce: Date.now(),
                  });
                  showOsd(`Audio: ${matchedTrack.title}`);
                  return;
                }
              }
            } else {
              setAudioProbeStatus('done');
            }
            if (probe.videoCodec || probe.audioCodec) {
              setCodecSummary((prev) => ({
                video: prev.video || probe.videoCodec,
                audio: prev.audio || probe.audioCodec,
                res: prev.res || (probe.height ? `${probe.height}p` : undefined),
              }));
            }
          })
          .catch(() => {
            if (!cancelled) setAudioProbeStatus('error');
          });
        return;
      }

      // Path C: MPEG-TS / FLV native MSE Engine (mpegts.js)
      if (looksLikeTsOrFlv && mpegts.isSupported()) {
        remuxOffsetRef.current = 0;
        setEngineMode('mpegts');
        const tsPlayer = mpegts.createPlayer(
          { type: /\.flv(\?|$)/i.test(rawUrl) ? 'flv' : 'mpegts', url: rawOrProxy, cors: true },
          { enableWorker: true, enableStashBuffer: true, stashInitialSize: 512 },
        );
        mpegtsRef.current = tsPlayer;
        tsPlayer.attachMediaElement(video);
        tsPlayer.load();
        tsPlayer.on(mpegts.Events.ERROR, (errType) => {
          if (!cancelled && !tryFailoverOrRemux(`MPEG-TS error (${String(errType)})`)) {
            setPlayerError('Could not decode MPEG-TS stream cleanly. Try switching source.');
          }
        });
        video.onloadedmetadata = () => {
          clearStallTimer();
          setBuffering(false);
          if (desiredResume > 2 && (!video.duration || video.duration > desiredResume + 4)) {
            video.currentTime = desiredResume;
          }
          switchResumeSecRef.current = null;
          video.playbackRate = speed;
          void video.play().catch(() => {});
        };
        return;
      }

      // Path D: Smart Codec & Multi-Audio Inspection for MKV/AVI/Direct streams
      if (looksLikeMkvOrAvi) {
        try {
          const probe = await vlcApi.inspect(rawOrProxy, activeStream.headers);
          if (cancelled) return;
          if (probe.audioTracks?.length) setAudioTracks(probe.audioTracks);
          if (probe.videoCodec || probe.audioCodec) {
            setCodecSummary({
              video: probe.videoCodec,
              audio: probe.audioCodec,
              res: probe.height ? `${probe.height}p` : undefined,
            });
          }
          if (probe.durationSec) setDuration(probe.durationSec);
          if (probe.needsRemux) {
            setRemuxTrigger({ startSec: Math.floor(effectiveState?.resumeSec || 0), forceTranscode: false, nonce: Date.now() });
            return;
          }
        } catch {
          // Proceed with Direct Parallel Range playback
        }
      } else {
        // Non-blocking ffprobe check on direct MP4 streams so Dual-Audio tracks appear AND match preferred language!
        setAudioProbeStatus('scanning');
        void vlcApi
          .inspect(rawOrProxy, activeStream.headers)
          .then((probe) => {
            if (cancelled) return;
            if (probe.audioTracks?.length) {
              setAudioTracks(probe.audioTracks);
              setAudioProbeStatus('done');
              const prefLang = selectedPreferredLangRef.current;
              if (!manualAudioOverrideRef.current && prefLang && probe.audioTracks.length > 1) {
                const matchedTrack = findMatchingAudioTrack(probe.audioTracks, prefLang);
                if (matchedTrack && matchedTrack.index !== activeAudioIndex) {
                  setActiveAudioIndex(matchedTrack.index);
                  setRemuxTrigger({
                    startSec: Math.floor(videoRef.current?.currentTime || desiredResume || 0),
                    forceTranscode: false,
                    nonce: Date.now(),
                  });
                  showOsd(`Audio: ${prefLang}`);
                  return;
                }
              }
            } else {
              setAudioProbeStatus('done');
            }
            if (probe.videoCodec || probe.audioCodec) {
              setCodecSummary((prev) => ({
                video: prev.video || probe.videoCodec,
                audio: prev.audio || probe.audioCodec,
                res: prev.res || (probe.height ? `${probe.height}p` : undefined),
              }));
            }
          })
          .catch(() => {
            if (!cancelled) setAudioProbeStatus('error');
          });
      }

      // Path E: Direct Hardware MP4 / Native MKV via CineHole VLC Parallel Range Cache
      remuxOffsetRef.current = 0;
      setEngineMode('direct');
      video.src = rawOrProxy;
      video.onloadedmetadata = () => {
        clearStallTimer();
        setBuffering(false);
        if (video.duration && Number.isFinite(video.duration)) setDuration(video.duration);
        if (desiredResume > 2 && (!video.duration || video.duration > desiredResume + 4)) {
          video.currentTime = desiredResume;
        }
        switchResumeSecRef.current = null;
        video.playbackRate = speed;
        void video.play().catch(() => {});
      };
      video.onerror = () => {
        if (cancelled) return;
        if (!rawOrProxy.startsWith('/api/proxy') && /^https?:\/\//i.test(rawOrProxy)) {
          setActiveStream({ ...activeStream, url: `/api/proxy?url=${encodeURIComponent(rawOrProxy)}` });
        } else if (!tryFailoverOrRemux('Container or codec not natively supported')) {
          setPlayerError('Could not decode this stream in browser. Try another source.');
        }
      };

      // Stall failsafe for initial buffering hangs
      stallTimerRef.current = window.setTimeout(() => {
        if (!cancelled && video.readyState < 2) {
          if (!tryFailoverOrRemux('Mirror slow to buffer')) {
            setBuffering(false);
            setPlayerError('Stream timed out while buffering. Try switching mirror.');
          }
        }
      }, 6500);
    };

    void boot();

    return () => {
      cancelled = true;
      clearStallTimer();
      destroyInstances();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStream?.url, remuxTrigger?.nonce]);

  // Fetch IntroDB skip segments & subtitles
  useEffect(() => {
    if (!item) return;
    const sanitizeSubs = (rawList: unknown, prefix: string): SubtitleTrack[] => {
      if (!Array.isArray(rawList)) return [];
      const out: SubtitleTrack[] = [];
      rawList.forEach((raw, idx) => {
        if (!raw || typeof raw !== 'object') return;
        const rec = raw as Record<string, unknown>;
        const rawUrl = String(rec.url || rec.file || rec.src || rec.link || '').trim();
        if (!rawUrl) return;
        const finalUrl = rawUrl.startsWith('/api/')
          ? rawUrl
          : `/api/subtitle/vtt?url=${encodeURIComponent(rawUrl)}`;
        out.push({
          id: String(rec.id || `${prefix}_${idx}`),
          url: finalUrl,
          lang: String(rec.lang || rec.language || rec.srclang || 'en'),
          label: String(rec.label || rec.name || rec.lang || `Subtitle ${idx + 1}`),
        });
      });
      return out;
    };

    const baseSubs = sanitizeSubs(activeStream?.subtitles, 'stream_sub');
    setSubtitles(baseSubs);
    setActiveSubIdx(-1);

    const imdb = item.imdbId || (item.url?.startsWith('tt') ? item.url : undefined);
    if (imdb && activeEpisode) {
      void skipApi.getSegments(imdb, activeEpisode.season, activeEpisode.episode).then((r) => {
        setSkipSegments(r.segments || []);
      });
    } else {
      setSkipSegments([]);
    }

    const stremioType = item.type === 'series' ? 'series' : 'movie';
    const stremioId = imdb && activeEpisode ? `${imdb}:${activeEpisode.season}:${activeEpisode.episode}` : imdb;
    const enabledAddons = (state?.addons || []).filter((a) => a.enabled !== false);
    if (stremioId && enabledAddons.length > 0) {
      void addonsApi.subtitles(enabledAddons, stremioType, stremioId).then((r) => {
        const cleaned = sanitizeSubs(r?.subtitles, 'addon_sub');
        if (cleaned.length) setSubtitles((prev) => [...prev, ...cleaned]);
      });
    }
    void subtitleApi
      .search({
        query: item.title,
        imdbId: imdb,
        tmdbId: item.tmdbId,
        season: activeEpisode?.season,
        episode: activeEpisode?.episode,
        language: state?.settings.preferredSubtitleLang || 'en',
      })
      .then((r) => {
        const cleaned = sanitizeSubs(r?.subtitles, 'api_sub');
        if (cleaned.length) setSubtitles((prev) => [...prev, ...cleaned]);
      })
      .catch(() => {});
  }, [item, activeEpisode, activeStream?.url]);

  // Persist active watch session so reopening the tab/PWA resumes smoothly instead of losing state
  useEffect(() => {
    if (!item || !activeStream) return;
    saveLastWatchSession({
      item,
      episode: activeEpisode,
      stream: activeStream,
      allStreams,
      preferredLanguage: selectedPreferredLang || undefined,
      activeAudioIndex,
      resumeSec: Math.floor(currentTime || effectiveState?.resumeSec || 0),
    });
  }, [item, activeEpisode, activeStream, allStreams, selectedPreferredLang, activeAudioIndex]);

  // Save Watch Progress
  useEffect(() => {
    if (!item) return;
    const id = window.setInterval(() => {
      const v = videoRef.current;
      const effTime = remuxOffsetRef.current + (v?.currentTime || 0);
      const effDur = duration || v?.duration || 0;
      if (!v || !effDur || effTime < 2) return;
      const pos = Math.floor(effTime);
      if (activeStream) {
        saveLastWatchSession({
          item,
          episode: activeEpisode,
          stream: activeStream,
          allStreams,
          preferredLanguage: selectedPreferredLang || undefined,
          activeAudioIndex,
          resumeSec: pos,
        });
      }
      void recordWatchProgress({
        id: item.id,
        item,
        episodeUrl: activeEpisode?.url,
        episodeTitle: activeEpisode?.name,
        season: activeEpisode?.season,
        episode: activeEpisode?.episode,
        positionSec: pos,
        durationSec: Math.floor(effDur),
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [item, activeEpisode, activeStream, allStreams, selectedPreferredLang, activeAudioIndex, duration, recordWatchProgress]);

  const seekToTime = (targetSec: number) => {
    const clamped = Math.max(0, Math.min(duration || 10000, targetSec));
    const v = videoRef.current;
    if (!v) return;
    if (engineMode === 'remux') {
      const localTarget = clamped - remuxOffsetRef.current;
      // If within currently remuxed window, seek locally with 0 wait!
      const bufEndLocal = v.buffered.length > 0 ? v.buffered.end(v.buffered.length - 1) : 0;
      if (localTarget >= 0 && localTarget <= Math.max(bufEndLocal, v.duration || 0)) {
        v.currentTime = localTarget;
        setCurrentTime(clamped);
        return;
      }
      // Outside window: instant server-side ffmpeg fast input seek!
      setRemuxTrigger({ startSec: Math.floor(clamped), forceTranscode: false, nonce: Date.now() });
      setCurrentTime(clamped);
      showOsd(`Seek ${fmtTime(clamped)}`);
      return;
    }
    v.currentTime = clamped;
    setCurrentTime(clamped);
  };

  // VLC Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const v = videoRef.current;
      if (!v) return;
      wakeHud();
      if (isLocked) return;
      if (e.code === 'Space' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (v.paused) {
          void v.play();
          showOsd('Play');
        } else {
          v.pause();
          showOsd('Paused');
        }
      } else if (e.code === 'ArrowRight' || e.key.toLowerCase() === 'l') {
        seekToTime(currentTime + 10);
        showOsd('+10s');
      } else if (e.code === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
        seekToTime(currentTime - 10);
        showOsd('-10s');
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        applyVolumeGain(volumeGain + 0.1);
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        applyVolumeGain(volumeGain - 0.1);
      } else if (e.key.toLowerCase() === 'f') {
        void toggleFullscreen();
      } else if (e.key.toLowerCase() === 'p') {
        void togglePiP();
      } else if (e.key.toLowerCase() === 'm') {
        v.muted = !v.muted;
        setMuted(v.muted);
        showOsd(v.muted ? 'Muted' : `Volume ${Math.round(volumeGain * 100)}%`);
      } else if (e.key.toLowerCase() === 'c') {
        const order: AspectMode[] = ['contain', 'cover', 'cinema', 'fill'];
        const next = order[(order.indexOf(aspectMode) + 1) % order.length];
        setAspectMode(next);
        showOsd(`Aspect: ${ASPECT_LABELS[next]}`);
      } else if (e.key.toLowerCase() === 's') {
        setShowStats((prev) => !prev);
      } else if (e.key === ']') {
        const next = Math.min(2.5, Math.round((speed + 0.25) * 100) / 100);
        setSpeed(next);
        v.playbackRate = next;
        showOsd(`Speed ${next}x`);
      } else if (e.key === '[') {
        const next = Math.max(0.5, Math.round((speed - 0.25) * 100) / 100);
        setSpeed(next);
        v.playbackRate = next;
        showOsd(`Speed ${next}x`);
      } else if (e.code === 'Escape' && drawer !== 'none') {
        setDrawer('none');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawer, currentTime, volumeGain, aspectMode, speed]);

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (audioCtxRef.current?.state === 'suspended') {
      void audioCtxRef.current.resume().catch(() => {});
    }
    if (v.paused) void v.play();
    else v.pause();
  };

  const toggleFullscreen = async () => {
    const el = containerRef.current;
    const vid = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (!el) return;
    if (!document.fullscreenElement) {
      try {
        await el.requestFullscreen();
        setIsFullscreen(true);
        // Lock to landscape cleanly on Android/mobile Chrome when entering fullscreen!
        try {
          await (screen.orientation as { lock?: (o: string) => Promise<void> } | undefined)?.lock?.('landscape');
        } catch {
          // ignore on desktop / iOS Safari
        }
      } catch {
        // Fallback for mobile iOS/older WebKit fullscreen video
        try {
          vid?.webkitEnterFullscreen?.();
        } catch {
          // ignore
        }
      }
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
      try {
        (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
      } catch {
        // ignore
      }
    }
  };

  // Sync Picture-in-Picture state with browser PiP window
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onEnter = () => setIsPiP(true);
    const onLeave = () => setIsPiP(false);
    v.addEventListener('enterpictureinpicture', onEnter);
    v.addEventListener('leavepictureinpicture', onLeave);
    return () => {
      v.removeEventListener('enterpictureinpicture', onEnter);
      v.removeEventListener('leavepictureinpicture', onLeave);
    };
  }, [activeStream?.url]);

  const togglePiP = async () => {
    const v = videoRef.current as
      | (HTMLVideoElement & {
          webkitSupportsPresentationMode?: (mode: string) => boolean;
          webkitPresentationMode?: string;
          webkitSetPresentationMode?: (mode: string) => void;
        })
      | null;
    if (!v) return;
    try {
      // Standard Picture-in-Picture API (Chrome, Edge, Android Chrome, Desktop)
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
        setIsPiP(false);
        showOsd('Exited Picture-in-Picture');
        return;
      }
      if (document.pictureInPictureEnabled && typeof v.requestPictureInPicture === 'function') {
        if (document.fullscreenElement) {
          await document.exitFullscreen().catch(() => {});
        }
        await v.requestPictureInPicture();
        setIsPiP(true);
        showOsd('Picture-in-Picture On');
        return;
      }
      // iOS Safari WebKit PiP fallback
      if (v.webkitSupportsPresentationMode?.('picture-in-picture') && v.webkitSetPresentationMode) {
        const nextMode = v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
        v.webkitSetPresentationMode(nextMode);
        const active = nextMode === 'picture-in-picture';
        setIsPiP(active);
        showOsd(active ? 'Picture-in-Picture On' : 'Exited Picture-in-Picture');
        return;
      }
      showOsd('Picture-in-Picture unavailable in this browser');
    } catch {
      showOsd('Start playback first or allow Picture-in-Picture');
    }
  };

  const adjustSubOffset = (deltaSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    const track = v.textTracks?.[0];
    if (track?.cues) {
      for (let i = 0; i < track.cues.length; i++) {
        const c = track.cues[i];
        c.startTime = Math.max(0, c.startTime + deltaSec);
        c.endTime = Math.max(c.startTime + 0.2, c.endTime + deltaSec);
      }
    }
    const nextOffset = Math.round((subOffsetSec + deltaSec) * 10) / 10;
    setSubOffsetSec(nextOffset);
    showOsd(`Subtitle Sync ${nextOffset >= 0 ? '+' : ''}${nextOffset}s`);
  };

  const selectSubtitle = async (idx: number) => {
    setActiveSubIdx(idx);
    setSubOffsetSec(0);
    if (idx < 0) return;
    const sub = subtitles[idx];
    if (!sub.url && sub.fileId) {
      try {
        const res = await subtitleApi.downloadOpenSubtitles(sub.fileId);
        setSubtitles((prev) => prev.map((s, i) => (i === idx ? { ...s, url: res.url } : s)));
      } catch (err) {
        notify('Subtitle Error', (err as Error).message, 'error');
      }
    }
  };

  if (!item || !activeStream) {
    if (fallbackExpired && savedFallback?.item) {
      return (
        <Navigate
          to={`/details/${encodeURIComponent(savedFallback.item.id)}`}
          state={{ item: savedFallback.item }}
          replace
        />
      );
    }
    return <Navigate to="/home" replace />;
  }

  const activeSkip = skipSegments.find((seg) => currentTime >= seg.startSec && currentTime < seg.endSec - 1);
  const selectedSub = activeSubIdx >= 0 ? subtitles[activeSubIdx] : null;
  const maxDur = duration || 100;
  const playPct = Math.min(100, Math.max(0, (currentTime / maxDur) * 100));
  const bufPct = Math.min(100, Math.max(playPct, (bufferedEnd / maxDur) * 100));
  const bufferedAheadSec = Math.max(0, bufferedEnd - currentTime);

  const rawVideo = videoRef.current as (HTMLVideoElement & { getVideoPlaybackQuality?: () => { droppedVideoFrames: number } }) | null;
  const droppedFrames = rawVideo?.getVideoPlaybackQuality?.()?.droppedVideoFrames ?? 0;

  return (
    <div
      ref={containerRef}
      className="player-root"
      style={{ cursor: !isLocked && (hudVisible || !playing) ? 'default' : 'none' }}
      onMouseMove={() => {
        if (!isLocked) wakeHud();
      }}
      onClick={() => {
        if (isLocked) {
          wakeHud();
        } else if (hudVisible && playing && drawer === 'none') {
          setHudVisible(false);
        } else {
          wakeHud();
        }
      }}
      onWheel={(e) => {
        if (drawer !== 'none' || isLocked) return;
        e.preventDefault();
        applyVolumeGain(volumeGain + (e.deltaY < 0 ? 0.1 : -0.1));
      }}
    >
      <video
        ref={videoRef}
        className={`player-video fit-${aspectMode}`}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
        onPlay={() => {
          clearStallTimer();
          setBuffering(false);
          setPlaying(true);
        }}
        onPlaying={() => {
          clearStallTimer();
          setBuffering(false);
        }}
        onWaiting={() => {
          setBuffering(true);
          if (!stallTimerRef.current) {
            stallTimerRef.current = window.setTimeout(() => {
              void tryFailoverOrRemux('Buffering stall detected');
            }, 4800);
          }
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={() => {
          const v = videoRef.current;
          if (!v) return;
          const eff = remuxOffsetRef.current + (v.currentTime || 0);
          setCurrentTime(eff);
          clearStallTimer();
          setBuffering(false);
          if (v.buffered.length > 0) {
            const bEnd = remuxOffsetRef.current + v.buffered.end(v.buffered.length - 1);
            setBufferedEnd(bEnd);
          }
          const effDur = duration || v.duration || 0;
          if (effDur > 0 && eff / effDur > 0.7 && item.episodes && activeEpisode) {
            const idx = item.episodes.findIndex((e) => e.url === activeEpisode.url);
            const nextEp = idx >= 0 ? item.episodes[idx + 1] : null;
            if (nextEp && nextEpWarmedRef.current !== nextEp.url) {
              nextEpWarmedRef.current = nextEp.url;
              godSpeedApi.prewarm({
                title: item.title,
                imdbId: item.imdbId,
                tmdbId: item.tmdbId,
                type: item.type,
                season: nextEp.season,
                episode: nextEp.episode,
              });
            }
          }
        }}
        onProgress={() => {
          const v = videoRef.current;
          if (v && v.buffered.length > 0) {
            setBufferedEnd(remuxOffsetRef.current + v.buffered.end(v.buffered.length - 1));
          }
        }}
        onLoadedMetadata={() => {
          const v = videoRef.current;
          if (v?.duration && Number.isFinite(v.duration) && v.duration > 0) {
            setDuration((prev) => Math.max(prev, v.duration + remuxOffsetRef.current));
          }
        }}
        onDoubleClick={() => {
          if (!isLocked) void toggleFullscreen();
        }}
      >
        {selectedSub?.url && (
          <track
            key={selectedSub.url}
            kind="subtitles"
            src={selectedSub.url}
            srcLang={selectedSub.lang}
            label={selectedSub.label}
            default
          />
        )}
      </video>

      {buffering && !playerError && (
        <div
          style={{
            position: 'absolute',
            zIndex: 20,
            pointerEvents: 'none',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 8,
            padding: '14px 20px',
            borderRadius: 16,
            background: 'rgba(10,12,18,0.75)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <Loader2 size={32} className="spin" style={{ color: 'var(--primary)' }} />
          <span style={{ fontSize: 13, color: '#e5e7eb', fontWeight: 600 }}>
            Loading...
          </span>
        </div>
      )}

      {osdText && <div className="vlc-osd-pill">{osdText}</div>}

      {showStats && (
        <div className="vlc-stats-card" onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ color: '#fff', fontSize: 13 }}>Stream Info</strong>
            <button type="button" onClick={() => setShowStats(false)} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer' }}>
              <X size={14} />
            </button>
          </div>
          <div>Mode: <strong style={{ color: 'var(--primary)' }}>{getEngineLabel(engineMode)}</strong></div>
          <div>Buffered: <strong style={{ color: '#10b981' }}>+{bufferedAheadSec.toFixed(1)}s</strong></div>
          <div>Video: <strong>{codecSummary.video || 'HD Video'}</strong> {codecSummary.res ? `(${codecSummary.res})` : ''}</div>
          <div>Audio: <strong>{codecSummary.audio || 'Stereo'}</strong> ({Math.round(volumeGain * 100)}%)</div>
          <div>Dropped Frames: <strong>{droppedFrames}</strong></div>
          {engineMode !== 'remux' && (
            <button
              type="button"
              className="pill-btn primary"
              style={{ marginTop: 10, padding: '5px 10px', fontSize: 11.5, width: '100%' }}
              onClick={() => {
                setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
                showOsd('Switching to compatibility mode...');
              }}
            >
              <Wrench size={12} /> Fix Audio / Compatibility Mode
            </button>
          )}
        </div>
      )}

      {playerError && (
        <div
          style={{
            position: 'absolute',
            zIndex: 25,
            background: 'rgba(20, 22, 30, 0.94)',
            border: '1px solid var(--danger)',
            borderRadius: 18,
            padding: 24,
            maxWidth: 440,
            textAlign: 'center',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>Playback Unavailable</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 16 }}>{playerError}</div>
          <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: true, nonce: Date.now() })}
            >
              <Wrench size={14} /> Safe Playback Mode
            </button>
            {allStreams.length > 1 && (
              <button type="button" className="pill-btn" onClick={() => setDrawer('sources')}>
                Try Another Source ({allStreams.length})
              </button>
            )}
            <button type="button" className="pill-btn" onClick={() => navigate(-1)}>
              Go Back
            </button>
          </div>
        </div>
      )}

      {activeSkip && (
        <button
          type="button"
          className="pill-btn primary"
          style={{ position: 'absolute', right: 28, bottom: 114, zIndex: 30 }}
          onClick={(e) => {
            e.stopPropagation();
            seekToTime(activeSkip.endSec);
          }}
        >
          <FastForward size={16} /> Skip {activeSkip.label}
        </button>
      )}

      {isLocked && unlockHint && (
        <button
          type="button"
          className="pill-btn"
          style={{
            position: 'absolute',
            bottom: 36,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 40,
            background: 'rgba(12, 14, 20, 0.88)',
            borderColor: 'rgba(255,255,255,0.28)',
            color: '#fff',
            padding: '10px 18px',
            backdropFilter: 'blur(10px)',
          }}
          onClick={(e) => {
            e.stopPropagation();
            setIsLocked(false);
            setUnlockHint(false);
            setHudVisible(true);
            showOsd('Unlocked');
          }}
        >
          <Unlock size={16} /> Tap to Unlock Controls
        </button>
      )}

      <div className={`player-hud${hudVisible && !isLocked ? '' : ' hidden'}`} onClick={(e) => e.stopPropagation()}>
        {/* Top Bar */}
        <div className="player-top-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              className="icon-circle"
              onClick={() => {
                if (window.history.length > 2) {
                  navigate(-1);
                } else if (item) {
                  navigate(`/details/${encodeURIComponent(item.id)}`, { state: { item } });
                } else {
                  navigate('/home');
                }
              }}
              aria-label="Back"
            >
              <ArrowLeft size={18} />
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15.5, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.title}
              </div>
              {activeEpisode && (
                <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.75)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  S{activeEpisode.season} · E{activeEpisode.episode} — {activeEpisode.name}
                </div>
              )}
            </div>
          </div>

          <div className="player-top-actions no-scrollbar">
            <button
              type="button"
              className="pill-btn ghost"
              title="Lock Screen Controls"
              onClick={() => {
                setIsLocked(true);
                setHudVisible(false);
                setUnlockHint(true);
                if (unlockTimerRef.current) window.clearTimeout(unlockTimerRef.current);
                unlockTimerRef.current = window.setTimeout(() => setUnlockHint(false), 2000);
              }}
            >
              <Lock size={14} /> <span className="player-btn-label">Lock</span>
            </button>
            <button
              type="button"
              className={isPiP ? 'pill-btn primary' : 'pill-btn ghost'}
              title="Picture in Picture (P)"
              onClick={() => void togglePiP()}
            >
              <PictureInPicture2 size={14} /> <span>PiP</span>
            </button>
            <button type="button" className="pill-btn ghost" onClick={() => setDrawer('audio')} title="Select Audio Language">
              <Languages size={15} />{' '}
              <span>{activeAudioDisplay}</span>
            </button>
            {item.episodes && item.episodes.length > 0 && (
              <button type="button" className="pill-btn ghost" onClick={() => setDrawer('episodes')}>
                <ListVideo size={15} /> <span className="player-btn-label">Episodes</span>
              </button>
            )}
            <button type="button" className="pill-btn ghost" onClick={() => setDrawer('sources')}>
              <Layers size={15} /> <span className="player-btn-label">Sources ({allStreams.length})</span>
            </button>
          </div>
        </div>

        {/* Center Play Pause Tap */}
        <div className="player-center-controls">
          <button
            type="button"
            className="icon-circle player-seek-btn"
            onClick={() => {
              seekToTime(currentTime - 10);
              showOsd('-10s');
            }}
            aria-label="Rewind 10 seconds"
          >
            <RotateCcw size={20} />
          </button>
          <button
            type="button"
            className="icon-circle player-play-btn"
            style={{ background: 'var(--primary)', borderColor: 'var(--primary)', color: '#fff' }}
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
          </button>
          <button
            type="button"
            className="icon-circle player-seek-btn"
            onClick={() => {
              seekToTime(currentTime + 10);
              showOsd('+10s');
            }}
            aria-label="Forward 10 seconds"
          >
            <RotateCw size={20} />
          </button>
        </div>

        {/* Bottom Scrubber & Clean Controls */}
        <div>
          <div className="vlc-timeline-wrap">
            <div className="vlc-timeline-track">
              <div className="vlc-timeline-buffered" style={{ width: `${bufPct}%` }} />
              <div className="vlc-timeline-fill" style={{ width: `${playPct}%` }} />
            </div>
            <input
              type="range"
              className="vlc-timeline-input"
              min={0}
              max={maxDur}
              value={currentTime}
              onChange={(e) => seekToTime(Number(e.target.value))}
              aria-label="Seek timeline"
            />
          </div>

          <div className="player-bottom-row">
            <div className="player-controls-left">
              <button type="button" className="icon-circle" onClick={togglePlay}>
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <button
                type="button"
                className="icon-circle"
                onClick={() => {
                  if (!videoRef.current) return;
                  videoRef.current.muted = !muted;
                  setMuted(!muted);
                }}
              >
                {muted || volumeGain === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <div className="player-vol-slider-wrap">
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={muted ? 0 : volumeGain}
                  onChange={(e) => applyVolumeGain(Number(e.target.value))}
                  style={{ width: 84, accentColor: volumeGain > 1 ? '#f59e0b' : 'var(--primary)' }}
                  title="Volume Boost (up to 200%)"
                />
                <span style={{ fontSize: 12, color: volumeGain > 1 ? '#fbbf24' : '#9ca3af', minWidth: 36 }}>
                  {muted ? '0%' : `${Math.round(volumeGain * 100)}%`}
                </span>
              </div>
              <span style={{ fontSize: 12.5, color: '#e5e7eb', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {fmtTime(currentTime)} / {fmtTime(duration)}
              </span>
            </div>

            <div className="player-controls-right no-scrollbar">
              <button
                type="button"
                className="pill-btn ghost player-ctrl-pill"
                onClick={() => {
                  const order: AspectMode[] = ['contain', 'cover', 'cinema', 'fill'];
                  const next = order[(order.indexOf(aspectMode) + 1) % order.length];
                  setAspectMode(next);
                  showOsd(`Aspect: ${ASPECT_LABELS[next]}`);
                }}
                title="Cycle Aspect Ratio (C)"
              >
                <Ratio size={14} /> <span className="player-btn-label">{ASPECT_LABELS[aspectMode]}</span>
              </button>
              <button
                type="button"
                className="pill-btn ghost player-ctrl-pill"
                onClick={() => {
                  const speeds = [0.75, 1, 1.25, 1.5, 2];
                  const next = speeds[(speeds.indexOf(speed) + 1) % speeds.length];
                  setSpeed(next);
                  if (videoRef.current) videoRef.current.playbackRate = next;
                  showOsd(`Speed ${next}x`);
                }}
              >
                <Gauge size={14} /> {speed}x
              </button>
              {hlsLevels.length > 0 && (
                <button
                  type="button"
                  className="pill-btn ghost player-ctrl-pill"
                  onClick={() => setDrawer('quality')}
                >
                  {activeLevel === -1 ? 'Auto' : hlsLevels.find((l) => l.index === activeLevel)?.label || 'Quality'}
                </button>
              )}
              <button
                type="button"
                className="pill-btn ghost player-ctrl-pill"
                onClick={() => setDrawer('audio')}
                title="Select Audio Language"
              >
                <Languages size={15} /> <span>{activeAudioDisplay}</span>
              </button>
              <button
                type="button"
                className="pill-btn ghost player-ctrl-pill"
                onClick={() => setDrawer('subtitles')}
              >
                <Captions size={15} /> <span className="player-btn-label">Subs ({subtitles.length})</span>
              </button>
              <button
                type="button"
                className={`pill-btn ${isPiP ? 'primary' : 'ghost'} player-ctrl-pill`}
                onClick={() => void togglePiP()}
                title="Picture in Picture (P)"
              >
                <PictureInPicture2 size={15} /> <span>PiP</span>
              </button>
              <button type="button" className="icon-circle" onClick={() => void toggleFullscreen()} title="Fullscreen / Landscape (F)">
                {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Drawers */}
      {drawer !== 'none' && (
        <div className="modal-backdrop" onClick={() => setDrawer('none')}>
          <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, textTransform: 'capitalize' }}>
                {drawer === 'audio' ? 'Audio & Language' : drawer}
              </h3>
              <button type="button" className="icon-circle" onClick={() => setDrawer('none')}>
                <X size={16} />
              </button>
            </div>

            {drawer === 'sources' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {engineMode !== 'remux' && (
                  <button
                    type="button"
                    className="pill-btn primary"
                    style={{ borderRadius: 12, justifyContent: 'space-between', marginBottom: 6 }}
                    onClick={() => {
                      setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
                      setDrawer('none');
                    }}
                  >
                    <span>Compatibility Mode (Fix Audio)</span>
                    <Wrench size={14} />
                  </button>
                )}
                {allStreams.map((s, idx) => (
                  <button
                    key={`${s.url}_${idx}`}
                    type="button"
                    className="pill-btn"
                    style={{
                      justifyContent: 'space-between',
                      borderRadius: 12,
                      borderColor: s.url === activeStream.url ? 'var(--primary)' : undefined,
                    }}
                    onClick={() => {
                      switchToStream(s);
                      setDrawer('none');
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.source}</span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {s.isDualAudio && (
                        <span className="badge" style={{ color: '#fbbf24', borderColor: 'rgba(251,191,36,0.35)' }}>
                          Dual Audio
                        </span>
                      )}
                      {!s.isDualAudio && s.languages?.[0] && <span className="badge">{s.languages[0]}</span>}
                      {s.quality && <span className="badge accent">{s.quality}</span>}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {drawer === 'audio' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {hlsAudioTracks.length > 1 && (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      Stream Audio Tracks
                    </div>
                    {hlsAudioTracks.map((tr) => (
                      <button
                        key={`hls_${tr.index}`}
                        type="button"
                        className={`pill-btn${activeHlsAudioIndex === tr.index ? ' primary' : ''}`}
                        style={{ borderRadius: 12, justifyContent: 'space-between' }}
                        onClick={() => {
                          const canon = extractCanonicalLanguage(tr.title, tr.lang);
                          if (canon) {
                            setSelectedPreferredLang(canon);
                            selectedPreferredLangRef.current = canon;
                            void updateSettings({ preferredAudioLang: canon });
                          }
                          switchHlsAudioImmediately(tr.index, tr.title);
                          setDrawer('none');
                        }}
                      >
                        <span>{tr.title}</span>
                        <span className="badge">{tr.lang.toUpperCase()}</span>
                      </button>
                    ))}
                  </>
                )}

                {audioTracks.length > 1 && (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      Embedded Audio Tracks
                    </div>
                    {audioTracks.map((tr) => (
                      <button
                        key={tr.index}
                        type="button"
                        className={`pill-btn${activeAudioIndex === tr.index ? ' primary' : ''}`}
                        style={{ borderRadius: 12, justifyContent: 'space-between' }}
                        onClick={() => {
                          manualAudioOverrideRef.current = true;
                          const canon = extractCanonicalLanguage(tr.title, tr.lang);
                          if (canon) {
                            setSelectedPreferredLang(canon);
                            selectedPreferredLangRef.current = canon;
                            void updateSettings({ preferredAudioLang: canon });
                          }
                          setActiveAudioIndex(tr.index);
                          setRemuxTrigger({
                            startSec: Math.floor(currentTime),
                            forceTranscode: false,
                            nonce: Date.now(),
                          });
                          showOsd(`Switching Audio: ${tr.title}`);
                          setDrawer('none');
                        }}
                      >
                        <span>{tr.title}</span>
                        <span className="badge">{tr.lang.toUpperCase()}</span>
                      </button>
                    ))}
                  </>
                )}

                {hlsAudioTracks.length <= 1 && audioTracks.length <= 1 && (
                  <div style={{ fontSize: 13, color: 'var(--text-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', borderRadius: 12, background: 'var(--bg-elevated)', gap: 8 }}>
                    {audioProbeStatus === 'scanning' ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Loader2 size={14} className="spin" style={{ color: 'var(--primary)' }} />
                        Detecting available audio languages...
                      </span>
                    ) : (
                      <>
                        <span>
                          {audioTracks.length === 1 || hlsAudioTracks.length === 1
                            ? 'Single Audio Track Only'
                            : 'Current Audio'}
                        </span>
                        <span className="badge primary">
                          {audioTracks[0]?.title ||
                            hlsAudioTracks[0]?.title ||
                            (activeStreamEnriched?.languages?.length === 1 && !activeStreamEnriched.isDualAudio
                              ? activeStreamEnriched.languages[0]
                              : 'Original Audio')}
                        </span>
                      </>
                    )}
                  </div>
                )}

                {audioTracks.length <= 1 && allStreams.some((s) => s.url !== activeStream.url && s.languages && s.languages.length > 0) && (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginTop: 2 }}>
                      Alternate Language Servers
                    </div>
                    <div className="thin-scrollbar" style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 190, overflowY: 'auto' }}>
                      {(() => {
                        const seen = new Set<string>();
                        return allStreams
                          .filter((s) => s.url !== activeStream.url && s.languages && s.languages.length > 0)
                          .filter((s) => {
                            const key = `${s.provider || s.source}__${s.quality || ''}__${[...(s.languages || [])].sort().join(',')}`;
                            if (seen.has(key)) return false;
                            seen.add(key);
                            return true;
                          })
                          .slice(0, 10);
                      })().map((s, idx) => (
                          <button
                            key={`lang_mirror_${idx}`}
                            type="button"
                            className="pill-btn"
                            style={{ borderRadius: 12, justifyContent: 'space-between' }}
                            onClick={() => {
                              switchToStream(s, s.languages?.[0] ? `Audio: ${s.languages[0]}` : undefined);
                              setDrawer('none');
                            }}
                          >
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.source}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                              {s.languages?.length ? <span className="badge">{s.languages.join('/')}</span> : null}
                              {s.quality && <span className="badge accent">{s.quality}</span>}
                            </div>
                          </button>
                        ))}
                    </div>
                  </>
                )}

                {/* SkyStream-style Default Audio Language Preference */}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: 8 }}>
                    Default Audio Language (Auto-Select)
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {['Original', 'Hindi', 'English', 'Tamil', 'Telugu', 'Malayalam', 'Kannada', 'Japanese', 'Korean', 'Spanish'].map((langOpt) => {
                      const activePref = (state?.settings.preferredAudioLang || 'Original') === langOpt;
                      return (
                        <button
                          key={`pref_audio_${langOpt}`}
                          type="button"
                          className={`pill-btn${activePref ? ' primary' : ''}`}
                          style={{ padding: '5px 11px', fontSize: 12 }}
                          onClick={() => {
                            void applyLanguageSelection(langOpt, true);
                          }}
                        >
                          {langOpt}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {audioProbeStatus === 'error' && hlsAudioTracks.length <= 1 && audioTracks.length === 0 && (
                  <button
                    type="button"
                    className="pill-btn"
                    style={{ alignSelf: 'flex-start', padding: '6px 12px', fontSize: 12 }}
                    onClick={() => {
                      setAudioProbeStatus('idle');
                    }}
                  >
                    Retry Audio Track Detection
                  </button>
                )}
              </div>
            )}

            {drawer === 'quality' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  type="button"
                  className={`pill-btn${activeLevel === -1 ? ' primary' : ''}`}
                  style={{ borderRadius: 12 }}
                  onClick={() => {
                    if (hlsRef.current) hlsRef.current.currentLevel = -1;
                    setActiveLevel(-1);
                    setDrawer('none');
                  }}
                >
                  Auto (Adaptive)
                </button>
                {hlsLevels.map((lvl) => (
                  <button
                    key={lvl.index}
                    type="button"
                    className={`pill-btn${activeLevel === lvl.index ? ' primary' : ''}`}
                    style={{ borderRadius: 12 }}
                    onClick={() => {
                      if (hlsRef.current) hlsRef.current.currentLevel = lvl.index;
                      setActiveLevel(lvl.index);
                      setDrawer('none');
                    }}
                  >
                    {lvl.label}
                  </button>
                ))}
              </div>
            )}

            {drawer === 'subtitles' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {selectedSub && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '8px 12px',
                      borderRadius: 12,
                      background: 'var(--bg-elevated)',
                      marginBottom: 4,
                    }}
                  >
                    <span style={{ fontSize: 13 }}>Subtitle Delay: <strong>{subOffsetSec >= 0 ? '+' : ''}{subOffsetSec}s</strong></span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="pill-btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => adjustSubOffset(-0.5)}>
                        -0.5s
                      </button>
                      <button type="button" className="pill-btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => adjustSubOffset(0.5)}>
                        +0.5s
                      </button>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  className={`pill-btn${activeSubIdx === -1 ? ' primary' : ''}`}
                  style={{ borderRadius: 12 }}
                  onClick={() => {
                    void selectSubtitle(-1);
                    setDrawer('none');
                  }}
                >
                  Off
                </button>
                {subtitles.map((sub, i) => (
                  <button
                    key={`${sub.id || i}`}
                    type="button"
                    className={`pill-btn${activeSubIdx === i ? ' primary' : ''}`}
                    style={{ borderRadius: 12, justifyContent: 'space-between' }}
                    onClick={() => {
                      void selectSubtitle(i);
                      setDrawer('none');
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub.label}</span>
                    <span className="badge">{sub.lang}</span>
                  </button>
                ))}
              </div>
            )}

            {drawer === 'episodes' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(item.episodes || []).map((ep) => (
                  <button
                    key={`${ep.season}_${ep.episode}`}
                    type="button"
                    className={`pill-btn${ep.url === activeEpisode?.url ? ' primary' : ''}`}
                    style={{ borderRadius: 12, justifyContent: 'space-between' }}
                    onClick={() => {
                      remuxOffsetRef.current = 0;
                      setRemuxTrigger(null);
                      setActiveEpisode(ep);
                      if (ep.streams?.[0]) {
                        setActiveStream(ep.streams[0]);
                      }
                      setDrawer('none');
                    }}
                  >
                    <span>
                      S{ep.season}·E{ep.episode} {ep.name}
                    </span>
                    <Play size={14} />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
