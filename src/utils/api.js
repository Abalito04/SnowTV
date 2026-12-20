const STORAGE_KEY = 'snowtv_server_url';

export function isNativeApp() {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  return (
    Boolean(window.Capacitor?.isNativePlatform?.()) ||
    proto === 'capacitor:' ||
    proto === 'file:'
  );
}

// Solo pedir pantalla de "Conectar Servidor" si la APK abrió desde assets locales sin servidor remoto
export function isRunningOnRemoteServer() {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  return (
    (proto === 'https:' || proto === 'http:') &&
    host !== 'localhost' &&
    host !== '127.0.0.1'
  );
}

export function normalizeServerUrl(input) {
  let raw = (input || '').trim();
  if (!raw) return '';
  // Quitar barras finales
  raw = raw.replace(/\/+$/, '');
  // Si el usuario escribió solo la IP en el control remoto (ej: "192.168.18.8"), completar protocolo y puerto
  if (!/^https?:\/\//i.test(raw)) {
    raw = `http://${raw}`;
  }
  // Si es una IP local sin puerto explícito, sumar :3001 por comodidad
  if (/^http:\/\/\d{1,3}(?:\.\d{1,3}){3}$/.test(raw)) {
    raw = `${raw}:3001`;
  }
  return raw;
}

export function getServerUrl() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) || '';
    if (saved.includes('snowtv-server.onrender.com')) {
      localStorage.removeItem(STORAGE_KEY);
      return '';
    }
    return saved;
  } catch {
    return '';
  }
}

export function setServerUrl(url) {
  const clean = normalizeServerUrl(url);
  try {
    if (clean) {
      localStorage.setItem(STORAGE_KEY, clean);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return clean;
}

/**
 * Resuelve rutas relativas del backend (`/api/...`, `/stream/...`, `/posters/...`, `/subtitles/...`)
 * usando la URL del servidor configurada (en la APK) o el mismo origen (en Web).
 */
export function apiUrl(path) {
  if (!path) return '';
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  const base = getServerUrl();
  if (!base) return path;
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function testServerConnection(candidateUrl) {
  const clean = normalizeServerUrl(candidateUrl);
  if (!clean) {
    return { ok: false, error: 'Ingresá la IP o dirección de tu servidor.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(`${clean}/api/health`, {
      signal: controller.signal,
      cache: 'no-store'
    });
    clearTimeout(timeout);
    if (!res.ok) {
      return { ok: false, error: `El servidor respondió con error (${res.status}).` };
    }
    const data = await res.json();
    return { ok: true, url: clean, info: data };
  } catch {
    clearTimeout(timeout);
    return {
      ok: false,
      error: `No se pudo conectar a ${clean}. Verificá que SnowTV esté encendido en tu PC y en la misma red Wi-Fi.`
    };
  }
}
