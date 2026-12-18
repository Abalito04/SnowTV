import React, { useState } from 'react';
import { Snowflake, Wifi, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react';
import { getServerUrl, setServerUrl, testServerConnection } from '../utils/api.js';

export default function ConnectServerScreen({ initialError = '', onConnected }) {
  const [inputUrl, setInputUrl] = useState(() => getServerUrl() || '192.168.18.8:3001');
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState(initialError);
  const [successMsg, setSuccessMsg] = useState('');

  const handleConnect = async (e) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setTesting(true);

    const result = await testServerConnection(inputUrl);
    setTesting(false);

    if (!result.ok) {
      setError(result.error);
      return;
    }

    setServerUrl(result.url);
    setSuccessMsg(`Conectado a ${result.url}`);
    setTimeout(() => {
      onConnected(result.url);
    }, 350);
  };

  return (
    <div className="connect-screen">
      <div className="connect-card">
        <div className="connect-brand">
          <span className="snow-icon" style={{ width: 46, height: 46 }}>
            <Snowflake size={26} strokeWidth={2.5} />
          </span>
          <div className="snow-wordmark" style={{ fontSize: '2rem' }}>
            SNOW<span>TV</span>
          </div>
        </div>

        <h1 className="connect-title">Conectar con tu Servidor</h1>
        <p className="connect-sub">
          Ingresá la dirección de tu PC (en la misma red Wi-Fi) o la URL de tu servidor en la nube.
          Solo lo configurás una vez en este dispositivo.
        </p>

        <form onSubmit={handleConnect} style={{ width: '100%' }}>
          <div className="form-field">
            <label>IP o URL del Servidor SnowTV</label>
            <input
              data-tv-focus="true"
              type="text"
              className="input-dark connect-input"
              placeholder="Ej: 192.168.18.8  o  https://snowtv.midominio.com"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
            />
          </div>

          {error && (
            <div className="connect-alert error">
              <AlertCircle size={18} style={{ flexShrink: 0 }} />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="connect-alert ok">
              <CheckCircle2 size={18} style={{ flexShrink: 0 }} />
              <span>{successMsg}</span>
            </div>
          )}

          <button
            type="submit"
            data-tv-focus="true"
            disabled={testing}
            className="btn-hero-play"
            style={{ width: '100%', marginTop: 8 }}
          >
            {testing ? <RefreshCw size={19} className="spin-icon" /> : <Wifi size={19} />}
            {testing ? 'Conectando...' : 'Conectar a SnowTV'}
          </button>
        </form>

        <div className="connect-hint">
          <strong>Tip para Control Remoto:</strong> Si escribís solo la IP (por ejemplo{' '}
          <code>192.168.18.8</code>), SnowTV agrega automáticamente <code>http://</code> y el
          puerto <code>:3001</code>.
        </div>
      </div>
    </div>
  );
}
