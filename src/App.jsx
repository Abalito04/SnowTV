import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Info,
  Plus,
  Check,
  HardDrive,
  ChevronLeft,
  ChevronRight,
  Film,
  Tv2,
  Sparkles,
  RefreshCw
} from 'lucide-react';
import Navbar from './components/Navbar.jsx';
import SeriesModal from './components/SeriesModal.jsx';
import LibraryModal from './components/LibraryModal.jsx';
import VideoPlayer from './components/VideoPlayer.jsx';
import ConnectServerScreen from './components/ConnectServerScreen.jsx';
import { useSpatialNav } from './hooks/useSpatialNav.js';
import { apiUrl, getServerUrl, isNativeApp, isRunningOnRemoteServer } from './utils/api.js';

const VIEW_TO_PATH = {
  home: '/',
  movies: '/peliculas',
  series: '/series',
  anime: '/anime',
  explore: '/categorias',
  mylist: '/mi-lista'
};

const PATH_TO_VIEW = {
  '/': 'home',
  '/peliculas': 'movies',
  '/series': 'series',
  '/anime': 'anime',
  '/categorias': 'explore',
  '/mi-lista': 'mylist'
};

function isAnimeTitle(item) {
  return (item?.categories || []).some((c) => /^animes?$/i.test(String(c).trim()));
}

