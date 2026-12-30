import React, { useEffect, useRef, useState } from 'react';
import { X, Play, Plus, Check, Trash2, Film, Tv2, SkipBack } from 'lucide-react';
import { apiUrl } from '../utils/api.js';
import { focusElementClean } from '../hooks/useSpatialNav.js';

function formatDurationSec(seconds) {
  const totalMins = Math.round((Number(seconds) || 0) / 60);
  if (totalMins <= 0) return '';
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}min`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins} min`;
}

function getCleanDurationLabel(label, fallbackSeconds = 0) {
  if (label && !/\b(gb|mb|kb|local|drive)\b/i.test(label)) {
    return label;
  }
  return formatDurationSec(fallbackSeconds);
}

export default function SeriesModal({
  series,
  allSeries = [],
  progressMap,
  isFavorite,
  onToggleFavorite,
  onClose,
  onPlayEpisode,
  onSelectOtherSeries,
  onDeleteCustomSeries
}) {
  const isMovie = series.mediaType === 'movie';
  const [selectedSeason, setSelectedSeason] = useState(series.seasons[0]?.seasonNumber || 1);
  const playBtnRef = useRef(null);
  const openedAtRef = useRef(Date.now());

  // Al abrir cualquier película o serie, dejar "Ver Película / Reproducir" seleccionado e iluminado de inmediato
  useEffect(() => {
    openedAtRef.current = Date.now();
    const forceTvRing =
      typeof window !== 'undefined' &&
      !window.matchMedia?.('(pointer: coarse)')?.matches &&
      (Boolean(window.Capacitor?.isNativePlatform?.()) ||
        /tv|aft|bravia|tizen|web0s|leanback/i.test(navigator.userAgent || ''));

    if (playBtnRef.current) focusElementClean(playBtnRef.current, forceTvRing);
    const raf = requestAnimationFrame(() => {
      if (playBtnRef.current) focusElementClean(playBtnRef.current, forceTvRing);
    });
    const t1 = setTimeout(() => {
      if (playBtnRef.current) focusElementClean(playBtnRef.current, forceTvRing);
    }, 80);
    const t2 = setTimeout(() => {
      if (playBtnRef.current) focusElementClean(playBtnRef.current, forceTvRing);
    }, 180);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [series.id]);

  const currentSeason =
    series.seasons.find((s) => s.seasonNumber === selectedSeason) || series.seasons[0];

  const allEpisodes = series.seasons.flatMap((s) => s.episodes);
  const watchedEntries = allEpisodes
    .map((ep) => ({ ep, prog: progressMap[ep.id] }))
    .filter((x) => x.prog && x.prog.currentTime > 5)
    .sort((a, b) => (b.prog.updatedAt || 0) - (a.prog.updatedAt || 0));

  const resumeTarget = watchedEntries.length > 0 ? watchedEntries[0].ep : allEpisodes[0];
  const movieProg = resumeTarget ? progressMap[resumeTarget.id] : null;
  const moviePct =
    movieProg && movieProg.duration > 0
      ? Math.min(100, Math.round((movieProg.currentTime / movieProg.duration) * 100))
      : 0;
  const movieDuration = getCleanDurationLabel(
    series.durationLabel || resumeTarget?.durationLabel,
    series.durationSeconds || resumeTarget?.durationSeconds || movieProg?.duration || 0
  );

  const visibleGenres = (series.categories || []).filter(
    (c) => c !== 'Películas' && c !== 'Series'
  );

  // Títulos similares de la misma categoría para Películas (en vez de mostrar una fila apretada "Archivo de Película")
  const relatedTitles = allSeries
    .filter(
      (other) =>
        other.id !== series.id &&
        other.mediaType === series.mediaType &&
        (visibleGenres.length === 0 ||
          (other.categories || []).some((c) => visibleGenres.includes(c)))
    )
    .slice(0, 6);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <div className="series-modal-hero">
          <img src={apiUrl(series.backdrop || series.poster)} alt={series.title} />
          <div className="series-modal-hero-info">
            <div className="hero-stats" style={{ marginBottom: 10 }}>
              <span
                className={`hero-kicker ${isMovie ? 'movie' : 'series'}`}
                style={{ marginBottom: 0 }}
              >
                {isMovie ? <Film size={12} /> : <Tv2 size={12} />}
                {isMovie ? 'PELÍCULA' : 'SERIE'}
              </span>
              {visibleGenres.map((g) => (
                <span key={g} className="stat-badge">
                  {g}
                </span>
              ))}
              <span>{series.year}</span>
              {isMovie && movieDuration && <span className="stat-badge">{movieDuration}</span>}
              {!isMovie && (
                <span className="stat-badge">{series.seasons.length} Temporada(s)</span>
              )}
            </div>

            <h2
              style={{
                fontFamily: 'Outfit, sans-serif',
                fontSize: 'clamp(1.45rem, 3.5vw, 2.25rem)',
                fontWeight: 900,
                lineHeight: 1.12,
                marginBottom: 16
              }}
            >
              {series.title}
            </h2>

            {isMovie && moviePct > 0 && moviePct < 96 && (
              <div style={{ maxWidth: 320, marginBottom: 14 }}>
                <div
                  style={{
                    fontSize: '0.78rem',
                    color: '#5eead4',
                    fontWeight: 700,
                    marginBottom: 5
                  }}
                >
                  Progreso guardado: {moviePct}%
                </div>
                <div
                  style={{
                    height: 5,
                    borderRadius: 99,
                    background: 'rgba(255,255,255,0.18)',
                    overflow: 'hidden'
                  }}
                >
                  <div className="progress-fill" style={{ width: `${moviePct}%` }} />
                </div>
              </div>
            )}

            <div className="hero-buttons">
              {resumeTarget && (
                <button
                  ref={playBtnRef}
                  type="button"
                  autoFocus
                  data-tv-focus="true"
                  data-tv-autofocus="true"
                  className="btn-hero-play"
                  onClick={() => {
                    if (Date.now() - openedAtRef.current < 200) return;
                    onPlayEpisode(series, resumeTarget, false);
                  }}
                >
                  <Play size={19} fill="currentColor" />
                  {watchedEntries.length > 0
                    ? isMovie
                      ? 'Continuar Película'
                      : `Continuar T${resumeTarget.seasonNumber}:E${resumeTarget.episodeNumber}`
                    : isMovie
                    ? 'Ver Película'
                    : 'Reproducir E1'}
                </button>
              )}

              {resumeTarget && watchedEntries.length > 0 && (
                <button
                  type="button"
                  data-tv-focus="true"
                  className="btn-hero-secondary"
                  onClick={() => onPlayEpisode(series, resumeTarget, true)}
                  title="Empezar desde 0:00"
                >
                  <SkipBack size={18} />
                  Desde el inicio
                </button>
              )}

              <button
                type="button"
                data-tv-focus="true"
                className="btn-hero-secondary"
                onClick={() => onToggleFavorite(series.id)}
              >
                {isFavorite ? <Check size={18} /> : <Plus size={18} />}
                {isFavorite ? 'En Mi Lista' : 'Mi Lista'}
              </button>

              {series.source === 'remote' && (
                <button
                  type="button"
                  data-tv-focus="true"
                  className="btn-hero-secondary"
                  onClick={() => onDeleteCustomSeries(series.id)}
                >
                  <Trash2 size={17} />
                  Eliminar
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="series-modal-body">
          {series.synopsis && (
            <p style={{ color: '#cbe5e1', lineHeight: 1.55, marginBottom: 14 }}>{series.synopsis}</p>
          )}

          {isMovie ? (
            /* FICHA LIMPIA DE PELÍCULA */
            <>
              <div className="movie-tech-grid">
                <div className="movie-tech-card">
                  <div className="movie-tech-label">Categoría</div>
                  <div className="movie-tech-val">
                    {visibleGenres.length > 0 ? visibleGenres.join(', ') : 'General'}
                  </div>
                </div>
                <div className="movie-tech-card">
                  <div className="movie-tech-label">Duración</div>
                  <div className="movie-tech-val">{movieDuration || '—'}</div>
                </div>
              </div>

              {relatedTitles.length > 0 && (
                <div style={{ marginTop: 24 }}>
                  <h3 style={{ fontFamily: 'Outfit, sans-serif', marginBottom: 12 }}>
                    Más títulos similares
                  </h3>
                  <div className="media-grid">
                    {relatedTitles.map((rel) => {
                      const relDur = getCleanDurationLabel(rel.durationLabel, rel.durationSeconds);
                      return (
                        <button
                          key={`rel-${rel.id}`}
                          type="button"
                          data-tv-focus="true"
                          className="media-card"
                          onClick={() => onSelectOtherSeries?.(rel.id)}
                        >
                          <div className="media-thumb-wrap poster-aspect">
                            <img
                              src={apiUrl(rel.poster || rel.backdrop)}
                              alt={rel.title}
                              className="media-thumb"
                            />
                          </div>
                          <div className="media-card-body">
                            <div className="media-card-title">{rel.title}</div>
                            {(relDur || rel.year) && (
                              <div className="media-card-sub">
                                <span>{relDur || rel.year}</span>
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            /* SELECTOR DE TEMPORADAS Y EPISODIOS AMPLIO (SOLO PARA SERIES) */
            <>
              {series.seasons.length > 1 && (
                <div className="season-tabs">
                  {series.seasons.map((season) => (
                    <button
                      key={season.seasonNumber}
                      type="button"
                      data-tv-focus="true"
                      className={`chip ${selectedSeason === season.seasonNumber ? 'active' : ''}`}
                      onClick={() => setSelectedSeason(season.seasonNumber)}
                    >
                      {season.title} ({season.episodes.length})
                    </button>
                  ))}
                </div>
              )}

              <h3 style={{ fontFamily: 'Outfit, sans-serif', margin: '14px 0 12px' }}>
                Episodios — {currentSeason?.title} ({currentSeason?.episodes.length})
              </h3>

              <div className="episode-list">
                {currentSeason?.episodes.map((ep) => {
                  const prog = progressMap[ep.id];
                  const pct =
                    prog && prog.duration > 0
                      ? Math.min(100, Math.round((prog.currentTime / prog.duration) * 100))
                      : 0;

                  return (
                    <button
                      key={ep.id}
                      type="button"
                      data-tv-focus="true"
                      className="episode-item"
                      onClick={() => onPlayEpisode(series, ep)}
                    >
                      <div className="ep-number">{ep.episodeNumber}</div>
                      <div className="ep-thumb-box">
                        <img src={apiUrl(ep.thumbnail || series.backdrop)} alt={ep.title} />
                        {pct > 0 && (
                          <div className="progress-track">
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </div>
                      <div className="ep-details">
                        <div className="ep-title-row">
                          <span className="ep-title">
                            {ep.episodeNumber}. {ep.title}
                          </span>
                          {getCleanDurationLabel(ep.durationLabel, ep.durationSeconds || prog?.duration || 0) && (
                            <span className="ep-duration">
                              {getCleanDurationLabel(
                                ep.durationLabel,
                                ep.durationSeconds || prog?.duration || 0
                              )}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          data-tv-focus="true"
          className="modal-close"
          onClick={onClose}
          title="Cerrar (Esc)"
        >
          <X size={20} />
        </button>
      </div>
    </div>
  );
}
