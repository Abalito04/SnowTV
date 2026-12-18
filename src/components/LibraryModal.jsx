import React, { useEffect, useState } from 'react';
import { X, Tv, FolderPlus, RefreshCw, CloudUpload, Trash2, Plus, Wifi } from 'lucide-react';
import {
  apiUrl,
  getServerUrl,
  setServerUrl,
  testServerConnection
} from '../utils/api.js';

export default function LibraryModal({
  initialTab = 'tv',
  settings,
  onClose,
  onRescan,
  onUpdateSettings,
  onCreateRemoteSeries,
  onServerChanged
}) {
  const [tab, setTab] = useState(initialTab);
  const [networkInfo, setNetworkInfo] = useState(null);
  const [serverInput, setServerInput] = useState(() => getServerUrl() || '');
  const [testingServer, setTestingServer] = useState(false);
  const [newDir, setNewDir] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [remoteTitle, setRemoteTitle] = useState('');
  const [remoteType, setRemoteType] = useState('movie');
  const [remoteCategory, setRemoteCategory] = useState('Acción');
  const [remotePoster, setRemotePoster] = useState('');
  const [remoteBackdrop, setRemoteBackdrop] = useState('');
  const [remoteSynopsis, setRemoteSynopsis] = useState('');
  const [remoteEpisodes, setRemoteEpisodes] = useState([
    { seasonNumber: 1, episodeNumber: 1, title: 'Película / Episodio 1', streamUrl: '', subtitleUrl: '' }
  ]);

  useEffect(() => {
    const currentPort = window.location.port || '3001';
    fetch(apiUrl(`/api/network?clientPort=${currentPort}`))
      .then((r) => r.json())
      .then(setNetworkInfo)
      .catch(() => {});
  }, []);

  const handleSaveServerUrl = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    if (!serverInput.trim()) {
      setServerUrl('');
      setStatusMsg('Restaurado al servidor local por defecto.');
      onServerChanged?.();
      return;
    }
    setTestingServer(true);
    const result = await testServerConnection(serverInput);
    setTestingServer(false);
    if (!result.ok) {
      setErrorMsg(result.error);
      return;
    }
    setServerUrl(result.url);
    setServerInput(result.url);
    setStatusMsg(`Conectado a ${result.url}`);
    onServerChanged?.();
  };

  const handleAddFolder = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    setStatusMsg('');
    if (!newDir.trim()) return;
    const res = await onUpdateSettings({ addMediaDir: newDir.trim() });
    if (res?.error) {
      setErrorMsg(res.error);
    } else {
      setNewDir('');
      setStatusMsg('Carpeta vinculada y escaneada correctamente.');
    }
  };

  const handleRescanClick = async () => {
    setStatusMsg('Escaneando E:\\ y carpetas vinculadas...');
    const count = await onRescan();
    setStatusMsg(`Escaneo completado: ${count} título(s) detectados.`);
  };

  const handleAddEpisodeRow = () => {
    setRemoteEpisodes((prev) => [
      ...prev,
      {
        seasonNumber: 1,
        episodeNumber: prev.length + 1,
        title: `Episodio ${prev.length + 1}`,
        streamUrl: '',
        subtitleUrl: ''
      }
    ]);
  };

  const handleEpisodeChange = (idx, field, value) => {
    setRemoteEpisodes((prev) => prev.map((ep, i) => (i === idx ? { ...ep, [field]: value } : ep)));
  };

  const handleCreateRemote = async (e) => {
    e.preventDefault();
    setErrorMsg('');
    const validEps = remoteEpisodes.filter((ep) => ep.streamUrl.trim() !== '');
    if (!remoteTitle.trim() || validEps.length === 0) {
      setErrorMsg('Completá el título y al menos una URL de video (.mp4 o .m3u8).');
      return;
    }
    const res = await onCreateRemoteSeries({
      title: remoteTitle,
      mediaType: remoteType,
      category: remoteCategory,
      poster: remotePoster,
      backdrop: remoteBackdrop,
      synopsis: remoteSynopsis,
      episodes: validEps
    });
    if (res?.error) {
      setErrorMsg(res.error);
    } else {
      setStatusMsg(`"${remoteTitle}" agregado al catálogo.`);
      setRemoteTitle('');
      setRemoteEpisodes([
        { seasonNumber: 1, episodeNumber: 1, title: 'Episodio 1', streamUrl: '', subtitleUrl: '' }
      ]);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-panel" onClick={(e) => e.stopPropagation()}>
        <button type="button" data-tv-focus="true" className="modal-close" onClick={onClose}>
          <X size={20} />
        </button>

        <div className="lib-tabs">
          <button
            type="button"
            data-tv-focus="true"
            className={`lib-tab ${tab === 'tv' ? 'active' : ''}`}
            onClick={() => setTab('tv')}
          >
            <Tv size={15} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
            Smart TV / Celu
          </button>
          <button
            type="button"
            data-tv-focus="true"
            className={`lib-tab ${tab === 'folders' ? 'active' : ''}`}
            onClick={() => setTab('folders')}
          >
            <FolderPlus size={15} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
            Disco E:\ y Categorías
          </button>
          <button
            type="button"
            data-tv-focus="true"
            className={`lib-tab ${tab === 'remote' ? 'active' : ''}`}
            onClick={() => setTab('remote')}
          >
            <CloudUpload size={15} style={{ marginRight: 6, verticalAlign: 'text-bottom' }} />
            Servidor URL
          </button>
        </div>

        <div className="lib-content">
          {statusMsg && (
            <div
              className="info-box"
              style={{ borderColor: '#10b981', background: 'rgba(16, 185, 129, 0.14)' }}
            >
              {statusMsg}
            </div>
          )}
          {errorMsg && (
            <div
              className="info-box"
              style={{ borderColor: '#00e5ff', background: 'rgba(0, 229, 255, 0.12)' }}
            >
              {errorMsg}
            </div>
          )}

          {tab === 'tv' && (
            <div>
              <h2 style={{ fontFamily: 'Outfit, sans-serif', marginBottom: 8 }}>
                Abrí SnowTV en tu Smart TV o Celular
              </h2>
              <p style={{ color: '#94b8b3', marginBottom: 16, lineHeight: 1.5, fontSize: '0.92rem' }}>
                En la misma red Wi-Fi, abrí el navegador de la TV o del celular y entrá a:
              </p>

              {networkInfo?.lanUrls?.length > 0 ? (
                networkInfo.lanUrls.map((u) => (
                  <div key={u.url} className="url-card">
                    <div>
                      <div style={{ fontSize: '0.76rem', color: '#94b8b3' }}>
                        Red Wi-Fi / LAN ({u.interface})
                      </div>
                      <div className="url-code">{u.url}</div>
                    </div>
                    <button
                      type="button"
                      data-tv-focus="true"
                      className="pill-btn teal"
                      onClick={() => {
                        navigator.clipboard?.writeText(u.url);
                        setStatusMsg(`Copiado: ${u.url}`);
                      }}
                    >
                      Copiar
                    </button>
                  </div>
                ))
              ) : (
                <div className="url-card">
                  <div className="url-code">{getServerUrl() || window.location.origin}</div>
                </div>
              )}

              <form onSubmit={handleSaveServerUrl} className="info-box" style={{ marginTop: 22 }}>
                <h4 style={{ color: '#5eead4', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Wifi size={16} />
                  Servidor conectado en este dispositivo (App / APK)
                </h4>
                <p style={{ fontSize: '0.84rem', color: '#94b8b3', marginBottom: 12 }}>
                  Cambiá esta dirección cuando muevas tu servidor a otra IP o a la nube (no hace falta reinstalar la APK).
                </p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <input
                    className="input-dark"
                    style={{ flex: '1 1 220px' }}
                    placeholder="Ej: 192.168.18.8:3001 o https://snowtv.midominio.com"
                    value={serverInput}
                    onChange={(e) => setServerInput(e.target.value)}
                  />
                  <button
                    type="submit"
                    data-tv-focus="true"
                    disabled={testingServer}
                    className="pill-btn teal"
                  >
                    {testingServer ? 'Probando...' : 'Guardar y Conectar'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {tab === 'folders' && (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  marginBottom: 16,
                  flexWrap: 'wrap'
                }}
              >
                <div>
                  <h2 style={{ fontFamily: 'Outfit, sans-serif' }}>Unidad E:\ y Categorías</h2>
                  <p style={{ color: '#94b8b3', fontSize: '0.88rem' }}>
                    Unidad activa: <code style={{ color: '#5eead4' }}>{settings?.defaultMediaDir}</code>
                  </p>
                </div>
                <button
                  type="button"
                  data-tv-focus="true"
                  className="pill-btn teal"
                  onClick={handleRescanClick}
                >
                  <RefreshCw size={15} />
                  Re-escanear E:\
                </button>
              </div>

              <div className="info-box">
                <h4 style={{ color: '#5eead4', marginBottom: 8 }}>
                  Cómo organizar tus carpetas en E:\ para separar Películas, Series y Géneros
                </h4>
                <ul style={{ paddingLeft: 18, color: '#cbe5e1', lineHeight: 1.65, fontSize: '0.88rem' }}>
                  <li>
                    <strong>Películas por categoría:</strong> Creá carpetas como{' '}
                    <code>E:\Anime</code>, <code>E:\Fantasía</code>, <code>E:\Ciencia Ficción</code> o{' '}
                    <code>E:\Peliculas\Terror</code>. Cada película adentro se detecta como{' '}
                    <strong>Película individual</strong> con esa categoría.
                  </li>
                  <li>
                    <strong>Series con temporadas/episodios:</strong> Guardalas dentro de{' '}
                    <code>E:\Series\Nombre Serie\Temporada 1\S01E01.mkv</code> (o dentro de{' '}
                    <code>E:\Series\Anime\Nombre Serie\...</code>).
                  </li>
                  <li>
                    <strong>Desde la app:</strong> También podés entrar a cualquier título y tocar{' '}
                    <em>&ldquo;Categorizar / Editar&rdquo;</em> para asignarle géneros manualmente.
                  </li>
                </ul>
              </div>

              <form
                onSubmit={handleAddFolder}
                style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 16 }}
              >
                <input
                  className="input-dark"
                  style={{ flex: '1 1 220px' }}
                  placeholder="Sumar otra carpeta o disco (ej: G:\Mi unidad\Pelis)"
                  value={newDir}
                  onChange={(e) => setNewDir(e.target.value)}
                />
                <button type="submit" data-tv-focus="true" className="pill-btn teal">
                  Vincular Carpeta
                </button>
              </form>

              {settings?.extraMediaDirs?.length > 0 && (
                <div>
                  <h4 style={{ marginBottom: 8, fontSize: '0.88rem', color: '#cbe5e1' }}>
                    Carpetas adicionales vinculadas:
                  </h4>
                  {settings.extraMediaDirs.map((dir) => (
                    <div key={dir} className="url-card" style={{ marginTop: 8 }}>
                      <code style={{ fontSize: '0.86rem' }}>{dir}</code>
                      <button
                        type="button"
                        data-tv-focus="true"
                        className="icon-btn-ghost"
                        onClick={() => onUpdateSettings({ removeMediaDir: dir })}
                        title="Quitar carpeta"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'remote' && (
            <form onSubmit={handleCreateRemote}>
              <h2 style={{ fontFamily: 'Outfit, sans-serif', marginBottom: 6 }}>
                Agregar por URL de Servidor
              </h2>
              <p style={{ color: '#94b8b3', fontSize: '0.88rem', marginBottom: 16 }}>
                Links directos <code>.mp4</code> o streams HLS <code>.m3u8</code>.
              </p>

              <div className="form-row-3">
                <div className="form-field">
                  <label>Título *</label>
                  <input
                    className="input-dark"
                    placeholder="Ej: Matrix"
                    value={remoteTitle}
                    onChange={(e) => setRemoteTitle(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label>Tipo</label>
                  <select
                    className="input-dark"
                    value={remoteType}
                    onChange={(e) => setRemoteType(e.target.value)}
                  >
                    <option value="movie">Película</option>
                    <option value="series">Serie</option>
                  </select>
                </div>
                <div className="form-field">
                  <label>Categoría</label>
                  <input
                    className="input-dark"
                    placeholder="Ej: Ciencia Ficción"
                    value={remoteCategory}
                    onChange={(e) => setRemoteCategory(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-row-2">
                <div className="form-field">
                  <label>URL Portada (opcional)</label>
                  <input
                    className="input-dark"
                    placeholder="https://.../poster.jpg"
                    value={remotePoster}
                    onChange={(e) => setRemotePoster(e.target.value)}
                  />
                </div>
                <div className="form-field">
                  <label>URL Fondo 16:9 (opcional)</label>
                  <input
                    className="input-dark"
                    placeholder="https://.../backdrop.jpg"
                    value={remoteBackdrop}
                    onChange={(e) => setRemoteBackdrop(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-field">
                <label>Sinopsis</label>
                <textarea
                  className="input-dark"
                  rows={2}
                  placeholder="Descripción breve..."
                  value={remoteSynopsis}
                  onChange={(e) => setRemoteSynopsis(e.target.value)}
                />
              </div>

              <h4 style={{ margin: '12px 0 10px' }}>
                {remoteType === 'movie' ? 'URL de la Película' : 'Episodios'}
              </h4>
              {remoteEpisodes.map((ep, idx) => (
                <div key={idx} className="ep-form-grid">
                  <input
                    type="number"
                    min="1"
                    className="input-dark"
                    placeholder="Temp"
                    value={ep.seasonNumber}
                    onChange={(e) => handleEpisodeChange(idx, 'seasonNumber', e.target.value)}
                  />
                  <input
                    type="number"
                    min="1"
                    className="input-dark"
                    placeholder="Ep"
                    value={ep.episodeNumber}
                    onChange={(e) => handleEpisodeChange(idx, 'episodeNumber', e.target.value)}
                  />
                  <input
                    className="input-dark"
                    placeholder="Título"
                    value={ep.title}
                    onChange={(e) => handleEpisodeChange(idx, 'title', e.target.value)}
                  />
                  <input
                    className="input-dark"
                    placeholder="https://tuservidor.com/video.mp4"
                    value={ep.streamUrl}
                    onChange={(e) => handleEpisodeChange(idx, 'streamUrl', e.target.value)}
                  />
                </div>
              ))}

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
                {remoteType === 'series' && (
                  <button
                    type="button"
                    data-tv-focus="true"
                    className="pill-btn"
                    onClick={handleAddEpisodeRow}
                  >
                    <Plus size={16} />
                    Otro Episodio
                  </button>
                )}
                <button type="submit" data-tv-focus="true" className="pill-btn teal">
                  Guardar en Catálogo
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