function slugifyTitle(text) {
  return (text || 'titulo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'titulo';
}

export default function App() {
  const [series, setSeries] = useState([]);
  // Sesión independiente por dispositivo (PC, Smart TV, Celular): cada uno guarda su propio progreso y Mi Lista
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('snowtv_favorites_v1') || '[]');
      return Array.isArray(saved) ? saved : [];
    } catch {
      return [];
    }
  });
  const [progressMap, setProgressMap] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('snowtv_progress_v1') || '{}');
      return saved && typeof saved === 'object' ? saved : {};
    } catch {
      return {};
    }
  });
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);
  const [connectionError, setConnectionError] = useState('');
  const [needsServerSetup, setNeedsServerSetup] = useState(
    () => isNativeApp() && !isRunningOnRemoteServer() && !getServerUrl()
  );

  // Pestañas independientes: 'home' | 'movies' | 'series' | 'explore' | 'mylist'
  const [activeView, setActiveView] = useState('home');
  const [selectedCategory, setSelectedCategory] = useState('Todas');
  const [movieGenreFilter, setMovieGenreFilter] = useState('Todas');
  const [seriesGenreFilter, setSeriesGenreFilter] = useState('Todas');
  const [animeTypeFilter, setAnimeTypeFilter] = useState('Todo');
  const [searchQuery, setSearchQuery] = useState('');

  const [detailSeriesId, setDetailSeriesId] = useState(null);
  const [libraryModalTab, setLibraryModalTab] = useState(null);
  const [activePlayer, setActivePlayer] = useState(null);
  const [heroIndex, setHeroIndex] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [exitToastVisible, setExitToastVisible] = useState(false);
  const syncingFromPopstateRef = useRef(false);
  const initialRouteAppliedRef = useRef(false);
  const lastBackHandledAtRef = useRef(0);
  const exitConfirmUntilRef = useRef(0);
  const exitToastTimerRef = useRef(null);

  const applyRouteFromUrl = (catalogList) => {
    const pathname = (window.location.pathname || '/').replace(/\/+$/, '') || '/';
    syncingFromPopstateRef.current = true;

    if (PATH_TO_VIEW[pathname]) {
      setActivePlayer(null);
      setDetailSeriesId(null);
      setActiveView(PATH_TO_VIEW[pathname]);
      setTimeout(() => {
        syncingFromPopstateRef.current = false;
      }, 0);
      return;
    }

    // Ruta /ver/<slug>/<epId> -> abre directo el reproductor en esa peli o capítulo
    const watchMatch = pathname.match(/^\/ver\/[^/]+\/([^/]+)$/);
    if (watchMatch) {
      const targetEpId = decodeURIComponent(watchMatch[1]);
      for (const s of catalogList) {
        for (const season of s.seasons || []) {
          const foundEp = (season.episodes || []).find((e) => e.id === targetEpId);
          if (foundEp) {
            setDetailSeriesId(null);
            setActivePlayer({ seriesId: s.id, episode: foundEp, forceZero: false });
            setTimeout(() => {
              syncingFromPopstateRef.current = false;
            }, 0);
            return;
          }
        }
      }
    }

    // Ruta /titulo/<slug>/<seriesId> -> abre directo la ficha de esa película o serie
    const titleMatch = pathname.match(/^\/titulo\/[^/]+\/([^/]+)$/);
    if (titleMatch) {
      const targetId = decodeURIComponent(titleMatch[1]);
      const found = catalogList.find((s) => s.id === targetId);
      if (found) {
        setActivePlayer(null);
        setDetailSeriesId(found.id);
        setTimeout(() => {
          syncingFromPopstateRef.current = false;
        }, 0);
        return;
      }
    }

    setActivePlayer(null);
    setDetailSeriesId(null);
    setActiveView('home');
    setTimeout(() => {
      syncingFromPopstateRef.current = false;
    }, 0);
  };

  const loadCatalogFromServer = (retryAttempt = 0) => {
    setLoading(true);
    setConnectionError('');
    fetch(apiUrl('/api/bootstrap'))
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => {
        const loaded = data.series || [];
        setSeries(loaded);
        setSettings(data.settings || {});
        setNeedsServerSetup(false);
        setLoading(false);
        if (!initialRouteAppliedRef.current) {
          initialRouteAppliedRef.current = true;
          applyRouteFromUrl(loaded);
        }
      })
      .catch(() => {
        // Si Render Free está despertando de suspensión (502/503 temporal), reintentar automáticamente manteniendo el splash animado
        if (retryAttempt < 6) {
          setTimeout(() => {
            loadCatalogFromServer(retryAttempt + 1);
          }, 3500);
          return;
        }
        setLoading(false);
        if ((isNativeApp() && !isRunningOnRemoteServer()) || getServerUrl()) {
          setConnectionError(
            `No se pudo conectar con ${getServerUrl() || 'el servidor'}. Verificá que SnowTV esté encendido.`
          );
          setNeedsServerSetup(true);
        }
      });
  };

  // Escuchar botón Atrás / Adelante del navegador y del celular
  useEffect(() => {
    const onPopState = () => {
      if (series.length > 0) {
        applyRouteFromUrl(series);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [series]);

  // Sincronizar URL del navegador y título de pestaña con la película, serie o vista activa
  useEffect(() => {
    if (!initialRouteAppliedRef.current || syncingFromPopstateRef.current) return;

    let nextPath = VIEW_TO_PATH[activeView] || '/';
    let nextDocTitle = 'SnowTV';

    if (activePlayer) {
      const playingItem = series.find((s) => s.id === activePlayer.seriesId);
      const slug = slugifyTitle(playingItem?.title || activePlayer.episode?.title);
      nextPath = `/ver/${slug}/${encodeURIComponent(activePlayer.episode.id)}`;
      nextDocTitle = playingItem ? `${playingItem.title} — SnowTV` : 'SnowTV';
    } else if (detailSeriesId) {
      const detailItem = series.find((s) => s.id === detailSeriesId);
      const slug = slugifyTitle(detailItem?.title);
      nextPath = `/titulo/${slug}/${encodeURIComponent(detailSeriesId)}`;
      nextDocTitle = detailItem ? `${detailItem.title} — SnowTV` : 'SnowTV';
    } else if (activeView !== 'home') {
      const labels = {
        movies: 'Películas',
        series: 'Series',
        anime: 'Anime',
        explore: 'Categorías',
        mylist: 'Mi Lista'
      };
      nextDocTitle = `${labels[activeView] || 'Inicio'} — SnowTV`;
    }

    document.title = nextDocTitle;
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  }, [activeView, detailSeriesId, activePlayer, series]);

  useEffect(() => {
    if (needsServerSetup) {
      setLoading(false);
      return;
    }
    loadCatalogFromServer();

    // Mantener despierto el servidor de Render mientras SnowTV esté abierto en el TV o celular
    const keepAlive = setInterval(() => {
      fetch(apiUrl('/api/health')).catch(() => {});
    }, 9 * 60 * 1000);
    return () => clearInterval(keepAlive);
  }, []);

  // Resetear índice del banner al cambiar entre Inicio / Películas / Series
  useEffect(() => {
    setHeroIndex(0);
  }, [activeView]);

  // Permitir desplazar todas las filas horizontales (.shelf-row) manteniendo apretado el clic del mouse
  useEffect(() => {
    let activeShelf = null;
    let startX = 0;
    let startScrollLeft = 0;
    let didDrag = false;

    const onMouseDown = (e) => {
      if (e.button !== 0) return;
      const shelf = e.target.closest?.('.shelf-row');
      if (!shelf) return;
      activeShelf = shelf;
      startX = e.clientX;
      startScrollLeft = shelf.scrollLeft;
      didDrag = false;
    };

    const onMouseMove = (e) => {
      if (!activeShelf) return;
      const dx = e.clientX - startX;
      if (!didDrag && Math.abs(dx) > 6) {
        didDrag = true;
        activeShelf.classList.add('is-dragging');
      }
      if (didDrag) {
        e.preventDefault();
        activeShelf.scrollLeft = startScrollLeft - dx;
      }
    };

    const onMouseUp = () => {
      if (!activeShelf) return;
      activeShelf.classList.remove('is-dragging');
      activeShelf = null;
      if (didDrag) {
        setTimeout(() => {
          didDrag = false;
        }, 0);
      }
    };

    const onClickCapture = (e) => {
      if (didDrag) {
        e.preventDefault();
        e.stopPropagation();
        didDrag = false;
      }
    };

    const onDragStart = (e) => {
      if (e.target.closest?.('.shelf-row')) {
        e.preventDefault();
      }
    };

    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('dragstart', onDragStart);

    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      window.removeEventListener('click', onClickCapture, true);
      window.removeEventListener('dragstart', onDragStart);
    };
  }, []);

  // Manejador universal por capas del botón "Atrás" (Control remoto Android TV, gesto Atrás de celular y tecla Esc)
  const handleGlobalBack = (fromNativeAndroid = false) => {
    const now = Date.now();
    // Evitar doble disparo si un control remoto envía keydown y OnBackPressed al mismo tiempo (< 220ms)
    if (now - lastBackHandledAtRef.current < 220) {
      return true;
    }
    lastBackHandledAtRef.current = now;

    // 1. Si el reproductor está abierto: cierra primero Subtítulos/Episodios/Transmitir y recién después el video
    if (typeof window.__SNOWTV_PLAYER_BACK__ === 'function') {
      return Boolean(window.__SNOWTV_PLAYER_BACK__());
    }
    if (activePlayer) {
      setActivePlayer(null);
      return true;
    }

    // 2. Si hay una ficha de película/serie abierta: cerrar modal
    if (detailSeriesId) {
      setDetailSeriesId(null);
      return true;
    }

    // 3. Si el modal de configuración está abierto: cerrarlo
    if (libraryModalTab) {
      setLibraryModalTab(null);
      return true;
    }

    // 4. Si hay una búsqueda activa: limpiar búsqueda
    if (searchQuery) {
      setSearchQuery('');
      return true;
    }

    // 5. Si está en otra pestaña (Películas, Series, Categorías, Mi Lista): volver a Inicio
    if (activeView !== 'home') {
      setActiveView('home');
      return true;
    }

    if (!fromNativeAndroid && !isNativeApp()) {
      return false;
    }

    // 6. En Inicio (APK TV / Celular): pedir segunda pulsación de "Atrás" para no cerrar la app por accidente
    if (now < exitConfirmUntilRef.current) {
      exitConfirmUntilRef.current = 0;
      setExitToastVisible(false);
      return false; // Permite a MainActivity.java cerrar la app limpiamente
    }

    exitConfirmUntilRef.current = now + 2600;
    setExitToastVisible(true);
    if (exitToastTimerRef.current) clearTimeout(exitToastTimerRef.current);
    exitToastTimerRef.current = setTimeout(() => {
      setExitToastVisible(false);
    }, 2600);
    return true;
  };

  useEffect(() => {
    window.__SNOWTV_HANDLE_BACK__ = handleGlobalBack;
    return () => {
      delete window.__SNOWTV_HANDLE_BACK__;
    };
  });

  useSpatialNav({
    disabled: Boolean(activePlayer),
    onBack: handleGlobalBack
  });

  const detailSeries = useMemo(
    () => series.find((s) => s.id === detailSeriesId) || null,
    [series, detailSeriesId]
  );

  // Listas 100% separadas: Películas (no anime) vs Series (no anime) vs Anime (pelis y series de anime)
  const animeList = useMemo(
    () => series.filter((s) => isAnimeTitle(s)),
    [series]
  );

  const moviesList = useMemo(
    () => series.filter((s) => s.mediaType === 'movie' && !isAnimeTitle(s)),
    [series]
  );

  const tvShowsList = useMemo(
    () => series.filter((s) => s.mediaType !== 'movie' && !isAnimeTitle(s)),
    [series]
  );

  const shuffledMovies = useMemo(() => {
    const copy = [...moviesList];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [moviesList]);

  const shuffledTvShows = useMemo(() => {
    const copy = [...tvShowsList];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [tvShowsList]);

  const shuffledAnime = useMemo(() => {
    const copy = [...animeList];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [animeList]);

  // En Inicio y Películas: películas al azar; en Series: series al azar; en Anime: anime al azar
  const heroPool = useMemo(() => {
    if (activeView === 'series') return shuffledTvShows.slice(0, 8);
    if (activeView === 'anime') return shuffledAnime.slice(0, 8);
    if (shuffledMovies.length > 0) return shuffledMovies.slice(0, 8);
    if (shuffledAnime.length > 0) return shuffledAnime.slice(0, 8);
    return shuffledTvShows.slice(0, 8);
  }, [shuffledMovies, shuffledTvShows, shuffledAnime, activeView]);

  const safeHeroIdx = heroPool.length > 0 ? heroIndex % heroPool.length : 0;
  const heroSeries = heroPool[safeHeroIdx] || null;
  const showBannerInView =
    activeView === 'home' ||
    (activeView === 'movies' && moviesList.length > 0) ||
    (activeView === 'series' && tvShowsList.length > 0) ||
    (activeView === 'anime' && animeList.length > 0);

  const isHeroRotationPaused =
    heroPaused ||
    Boolean(activePlayer) ||
    Boolean(detailSeriesId) ||
    Boolean(libraryModalTab) ||
    !showBannerInView ||
    Boolean(searchQuery.trim());

  useEffect(() => {
    if (heroPool.length <= 1 || isHeroRotationPaused) return;
    const timer = setInterval(() => {
      setHeroIndex((prev) => (prev + 1) % heroPool.length);
    }, 7000);
    return () => clearInterval(timer);
  }, [heroPool.length, isHeroRotationPaused, safeHeroIdx]);

  // Continuar viendo: solo el ÚLTIMO título visto de cada sección (1 Película, 1 Serie, 1 Anime) si quedó sin terminar
  const continueWatchingItems = useMemo(() => {
    const latestBySection = new Map();

    for (const s of series) {
      const sectionKey = isAnimeTitle(s)
        ? 'anime'
        : s.mediaType === 'movie'
        ? 'movie'
        : 'series';

      // Tomar el episodio/película reproducido más recientemente dentro de este título (> 5s)
      let latestForTitle = null;
      for (const season of s.seasons) {
        for (const ep of season.episodes) {
          const prog = progressMap[ep.id];
          if (!prog || prog.currentTime <= 5) continue;
          if (
            !latestForTitle ||
            (prog.updatedAt || 0) > (latestForTitle.progress.updatedAt || 0)
          ) {
            latestForTitle = { episode: ep, progress: prog };
          }
        }
      }

      if (!latestForTitle) continue;

      const prevSectionLatest = latestBySection.get(sectionKey);
      if (
        !prevSectionLatest ||
        (latestForTitle.progress.updatedAt || 0) > (prevSectionLatest.progress.updatedAt || 0)
      ) {
        latestBySection.set(sectionKey, {
          series: s,
          episode: latestForTitle.episode,
          progress: latestForTitle.progress,
          sectionKey
        });
      }
    }

    const pending = [];
    for (const item of latestBySection.values()) {
      const { progress: prog } = item;
      const pct =
        prog.duration > 0
          ? Math.min(100, Math.round((prog.currentTime / prog.duration) * 100))
          : 15;

      // Solo mostrar si ese último título de la sección quedó pendiente (< 93%, ignorando créditos finales)
      if (pct < 93) {
        pending.push({ ...item, pct });
      }
    }

    return pending.sort((a, b) => (b.progress.updatedAt || 0) - (a.progress.updatedAt || 0));
  }, [series, progressMap]);

  const favoriteItems = useMemo(
    () => series.filter((s) => favorites.includes(s.id)),
    [series, favorites]
  );

  const getGenresOfList = (items) => {
    const set = new Set(['Todas']);
    for (const s of items) {
      for (const cat of s.categories || []) {
        if (cat !== 'Películas' && cat !== 'Series') {
          set.add(cat);
        }
      }
    }
    return Array.from(set);
  };

  const buildShelvesByGenre = (items) => {
    const map = new Map();
    for (const s of items) {
      const customCats = (s.categories || []).filter(
        (c) => c !== 'Películas' && c !== 'Series'
      );
      for (const cat of customCats) {
        if (!map.has(cat)) map.set(cat, []);
        map.get(cat).push(s);
      }
    }
    return Array.from(map.entries());
  };

  const movieGenres = useMemo(() => getGenresOfList(moviesList), [moviesList]);
  const seriesGenres = useMemo(() => getGenresOfList(tvShowsList), [tvShowsList]);
  const allCategories = useMemo(() => getGenresOfList(series), [series]);

  const movieCategoryShelves = useMemo(() => buildShelvesByGenre(moviesList), [moviesList]);
  const seriesCategoryShelves = useMemo(() => buildShelvesByGenre(tvShowsList), [tvShowsList]);

  const filteredMovies = useMemo(() => {
    if (movieGenreFilter === 'Todas') return moviesList;
    return moviesList.filter((m) => (m.categories || []).includes(movieGenreFilter));
  }, [moviesList, movieGenreFilter]);

  const filteredTvShows = useMemo(() => {
    if (seriesGenreFilter === 'Todas') return tvShowsList;
    return tvShowsList.filter((s) => (s.categories || []).includes(seriesGenreFilter));
  }, [tvShowsList, seriesGenreFilter]);

  const filteredAnime = useMemo(() => {
    if (animeTypeFilter === 'Películas') {
      return animeList.filter((a) => a.mediaType === 'movie');
    }
    if (animeTypeFilter === 'Series') {
      return animeList.filter((a) => a.mediaType !== 'movie');
    }
    return animeList;
  }, [animeList, animeTypeFilter]);

  const filteredExplore = useMemo(() => {
    let list = series;
    if (selectedCategory !== 'Todas') {
      list = list.filter((s) => (s.categories || []).includes(selectedCategory));
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (s) =>
          s.title.toLowerCase().includes(q) ||
          (s.synopsis || '').toLowerCase().includes(q) ||
          (s.categories || []).some((c) => c.toLowerCase().includes(q))
      );
    }
    return list;
  }, [series, selectedCategory, searchQuery]);

  const getResumeOrFirstEpisode = (targetSeries) => {
    const allEps = targetSeries.seasons.flatMap((s) => s.episodes);
    const recent = allEps
      .map((ep) => ({ ep, prog: progressMap[ep.id] }))
      .filter((x) => x.prog && x.prog.currentTime > 5)
      .sort((a, b) => (b.prog.updatedAt || 0) - (a.prog.updatedAt || 0));

    if (recent.length > 0) {
      const { ep, prog } = recent[0];
      if (!prog.duration || prog.currentTime < prog.duration * 0.95) {
        return ep;
      }
      const idx = allEps.findIndex((e) => e.id === ep.id);
      if (idx >= 0 && idx + 1 < allEps.length) return allEps[idx + 1];
    }
    return allEps[0];
  };

  const handlePlayEpisode = (targetSeries, episode, startFromZero = false) => {
    if (!targetSeries || !episode) return;
    setDetailSeriesId(null);
    if (startFromZero) {
      handleClearProgress(episode.id);
    }
    setActivePlayer({
      seriesId: targetSeries.id,
      episode,
      forceZero: startFromZero
    });
  };

  const handleToggleFavorite = (seriesId) => {
    setFavorites((prev) => {
      const next = prev.includes(seriesId)
        ? prev.filter((id) => id !== seriesId)
        : [...prev, seriesId];
      try {
        localStorage.setItem('snowtv_favorites_v1', JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  };

  const handleSaveProgress = (seriesId, episodeId, currentTime, duration) => {
    setProgressMap((prev) => {
      const next = {
        ...prev,
        [episodeId]: { seriesId, episodeId, currentTime, duration, updatedAt: Date.now() }
      };
      try {
        localStorage.setItem('snowtv_progress_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleClearProgress = (episodeId) => {
    setProgressMap((prev) => {
      const next = { ...prev };
      delete next[episodeId];
      try {
        localStorage.setItem('snowtv_progress_v1', JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleRescan = async () => {
    const res = await fetch(apiUrl('/api/scan'), { method: 'POST' });
    const data = await res.json();
    if (data.series) setSeries(data.series);
    return data.scannedCount || 0;
  };

  const handleUpdateSettings = async (payload) => {
    const res = await fetch(apiUrl('/api/settings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) return { error: data.error || 'Error al actualizar configuración' };
    setSeries(data.series || []);
    setSettings(data.settings || {});
    return data;
  };

  const handleCreateRemoteSeries = async (payload) => {
    const res = await fetch(apiUrl('/api/series'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) return { error: data.error || 'Error al guardar' };
    setSeries(data.series || []);
    return data;
  };

  const handleDeleteCustomSeries = async (id) => {
    const res = await fetch(apiUrl(`/api/series/${id}`), { method: 'DELETE' });
    const data = await res.json();
    if (data.series) setSeries(data.series);
    setDetailSeriesId(null);
  };

  const playerSeries = activePlayer
    ? series.find((s) => s.id === activePlayer.seriesId)
    : null;

  const renderMediaCard = (item, prefix = 'card') => {
    const isMovie = item.mediaType === 'movie';
    const totalEps = item.seasons.reduce((acc, s) => acc + s.episodes.length, 0);
    const genreLabel = (item.categories || []).find(
      (c) => c !== 'Películas' && c !== 'Series'
    );

    return (
      <button
        key={`${prefix}-${item.id}`}
        type="button"
        data-tv-focus="true"
        className={`media-card poster-card ${isMovie ? 'is-movie' : 'is-series'}`}
        onClick={() => setDetailSeriesId(item.id)}
      >
        <div className="media-thumb-wrap poster-aspect">
          <img
            src={apiUrl(item.poster || item.backdrop)}
            alt={item.title}
            className="media-thumb"
            loading="lazy"
          />
          <span className={`card-badge-top ${isMovie ? 'badge-movie' : 'badge-series'}`}>
            {isMovie ? <Film size={11} /> : <Tv2 size={11} />}
            {isMovie ? 'PELÍCULA' : `SERIE • ${item.seasons.length}T`}
          </span>

          {genreLabel && <span className="card-category-chip">{genreLabel}</span>}

          <div className="card-play-overlay">
            <div className="play-circle">
              <Play size={20} fill="currentColor" />
            </div>
          </div>
        </div>
        <div className="media-card-body">
          <div className="media-card-title">{item.title}</div>
          <div className="media-card-sub">
            <span>{genreLabel || (isMovie ? 'Película' : 'Serie')}</span>
            <span>{isMovie ? item.durationLabel || item.year || '' : `${totalEps} eps`}</span>
          </div>
        </div>
      </button>
    );
  };

  const renderHeroBanner = () => {
    if (!heroSeries) return null;
    const heroIsMovie = heroSeries.mediaType === 'movie';
    const heroGenre = (heroSeries.categories || []).find(
      (c) => c !== 'Películas' && c !== 'Series'
    );

    return (
      <section
        className="hero-banner"
        onMouseEnter={() => setHeroPaused(true)}
        onMouseLeave={() => setHeroPaused(false)}
      >
        <img
          key={heroSeries.id}
          src={apiUrl(heroSeries.backdrop || heroSeries.poster)}
          alt={heroSeries.title}
          className="hero-backdrop active"
          decoding="async"
        />
        <div className="hero-vignette" />
        <div key={`content-${heroSeries.id}`} className="hero-content">
          <div className={`hero-kicker ${heroIsMovie ? 'movie' : 'series'}`}>
            {heroIsMovie ? <Film size={13} /> : <Tv2 size={13} />}
            {heroIsMovie ? 'PELÍCULA' : 'SERIE'}
            {heroGenre ? ` • ${heroGenre.toUpperCase()}` : ''}
          </div>
          <h1 className="hero-title">{heroSeries.title}</h1>
          <div className="hero-stats">
            <span className="stat-match">{heroGenre || (heroIsMovie ? 'Película' : 'Serie')}</span>
            <span>{heroSeries.year}</span>
            {heroIsMovie
              ? heroSeries.durationLabel && (
                  <span className="stat-badge">{heroSeries.durationLabel}</span>
                )
              : (
                  <span className="stat-badge">{heroSeries.seasons.length} Temporada(s)</span>
                )}
          </div>

          {heroSeries.synopsis && <p className="hero-synopsis">{heroSeries.synopsis}</p>}

          <div className="hero-buttons">
            <button
              type="button"
              data-tv-focus="true"
              data-tv-autofocus="true"
              className="btn-hero-play"
              onFocus={() => setHeroPaused(true)}
              onBlur={() => setHeroPaused(false)}
              onClick={() =>
                handlePlayEpisode(heroSeries, getResumeOrFirstEpisode(heroSeries))
              }
            >
              <Play size={20} fill="currentColor" />
              Reproducir
            </button>

            <button
              type="button"
              data-tv-focus="true"
              className="btn-hero-secondary"
              onFocus={() => setHeroPaused(true)}
              onBlur={() => setHeroPaused(false)}
              onClick={() => setDetailSeriesId(heroSeries.id)}
            >
              <Info size={19} />
              Más info
            </button>

            <button
              type="button"
              data-tv-focus="true"
              className="btn-hero-secondary"
              onFocus={() => setHeroPaused(true)}
              onBlur={() => setHeroPaused(false)}
              onClick={() => handleToggleFavorite(heroSeries.id)}
            >
              {favorites.includes(heroSeries.id) ? <Check size={19} /> : <Plus size={19} />}
              Mi Lista
            </button>
          </div>

          {/* Indicadores DEBAJO de los botones (clicables con mouse/táctil, sin trabar la bajada con control remoto de TV) */}
          {heroPool.length > 1 && (
            <div className="hero-indicators">
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 7 }}>
                {heroPool.map((item, idx) => (
                  <button
                    key={`dot-${item.id}`}
                    type="button"
                    tabIndex={-1}
                    className={`hero-dot ${idx === safeHeroIdx ? 'active' : ''}`}
                    onClick={() => setHeroIndex(idx)}
                    title={item.title}
                  >
                    {idx === safeHeroIdx && (
                      <span
                        key={`${safeHeroIdx}-${isHeroRotationPaused ? 'p' : 'r'}`}
                        className={`hero-dot-fill ${isHeroRotationPaused ? 'paused' : ''}`}
                      />
                    )}
                  </button>
                ))}
              </div>

              <div className="hero-nav-arrows">
                <button
                  type="button"
                  tabIndex={-1}
                  className="hero-arrow-btn"
                  onClick={() =>
                    setHeroIndex((prev) => (prev - 1 + heroPool.length) % heroPool.length)
                  }
                  title="Anterior"
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  className="hero-arrow-btn"
                  onClick={() => setHeroIndex((prev) => (prev + 1) % heroPool.length)}
                  title="Siguiente"
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  };

  if (needsServerSetup) {
    return (
      <ConnectServerScreen
        initialError={connectionError}
        onConnected={() => {
          setNeedsServerSetup(false);
          loadCatalogFromServer();
        }}
      />
    );
  }

  return (
    <div className="netflix-app">
      <Navbar
        activeView={activeView}
        onSelectView={setActiveView}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onOpenLibraryTab={setLibraryModalTab}
      />

      {loading ? (
        <div className="snow-boot-screen">
          <div className="snow-boot-content">
            <img
              src={apiUrl('/brand-splash.png')}
              alt="SnowTV"
              className="snow-boot-logo"
            />
            <div className="snow-boot-bar">
              <div className="snow-boot-bar-fill" />
            </div>
          </div>
        </div>
      ) : series.length === 0 ? (
        <div className="grid-container" style={{ textAlign: 'center', paddingTop: 150 }}>
          <h1 style={{ fontFamily: 'Outfit, sans-serif', marginBottom: 12 }}>
            Bienvenido a SnowTV
          </h1>
          <p style={{ color: '#94b8b3', marginBottom: 24 }}>
            Conectá o verificá tu unidad E:\ para ver tus películas y series.
          </p>
          <button
            type="button"
            data-tv-focus="true"
            className="btn-hero-play"
            onClick={() => setLibraryModalTab('folders')}
          >
            <HardDrive size={20} />
            Configurar Biblioteca
          </button>
        </div>
      ) : searchQuery.trim() ? (
        <div className="grid-container">
          <div className="page-header">
            <h1>Resultados para &ldquo;{searchQuery}&rdquo;</h1>
            <p>{filteredExplore.length} título(s) encontrados</p>
          </div>
          <div className="media-grid">
            {filteredExplore.map((item) => renderMediaCard(item, 'search'))}
          </div>
        </div>
      ) : activeView === 'home' ? (
        <>
          {renderHeroBanner()}

          <div className="shelves-wrapper">
            {continueWatchingItems.length > 0 && (
              <section className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">Continuar viendo</h2>
                </div>
                <div className="shelf-row">
                  {continueWatchingItems.map(({ series: s, episode: ep, pct, sectionKey }) => {
                    const isMov = s.mediaType === 'movie';
                    const isAni = sectionKey === 'anime';
                    const badgeClass = isAni
                      ? 'badge-anime'
                      : isMov
                      ? 'badge-movie'
                      : 'badge-series';
                    const badgeText = isAni
                      ? isMov
                        ? 'ANIME'
                        : `ANIME • T${ep.seasonNumber}:E${ep.episodeNumber}`
                      : isMov
                      ? 'PELÍCULA'
                      : `SERIE • T${ep.seasonNumber}:E${ep.episodeNumber}`;

                    return (
                      <button
                        key={`cw-${ep.id}`}
                        type="button"
                        data-tv-focus="true"
                        className={`media-card landscape-card ${isMov ? 'is-movie' : 'is-series'}`}
                        onClick={() => handlePlayEpisode(s, ep)}
                      >
                        <div className="media-thumb-wrap">
                          <img
                            src={apiUrl(ep.thumbnail || s.backdrop || s.poster)}
                            alt={ep.title}
                            className="media-thumb"
                          />
                          <span className={`card-badge-top ${badgeClass}`}>
                            {isAni ? (
                              <Sparkles size={11} />
                            ) : isMov ? (
                              <Film size={11} />
                            ) : (
                              <Tv2 size={11} />
                            )}
                            {badgeText}
                          </span>
                          <div className="card-play-overlay">
                            <div className="play-circle">
                              <Play size={20} fill="currentColor" />
                            </div>
                          </div>
                          <div className="progress-track">
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="media-card-body">
                          <div className="media-card-title">{s.title}</div>
                          <div className="media-card-sub">
                            <span>{isMov ? 'Continuar' : ep.title}</span>
                            <span>{pct}%</span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* ACCESOS PRINCIPALES LADO A LADO: PELÍCULAS | SERIES | ANIME */}
            <div className="hub-split-row">
              <button
                type="button"
                data-tv-focus="true"
                className="hub-card movies-hub"
                onClick={() => setActiveView('movies')}
              >
                <div className="hub-card-left">
                  <div className="hub-icon-box">
                    <Film size={24} />
                  </div>
                  <div>
                    <div className="hub-card-title">Sección Películas</div>
                    <div className="hub-card-sub">
                      {moviesList.length} película(s) • Filtrar por género
                    </div>
                  </div>
                </div>
                <span className="hub-card-cta">Entrar →</span>
              </button>

              <button
                type="button"
                data-tv-focus="true"
                className="hub-card series-hub"
                onClick={() => setActiveView('series')}
              >
                <div className="hub-card-left">
                  <div className="hub-icon-box">
                    <Tv2 size={24} />
                  </div>
                  <div>
                    <div className="hub-card-title">Sección Series</div>
                    <div className="hub-card-sub">
                      {tvShowsList.length} serie(s) • Temporadas y capítulos
                    </div>
                  </div>
                </div>
                <span className="hub-card-cta">Entrar →</span>
              </button>

              <button
                type="button"
                data-tv-focus="true"
                className="hub-card anime-hub"
                onClick={() => setActiveView('anime')}
              >
                <div className="hub-card-left">
                  <div className="hub-icon-box">
                    <Sparkles size={24} />
                  </div>
                  <div>
                    <div className="hub-card-title">Sección Anime</div>
                    <div className="hub-card-sub">
                      {animeList.length} título(s) • Películas y series
                    </div>
                  </div>
                </div>
                <span className="hub-card-cta">Entrar →</span>
              </button>
            </div>

            {/* FILA 1: PELÍCULAS */}
            {moviesList.length > 0 && (
              <section className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">
                    Películas <span className="teal-pill">{moviesList.length}</span>
                  </h2>
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="pill-btn"
                    onClick={() => setActiveView('movies')}
                  >
                    Ver todas
                  </button>
                </div>
                <div className="shelf-row">
                  {moviesList.map((item) => renderMediaCard(item, 'movies-shelf'))}
                </div>
              </section>
            )}

            {/* FILA 2: SERIES */}
            {tvShowsList.length > 0 && (
              <section className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">
                    Series <span className="emerald-pill">{tvShowsList.length}</span>
                  </h2>
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="pill-btn"
                    onClick={() => setActiveView('series')}
                  >
                    Ver todas
                  </button>
                </div>
                <div className="shelf-row">
                  {tvShowsList.map((item) => renderMediaCard(item, 'series-shelf'))}
                </div>
              </section>
            )}

            {/* FILA 3: ANIME */}
            {animeList.length > 0 && (
              <section className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">
                    Anime <span className="mint-pill">{animeList.length}</span>
                  </h2>
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="pill-btn"
                    onClick={() => setActiveView('anime')}
                  >
                    Ver todo
                  </button>
                </div>
                <div className="shelf-row">
                  {animeList.map((item) => renderMediaCard(item, 'anime-shelf'))}
                </div>
              </section>
            )}

            {/* LUEGO LAS FILAS POR CATEGORÍAS / GÉNEROS */}
            {movieCategoryShelves.map(([cat, items]) => (
              <section key={`home-mov-${cat}`} className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">
                    Películas • {cat} <span className="teal-pill">{items.length}</span>
                  </h2>
                </div>
                <div className="shelf-row">
                  {items.map((item) => renderMediaCard(item, `hm-${cat}`))}
                </div>
              </section>
            ))}

            {seriesCategoryShelves.map(([cat, items]) => (
              <section key={`home-ser-${cat}`} className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">
                    Series • {cat} <span className="emerald-pill">{items.length}</span>
                  </h2>
                </div>
                <div className="shelf-row">
                  {items.map((item) => renderMediaCard(item, `hs-${cat}`))}
                </div>
              </section>
            ))}

            {favoriteItems.length > 0 && (
              <section className="shelf-section">
                <div className="shelf-header">
                  <h2 className="shelf-title">Mi Lista</h2>
                </div>
                <div className="shelf-row">
                  {favoriteItems.map((item) => renderMediaCard(item, 'fav-shelf'))}
                </div>
              </section>
            )}
          </div>
        </>
      ) : activeView === 'movies' ? (
        /* PESTAÑA EXCLUSIVA DE PELÍCULAS */
        <>
          {renderHeroBanner()}
          <div className="grid-container" style={{ paddingTop: moviesList.length > 0 ? 24 : 116 }}>
            <div className="page-header">
              <h1>🎬 Películas ({filteredMovies.length})</h1>
              <p>Sección exclusiva de películas (carpeta <code>E:\Peliculas</code> o géneros en <code>E:\</code>).</p>
            </div>
            {movieGenres.length > 1 && (
              <div className="category-chips">
                {movieGenres.map((g) => (
                  <button
                    key={`mg-${g}`}
                    type="button"
                    data-tv-focus="true"
                    className={`chip ${movieGenreFilter === g ? 'active' : ''}`}
                    onClick={() => setMovieGenreFilter(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}
            {filteredMovies.length === 0 ? (
              <p style={{ color: '#94b8b3' }}>No hay películas en esta categoría todavía.</p>
            ) : (
              <div className="media-grid">
                {filteredMovies.map((item) => renderMediaCard(item, 'mov-grid'))}
              </div>
            )}
          </div>
        </>
      ) : activeView === 'series' ? (
        /* PESTAÑA EXCLUSIVA DE SERIES */
        <>
          {tvShowsList.length > 0 && renderHeroBanner()}
          <div className="grid-container" style={{ paddingTop: tvShowsList.length > 0 ? 24 : 116 }}>
            <div className="page-header">
              <h1>📺 Series ({filteredTvShows.length})</h1>
              <p>Sección exclusiva de series organizadas por temporadas y capítulos.</p>
            </div>

            {seriesGenres.length > 1 && (
              <div className="category-chips">
                {seriesGenres.map((g) => (
                  <button
                    key={`sg-${g}`}
                    type="button"
                    data-tv-focus="true"
                    className={`chip ${seriesGenreFilter === g ? 'active' : ''}`}
                    onClick={() => setSeriesGenreFilter(g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            )}

            {filteredTvShows.length === 0 ? (
              <div className="info-box" style={{ maxWidth: 680 }}>
                <h3 style={{ fontFamily: 'Outfit, sans-serif', color: '#6ee7b7', marginBottom: 10 }}>
                  ¿Cómo subir Series para que aparezcan en esta pestaña?
                </h3>
                <p style={{ color: '#cbe5e1', lineHeight: 1.6, marginBottom: 12 }}>
                  SnowTV ya creó automáticamente la carpeta <strong><code>E:\Series</code></strong> en
                  tu disco. Todo lo que pongas ahí adentro va directo a esta pestaña de Series:
                </p>
                <div
                  style={{
                    background: '#040809',
                    padding: '12px 14px',
                    borderRadius: 10,
                    fontFamily: 'monospace',
                    fontSize: '0.85rem',
                    color: '#5eead4',
                    lineHeight: 1.65,
                    marginBottom: 16
                  }}
                >
                  E:\Series\Breaking Bad\Temporada 1\S01E01.mkv
                  <br />
                  E:\Series\Anime\Solo Leveling\Temporada 1\Cap 01.mkv
                </div>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="pill-btn teal"
                  onClick={handleRescan}
                >
                  <RefreshCw size={16} />
                  Escanear E:\Series ahora
                </button>
              </div>
            ) : (
              <div className="media-grid">
                {filteredTvShows.map((item) => renderMediaCard(item, 'ser-grid'))}
              </div>
            )}
          </div>
        </>
      ) : activeView === 'anime' ? (
        /* PESTAÑA EXCLUSIVA DE ANIME */
        <>
          {animeList.length > 0 && renderHeroBanner()}
          <div className="grid-container" style={{ paddingTop: animeList.length > 0 ? 24 : 116 }}>
            <div className="page-header">
              <h1>✨ Anime ({filteredAnime.length})</h1>
              <p>Sección exclusiva de películas y series de anime.</p>
            </div>

            <div className="category-chips">
              {['Todo', 'Películas', 'Series'].map((t) => (
                <button
                  key={`anime-filter-${t}`}
                  type="button"
                  data-tv-focus="true"
                  className={`chip ${animeTypeFilter === t ? 'active' : ''}`}
                  onClick={() => setAnimeTypeFilter(t)}
                >
                  {t}
                </button>
              ))}
            </div>

            {filteredAnime.length === 0 ? (
              <p style={{ color: '#94b8b3' }}>
                No hay títulos en este filtro todavía. Guardá tus archivos en una carpeta{' '}
                <code>Anime</code> en Google Drive para que aparezcan acá.
              </p>
            ) : (
              <div className="media-grid">
                {filteredAnime.map((item) => renderMediaCard(item, 'anime-grid'))}
              </div>
            )}
          </div>
        </>
      ) : activeView === 'explore' ? (
        <div className="grid-container">
          <div className="page-header">
            <h1>Categorías</h1>
            <p>Filtrá todo tu catálogo por género.</p>
          </div>
          <div className="category-chips">
            {allCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                data-tv-focus="true"
                className={`chip ${selectedCategory === cat ? 'active' : ''}`}
                onClick={() => setSelectedCategory(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
          <div className="media-grid">
            {filteredExplore.map((item) => renderMediaCard(item, 'explore'))}
          </div>
        </div>
      ) : (
        <div className="grid-container">
          <div className="page-header">
            <h1>Mi Lista</h1>
            <p>Tus películas y series guardadas.</p>
          </div>
          {favoriteItems.length === 0 ? (
            <p style={{ color: '#94b8b3' }}>
              Todavía no agregaste títulos a Mi Lista.
            </p>
          ) : (
            <div className="media-grid">
              {favoriteItems.map((item) => renderMediaCard(item, 'mylist'))}
            </div>
          )}
        </div>
      )}

      {detailSeries && (
        <SeriesModal
          series={detailSeries}
          allSeries={series}
          progressMap={progressMap}
          isFavorite={favorites.includes(detailSeries.id)}
          onToggleFavorite={handleToggleFavorite}
          onClose={() => setDetailSeriesId(null)}
          onPlayEpisode={handlePlayEpisode}
          onSelectOtherSeries={(otherId) => setDetailSeriesId(otherId)}
          onDeleteCustomSeries={handleDeleteCustomSeries}
        />
      )}

      {libraryModalTab && (
        <LibraryModal
          initialTab={libraryModalTab}
          settings={settings}
          onClose={() => setLibraryModalTab(null)}
          onRescan={handleRescan}
          onUpdateSettings={handleUpdateSettings}
          onCreateRemoteSeries={handleCreateRemoteSeries}
          onServerChanged={() => {
            setLibraryModalTab(null);
            loadCatalogFromServer();
          }}
        />
      )}

      {activePlayer && playerSeries && (
        <VideoPlayer
          series={playerSeries}
          allSeries={series}
          progressMap={progressMap}
          episode={activePlayer.episode}
          initialTime={
            activePlayer.forceZero ? 0 : progressMap[activePlayer.episode.id]?.currentTime || 0
          }
          onClose={() => setActivePlayer(null)}
          onSelectEpisode={(nextEp) =>
            setActivePlayer((prev) => ({ ...prev, episode: nextEp, forceZero: false }))
          }
          onPlayNextMovie={(nextMov) =>
            handlePlayEpisode(nextMov, getResumeOrFirstEpisode(nextMov))
          }
          onSaveProgress={handleSaveProgress}
          onClearProgress={handleClearProgress}
        />
      )}

      {exitToastVisible && (
        <div
          style={{
            position: 'fixed',
            bottom: 32,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 300,
            padding: '11px 22px',
            borderRadius: 999,
            background: 'rgba(4, 12, 14, 0.96)',
            border: '1px solid rgba(0, 245, 212, 0.5)',
            color: '#f0fdf9',
            fontSize: '0.92rem',
            fontWeight: 700,
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.9)',
            pointerEvents: 'none',
            whiteSpace: 'nowrap'
          }}
        >
          Presioná Atrás otra vez para salir de SnowTV
        </div>
      )}
    </div>
  );
}
