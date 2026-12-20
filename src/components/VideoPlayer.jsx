import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ArrowLeft,
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  Volume1,
  VolumeX,
  Maximize,
  Minimize,
  SkipBack,
  SkipForward,
  Square,
  Subtitles,
  Layers,
  Check,
  Upload,
  X,
  Cast,
  Loader2
} from 'lucide-react';
import { useSpatialNav, focusDefaultInScope } from '../hooks/useSpatialNav.js';
import { apiUrl } from '../utils/api.js';

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function parseVttOrSrtCues(rawText) {
  if (!rawText) return [];
  const text = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues = [];

  const toSeconds = (h, m, s, ms) =>
    Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;

  const timeRegex =
    /(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{3})/;

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length === 0 || lines[0].startsWith('WEBVTT') || lines[0].startsWith('NOTE')) {
      continue;
    }

    const timeLineIdx = lines.findIndex((l) => timeRegex.test(l));
    if (timeLineIdx === -1) continue;

    const match = lines[timeLineIdx].match(timeRegex);
    if (!match) continue;

    const start = toSeconds(match[1], match[2], match[3], match[4]);
    const end = toSeconds(match[5], match[6], match[7], match[8]);
    const cueText = lines
      .slice(timeLineIdx + 1)
      .join('\n')
      .replace(/\{[^}]*\}/g, '')
      .replace(/<\/?[^>]+(>|$)/g, '')
      .trim();

    if (cueText) {
      cues.push({ start, end, text: cueText });
    }
  }

  return cues;
}

function isSpanishAudio(track) {
  if (!track) return false;
  const lang = (track.lang || '').toLowerCase();
  const title = (track.title || '').toLowerCase();
  return (
    lang === 'spa' ||
    lang === 'es' ||
    lang === 'lat' ||
    title.includes('latino') ||
    title.includes('español') ||
    title.includes('castellano')
  );
}

function isForcedSub(title = '') {
  const lower = title.toLowerCase();
  return lower.includes('forzad') || lower.includes('forced');
}

const SUB_SIZES = {
  normal: 'clamp(0.95rem, 2.4vw, 1.35rem)',
  large: 'clamp(1.15rem, 3.2vw, 1.85rem)',
  xl: 'clamp(1.35rem, 4vw, 2.35rem)'
};

const SUB_COLORS = {
  white: '#ffffff',
  yellow: '#fde047',
  turquoise: '#5eead4'
};

