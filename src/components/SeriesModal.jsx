import React, { useState } from 'react';
import { X, Play, Plus, Check, Tags, Trash2, Film, Tv2, SkipBack } from 'lucide-react';
import { apiUrl } from '../utils/api.js';

const PRESET_GENRES = [
  'Anime',
  'Ciencia Ficción',
  'Fantasía',
  'Acción',
  'Aventura',
  'Terror',
  'Suspenso',
  'Comedia',
  'Drama',
  'Animación'
];

export default function SeriesModal({
  series,
  allSeries = [],
  progressMap,
  isFavorite,
  onToggleFavorite,
  onClose,
  onPlayEpisode,
  onSelectOtherSeries,
  onUpdateSeriesMeta,
  onDeleteCustomSeries
}) {
  const isMovie = series.mediaType === 'movie';
  const [selectedSeason, setSelectedSeason] = useState(series.seasons[0]?.seasonNumber || 1);
  const [editing, setEditing] = useState(false);

  const [editTitle, setEditTitle] = useState(series.title);
  const [editMediaType, setEditMediaType] = useState(series.mediaType || 'movie');
  const [editCategories, setEditCategories] = useState(
    (series.categories || []).filter((c) => c !== 'Películas' && c !== 'Series')
  );
  const [customCatInput, setCustomCatInput] = useState('');
  const [editPoster, setEditPoster] = useState(
    series.poster?.startsWith('/posters/auto/') ? '' : series.poster || ''
  );
  const [editBackdrop, setEditBackdrop] = useState(
    series.backdrop?.startsWith('/posters/auto/') ? '' : series.backdrop || ''
  );
  const [editSynopsis, setEditSynopsis] = useState(series.synopsis || '');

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

  const toggleGenreChip = (genre) => {
    setEditCategories((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
  };

  const handleAddCustomGenre = () => {
    const clean = customCatInput.trim();
    if (!clean) return;
    if (!editCategories.includes(clean)) {
      setEditCategories((prev) => [...prev, clean]);
    }
    setCustomCatInput('');
  };

  const handleSaveMeta = async (e) => {
    e.preventDefault();
    const baseCat = editMediaType === 'movie' ? 'Películas' : 'Series';
    const finalCategories = [baseCat, ...editCategories];

    await onUpdateSeriesMeta(series.id, {
      title: editTitle.trim() || series.title,
      mediaType: editMediaType,
      categories: finalCategories,
      ...(editPoster.trim() ? { poster: editPoster.trim() } : {}),
      ...(editBackdrop.trim() ? { backdrop: editBackdrop.trim() } : {}),
      synopsis: editSynopsis
    });
    setEditing(false);
  };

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
        <button
          type="button"
          data-tv-focus="true"
          className="modal-close"
          onClick={onClose}
          title="Cerrar (Esc)"
        >
          <X size={20} />
        </button>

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
              <span className="stat-badge">{series.rating || 'HD'}</span>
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
                  type="button"
                  data-tv-focus="true"
                  className="btn-hero-play"
                  onClick={() => onPlayEpisode(series, resumeTarget, false)}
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

              <button
                type="button"
                data-tv-focus="true"
                className="btn-hero-secondary"
                onClick={() => setEditing(!editing)}
              >
                <Tags size={17} />
                Categorizar / Editar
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
          {editing && (
            <form onSubmit={handleSaveMeta} className="info-box" style={{ marginTop: 4 }}>
              <h3 style={{ marginBottom: 14, fontFamily: 'Outfit, sans-serif' }}>
                Tipo, Categorías y Portada
              </h3>

              <div className="form-field">
                <label>Mover a sección</label>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    data-tv-focus="true"
                    className={`chip ${editMediaType === 'movie' ? 'active' : ''}`}
                    onClick={() => setEditMediaType('movie')}
                  >
                    🎬 Películas
                  </button>
                  <button
                    type="button"
                    data-tv-focus="true"
                    className={`chip ${editMediaType === 'series' ? 'active' : ''}`}
                    onClick={() => setEditMediaType('series')}
                  >
                    📺 Series
                  </button>
                </div>
              </div>

              <div className="form-field">
                <label>Categorías / Géneros (tocá para activar o quitar)</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, marginBottom: 8 }}>
                  {Array.from(new Set([...PRESET_GENRES, ...editCategories])).map((genre) => (
                    <button
                      key={genre}
                      type="button"
                      data-tv-focus="true"
                      className={`chip ${editCategories.includes(genre) ? 'active' : ''}`}
                      onClick={() => toggleGenreChip(genre)}
                    >
                      {genre}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className="input-dark"
                    placeholder="Nueva categoría (ej: Ghibli, Marvel...)"
                    value={customCatInput}
                    onChange={(e) => setCustomCatInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomGenre();
                      }
                    }}
                  />
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="pill-btn"
                    onClick={handleAddCustomGenre}
                  >
                    + Agregar
                  </button>
                </div>
              </div>

              <div className="form-field">
                <label>Título</label>
                <input
                  className="input-dark"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
              </div>

              <div className="form-row-2">
                <div className="form-field">
                  <label>URL de Portada (opcional)</label>
                  <input
                    className="input-dark"
                    value={editPoster}
                    onChange={(e) => setEditPoster(e.target.value)}
                    placeholder="https://..."
                  />
                </div>
                <div className="form-field">
                  <label>URL de Fondo 16:9 (opcional)</label>
                  <input
                    className="input-dark"
                    value={editBackdrop}
                    onChange={(e) => setEditBackdrop(e.target.value)}
                    placeholder="https://..."
                  />
                </div>
              </div>

              <div className="form-field">
                <label>Sinopsis (opcional)</label>
                <textarea
                  className="input-dark"
                  rows={2}
                  value={editSynopsis}
                  onChange={(e) => setEditSynopsis(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <button type="submit" data-tv-focus="true" className="pill-btn teal">
                  Guardar Cambios
                </button>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="pill-btn"
                  onClick={() => setEditing(false)}
                >
                  Cancelar
                </button>
              </div>
            </form>
          )}

          {series.synopsis && (
            <p style={{ color: '#cbe5e1', lineHeight: 1.55, marginBottom: 14 }}>{series.synopsis}</p>
          )}

          {isMovie ? (
            /* FICHA LIMPIA DE PELÍCULA (Sin fila apretada de "Archivo de Película") */
            <>
              <div className="movie-tech-grid">
                <div className="movie-tech-card">
                  <div className="movie-tech-label">Tipo</div>
                  <div className="movie-tech-val">Película Completa</div>
                </div>
                <div className="movie-tech-card">
                  <div className="movie-tech-label">Formato / Peso</div>
                  <div className="movie-tech-val">
                    {series.rating || 'HD'} • {series.channelViewers || 'Local'}
                  </div>
                </div>
                <div className="movie-tech-card">
                  <div className="movie-tech-label">Categoría</div>
                  <div className="movie-tech-val">
                    {visibleGenres.length > 0 ? visibleGenres.join(', ') : 'General'}
                  </div>
                </div>
              </div>

              {series.folderPath && (
                <p
                  style={{
                    fontSize: '0.76rem',
                    color: '#577874',
                    marginTop: 14,
                    wordBreak: 'break-all'
                  }}
                >
                  Ubicación: <code>{series.folderPath}</code>
                </p>
              )}

              {relatedTitles.length > 0 && (
                <div style={{ marginTop: 24 }}>
                  <h3 style={{ fontFamily: 'Outfit, sans-serif', marginBottom: 12 }}>
                    Más títulos similares
                  </h3>
                  <div className="media-grid">
                    {relatedTitles.map((rel) => (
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
                          <div className="media-card-sub">
                            <span>{rel.channelViewers || rel.rating}</span>
                          </div>
                        </div>
                      </button>
                    ))}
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
                          <span className="ep-duration">{ep.durationLabel || 'HD'}</span>
                        </div>
                        {ep.filename && <p className="ep-desc">{ep.filename}</p>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
