import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import {
  Activity,
  ArrowLeft,
  AudioLines,
  Captions,
  FastForward,
  Gauge,
  Layers,
  ListVideo,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Ratio,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { addonsApi, godSpeedApi, skipApi, subtitleApi, vlcApi } from '../api/client';
import { isLocalWasmActive } from '../lib/wasmEngine';
import { useApp } from '../context/AppContext';
import type { Episode, MediaItem, SkipSegment, StreamSource, SubtitleTrack } from '../types';

interface PlayerRouteState {
  item: MediaItem;
  episode?: Episode;
  stream: StreamSource;
  allStreams?: StreamSource[];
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

function getEngineLabel(mode: EngineMode): string {
  switch (mode) {
    case 'hls':
      return 'VLC HLS.js Worker';
    case 'mpegts':
      return 'VLC MPEG-TS MSE';
    case 'remux':
      return 'VLC FFmpeg Live Remux';
    default:
      return 'VLC Parallel Range';
  }
}

export function PlayerPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as PlayerRouteState | null;
  const { state, recordWatchProgress, notify } = useApp();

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

  const [activeStream, setActiveStream] = useState<StreamSource | null>(routeState?.stream || null);
  const [activeEpisode, setActiveEpisode] = useState<Episode | undefined>(routeState?.episode);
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
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [speed, setSpeed] = useState(state?.settings.defaultPlaybackSpeed || 1);

  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [activeLevel, setActiveLevel] = useState(-1);
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [activeSubIdx, setActiveSubIdx] = useState<number>(-1);
  const [subOffsetSec, setSubOffsetSec] = useState<number>(0);
  const [skipSegments, setSkipSegments] = useState<SkipSegment[]>([]);

  const [audioTracks, setAudioTracks] = useState<Array<{ index: number; codec: string; lang: string; title: string }>>([]);
  const [activeAudioIndex, setActiveAudioIndex] = useState(0);
  const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ index: number; title: string; lang: string }>>([]);
  const [activeHlsAudioIndex, setActiveHlsAudioIndex] = useState(0);
  const [codecSummary, setCodecSummary] = useState<{ video?: string; audio?: string; res?: string }>({});
  const [showStats, setShowStats] = useState(false);
  const [osdText, setOsdText] = useState<string | null>(null);
  const [drawer, setDrawer] = useState<'none' | 'sources' | 'episodes' | 'subtitles' | 'quality' | 'audio'>('none');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [remuxTrigger, setRemuxTrigger] = useState<{ startSec: number; forceTranscode: boolean; nonce: number } | null>(
    null,
  );

  const item = routeState?.item;
  const allStreams = routeState?.allStreams || (activeStream ? [activeStream] : []);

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

  const tryFailoverOrRemux = (reason: string) => {
    clearStallTimer();
    if (!activeStream) return false;
    // If direct/mkv hadn't tried VLC Remux yet, try VLC Remux FIRST before abandoning a high-res link!
    if (engineMode === 'direct' && !remuxTrigger) {
      showOsd('Activating VLC FFmpeg Remux...');
      setRemuxTrigger({ startSec: Math.floor(currentTime || routeState?.resumeSec || 0), forceTranscode: false, nonce: Date.now() });
      return true;
    }
    failedUrlsRef.current.add(activeStream.url);
    const nextBackup = allStreams.find((s) => s.url && !failedUrlsRef.current.has(s.url));
    if (!nextBackup) return false;
    godSpeedApi.prewarm({ url: nextBackup.url, headers: nextBackup.headers });
    remuxOffsetRef.current = 0;
    setRemuxTrigger(null);
    notify('Fast Failover', `${reason} → Switching to ${nextBackup.source}`, 'info');
    setActiveStream(nextBackup);
    return true;
  };

  const wakeHud = () => {
    setHudVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (drawer === 'none') setHudVisible(false);
    }, 3200);
  };

  useEffect(() => {
    setAudioTracks([]);
    setHlsAudioTracks([]);
    setActiveAudioIndex(0);
    setActiveHlsAudioIndex(0);
  }, [activeStream?.url]);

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
          if (!isRemux && resumeAtSec > 5 && video.duration > resumeAtSec + 10) video.currentTime = resumeAtSec;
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
        if (!isRemux && resumeAtSec > 5 && video.duration > resumeAtSec + 10) {
          video.currentTime = resumeAtSec;
        }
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
          if (res.audioTracks?.length) setAudioTracks(res.audioTracks);
          setCodecSummary({
            video: res.videoCodec,
            audio: res.audioCodec,
            res: res.height ? `${res.height}p` : undefined,
          });
          startPlayWithHls(res.playlistUrl, 0, true);
          return;
        } catch (err) {
          if (!tryFailoverOrRemux((err as Error).message || 'Remux unavailable')) {
            setBuffering(false);
            setPlayerError(`VLC Remux error: ${(err as Error).message}`);
          }
          return;
        }
      }

      // Path B: Adaptive HLS (.m3u8)
      if (looksLikeHls) {
        remuxOffsetRef.current = 0;
        startPlayWithHls(rawOrProxy, routeState?.resumeSec || 0, false);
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
            setRemuxTrigger({ startSec: Math.floor(routeState?.resumeSec || 0), forceTranscode: false, nonce: Date.now() });
            return;
          }
        } catch {
          // Proceed with Direct Parallel Range playback
        }
      } else {
        // Non-blocking ffprobe check on direct MP4 streams so Dual-Audio tracks still appear in the Audio menu!
        void vlcApi
          .inspect(rawOrProxy, activeStream.headers)
          .then((probe) => {
            if (cancelled) return;
            if (probe.audioTracks?.length) setAudioTracks(probe.audioTracks);
            if (probe.videoCodec || probe.audioCodec) {
              setCodecSummary((prev) => ({
                video: prev.video || probe.videoCodec,
                audio: prev.audio || probe.audioCodec,
                res: prev.res || (probe.height ? `${probe.height}p` : undefined),
              }));
            }
          })
          .catch(() => {});
      }

      // Path E: Direct Hardware MP4 / Native MKV via CineHole VLC Parallel Range Cache
      remuxOffsetRef.current = 0;
      setEngineMode('direct');
      video.src = rawOrProxy;
      video.onloadedmetadata = () => {
        clearStallTimer();
        setBuffering(false);
        if (video.duration && Number.isFinite(video.duration)) setDuration(video.duration);
        if (routeState?.resumeSec && routeState.resumeSec > 5 && video.duration > routeState.resumeSec + 10) {
          video.currentTime = routeState.resumeSec;
        }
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

  // Save Watch Progress
  useEffect(() => {
    if (!item) return;
    const id = window.setInterval(() => {
      const v = videoRef.current;
      const effTime = remuxOffsetRef.current + (v?.currentTime || 0);
      const effDur = duration || v?.duration || 0;
      if (!v || !effDur || effTime < 2) return;
      void recordWatchProgress({
        id: item.id,
        item,
        episodeUrl: activeEpisode?.url,
        episodeTitle: activeEpisode?.name,
        season: activeEpisode?.season,
        episode: activeEpisode?.episode,
        positionSec: Math.floor(effTime),
        durationSec: Math.floor(effDur),
      });
    }, 5000);
    return () => window.clearInterval(id);
  }, [item, activeEpisode, duration, recordWatchProgress]);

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
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  const togglePiP = async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      // ignore PiP failure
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
    return (
      <div className="page-pad">
        <button type="button" className="pill-btn" onClick={() => navigate('/home')}>
          <ArrowLeft size={16} /> Back Home
        </button>
        <div className="panel" style={{ marginTop: 20 }}>
          No active stream selected. Choose a title and stream to start watching.
        </div>
      </div>
    );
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
      onMouseMove={wakeHud}
      onClick={wakeHud}
      onWheel={(e) => {
        if (drawer !== 'none') return;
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
        onDoubleClick={() => void toggleFullscreen()}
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
          <Loader2 size={30} className="spin" style={{ color: 'var(--primary)' }} />
          <span style={{ fontSize: 12, color: '#e5e7eb', fontWeight: 600 }}>
            {getEngineLabel(engineMode)} · Buffering...
          </span>
        </div>
      )}

      {osdText && <div className="vlc-osd-pill">{osdText}</div>}

      {showStats && (
        <div className="vlc-stats-card" onClick={(e) => e.stopPropagation()}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong style={{ color: '#fff', fontSize: 13 }}>CineHole VLC Engine Stats</strong>
            <button type="button" onClick={() => setShowStats(false)} style={{ background: 'none', border: 'none', color: '#9ca3af', cursor: 'pointer' }}>
              <X size={14} />
            </button>
          </div>
          <div>Engine: <strong style={{ color: 'var(--primary)' }}>{getEngineLabel(engineMode)}</strong></div>
          <div>Buffered Ahead: <strong style={{ color: '#10b981' }}>+{bufferedAheadSec.toFixed(1)}s</strong></div>
          <div>Video Codec: <strong>{codecSummary.video || (engineMode === 'hls' ? 'H.264 / HLS' : 'Hardware Native')}</strong> {codecSummary.res ? `(${codecSummary.res})` : ''}</div>
          <div>Audio Codec: <strong>{codecSummary.audio || 'AAC / Stereo'}</strong> ({Math.round(volumeGain * 100)}%)</div>
          <div>Local WASM Worker: <strong style={{ color: isLocalWasmActive() ? '#10b981' : '#9ca3af' }}>{isLocalWasmActive() ? 'Active (cinehole_core.wasm)' : 'Worker Standby'}</strong></div>
          <div>Mirror Latency: <strong>{activeStream.speedLabel || 'Direct'}</strong> · Dropped: <strong>{droppedFrames}</strong></div>
          {engineMode !== 'remux' && (
            <button
              type="button"
              className="pill-btn primary"
              style={{ marginTop: 10, padding: '5px 10px', fontSize: 11.5, width: '100%' }}
              onClick={() => {
                setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
                showOsd('Switching to VLC FFmpeg Remux...');
              }}
            >
              <Wrench size={12} /> Force VLC FFmpeg Remux (Fix Audio/MKV)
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
          <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 8 }}>Playback Error</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 16 }}>{playerError}</div>
          <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() => setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: true, nonce: Date.now() })}
            >
              <Wrench size={14} /> VLC Safe Transcode
            </button>
            {allStreams.length > 1 && (
              <button type="button" className="pill-btn" onClick={() => setDrawer('sources')}>
                Switch Source ({allStreams.length})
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

      <div className={`player-hud${hudVisible ? '' : ' hidden'}`} onClick={(e) => e.stopPropagation()}>
        {/* Top Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button type="button" className="icon-circle" onClick={() => navigate(-1)} aria-label="Back">
              <ArrowLeft size={18} />
            </button>
            <div>
              <div style={{ fontWeight: 700, fontSize: 16, color: '#fff', display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>{item.title}</span>
                <span className="badge" style={{ fontSize: 10, color: '#10b981', borderColor: 'rgba(16,185,129,0.4)' }}>
                  <Zap size={10} /> {getEngineLabel(engineMode)}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.72)' }}>
                {activeEpisode ? `S${activeEpisode.season} · E${activeEpisode.episode} — ${activeEpisode.name} · ` : ''}
                {activeStream.source} {activeStream.speedLabel ? `(${activeStream.speedLabel})` : ''}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="pill-btn ghost"
              title="Toggle VLC Engine Stats (S)"
              onClick={() => setShowStats((v) => !v)}
            >
              <Activity size={14} /> +{bufferedAheadSec.toFixed(0)}s
            </button>
            {(hlsAudioTracks.length > 1 ||
              audioTracks.length > 1 ||
              allStreams.some((s) => s.isDualAudio || (s.languages && s.languages.length > 0))) && (
              <button type="button" className="pill-btn ghost" onClick={() => setDrawer('audio')}>
                <AudioLines size={14} />{' '}
                {hlsAudioTracks.length > 1
                  ? `Audio (${hlsAudioTracks.length})`
                  : audioTracks.length > 1
                    ? `Audio (${audioTracks.length})`
                    : 'Language'}
              </button>
            )}
            {item.episodes && item.episodes.length > 0 && (
              <button type="button" className="pill-btn ghost" onClick={() => setDrawer('episodes')}>
                <ListVideo size={15} /> Episodes
              </button>
            )}
            <button type="button" className="pill-btn ghost" onClick={() => setDrawer('sources')}>
              <Layers size={15} /> Sources ({allStreams.length})
            </button>
          </div>
        </div>

        {/* Center Play Pause Tap */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 36 }}>
          <button
            type="button"
            className="icon-circle"
            style={{ width: 48, height: 48 }}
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
            className="icon-circle"
            style={{ width: 68, height: 68, background: 'var(--primary)', borderColor: 'var(--primary)', color: '#fff' }}
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
          </button>
          <button
            type="button"
            className="icon-circle"
            style={{ width: 48, height: 48 }}
            onClick={() => {
              seekToTime(currentTime + 10);
              showOsd('+10s');
            }}
            aria-label="Forward 10 seconds"
          >
            <RotateCw size={20} />
          </button>
        </div>

        {/* Bottom Scrubber & VLC Controls */}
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

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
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
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={muted ? 0 : volumeGain}
                onChange={(e) => applyVolumeGain(Number(e.target.value))}
                style={{ width: 92, accentColor: volumeGain > 1 ? '#f59e0b' : 'var(--primary)' }}
                title="Volume & VLC 200% Gain Boost"
              />
              <span style={{ fontSize: 12, color: volumeGain > 1 ? '#fbbf24' : '#9ca3af', minWidth: 38 }}>
                {muted ? '0%' : `${Math.round(volumeGain * 100)}%`}
              </span>
              <span style={{ fontSize: 13, color: '#e5e7eb', fontVariantNumeric: 'tabular-nums' }}>
                {fmtTime(currentTime)} / {fmtTime(duration)}
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pill-btn ghost"
                style={{ padding: '6px 12px', fontSize: 12.5 }}
                onClick={() => {
                  const order: AspectMode[] = ['contain', 'cover', 'cinema', 'fill'];
                  const next = order[(order.indexOf(aspectMode) + 1) % order.length];
                  setAspectMode(next);
                  showOsd(`Aspect: ${ASPECT_LABELS[next]}`);
                }}
                title="Cycle Aspect Ratio (C)"
              >
                <Ratio size={14} /> {ASPECT_LABELS[aspectMode]}
              </button>
              <button
                type="button"
                className="pill-btn ghost"
                style={{ padding: '6px 12px', fontSize: 12.5 }}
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
                  className="pill-btn ghost"
                  style={{ padding: '6px 12px', fontSize: 12.5 }}
                  onClick={() => setDrawer('quality')}
                >
                  {activeLevel === -1 ? 'Auto' : hlsLevels.find((l) => l.index === activeLevel)?.label || 'Quality'}
                </button>
              )}
              <button
                type="button"
                className="pill-btn ghost"
                style={{ padding: '6px 12px', fontSize: 12.5 }}
                onClick={() => setDrawer('subtitles')}
              >
                <Captions size={15} /> Subs ({subtitles.length})
              </button>
              <button type="button" className="icon-circle" onClick={() => void togglePiP()} title="Picture in Picture">
                <PictureInPicture2 size={16} />
              </button>
              <button type="button" className="icon-circle" onClick={() => void toggleFullscreen()} title="Fullscreen (F)">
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
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 700, textTransform: 'capitalize' }}>{drawer}</h3>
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
                    <span>Fix Audio / MKV with VLC FFmpeg Remux</span>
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
                      remuxOffsetRef.current = 0;
                      setRemuxTrigger(null);
                      setActiveStream(s);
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
                      {s.speedLabel && (
                        <span className="badge" style={{ color: '#10b981', borderColor: 'rgba(16,185,129,0.35)' }}>
                          {s.speedLabel}
                        </span>
                      )}
                      {s.quality && <span className="badge accent">{s.quality}</span>}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {drawer === 'audio' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {hlsAudioTracks.length > 1 && (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                      Embedded HLS Audio Tracks (Instant Switch)
                    </div>
                    {hlsAudioTracks.map((tr) => (
                      <button
                        key={`hls_${tr.index}`}
                        type="button"
                        className={`pill-btn${activeHlsAudioIndex === tr.index ? ' primary' : ''}`}
                        style={{ borderRadius: 12, justifyContent: 'space-between' }}
                        onClick={() => {
                          if (hlsRef.current) {
                            hlsRef.current.audioTrack = tr.index;
                            setActiveHlsAudioIndex(tr.index);
                            showOsd(`Audio: ${tr.title}`);
                          }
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
                      Dual-Audio File Tracks (VLC Track Switch)
                    </div>
                    {audioTracks.map((tr) => (
                      <button
                        key={tr.index}
                        type="button"
                        className={`pill-btn${activeAudioIndex === tr.index ? ' primary' : ''}`}
                        style={{ borderRadius: 12, justifyContent: 'space-between' }}
                        onClick={() => {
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
                        <span className="badge">{tr.lang.toUpperCase()} · {tr.codec}</span>
                      </button>
                    ))}
                  </>
                )}

                {allStreams.some((s) => s.url !== activeStream.url && (s.isDualAudio || (s.languages && s.languages.length > 0))) && (
                  <>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginTop: 4 }}>
                      Switch Language / Dubbed Mirror
                    </div>
                    {allStreams
                      .filter((s) => s.isDualAudio || (s.languages && s.languages.length > 0))
                      .slice(0, 12)
                      .map((s, idx) => (
                        <button
                          key={`lang_mirror_${idx}`}
                          type="button"
                          className="pill-btn"
                          style={{
                            borderRadius: 12,
                            justifyContent: 'space-between',
                            borderColor: s.url === activeStream.url ? 'var(--primary)' : undefined,
                          }}
                          onClick={() => {
                            remuxOffsetRef.current = 0;
                            setRemuxTrigger(null);
                            setActiveStream(s);
                            setDrawer('none');
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.source}</span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            {s.isDualAudio && (
                              <span className="badge" style={{ color: '#fbbf24', borderColor: 'rgba(251,191,36,0.35)' }}>
                                Dual
                              </span>
                            )}
                            {s.languages?.length ? <span className="badge">{s.languages.join('/')}</span> : null}
                            {s.quality && <span className="badge accent">{s.quality}</span>}
                          </div>
                        </button>
                      ))}
                  </>
                )}

                {hlsAudioTracks.length <= 1 && audioTracks.length <= 1 && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                    If this video contains multiple embedded languages inside an MP4/HLS container, select another dubbed mirror above or{' '}
                    <button
                      type="button"
                      className="pill-btn"
                      style={{ display: 'inline-flex', padding: '2px 8px', fontSize: 12, marginLeft: 4 }}
                      onClick={() => {
                        setRemuxTrigger({ startSec: Math.floor(currentTime), forceTranscode: false, nonce: Date.now() });
                        setDrawer('none');
                      }}
                    >
                      Inspect Tracks via VLC Remux
                    </button>
                  </div>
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