export default function VideoPlayer({
  series,
  allSeries = [],
  progressMap = {},
  episode,
  initialTime = 0,
  onClose,
  onSelectEpisode,
  onPlayNextMovie,
  onSaveProgress,
  onClearProgress
}) {
  const containerRef = useRef(null);
  const videoRef = useRef(null);
  const extAudioRef = useRef(null);
  const fileInputRef = useRef(null);
  const hideTimerRef = useRef(null);
  const lastSavedRef = useRef(0);
  const seekReqIdRef = useRef(0);
  const seekDebounceTimerRef = useRef(null);
  const isDraggingSliderRef = useRef(false);
  const stoppedRef = useRef(false);

  const [playing, setPlaying] = useState(true);
  const [buffering, setBuffering] = useState(true);
  const [isCasting, setIsCasting] = useState(false);
  const [castNotice, setCastNotice] = useState('');
  const [castMenuOpen, setCastMenuOpen] = useState(false);
  const [copiedCastUrl, setCopiedCastUrl] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [volume, setVolume] = useState(() => {
    const saved = parseFloat(localStorage.getItem('nx_volume'));
    return Number.isFinite(saved) ? Math.max(0, Math.min(1, saved)) : 1;
  });
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hudVisible, setHudVisible] = useState(true);
  const [avMenuOpen, setAvMenuOpen] = useState(false);
  const [epMenuOpen, setEpMenuOpen] = useState(false);
  const [cancelAutoNext, setCancelAutoNext] = useState(false);
  const [movieSuggestionIdx, setMovieSuggestionIdx] = useState(0);

  // En archivos de Google Drive o MP4 directos (no requieren FFmpeg), arrancamos de inmediato (0ms) sin perder el gesto de usuario!
  const isDirectMp4 =
    episode.id?.startsWith('gdep-') ||
    (!episode.requiresTranscode && !episode.streamUrl?.includes('.mkv'));

  const [mediaInfo, setMediaInfo] = useState(null);
  const [probeReady, setProbeReady] = useState(isDirectMp4);
  const [seekState, setSeekState] = useState({ requestedStart: 0, actualStart: 0 });
  const [selectedAudioIdx, setSelectedAudioIdx] = useState(0);
  const [extAudioReady, setExtAudioReady] = useState(false);
  const extAudioReadyRef = useRef(false);
  const activeExternalAudio =
    mediaInfo?.audioTracks?.find((t) => t.index === selectedAudioIdx && Boolean(t.streamUrl)) ||
    null;

  const [subChoice, setSubChoice] = useState({ kind: 'off' });
  const [cues, setCues] = useState([]);
  const [loadingSubs, setLoadingSubs] = useState(false);
  const [subDelay, setSubDelay] = useState(0);
  const [subSize, setSubSize] = useState(() => localStorage.getItem('nx_sub_size') || 'large');
  const [subColor, setSubColor] = useState(() => localStorage.getItem('nx_sub_color') || 'white');
  const [subBgStyle, setSubBgStyle] = useState(() => localStorage.getItem('nx_sub_bg') || 'bg-box');

  const isMovie = series.mediaType === 'movie' || episode.isMovie;
  const flatEpisodes = series.seasons.flatMap((s) => s.episodes);
  const currentIndex = flatEpisodes.findIndex((e) => e.id === episode.id);
  const nextEpisode =
    !isMovie && currentIndex >= 0 && currentIndex + 1 < flatEpisodes.length
      ? flatEpisodes[currentIndex + 1]
      : null;

  // Cola inteligente de próximas películas recomendadas (prioriza mismo género y no vistas aún)
  const candidateMovies = useMemo(() => {
    if (!isMovie) return [];
    const currentGenres = (series.categories || []).filter(
      (c) => c !== 'Películas' && c !== 'Series'
    );
    const others = allSeries.filter((s) => s.mediaType === 'movie' && s.id !== series.id);

    return others
      .map((m) => {
        const ep0 = m.seasons?.[0]?.episodes?.[0];
        const prog = ep0 ? progressMap[ep0.id] : null;
        const watchedDone =
          prog && prog.duration > 0 && prog.currentTime / prog.duration >= 0.9;
        const sameGenre =
          currentGenres.length > 0 &&
          (m.categories || []).some((c) => currentGenres.includes(c));
        const score = (watchedDone ? 0 : 10) + (sameGenre ? 5 : 0);
        return { movie: m, score };
      })
      .sort((a, b) => b.score - a.score)
      .map((x) => x.movie);
  }, [isMovie, allSeries, series.id, series.categories, progressMap]);

  const nextMovie =
    isMovie && candidateMovies.length > 0
      ? candidateMovies[movieSuggestionIdx % candidateMovies.length]
      : null;

  const armHideTimer = () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused && !avMenuOpen && !epMenuOpen) {
        setHudVisible(false);
      }
    }, 3800);
  };

  const showHudTemporarily = () => {
    setHudVisible(true);
    armHideTimer();
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    localStorage.setItem('nx_volume', String(volume));
    // El audio del MP4 sigue sonando hasta que el .m4a elegido esté cargado y sincronizado (sin silencio al cambiar de idioma)
    const usingExtAudio = Boolean(activeExternalAudio?.streamUrl) && extAudioReady;
    if (videoRef.current) {
      videoRef.current.volume = volume;
      videoRef.current.muted = usingExtAudio || muted || volume === 0;
    }
    if (extAudioRef.current) {
      extAudioRef.current.volume = volume;
      extAudioRef.current.muted = !usingExtAudio || muted || volume === 0;
    }
  }, [volume, muted, activeExternalAudio?.streamUrl, extAudioReady]);

  // Sincronización de pista de audio secundaria (.m4a externo en Google Drive) con el video MP4
  useEffect(() => {
    const aud = extAudioRef.current;
    const vid = videoRef.current;
    if (!aud) return;

    extAudioReadyRef.current = false;
    setExtAudioReady(false);

    if (!activeExternalAudio?.streamUrl) {
      aud.pause();
      aud.removeAttribute('src');
      aud.load();
      if (vid) vid.muted = muted || volume === 0;
      return;
    }

    const targetUrl = apiUrl(activeExternalAudio.streamUrl);
    let cancelled = false;

    const markReadyWhenPlaying = () => {
      if (cancelled) return;
      // Recién ahora silenciamos el video: el .m4a ya está sonando alineado
      if (vid && Math.abs(aud.currentTime - vid.currentTime) > 0.25) {
        aud.currentTime = vid.currentTime;
      }
      extAudioReadyRef.current = true;
      setExtAudioReady(true);
    };

    const startWhenLoaded = () => {
      if (cancelled) return;
      if (vid && Number.isFinite(vid.currentTime)) {
        aud.currentTime = vid.currentTime;
      }
      aud.muted = true; // arranca en silencio para evitar doble audio; se activa al confirmar sincronización
      if (vid && !vid.paused) {
        aud.play().catch(() => {});
      }
    };

    const onSeekedStart = () => {
      if (cancelled) return;
      if (!aud.paused || (vid && vid.paused)) markReadyWhenPlaying();
    };

    aud.addEventListener('loadedmetadata', startWhenLoaded, { once: true });
    aud.addEventListener('playing', markReadyWhenPlaying, { once: true });
    aud.addEventListener('seeked', onSeekedStart, { once: true });

    if (aud.src !== targetUrl) {
      aud.src = targetUrl;
      aud.preload = 'auto';
      aud.load();
    }
    aud.volume = volume;

    return () => {
      cancelled = true;
      aud.removeEventListener('loadedmetadata', startWhenLoaded);
      aud.removeEventListener('playing', markReadyWhenPlaying);
      aud.removeEventListener('seeked', onSeekedStart);
    };
  }, [activeExternalAudio?.streamUrl, episode.id]);

  useEffect(() => {
    localStorage.setItem('nx_sub_size', subSize);
    localStorage.setItem('nx_sub_color', subColor);
    localStorage.setItem('nx_sub_bg', subBgStyle);
  }, [subSize, subColor, subBgStyle]);

  const resolveExactSeek = async (epId, targetSec) => {
    const cleanTarget = Math.max(0, Math.floor(targetSec));
    if (cleanTarget <= 1) {
      return { requestedStart: 0, actualStart: 0 };
    }
    try {
      const res = await fetch(apiUrl(`/api/seek-point/${epId}?target=${cleanTarget}`));
      const data = await res.json();
      return {
        requestedStart: cleanTarget,
        actualStart: Number.isFinite(data.actualStart) ? data.actualStart : cleanTarget
      };
    } catch {
      return { requestedStart: cleanTarget, actualStart: cleanTarget };
    }
  };

  useEffect(() => {
    let cancelled = false;
    setBuffering(true);
    setProbeReady(isDirectMp4);
    setMediaInfo(null);
    setSelectedAudioIdx(0);
    setSubDelay(0);
    setCues([]);
    setAvMenuOpen(false);
    setEpMenuOpen(false);
    setMovieSuggestionIdx(0);

    const isManagedStream =
      episode.id?.startsWith('gdep-') || episode.streamUrl?.startsWith('/stream/');
    if (!isManagedStream) {
      setSeekState({ requestedStart: 0, actualStart: 0 });
      setSubChoice(
        episode.subtitleUrl ? { kind: 'remote', url: episode.subtitleUrl } : { kind: 'off' }
      );
      setProbeReady(true);
      return;
    }

    (async () => {
      try {
        const res = await fetch(apiUrl(`/api/media-info/${episode.id}`));
        const info = await res.json();
        if (cancelled) return;

        setMediaInfo(info);
        if (info.duration > 0) setDuration(info.duration);

        const safeResume =
          initialTime > 5 && (!info.duration || initialTime < info.duration * 0.95)
            ? Math.floor(initialTime)
            : 0;

        if (info.needsRemux && safeResume > 0) {
          const exact = await resolveExactSeek(episode.id, safeResume);
          if (cancelled) return;
          setSeekState(exact);
          setCurrentTime(exact.actualStart);
        } else {
          setSeekState({ requestedStart: 0, actualStart: 0 });
        }

        const firstAudio = info.audioTracks?.[0];
        const extSubs = info.externalSubtitles || [];
        const intSubs = info.subtitleTracks || [];

        if (extSubs.length > 0) {
          setSubChoice({ kind: 'external', id: extSubs[0].id });
        } else if (isSpanishAudio(firstAudio)) {
          const forced = intSubs.find((s) => isForcedSub(s.title));
          setSubChoice(forced ? { kind: 'internal', index: forced.index } : { kind: 'off' });
        } else if (intSubs.length > 0) {
          const spanishFull =
            intSubs.find(
              (s) =>
                !isForcedSub(s.title) &&
                ((s.lang || '').toLowerCase() === 'spa' ||
                  (s.title || '').toLowerCase().includes('español'))
            ) || intSubs[0];
          setSubChoice({ kind: 'internal', index: spanishFull.index });
        } else {
          setSubChoice({ kind: 'off' });
        }

        setProbeReady(true);
      } catch {
        if (!cancelled) {
          setSeekState({ requestedStart: 0, actualStart: 0 });
          setProbeReady(true);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [episode.id]);

  const useRemux = Boolean(mediaInfo?.needsRemux);

  useEffect(() => {
    let cancelled = false;
    if (!probeReady || subChoice.kind === 'off') {
      setCues([]);
      setLoadingSubs(false);
      return;
    }

    let fetchUrl = null;
    if (subChoice.kind === 'external') {
      fetchUrl = apiUrl(`/subtitles/${episode.id}?extId=${encodeURIComponent(subChoice.id)}`);
    } else if (subChoice.kind === 'internal') {
      fetchUrl = apiUrl(`/subtitles/${episode.id}?track=${subChoice.index}`);
    } else if (subChoice.kind === 'remote') {
      fetchUrl = apiUrl(subChoice.url);
    }

    if (!fetchUrl) {
      setCues([]);
      return;
    }

    setLoadingSubs(true);
    fetch(fetchUrl)
      .then((r) => (r.ok ? r.text() : ''))
      .then((vttText) => {
        if (cancelled) return;
        setCues(parseVttOrSrtCues(vttText));
      })
      .catch(() => {
        if (!cancelled) setCues([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingSubs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [probeReady, episode.id, subChoice.kind, subChoice.id, subChoice.index, subChoice.url]);

  const activeCueText = useMemo(() => {
    if (subChoice.kind === 'off' || cues.length === 0) return null;
    const effectiveTime = currentTime - subDelay;
    const active = cues.filter((c) => effectiveTime >= c.start && effectiveTime <= c.end);
    if (active.length === 0) return null;
    return active.map((a) => a.text).join('\n');
  }, [cues, currentTime, subDelay, subChoice.kind]);

  useEffect(() => {
    if (!probeReady) return;
    const video = videoRef.current;
    if (!video) return;

    setCancelAutoNext(false);
    let hls = null;

    video.volume = volume;
    video.muted = muted || volume === 0;

    let finalUrl = apiUrl(episode.streamUrl);
    if (useRemux) {
      finalUrl = apiUrl(
        `${episode.streamUrl}?remux=1&start=${seekState.requestedStart}&audio=${selectedAudioIdx}`
      );
    }

    const tryStartPlay = () => {
      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            setPlaying(true);
          })
          .catch(() => {
            setPlaying(false);
            setBuffering(false);
            setHudVisible(true);
          });
      }
    };

    const handleLoadedMetadata = () => {
      video.volume = volume;
      video.muted = (Boolean(activeExternalAudio?.streamUrl) && extAudioReadyRef.current) || muted || volume === 0;
      if (!useRemux) {
        const vidDur = video.duration || 0;
        setDuration(vidDur);
        if (initialTime > 5 && (!vidDur || initialTime < vidDur * 0.95)) {
          video.currentTime = initialTime;
        }
      } else if (mediaInfo?.duration) {
        setDuration(mediaInfo.duration);
      }
      tryStartPlay();
    };

    const handleCanPlay = () => {
      setBuffering(false);
      if (video.paused && playing) {
        tryStartPlay();
      }
    };

    if (finalUrl.includes('.m3u8') && Hls.isSupported()) {
      hls = new Hls();
      hls.loadSource(finalUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, handleLoadedMetadata);
    } else {
      video.src = finalUrl;
      video.load();
      video.addEventListener('loadedmetadata', handleLoadedMetadata);
      video.addEventListener('canplay', handleCanPlay);
      // Disparar play() de inmediato mientras el gesto de clic en "Reproducir" sigue activo
      tryStartPlay();
    }

    showHudTemporarily();

    return () => {
      if (hls) {
        hls.destroy();
      } else if (video) {
        video.removeEventListener('loadedmetadata', handleLoadedMetadata);
        video.removeEventListener('canplay', handleCanPlay);
      }
    };
  }, [probeReady, episode.id, episode.streamUrl, useRemux, seekState.requestedStart, selectedAudioIdx]);

  useEffect(() => {
    return () => {
      if (stoppedRef.current) return;
      const video = videoRef.current;
      const realPos = seekState.actualStart + (video?.currentTime || 0);
      if (realPos > 3) {
        onSaveProgress(series.id, episode.id, realPos, duration || 0);
      }
    };
  }, [episode.id, seekState.actualStart, duration]);

  const handleRestartFromStart = () => {
    setCancelAutoNext(false);
    setCurrentTime(0);
    onClearProgress?.(episode.id);
    if (useRemux) {
      if (seekState.requestedStart === 0 && videoRef.current) {
        videoRef.current.currentTime = 0;
        videoRef.current.play().catch(() => {});
        setPlaying(true);
      } else {
        setSeekState({ requestedStart: 0, actualStart: 0 });
      }
    } else if (videoRef.current) {
      videoRef.current.currentTime = 0;
      videoRef.current.play().catch(() => {});
      setPlaying(true);
    }
    showHudTemporarily();
  };

  const handleStopPlayback = () => {
    stoppedRef.current = true;
    if (extAudioRef.current) {
      extAudioRef.current.pause();
      extAudioRef.current.removeAttribute('src');
      extAudioRef.current.load();
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    onClearProgress?.(episode.id);
    onClose();
  };

  const commitSeekNow = async (clamped) => {
    if (useRemux) {
      const reqId = ++seekReqIdRef.current;
      const exact = await resolveExactSeek(episode.id, clamped);
      if (reqId === seekReqIdRef.current) {
        setSeekState(exact);
        setCurrentTime(exact.actualStart);
      }
    } else if (videoRef.current) {
      videoRef.current.currentTime = clamped;
    }
  };

  // Agrupa saltos rápidos (-10s/+10s o arrastre de barra) en 1 sola petición a Google Drive (evita downloadQuotaExceeded)
  const seekToTime = (targetSec, immediate = false) => {
    const maxDur = duration || videoRef.current?.duration || Infinity;
    const clamped = Math.max(0, Math.min(maxDur, targetSec));
    setCurrentTime(clamped);
    showHudTemporarily();

    if (seekDebounceTimerRef.current) {
      clearTimeout(seekDebounceTimerRef.current);
      seekDebounceTimerRef.current = null;
    }

    if (immediate) {
      commitSeekNow(clamped);
    } else {
      seekDebounceTimerRef.current = setTimeout(() => {
        commitSeekNow(clamped);
      }, 320);
    }
  };

  const changeVolumeBy = (delta) => {
    setVolume((prev) => {
      const next = Math.max(0, Math.min(1, Number((prev + delta).toFixed(2))));
      if (next > 0 && muted) setMuted(false);
      return next;
    });
  };

  useEffect(() => {
    requestAnimationFrame(() => {
      focusDefaultInScope();
    });
  }, []);

  const handlePlayerBack = () => {
    if (avMenuOpen) {
      setAvMenuOpen(false);
      return true;
    }
    if (epMenuOpen) {
      setEpMenuOpen(false);
      return true;
    }
    if (castMenuOpen) {
      setCastMenuOpen(false);
      return true;
    }
    onClose();
    return true;
  };

  // Registrar el manejador del reproductor para el botón físico "Atrás" de Android TV / Celular
  useEffect(() => {
    window.__SNOWTV_PLAYER_BACK__ = handlePlayerBack;
    return () => {
      delete window.__SNOWTV_PLAYER_BACK__;
    };
  });

  useSpatialNav({
    onBack: () => {
      if (window.__SNOWTV_HANDLE_BACK__) {
        return window.__SNOWTV_HANDLE_BACK__();
      }
      return handlePlayerBack();
    },
    customKeyHandler: (e) => {
      const isBack =
        e.key === 'Escape' ||
        e.key === 'GoBack' ||
        e.key === 'BrowserBack' ||
        e.keyCode === 4 ||
        e.key === 'Backspace';

      if (isBack) return false;

      // Teclas multimedia dedicadas del control remoto de Smart TV
      if (
        e.key === 'MediaPlayPause' ||
        e.key === 'MediaPlay' ||
        e.key === 'MediaPause' ||
        e.keyCode === 179 ||
        e.keyCode === 85
      ) {
        e.preventDefault();
        showHudTemporarily();
        togglePlay();
        return true;
      }
      if (e.key === 'MediaFastForward' || e.keyCode === 90) {
        e.preventDefault();
        seekToTime(currentTime + 15);
        return true;
      }
      if (e.key === 'MediaRewind' || e.keyCode === 89) {
        e.preventDefault();
        seekToTime(currentTime - 15);
        return true;
      }

      const anyOverlayOpen = avMenuOpen || epMenuOpen || castMenuOpen;

      // Si los controles estaban ocultos mirando la película:
      // Izquierda/Derecha adelanta/retrocede directo; OK o Arriba/Abajo despierta los controles y enfoca Pausa
      if (!hudVisible && !anyOverlayOpen) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          seekToTime(currentTime - 10);
          requestAnimationFrame(() => focusDefaultInScope());
          return true;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          seekToTime(currentTime + 10);
          requestAnimationFrame(() => focusDefaultInScope());
          return true;
        }
        if (
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'Enter' ||
          e.key === ' ' ||
          e.key === 'Select' ||
          e.keyCode === 23
        ) {
          e.preventDefault();
          e.stopPropagation();
          showHudTemporarily();
          requestAnimationFrame(() => focusDefaultInScope());
          return true;
        }
      }

      showHudTemporarily();

      // Si el foco está en la barra de tiempo del reproductor, Izquierda/Derecha adelanta o retrocede 10s
      if (document.activeElement?.classList?.contains('timeline-slider')) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          seekToTime(currentTime - 10);
          return true;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          seekToTime(currentTime + 10);
          return true;
        }
      }

      const activeTag = document.activeElement?.tagName;
      const onInteractive = activeTag === 'BUTTON' || activeTag === 'INPUT';

      if (e.key === ' ' && !onInteractive) {
        e.preventDefault();
        togglePlay();
        return true;
      }
      if (!onInteractive) {
        if (e.key.toLowerCase() === 'f') {
          toggleFullscreen();
          return true;
        }
        if (e.key.toLowerCase() === 'm') {
          toggleMute();
          return true;
        }
      }

      return false;
    }
  });

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play();
      setPlaying(true);
      showHudTemporarily();
    } else {
      video.pause();
      setPlaying(false);
      setHudVisible(true);
      const realPos = seekState.actualStart + video.currentTime;
      onSaveProgress(series.id, episode.id, realPos, duration || video.duration || 0);
    }
  };

  const toggleMute = () => {
    if (muted || volume === 0) {
      setMuted(false);
      if (volume === 0) setVolume(0.7);
    } else {
      setMuted(true);
    }
  };

  const getAbsoluteStreamUrl = () => {
    const raw = apiUrl(episode.streamUrl || '');
    if (/^https?:\/\//i.test(raw)) return raw;
    return `${window.location.origin}${raw.startsWith('/') ? '' : '/'}${raw}`;
  };

  const openAndroidVideoIntent = () => {
    const fullStreamUrl = getAbsoluteStreamUrl();
    const scheme = fullStreamUrl.startsWith('https://') ? 'https' : 'http';
    const stripped = fullStreamUrl.replace(/^https?:\/\//i, '');
    const titleParam = encodeURIComponent(series.title || episode.title || 'SnowTV');
    videoRef.current?.pause();
    setPlaying(false);
    setCastMenuOpen(false);
    window.location.href = `intent://${stripped}#Intent;scheme=${scheme};action=android.intent.action.VIEW;type=video/mp4;S.title=${titleParam};end`;
  };

  const openInChromeForCast = () => {
    const pageUrl = window.location.href;
    const scheme = pageUrl.startsWith('https://') ? 'https' : 'http';
    const stripped = pageUrl.replace(/^https?:\/\//i, '');
    videoRef.current?.pause();
    setPlaying(false);
    setCastMenuOpen(false);
    window.location.href = `intent://${stripped}#Intent;scheme=${scheme};action=android.intent.action.VIEW;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(pageUrl)};end`;
  };

  const copyStreamUrlForCast = async () => {
    const fullStreamUrl = getAbsoluteStreamUrl();
    try {
      await navigator.clipboard.writeText(fullStreamUrl);
      setCopiedCastUrl(true);
      setTimeout(() => setCopiedCastUrl(false), 2500);
    } catch {
      setCastNotice(fullStreamUrl);
      setTimeout(() => setCastNotice(''), 5000);
    }
  };

  const handleCastToTv = async () => {
    const video = videoRef.current;
    setCastNotice('');

    // 1. Remote Playback API (Chrome, Brave, Edge en Android y PC -> Chromecast / Google TV / Smart TV)
    if (video?.remote && typeof video.remote.prompt === 'function') {
      try {
        await video.remote.prompt();
        setIsCasting(video.remote.state === 'connected' || video.remote.state === 'connecting');
        return;
      } catch (err) {
        if (err?.name === 'AbortError' || err?.name === 'NotFoundError') {
          setCastNotice('No se encontraron dispositivos Chromecast/TV en este momento en tu red Wi-Fi.');
          setTimeout(() => setCastNotice(''), 4500);
          return;
        }
        // Si tira NotSupportedError (típico de Android WebView dentro de la APK), abrimos el menú de opciones directas
      }
    }

    // 2. AirPlay en iPhone / iPad / Safari
    if (video && typeof video.webkitShowPlaybackTargetPicker === 'function') {
      video.webkitShowPlaybackTargetPicker();
      return;
    }

    // 3. Dentro de la APK Android (WebView): abrir panel directo con envío a App de TV / Chrome
    setAvMenuOpen(false);
    setEpMenuOpen(false);
    setCastMenuOpen((prev) => !prev);
  };

  // Escuchar cambios de estado de transmisión (Chromecast / Remote Playback)
  useEffect(() => {
    const video = videoRef.current;
    if (!video?.remote) return;
    const onConnect = () => setIsCasting(true);
    const onDisconnect = () => setIsCasting(false);
    video.remote.addEventListener?.('connect', onConnect);
    video.remote.addEventListener?.('disconnect', onDisconnect);
    return () => {
      video.remote.removeEventListener?.('connect', onConnect);
      video.remote.removeEventListener?.('disconnect', onDisconnect);
    };
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        if (containerRef.current?.requestFullscreen) {
          await containerRef.current.requestFullscreen();
        } else if (videoRef.current?.webkitEnterFullscreen) {
          videoRef.current.webkitEnterFullscreen();
        }
        // En celulares, rotar automáticamente a horizontal al poner pantalla completa
        if (window.screen?.orientation?.lock) {
          window.screen.orientation.lock('landscape').catch(() => {});
        }
      } else {
        await document.exitFullscreen?.();
        if (window.screen?.orientation?.unlock) {
          window.screen.orientation.unlock();
        }
      }
    } catch {
      // ignore
    }
  };

  const handleTimeUpdate = () => {
    if (isDraggingSliderRef.current) return;
    const video = videoRef.current;
    if (!video) return;
    const realPos = useRemux ? seekState.actualStart + video.currentTime : video.currentTime;
    const realDur = mediaInfo?.duration || video.duration || 0;
    setCurrentTime(realPos);
    if (realDur > 0) setDuration(realDur);

    if (activeExternalAudio?.streamUrl && extAudioRef.current && !video.paused && !buffering) {
      const drift = Math.abs(extAudioRef.current.currentTime - video.currentTime);
      if (drift > 0.28) {
        extAudioRef.current.currentTime = video.currentTime;
      }
      if (extAudioRef.current.paused) {
        extAudioRef.current.play().catch(() => {});
      }
    }

    const now = Date.now();
    if (now - lastSavedRef.current > 4500 && realPos > 3) {
      lastSavedRef.current = now;
      onSaveProgress(series.id, episode.id, realPos, realDur);
    }
  };

  const handleSelectAudioTrack = async (idx) => {
    if (idx === selectedAudioIdx) return;
    const currentRealPos = Math.floor(currentTime);
    if (useRemux) {
      const exact = await resolveExactSeek(episode.id, currentRealPos);
      setSeekState(exact);
    }
    setSelectedAudioIdx(idx);

    const chosenTrack = mediaInfo?.audioTracks?.[idx];
    if (!isSpanishAudio(chosenTrack)) {
      const intSubs = mediaInfo?.subtitleTracks || [];
      const extSubs = mediaInfo?.externalSubtitles || [];
      const currentlyForced =
        subChoice.kind === 'internal' &&
        isForcedSub(intSubs.find((s) => s.index === subChoice.index)?.title);

      if (subChoice.kind === 'off' || currentlyForced) {
        if (extSubs.length > 0) {
          setSubChoice({ kind: 'external', id: extSubs[0].id });
        } else {
          const fullSpa = intSubs.find(
            (s) =>
              !isForcedSub(s.title) &&
              ((s.lang || '').toLowerCase() === 'spa' ||
                (s.title || '').toLowerCase().includes('español'))
          );
          if (fullSpa) setSubChoice({ kind: 'internal', index: fullSpa.index });
        }
      }
    }
  };

  const handleUploadSubtitleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const contentBase64 = btoa(binary);

    try {
      const res = await fetch(apiUrl(`/api/subtitles/${episode.id}/upload`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, contentBase64 })
      });
      const data = await res.json();
      if (data.ok && data.added) {
        setMediaInfo((prev) => ({
          ...(prev || {}),
          externalSubtitles: [...(prev?.externalSubtitles || []), data.added]
        }));
        setSubChoice({ kind: 'external', id: data.added.id });
      }
    } catch {
      const text = new TextDecoder('utf-8').decode(arrayBuffer);
      setCues(parseVttOrSrtCues(text));
    }

    e.target.value = '';
  };

  const currentAudioLabel =
    mediaInfo?.audioTracks?.[selectedAudioIdx]?.title || 'Audio Principal';

  const currentSubShortLabel = (() => {
    if (subChoice.kind === 'off') return 'Sin Subtítulos';
    if (loadingSubs) return 'Cargando Sub...';
    if (subChoice.kind === 'external') {
      const found = mediaInfo?.externalSubtitles?.find((s) => s.id === subChoice.id);
      return found?.title || 'SRT Externo';
    }
    if (subChoice.kind === 'internal') {
      const found = mediaInfo?.subtitleTracks?.find((s) => s.index === subChoice.index);
      return found?.title || 'Subtítulo';
    }
    return 'Subtítulos ON';
  })();

  const handleEnded = () => {
    onSaveProgress(series.id, episode.id, duration, duration);
    if (!cancelAutoNext) {
      if (!isMovie && nextEpisode) {
        onSelectEpisode(nextEpisode);
        return;
      }
      if (isMovie && nextMovie && onPlayNextMovie) {
        onPlayNextMovie(nextMovie);
        return;
      }
    }
    setPlaying(false);
    setHudVisible(true);
  };

  // En pantallas táctiles tocar el fondo muestra u oculta los controles (como Netflix móvil) sin pausar por error
  const handleStageTap = () => {
    if (avMenuOpen || epMenuOpen || castMenuOpen) {
      setAvMenuOpen(false);
      setEpMenuOpen(false);
      setCastMenuOpen(false);
      return;
    }
    if (!hudVisible) {
      showHudTemporarily();
    } else {
      setHudVisible(false);
    }
  };

  const remainingSeconds = duration > 20 ? Math.ceil(duration - currentTime) : null;
  const showNextEpisodeOverlay =
    !isMovie &&
    nextEpisode &&
    !cancelAutoNext &&
    remainingSeconds !== null &&
    remainingSeconds <= 15 &&
    remainingSeconds > 0;

  // En Películas: aviso durante los últimos 60 segundos antes de terminar
  const showNextMovieOverlay =
    isMovie &&
    nextMovie &&
    !cancelAutoNext &&
    duration > 120 &&
    remainingSeconds !== null &&
    remainingSeconds <= 60 &&
    remainingSeconds > 0;

  const audioTracks = mediaInfo?.audioTracks || [];
  const internalSubs = mediaInfo?.subtitleTracks || [];
  const externalSubs = mediaInfo?.externalSubtitles || [];

  const effectiveVolPct = muted ? 0 : Math.round(volume * 100);
  const VolumeIcon =
    muted || effectiveVolPct === 0 ? VolumeX : effectiveVolPct <= 50 ? Volume1 : Volume2;

  return (
    <div
      ref={containerRef}
      className="player-fullscreen"
      onMouseMove={(e) => {
        if (e.pointerType !== 'touch') showHudTemporarily();
      }}
    >
      <div className="player-stage" onClick={handleStageTap} onDoubleClick={toggleFullscreen}>
        <audio ref={extAudioRef} preload="auto" style={{ display: 'none' }} />
        <video
          ref={videoRef}
          className="player-video"
          poster={apiUrl(series.backdrop || series.poster)}
          preload="auto"
          autoPlay
          playsInline
          x-webkit-airplay="allow"
          onPlay={() => {
            setPlaying(true);
            if (activeExternalAudio?.streamUrl && extAudioRef.current && videoRef.current) {
              extAudioRef.current.currentTime = videoRef.current.currentTime;
              extAudioRef.current.play().catch(() => {});
            }
          }}
          onPlaying={() => {
            setPlaying(true);
            setBuffering(false);
            if (activeExternalAudio?.streamUrl && extAudioRef.current && videoRef.current) {
              if (Math.abs(extAudioRef.current.currentTime - videoRef.current.currentTime) > 0.28) {
                extAudioRef.current.currentTime = videoRef.current.currentTime;
              }
              extAudioRef.current.play().catch(() => {});
            }
          }}
          onWaiting={() => {
            setBuffering(true);
            extAudioRef.current?.pause();
          }}
          onPause={() => {
            setPlaying(false);
            extAudioRef.current?.pause();
          }}
          onSeeked={() => {
            if (activeExternalAudio?.streamUrl && extAudioRef.current && videoRef.current) {
              extAudioRef.current.currentTime = videoRef.current.currentTime;
              if (!videoRef.current.paused) {
                extAudioRef.current.play().catch(() => {});
              }
            }
          }}
          onTimeUpdate={handleTimeUpdate}
          onEnded={() => {
            extAudioRef.current?.pause();
            handleEnded();
          }}
        />

        {buffering && (
          <div className="player-buffering-badge">
            <Loader2 size={28} className="spin-icon" color="#00f5d4" />
            <span>Cargando video...</span>
          </div>
        )}

        {castNotice && (
          <div className="player-cast-toast" onClick={(e) => e.stopPropagation()}>
            <Cast size={16} color="#00f5d4" style={{ flexShrink: 0 }} />
            <span>{castNotice}</span>
          </div>
        )}

        {activeCueText && (
          <div className={`custom-subtitle-layer ${hudVisible ? 'hud-open' : ''}`}>
            <div
              className={`custom-subtitle-box ${subBgStyle}`}
              style={{
                fontSize: SUB_SIZES[subSize] || SUB_SIZES.large,
                color: SUB_COLORS[subColor] || '#ffffff'
              }}
            >
              {activeCueText}
            </div>
          </div>
        )}

        {castMenuOpen && (
          <div className="av-popover ep-popover" onClick={(e) => e.stopPropagation()}>
            <div className="av-popover-header">
              <span>Transmitir a tu TV</span>
              <button
                type="button"
                data-tv-focus="true"
                className="icon-btn-ghost"
                onClick={() => setCastMenuOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <p style={{ fontSize: '0.82rem', color: '#94b8b3', marginBottom: 12, lineHeight: 1.45 }}>
              Android bloquea Chromecast dentro de apps WebView. Elegí cómo enviarlo a tu TV en 1 toque:
            </p>
            <div className="av-track-list">
              <button
                type="button"
                data-tv-focus="true"
                className="av-track-item selected"
                onClick={openInChromeForCast}
              >
                <span>Abrir esta película en Chrome (Chromecast)</span>
                <Cast size={16} color="#00f5d4" />
              </button>
              <button
                type="button"
                data-tv-focus="true"
                className="av-track-item"
                onClick={openAndroidVideoIntent}
              >
                <span>Enviar a App de TV (Web Video Caster / VLC)</span>
                <Cast size={16} color="#00e5ff" />
              </button>
              <button
                type="button"
                data-tv-focus="true"
                className="av-track-item"
                onClick={copyStreamUrlForCast}
              >
                <span>{copiedCastUrl ? '¡Enlace copiado!' : 'Copiar enlace directo del video'}</span>
                {copiedCastUrl && <Check size={16} color="#00e676" />}
              </button>
            </div>
          </div>
        )}

        {/* Popover de Episodios estilo Netflix (solo en Series) */}
        {epMenuOpen && !isMovie && (
          <div className="av-popover ep-popover" onClick={(e) => e.stopPropagation()}>
            <div className="av-popover-header">
              <span>Episodios</span>
              <button
                type="button"
                data-tv-focus="true"
                className="icon-btn-ghost"
                onClick={() => setEpMenuOpen(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="av-track-list">
              {flatEpisodes.map((ep) => {
                const isCurrent = ep.id === episode.id;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    data-tv-focus="true"
                    className={`av-track-item ${isCurrent ? 'selected' : ''}`}
                    onClick={() => {
                      setEpMenuOpen(false);
                      onSelectEpisode(ep);
                    }}
                  >
                    <span>
                      T{ep.seasonNumber}:E{ep.episodeNumber} — {ep.title}
                    </span>
                    {isCurrent && <Check size={16} color="#00f5d4" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Popover / Bottom-Sheet de Audio y Subtítulos */}
        {avMenuOpen && (
          <div className="av-popover" onClick={(e) => e.stopPropagation()}>
            <div className="av-popover-header">
              <span>Audio y Subtítulos</span>
              <button
                type="button"
                data-tv-focus="true"
                className="icon-btn-ghost"
                onClick={() => setAvMenuOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="av-columns">
              <div>
                <div className="av-col-title">
                  <span>Audio ({Math.max(1, audioTracks.length)})</span>
                </div>
                <div className="av-track-list">
                  {audioTracks.length > 0 ? (
                    audioTracks.map((track) => {
                      const isSel = selectedAudioIdx === track.index;
                      return (
                        <button
                          key={track.index}
                          type="button"
                          data-tv-focus="true"
                          className={`av-track-item ${isSel ? 'selected' : ''}`}
                          onClick={() => handleSelectAudioTrack(track.index)}
                        >
                          <span>{track.title}</span>
                          {isSel && <Check size={16} color="#00f5d4" />}
                        </button>
                      );
                    })
                  ) : (
                    <div className="av-track-item selected">
                      <span>Audio Original</span>
                      <Check size={16} color="#00f5d4" />
                    </div>
                  )}
                </div>
              </div>

              <div>
                <div className="av-col-title">
                  <span>Subtítulos</span>
                  {loadingSubs && (
                    <span style={{ fontSize: '0.72rem', color: '#00e676' }}> Extrayendo...</span>
                  )}
                </div>
                <div className="av-track-list">
                  <button
                    type="button"
                    data-tv-focus="true"
                    className={`av-track-item ${subChoice.kind === 'off' ? 'selected' : ''}`}
                    onClick={() => setSubChoice({ kind: 'off' })}
                  >
                    <span>Desactivados (o pegados)</span>
                    {subChoice.kind === 'off' && <Check size={16} color="#00f5d4" />}
                  </button>

                  {externalSubs.map((ext) => {
                    const isSel = subChoice.kind === 'external' && subChoice.id === ext.id;
                    return (
                      <button
                        key={ext.id}
                        type="button"
                        data-tv-focus="true"
                        className={`av-track-item ${isSel ? 'selected' : ''}`}
                        onClick={() => setSubChoice({ kind: 'external', id: ext.id })}
                      >
                        <span>{ext.title}</span>
                        {isSel && <Check size={16} color="#00f5d4" />}
                      </button>
                    );
                  })}

                  {internalSubs.map((sub) => {
                    const isSel = subChoice.kind === 'internal' && subChoice.index === sub.index;
                    return (
                      <button
                        key={`int-${sub.index}`}
                        type="button"
                        data-tv-focus="true"
                        className={`av-track-item ${isSel ? 'selected' : ''}`}
                        onClick={() => setSubChoice({ kind: 'internal', index: sub.index })}
                      >
                        <span>Interno: {sub.title}</span>
                        {isSel && <Check size={16} color="#00f5d4" />}
                      </button>
                    );
                  })}

                  {episode.subtitleUrl &&
                    !episode.id?.startsWith('gdep-') &&
                    !episode.streamUrl?.startsWith('/stream/') && (
                    <button
                      type="button"
                      data-tv-focus="true"
                      className={`av-track-item ${subChoice.kind === 'remote' ? 'selected' : ''}`}
                      onClick={() => setSubChoice({ kind: 'remote', url: episode.subtitleUrl })}
                    >
                      <span>Subtítulo del Stream</span>
                      {subChoice.kind === 'remote' && <Check size={16} color="#00f5d4" />}
                    </button>
                  )}
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".srt,.vtt"
                  style={{ display: 'none' }}
                  onChange={handleUploadSubtitleFile}
                />
                <button
                  type="button"
                  data-tv-focus="true"
                  className="av-track-item av-upload-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} />
                  <span>+ Poner archivo .SRT / .VTT</span>
                </button>
              </div>
            </div>

            <div className="av-footer-tools">
              <div className="av-tool-group">
                <span>Sincronizar:</span>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="mini-btn"
                  onClick={() => setSubDelay((d) => Number((d - 0.5).toFixed(1)))}
                >
                  -0.5s
                </button>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="mini-btn"
                  onClick={() => setSubDelay(0)}
                >
                  {subDelay > 0 ? `+${subDelay}s` : `${subDelay}s`}
                </button>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="mini-btn"
                  onClick={() => setSubDelay((d) => Number((d + 0.5).toFixed(1)))}
                >
                  +0.5s
                </button>
              </div>

              <div className="av-tool-group">
                <span>Tamaño:</span>
                {[
                  { id: 'normal', label: 'M' },
                  { id: 'large', label: 'Grande' },
                  { id: 'xl', label: 'XL' }
                ].map((sz) => (
                  <button
                    key={sz.id}
                    type="button"
                    data-tv-focus="true"
                    className={`mini-btn ${subSize === sz.id ? 'active' : ''}`}
                    onClick={() => setSubSize(sz.id)}
                  >
                    {sz.label}
                  </button>
                ))}
              </div>

              <div className="av-tool-group">
                <span>Color:</span>
                {[
                  { id: 'white', label: 'Blanco' },
                  { id: 'yellow', label: 'Amarillo' },
                  { id: 'turquoise', label: 'Turquesa' }
                ].map((cl) => (
                  <button
                    key={cl.id}
                    type="button"
                    data-tv-focus="true"
                    className={`mini-btn ${subColor === cl.id ? 'active' : ''}`}
                    onClick={() => setSubColor(cl.id)}
                  >
                    {cl.label}
                  </button>
                ))}
                <button
                  type="button"
                  data-tv-focus="true"
                  className="mini-btn"
                  onClick={() =>
                    setSubBgStyle((prev) => (prev === 'bg-box' ? 'bg-outline' : 'bg-box'))
                  }
                >
                  {subBgStyle === 'bg-box' ? 'Fondo' : 'Borde'}
                </button>
              </div>
            </div>
          </div>
        )}

        {showNextEpisodeOverlay && (
          <div className="next-ep-toast" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: '0.76rem', color: '#5eead4', fontWeight: 800, marginBottom: 4 }}>
              SIGUIENTE EPISODIO EN {remainingSeconds}S
            </div>
            <div style={{ fontWeight: 800, marginBottom: 12 }}>
              T{nextEpisode.seasonNumber}:E{nextEpisode.episodeNumber} — {nextEpisode.title}
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn primary"
                onClick={() => onSelectEpisode(nextEpisode)}
              >
                <SkipForward size={16} />
                Ver Ahora
              </button>
              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn"
                onClick={() => setCancelAutoNext(true)}
              >
                Quedarme
              </button>
            </div>
          </div>
        )}

        {showNextMovieOverlay && (
          <div className="next-ep-toast" onClick={(e) => e.stopPropagation()}>
            <div style={{ fontSize: '0.75rem', color: '#00f5d4', fontWeight: 900, marginBottom: 8 }}>
              SIGUIENTE PELÍCULA EN {remainingSeconds}S
            </div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12 }}>
              <img
                src={apiUrl(nextMovie.backdrop || nextMovie.poster)}
                alt={nextMovie.title}
                style={{
                  width: 84,
                  aspectRatio: '16 / 9',
                  objectFit: 'cover',
                  borderRadius: 7,
                  flexShrink: 0,
                  border: '1px solid rgba(45, 212, 191, 0.3)'
                }}
              />
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontWeight: 800,
                    fontSize: '0.94rem',
                    lineHeight: 1.25,
                    marginBottom: 3
                  }}
                >
                  {nextMovie.title}
                </div>
                <div style={{ fontSize: '0.76rem', color: '#94b8b3' }}>
                  {(nextMovie.categories || []).find((c) => c !== 'Películas') || 'Película'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn primary"
                onClick={() => onPlayNextMovie?.(nextMovie)}
              >
                <SkipForward size={15} />
                Ver Ahora
              </button>
              {candidateMovies.length > 1 && (
                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn"
                  onClick={() => setMovieSuggestionIdx((i) => i + 1)}
                >
                  Otra
                </button>
              )}
              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn"
                onClick={() => setCancelAutoNext(true)}
              >
                Cancelar
              </button>
            </div>
          </div>
        )}

        {/* HUD COMPLETO ESTILO NETFLIX (Adaptado a Celular, PC y Smart TV) */}
        <div
          className={`player-hud ${hudVisible || avMenuOpen || epMenuOpen || castMenuOpen ? '' : 'hidden'}`}
        >
          {/* Barra Superior */}
          <div className="player-topbar" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              data-tv-focus="true"
              className="ctrl-btn player-back-btn"
              onClick={onClose}
            >
              <ArrowLeft size={18} />
              <span className="hide-xs">Volver</span>
            </button>

            <div className="player-title-block">
              <h2>{series.title}</h2>
              <p>
                {isMovie
                  ? `${currentAudioLabel} • ${currentSubShortLabel}`
                  : `T${episode.seasonNumber}:E${episode.episodeNumber} — ${episode.title}`}
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn icon-only-btn"
                style={{
                  borderColor: isCasting ? '#00e676' : undefined,
                  color: isCasting ? '#00e676' : undefined
                }}
                onClick={handleCastToTv}
                title="Transmitir a TV / Chromecast"
              >
                <Cast size={18} />
                <span className="hide-xs">{isCasting ? 'Transmitiendo' : 'Transmitir'}</span>
              </button>

              <button
                type="button"
                data-tv-focus="true"
                className="ctrl-btn icon-only-btn"
                onClick={toggleFullscreen}
                title="Pantalla Completa"
              >
                {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
              </button>
            </div>
          </div>

          {/* Controles Centrales Táctiles estilo Netflix Móvil (ocultos en PC/Smart TV para no duplicar foco) */}
          <div className="player-center-controls" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              data-tv-focus="true"
              className="center-skip-btn"
              onClick={() => seekToTime(currentTime - 10)}
              title="Retroceder 10s"
            >
              <RotateCcw size={26} />
              <span>10</span>
            </button>

            <button
              type="button"
              data-tv-focus="true"
              className="center-play-btn"
              onClick={togglePlay}
              title={playing ? 'Pausar' : 'Reproducir'}
            >
              {playing ? (
                <Pause size={34} fill="currentColor" />
              ) : (
                <Play size={34} fill="currentColor" style={{ marginLeft: 3 }} />
              )}
            </button>

            <button
              type="button"
              data-tv-focus="true"
              className="center-skip-btn"
              onClick={() => seekToTime(currentTime + 10)}
              title="Adelantar 10s"
            >
              <RotateCw size={26} />
              <span>10</span>
            </button>
          </div>

          {/* Barra Inferior Compacta que nunca desborda la pantalla */}
          <div className="player-bottom" onClick={(e) => e.stopPropagation()}>
            <div className="timeline-row">
              <span className="time-label">{formatTime(currentTime)}</span>
              <input
                type="range"
                data-tv-focus="true"
                min={0}
                max={duration || 100}
                step={1}
                value={currentTime}
                className="timeline-slider"
                onPointerDown={() => {
                  isDraggingSliderRef.current = true;
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (isDraggingSliderRef.current) {
                    setCurrentTime(val);
                    showHudTemporarily();
                  } else {
                    seekToTime(val, false);
                  }
                }}
                onPointerUp={(e) => {
                  isDraggingSliderRef.current = false;
                  seekToTime(Number(e.currentTarget.value), true);
                }}
                onTouchEnd={(e) => {
                  isDraggingSliderRef.current = false;
                  seekToTime(Number(e.currentTarget.value), true);
                }}
              />
              <span className="time-label">{formatTime(duration)}</span>
            </div>

            <div className="controls-row">
              <div className="controls-group">
                <button
                  type="button"
                  data-tv-focus="true"
                  data-tv-autofocus="true"
                  className="ctrl-btn primary hide-mobile-player"
                  onClick={togglePlay}
                >
                  {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}
                  <span>{playing ? 'Pausar' : 'Reproducir'}</span>
                </button>

                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn hide-mobile-player"
                  onClick={() => seekToTime(currentTime - 10)}
                >
                  <RotateCcw size={16} />
                  <span>-10s</span>
                </button>

                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn hide-mobile-player"
                  onClick={() => seekToTime(currentTime + 10)}
                >
                  <RotateCw size={16} />
                  <span>+10s</span>
                </button>

                <div
                  className="volume-control-wrap"
                  onWheel={(e) => {
                    e.preventDefault();
                    changeVolumeBy(e.deltaY < 0 ? 0.05 : -0.05);
                  }}
                >
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="volume-mute-btn"
                    onClick={toggleMute}
                    title="Silenciar / Activar sonido"
                  >
                    <VolumeIcon size={19} />
                  </button>
                  <div className="volume-slider-drawer">
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={effectiveVolPct}
                      className="volume-range"
                      onChange={(e) => {
                        const val = Number(e.target.value) / 100;
                        setVolume(val);
                        if (val > 0 && muted) setMuted(false);
                      }}
                    />
                    <span className="volume-pct">{effectiveVolPct}%</span>
                  </div>
                </div>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn"
                  onClick={handleRestartFromStart}
                  title="Reiniciar desde el principio (0:00)"
                >
                  <SkipBack size={16} />
                  <span className="hide-xs">Reiniciar</span>
                </button>

                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn"
                  onClick={handleStopPlayback}
                  title="Detener y salir (resetea el progreso)"
                >
                  <Square size={15} fill="currentColor" />
                  <span className="hide-xs">Stop</span>
                </button>
              </div>

              <div className="controls-group controls-right">
                {!isMovie && flatEpisodes.length > 1 && (
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="ctrl-btn"
                    onClick={() => {
                      setAvMenuOpen(false);
                      setEpMenuOpen((prev) => !prev);
                    }}
                  >
                    <Layers size={17} />
                    <span>Episodios</span>
                  </button>
                )}

                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn"
                  style={{
                    borderColor: avMenuOpen ? '#00f5d4' : 'rgba(0, 245, 212, 0.45)',
                    background: avMenuOpen ? 'rgba(20, 184, 166, 0.28)' : undefined
                  }}
                  onClick={() => {
                    setEpMenuOpen(false);
                    setAvMenuOpen((prev) => !prev);
                  }}
                >
                  <Subtitles size={17} color="#00f5d4" />
                  <span>Audio y Subs</span>
                </button>

                {nextEpisode && (
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="ctrl-btn"
                    onClick={() => onSelectEpisode(nextEpisode)}
                  >
                    <SkipForward size={17} />
                    <span>Siguiente</span>
                  </button>
                )}

                <button
                  type="button"
                  data-tv-focus="true"
                  className="ctrl-btn hide-mobile-player"
                  onClick={toggleFullscreen}
                  title="Pantalla Completa (F)"
                >
                  {isFullscreen ? <Minimize size={17} /> : <Maximize size={17} />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
