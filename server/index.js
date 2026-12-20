import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { Readable, pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { scanMediaDirectories, convertSrtToVtt, decodeSubtitleBuffer } from './scanner.js';
import { probeMediaFile, findKeyframeStartTime, ffmpegPath } from './mediaProbe.js';
import {
  getDriveConfig,
  getDriveAuthHeadersAndQuery,
  scanGoogleDriveLibrary
} from './driveProvider.js';
import {
  initMetadataCache,
  enrichCatalogItems,
  getCachedMetadataForItem
} from './metadataEnricher.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

const IS_VERCEL = Boolean(process.env.VERCEL);
const PORT = parseInt(process.env.PORT || '3001', 10);
const DEFAULT_MEDIA_DIR = path.resolve(PROJECT_ROOT, process.env.MEDIA_DIR || 'E:\\');
const DATA_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), 'snowtv-data')
  : path.resolve(PROJECT_ROOT, process.env.DATA_DIR || './data');
const UPLOADED_SUBS_DIR = path.join(DATA_DIR, 'uploaded_subs');
const SUB_CACHE_DIR = path.join(DATA_DIR, 'sub_cache');
const THUMB_CACHE_DIR = path.join(DATA_DIR, 'thumb_cache');
const STATE_FILE = path.join(DATA_DIR, 'state.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADED_SUBS_DIR, { recursive: true });
fs.mkdirSync(SUB_CACHE_DIR, { recursive: true });
fs.mkdirSync(THUMB_CACHE_DIR, { recursive: true });
initMetadataCache(DATA_DIR);

// Asegurar carpetas claras E:\Peliculas y E:\Series si la unidad E:\ está conectada localmente
if (!IS_VERCEL && process.env.LOCAL_MEDIA_ENABLED !== 'false' && fs.existsSync(DEFAULT_MEDIA_DIR)) {
  try {
    fs.mkdirSync(path.join(DEFAULT_MEDIA_DIR, 'Peliculas'), { recursive: true });
    fs.mkdirSync(path.join(DEFAULT_MEDIA_DIR, 'Series'), { recursive: true });
  } catch {
    // ignorar si la unidad es de solo lectura
  }
}

const activeExtractions = new Map();
const activeThumbJobs = new Map();

// Evitar que un corte de conexión o promesa abortada durante un seek de video cierre el proceso Node 24 en Render (502 Bad Gateway)
process.on('uncaughtException', (err) => {
  if (err?.code === 'ECONNRESET' || err?.code === 'EPIPE' || err?.name === 'AbortError') return;
  console.error('⚠️ Excepción capturada (servidor sigue activo):', err?.message || err);
});

process.on('unhandledRejection', (reason) => {
  const msg = reason?.message || String(reason || '');
  if (reason?.name === 'AbortError' || msg.includes('aborted') || msg.includes('terminated')) return;
  console.error('⚠️ Promesa rechazada capturada (servidor sigue activo):', msg);
});

function loadState() {
  const defaultState = {
    extraMediaDirs: [],
    customSeries: [],
    seriesOverrides: {},
    uploadedSubs: {},
    favorites: [],
    progress: {}
  };

  if (!fs.existsSync(STATE_FILE)) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(defaultState, null, 2), 'utf-8');
    return defaultState;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    // Limpiar cualquier rastro previo de IDs demo-*
    const cleanFavorites = (parsed.favorites || []).filter((id) => !String(id).startsWith('demo-'));
    const cleanProgress = {};
    for (const [k, v] of Object.entries(parsed.progress || {})) {
      if (!k.startsWith('demo-') && !String(v?.seriesId || '').startsWith('demo-')) {
        cleanProgress[k] = v;
      }
    }
    delete parsed.showDemoCatalog;
    return { ...defaultState, ...parsed, favorites: cleanFavorites, progress: cleanProgress };
  } catch {
    return defaultState;
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

let appState = loadState();
saveState(appState);

let cachedScan = { seriesList: [], episodeFileMap: new Map(), imageFileMap: new Map() };
let cachedDrive = { seriesList: [], driveEpisodeMap: new Map(), driveImageMap: new Map() };
let lastScanTime = 0;
let lastDriveScanTime = 0;
let driveScanInFlight = null;

function refreshLocalLibrary() {
  if (IS_VERCEL || process.env.LOCAL_MEDIA_ENABLED === 'false') {
    cachedScan = { seriesList: [], episodeFileMap: new Map(), imageFileMap: new Map() };
    lastScanTime = Date.now();
    return cachedScan;
  }
  const dirs = [DEFAULT_MEDIA_DIR, ...(appState.extraMediaDirs || [])];
  cachedScan = scanMediaDirectories(dirs);
  lastScanTime = Date.now();
  return cachedScan;
}

async function refreshDriveLibrary(force = false) {
  const cfg = getDriveConfig();
  if (!cfg.enabled) {
    cachedDrive = { seriesList: [], driveEpisodeMap: new Map(), driveImageMap: new Map() };
    return cachedDrive;
  }
  if (!force && lastDriveScanTime > 0 && Date.now() - lastDriveScanTime < 60000) {
    return cachedDrive;
  }
  if (driveScanInFlight) return driveScanInFlight;

  driveScanInFlight = scanGoogleDriveLibrary()
    .then(async (result) => {
      cachedDrive = result;
      lastDriveScanTime = Date.now();
      console.log(`☁️  Google Drive escaneado: ${result.seriesList.length} título(s) encontrados.`);
      await enrichCatalogItems(result.seriesList);
      return result;
    })
    .catch((err) => {
      console.error('❌ Error escaneando Google Drive:', err.message);
      return cachedDrive;
    })
    .finally(() => {
      driveScanInFlight = null;
    });

  return driveScanInFlight;
}

if (!IS_VERCEL) {
  refreshLocalLibrary();
  if (cachedScan.seriesList.length > 0) {
    enrichCatalogItems(cachedScan.seriesList).catch(() => {});
  }
  refreshDriveLibrary(true);
}

function refreshLibrary() {
  refreshLocalLibrary();
  if (cachedScan.seriesList.length > 0) {
    enrichCatalogItems(cachedScan.seriesList).catch(() => {});
  }
  return cachedScan;
}

async function getMergedCatalogAsync() {
  if (Date.now() - lastScanTime > 15000) {
    refreshLocalLibrary();
  }
  await refreshDriveLibrary(false);
  const allRaw = [...cachedDrive.seriesList, ...cachedScan.seriesList];
  if (allRaw.length > 0) {
    await enrichCatalogItems(allRaw);
  }
  return getMergedCatalog();
}

function applySmartMetadata(item) {
  const meta = getCachedMetadataForItem(item);
  const override = appState.seriesOverrides[item.id] || {};
  return {
    ...item,
    ...(meta?.year ? { year: meta.year } : {}),
    ...(meta?.synopsis && !item.synopsis ? { synopsis: meta.synopsis } : {}),
    ...(meta?.poster ? { poster: meta.poster } : {}),
    ...(meta?.backdrop ? { backdrop: meta.backdrop } : {}),
    ...override,
    seasons: item.seasons
  };
}

function getMergedCatalog() {
  const combined = [];

  for (const s of cachedDrive.seriesList) {
    combined.push(applySmartMetadata(s));
  }

  for (const s of cachedScan.seriesList) {
    combined.push(applySmartMetadata(s));
  }

  for (const cs of appState.customSeries || []) {
    combined.push(cs);
  }

  if (combined.length > 0 && !combined.some((s) => s.isFeatured)) {
    combined[0] = { ...combined[0], isFeatured: true };
  }

  return combined;
}

function getLocalNetworkUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push({
          interface: name,
          ip: net.address,
          url: `http://${net.address}:${port}`
        });
      }
    }
  }
  return urls;
}

const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.webm': 'video/webm',
  '.ogg': 'video/ogg',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime'
};

// SVG sobrio negro/turquesa como único respaldo si un video remoto por URL no tiene portada
const DEFAULT_SVG_COVER = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#040b0d"/><stop offset="50%" stop-color="#081c20"/><stop offset="100%" stop-color="#05241c"/></linearGradient></defs><rect width="960" height="540" fill="url(#g)"/><circle cx="480" cy="270" r="46" fill="none" stroke="#14b8a6" stroke-width="3" opacity="0.65"/><polygon points="468,248 468,292 504,270" fill="#00e676" opacity="0.85"/></svg>`
)}`;

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Endpoint liviano para que la APK / Smart TV pruebe conexión con el servidor
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    app: 'SnowTV',
    version: '1.0.0',
    mediaDir: DEFAULT_MEDIA_DIR
  });
});

app.get('/api/network', (req, res) => {
  const clientPort = req.query.clientPort || PORT;
  res.json({
    serverPort: PORT,
    defaultMediaDir: DEFAULT_MEDIA_DIR,
    extraMediaDirs: appState.extraMediaDirs || [],
    lanUrls: getLocalNetworkUrls(clientPort),
    scannedSeriesCount: cachedScan.seriesList.length,
    customSeriesCount: (appState.customSeries || []).length
  });
});

app.get('/api/bootstrap', async (_req, res) => {
  try {
    const series = await getMergedCatalogAsync();
    const driveCfg = getDriveConfig();
    res.json({
      series,
      favorites: appState.favorites || [],
      progress: appState.progress || {},
      settings: {
        defaultMediaDir: DEFAULT_MEDIA_DIR,
        extraMediaDirs: appState.extraMediaDirs || [],
        driveEnabled: driveCfg.enabled,
        driveFolderId: driveCfg.folderId
      }
    });
  } catch (err) {
    console.error('❌ Error en /api/bootstrap:', err?.message || err);
    res.json({
      series: getMergedCatalog(),
      favorites: appState.favorites || [],
      progress: appState.progress || {},
      settings: {
        defaultMediaDir: DEFAULT_MEDIA_DIR,
        extraMediaDirs: appState.extraMediaDirs || []
      }
    });
  }
});

app.post('/api/scan', async (_req, res) => {
  try {
    refreshLocalLibrary();
    await refreshDriveLibrary(true);
    const series = getMergedCatalog();
    res.json({
      ok: true,
      scannedCount: cachedScan.seriesList.length + cachedDrive.seriesList.length,
      series
    });
  } catch (err) {
    console.error('❌ Error en /api/scan:', err?.message || err);
    res.status(500).json({ error: 'Error al re-escanear biblioteca' });
  }
});

app.get('/api/media-info/:epId', async (req, res) => {
  const epId = req.params.epId;
  if (epId.startsWith('gdep-') && cachedDrive.driveEpisodeMap.size === 0) {
    await refreshDriveLibrary(false);
  }
  const uploaded = (appState.uploadedSubs?.[epId] || []).filter((u) => fs.existsSync(u.filePath));

  // Caso 1: Archivo en Google Drive
  const driveEntry = cachedDrive.driveEpisodeMap.get(epId);
  if (driveEntry) {
    const externalSubtitles = [
      ...(driveEntry.externalSubs || []).map((s) => ({ id: s.id, title: s.title })),
      ...uploaded.map((u) => ({ id: u.id, title: u.title }))
    ];
    const extraAudios = (driveEntry.externalAudios || []).filter((a) => Boolean(a.streamUrl));
    const extraHasSpanish = extraAudios.some((a) =>
      /espa[ñn]ol|latino|castellano/i.test(a.title || '')
    );
    const audioTracks =
      extraAudios.length > 0
        ? [
            {
              index: 0,
              lang: extraHasSpanish ? 'und' : 'spa',
              title: 'Audio Principal (del MP4)'
            },
            ...extraAudios.map((a, idx) => ({
              index: idx + 1,
              id: a.id,
              title: a.title,
              streamUrl: a.streamUrl
            }))
          ]
        : [];
    return res.json({
      isLocal: false,
      isDrive: true,
      duration: driveEntry.duration || 0,
      audioTracks,
      subtitleTracks: [],
      externalSubtitles,
      needsRemux: false
    });
  }

  // Caso 2: Archivo local en disco
  const entry = cachedScan.episodeFileMap.get(epId);
  if (!entry || !fs.existsSync(entry.filePath)) {
    return res.json({
      isLocal: false,
      duration: 0,
      audioTracks: [],
      subtitleTracks: [],
      externalSubtitles: uploaded.map((u) => ({ id: u.id, title: u.title })),
      needsRemux: false
    });
  }

  const info = await probeMediaFile(entry.filePath);
  const externalSubtitles = [
    ...(entry.externalSubs || []).map((s) => ({ id: s.id, title: s.title })),
    ...uploaded.map((u) => ({ id: u.id, title: u.title }))
  ];

  res.json({
    isLocal: true,
    ...info,
    externalSubtitles
  });
});

app.get('/api/seek-point/:epId', async (req, res) => {
  const entry = cachedScan.episodeFileMap.get(req.params.epId);
  const target = Math.max(0, Number(req.query.target) || 0);
  if (!entry || !fs.existsSync(entry.filePath) || target <= 0.5) {
    return res.json({ target, actualStart: 0 });
  }
  const actualStart = await findKeyframeStartTime(entry.filePath, target);
  res.json({ target, actualStart });
});

app.post('/api/subtitles/:epId/upload', (req, res) => {
  const { epId } = req.params;
  const { filename, contentBase64 } = req.body || {};
  if (!filename || !contentBase64) {
    return res.status(400).json({ error: 'Archivo de subtítulo inválido.' });
  }

  const safeName = filename.replace(/[^a-zA-Z0-9._\- ()]/g, '_');
  const subId = `up-${Date.now()}`;
  const targetPath = path.join(UPLOADED_SUBS_DIR, `${epId}-${subId}-${safeName}`);

  const buffer = Buffer.from(contentBase64, 'base64');
  fs.writeFileSync(targetPath, buffer);

  if (!appState.uploadedSubs) appState.uploadedSubs = {};
  if (!appState.uploadedSubs[epId]) appState.uploadedSubs[epId] = [];

  const cleanLabel = `Cargado: ${path.parse(filename).name.slice(0, 34)}`;
  appState.uploadedSubs[epId].push({
    id: subId,
    title: cleanLabel,
    filePath: targetPath
  });
  saveState(appState);

  res.json({
    ok: true,
    added: { id: subId, title: cleanLabel }
  });
});

app.post('/api/settings', (req, res) => {
  const { addMediaDir, removeMediaDir } = req.body || {};

  if (addMediaDir && typeof addMediaDir === 'string') {
    const resolved = path.resolve(addMediaDir.trim());
    if (!fs.existsSync(resolved)) {
      return res.status(400).json({ error: `La carpeta o unidad no existe: ${resolved}` });
    }
    if (!appState.extraMediaDirs.includes(resolved) && resolved !== DEFAULT_MEDIA_DIR) {
      appState.extraMediaDirs.push(resolved);
    }
  }

  if (removeMediaDir && typeof removeMediaDir === 'string') {
    appState.extraMediaDirs = appState.extraMediaDirs.filter((d) => d !== removeMediaDir);
  }

  saveState(appState);
  refreshLibrary();

  res.json({
    ok: true,
    series: getMergedCatalog(),
    settings: {
      defaultMediaDir: DEFAULT_MEDIA_DIR,
      extraMediaDirs: appState.extraMediaDirs
    }
  });
});

app.post('/api/series', (req, res) => {
  const { title, mediaType = 'series', synopsis, category, poster, backdrop, episodes } =
    req.body || {};
  if (!title || !Array.isArray(episodes) || episodes.length === 0) {
    return res.status(400).json({ error: 'Ingresá un título y al menos una URL de video.' });
  }

  const seriesId = `custom-${Date.now()}`;
  const cleanPoster = poster?.trim() || DEFAULT_SVG_COVER;
  const cleanBackdrop = backdrop?.trim() || poster?.trim() || DEFAULT_SVG_COVER;

  const seasonsMap = new Map();
  episodes.forEach((ep, index) => {
    const sNum = parseInt(ep.seasonNumber || '1', 10) || 1;
    const eNum = parseInt(ep.episodeNumber || String(index + 1), 10) || index + 1;
    if (!seasonsMap.has(sNum)) seasonsMap.set(sNum, []);
    seasonsMap.get(sNum).push({
      id: `${seriesId}-s${sNum}e${eNum}-${index}`,
      seasonNumber: sNum,
      episodeNumber: eNum,
      title: ep.title?.trim() || (mediaType === 'movie' ? title.trim() : `Episodio ${eNum}`),
      isMovie: mediaType === 'movie',
      synopsis: ep.synopsis?.trim() || '',
      durationLabel: ep.durationLabel?.trim() || 'HD',
      thumbnail: cleanBackdrop,
      streamUrl: ep.streamUrl?.trim(),
      subtitleUrl: ep.subtitleUrl?.trim() || null
    });
  });

  const seasons = Array.from(seasonsMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([seasonNumber, eps]) => ({
      seasonNumber,
      title: mediaType === 'movie' ? 'Película Completa' : `Temporada ${seasonNumber}`,
      episodes: eps.sort((a, b) => a.episodeNumber - b.episodeNumber)
    }));

  const newSeries = {
    id: seriesId,
    mediaType,
    source: 'remote',
    title: title.trim(),
    tagline:
      mediaType === 'movie' ? 'Servidor Remoto' : `${episodes.length} episodio(s)`,
    synopsis: synopsis?.trim() || '',
    year: new Date().getFullYear(),
    rating: 'HD',
    categories: [category?.trim() || (mediaType === 'movie' ? 'Películas' : 'Series')],
    accentColor: '#14b8a6',
    isFeatured: false,
    channelName: title.trim(),
    channelViewers: 'Stream',
    poster: cleanPoster,
    backdrop: cleanBackdrop,
    seasons
  };

  appState.customSeries.unshift(newSeries);
  saveState(appState);

  res.json({ ok: true, series: getMergedCatalog(), created: newSeries });
});

app.put('/api/series/:id', (req, res) => {
  const { id } = req.params;
  const { title, mediaType, synopsis, poster, backdrop, categories } = req.body || {};

  const customIdx = appState.customSeries.findIndex((s) => s.id === id);
  if (customIdx !== -1) {
    appState.customSeries[customIdx] = {
      ...appState.customSeries[customIdx],
      ...(title ? { title } : {}),
      ...(mediaType ? { mediaType } : {}),
      ...(synopsis !== undefined ? { synopsis } : {}),
      ...(poster ? { poster } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(Array.isArray(categories) ? { categories } : {})
    };
  } else {
    appState.seriesOverrides[id] = {
      ...(appState.seriesOverrides[id] || {}),
      ...(title ? { title } : {}),
      ...(mediaType ? { mediaType } : {}),
      ...(synopsis !== undefined ? { synopsis } : {}),
      ...(poster ? { poster } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(Array.isArray(categories) ? { categories } : {})
    };
  }

  saveState(appState);
  res.json({ ok: true, series: getMergedCatalog() });
});

app.delete('/api/series/:id', (req, res) => {
  const { id } = req.params;
  appState.customSeries = appState.customSeries.filter((s) => s.id !== id);
  saveState(appState);
  res.json({ ok: true, series: getMergedCatalog() });
});

app.post('/api/progress', (req, res) => {
  const { seriesId, episodeId, currentTime, duration } = req.body || {};
  if (!seriesId || !episodeId) {
    return res.status(400).json({ error: 'seriesId y episodeId requeridos' });
  }

  appState.progress[episodeId] = {
    seriesId,
    episodeId,
    currentTime: Number(currentTime) || 0,
    duration: Number(duration) || 0,
    updatedAt: Date.now()
  };

  saveState(appState);
  res.json({ ok: true, progress: appState.progress[episodeId] });
});

app.delete('/api/progress/:episodeId', (req, res) => {
  const { episodeId } = req.params;
  if (appState.progress && appState.progress[episodeId]) {
    delete appState.progress[episodeId];
    saveState(appState);
  }
  res.json({ ok: true });
});

app.post('/api/favorites/:seriesId', (req, res) => {
  const { seriesId } = req.params;
  const set = new Set(appState.favorites || []);
  if (set.has(seriesId)) {
    set.delete(seriesId);
  } else {
    set.add(seriesId);
  }
  appState.favorites = Array.from(set);
  saveState(appState);
  res.json({ ok: true, favorites: appState.favorites });
});

app.get('/stream/:epId', async (req, res) => {
  if (
    (req.params.epId.startsWith('gdep-') || req.params.epId.startsWith('gdaud-')) &&
    cachedDrive.driveEpisodeMap.size === 0
  ) {
    await refreshDriveLibrary(false);
  }
  // Caso 1: Streaming desde Google Drive API v3 con bloques HTTP 206 Partial Content (3 MB en Vercel bajo el límite de 4.5 MB, 8 MB local)
  const driveEntry = cachedDrive.driveEpisodeMap.get(req.params.epId);
  if (driveEntry) {
    const cfg = getDriveConfig();
    if (!cfg.enabled) return res.status(503).send('Google Drive no configurado.');

    const forcedContentType = MIME_BY_EXT[driveEntry.ext] || driveEntry.mimeType || 'video/mp4';
    const totalSize = Number(driveEntry.size) || 0;

    if (req.method === 'HEAD' && totalSize > 0) {
      res.writeHead(200, {
        'Content-Type': forcedContentType,
        'Content-Length': totalSize,
        'Accept-Ranges': 'bytes'
      });
      return res.end();
    }

    const controller = new AbortController();
    req.on('close', () => controller.abort());

    try {
      const { headers, querySuffix } = await getDriveAuthHeadersAndQuery(cfg);

      // En Vercel Serverless el límite de respuesta por invocación es 4.5 MB -> bloques limpios de 3 MB (206 Partial Content)
      const CHUNK_SIZE = IS_VERCEL ? 3 * 1024 * 1024 : 32 * 1024 * 1024;
      if (req.headers.range && totalSize > 0) {
        const parts = req.headers.range.replace(/bytes=/, '').split('-');
        const start = Math.max(0, parseInt(parts[0], 10) || 0);
        const requestedEnd = parts[1] ? parseInt(parts[1], 10) : start + CHUNK_SIZE - 1;
        const end = Math.min(requestedEnd, start + CHUNK_SIZE - 1, totalSize - 1);

        if (start >= totalSize) {
          res.writeHead(416, { 'Content-Range': `bytes */${totalSize}` });
          return res.end();
        }
        headers.Range = `bytes=${start}-${end}`;
      } else if (req.headers.range) {
        const parts = req.headers.range.replace(/bytes=/, '').split('-');
        const start = Math.max(0, parseInt(parts[0], 10) || 0);
        const requestedEnd = parts[1] ? parseInt(parts[1], 10) : start + CHUNK_SIZE - 1;
        const end = Math.min(requestedEnd, start + CHUNK_SIZE - 1);
        headers.Range = `bytes=${start}-${end}`;
      } else if (totalSize > 0) {
        headers.Range = `bytes=0-${Math.min(CHUNK_SIZE - 1, totalSize - 1)}`;
      } else {
        headers.Range = `bytes=0-${CHUNK_SIZE - 1}`;
      }

      const driveUrl = `https://www.googleapis.com/drive/v3/files/${driveEntry.driveFileId}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true${querySuffix}`;
      const upstream = await fetch(driveUrl, { headers, signal: controller.signal });

      if (!upstream.ok && upstream.status !== 206) {
        const errBody = await upstream.text().catch(() => '');
        console.error(
          `❌ Google Drive stream error [${upstream.status}] para ${driveEntry.filename}:`,
          errBody.slice(0, 400)
        );
        return res.status(upstream.status).send(`Error Google Drive (${upstream.status})`);
      }

      const outHeaders = {
        'Content-Type': forcedContentType,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
      };
      if (upstream.headers.get('content-range')) {
        outHeaders['Content-Range'] = upstream.headers.get('content-range');
      }

      if (req.method === 'HEAD') {
        if (upstream.headers.get('content-length')) {
          outHeaders['Content-Length'] = upstream.headers.get('content-length');
        }
        res.writeHead(upstream.status, outHeaders);
        controller.abort();
        return res.end();
      }

      // En Vercel enviamos el bloque de 3 MB completo con Content-Length exacto (evita cortes de chunked encoding en Lambda)
      if (IS_VERCEL) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        outHeaders['Content-Length'] = String(buf.length);
        res.writeHead(upstream.status, outHeaders);
        return res.end(buf);
      }

      if (upstream.headers.get('content-length')) {
        outHeaders['Content-Length'] = upstream.headers.get('content-length');
      }
      res.writeHead(upstream.status, outHeaders);

      if (upstream.body) {
        const nodeStream = Readable.fromWeb(upstream.body);
        pipeline(nodeStream, res, () => {});
      } else {
        res.end();
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error(`❌ Excepción streaming Drive (${driveEntry.filename}):`, err.message);
        if (!res.headersSent) {
          res.status(502).send('Error de conexión con Google Drive');
        }
      }
    }
    return;
  }

  // Caso 2: Archivo local en disco
  const entry = cachedScan.episodeFileMap.get(req.params.epId);
  if (!entry || !fs.existsSync(entry.filePath)) {
    return res.status(404).send('Archivo de video no encontrado. Ejecutá un re-escaneo.');
  }

  const useRemux = req.query.remux === '1' || entry.requiresTranscode;

  if (useRemux) {
    const info = await probeMediaFile(entry.filePath);
    const startSec = Math.max(0, Number(req.query.start) || 0);
    const audioIdx = Math.max(0, parseInt(req.query.audio || '0', 10) || 0);
    const selectedAudio = info.audioTracks[audioIdx] || info.audioTracks[0];

    const args = ['-hide_banner', '-loglevel', 'error'];
    if (startSec > 0) {
      // -noaccurate_seek alinea el inicio del audio decodificado exactamente con el I-frame del video copiado (-c:v copy)
      args.push('-noaccurate_seek', '-ss', String(startSec));
    }
    args.push('-fflags', '+genpts', '-i', entry.filePath);
    args.push('-map', '0:v:0');
    if (selectedAudio) {
      args.push('-map', selectedAudio.streamId);
    } else {
      args.push('-map', '0:a:0?');
    }

    if (info.videoCodec === 'h264') {
      args.push('-c:v', 'copy');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-pix_fmt', 'yuv420p');
    }

    args.push(
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-af',
      'aresample=async=1',
      '-avoid_negative_ts',
      'make_zero',
      '-movflags',
      'frag_keyframe+empty_moov+default_base_moof',
      '-f',
      'mp4',
      'pipe:1'
    );

    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Cache-Control': 'no-store'
    });

    const ff = spawn(ffmpegPath, args);
    ff.stdout.pipe(res);

    req.on('close', () => {
      try {
        ff.kill('SIGKILL');
      } catch {
        // ignore
      }
    });
    return;
  }

  const stat = fs.statSync(entry.filePath);
  const fileSize = stat.size;
  const contentType = MIME_BY_EXT[entry.ext] || 'video/mp4';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1]
      ? parseInt(parts[1], 10)
      : Math.min(start + 4 * 1024 * 1024 - 1, fileSize - 1);

    if (start >= fileSize || end >= fileSize) {
      res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` });
      return res.end();
    }

    const chunkSize = end - start + 1;
    const fileStream = fs.createReadStream(entry.filePath, { start, end });

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType
    });

    fileStream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType
    });
    fs.createReadStream(entry.filePath).pipe(res);
  }
});

app.get('/subtitles/:epId', async (req, res) => {
  const { epId } = req.params;
  if (epId.startsWith('gdep-') && cachedDrive.driveEpisodeMap.size === 0) {
    await refreshDriveLibrary(false);
  }
  const entry = cachedScan.episodeFileMap.get(epId);
  const driveEntry = cachedDrive.driveEpisodeMap.get(epId);
  const startSec = Math.max(0, Number(req.query.start) || 0);
  const delaySec = Number(req.query.delay) || 0;

  if (req.query.extId) {
    // Subtítulo almacenado en Google Drive (.vtt o .srt)
    const driveSub = (driveEntry?.externalSubs || []).find((s) => s.id === req.query.extId);
    if (driveSub) {
      try {
        const cfg = getDriveConfig();
        const { headers, querySuffix } = await getDriveAuthHeadersAndQuery(cfg);
        const subUrl = `https://www.googleapis.com/drive/v3/files/${driveSub.driveFileId}?alt=media&supportsAllDrives=true${querySuffix}`;
        const upstream = await fetch(subUrl, { headers });
        if (!upstream.ok) return res.status(404).send('No se pudo leer subtítulo de Drive');
        const buf = Buffer.from(await upstream.arrayBuffer());
        const rawText = decodeSubtitleBuffer(buf);
        const vtt = convertSrtToVtt(rawText, { seekStartSec: startSec, delaySec });
        res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
        return res.send(vtt);
      } catch {
        return res.status(502).send('Error leyendo subtítulo de Google Drive');
      }
    }

    const uploadedList = appState.uploadedSubs?.[epId] || [];
    const extList = entry?.externalSubs || [];
    const found =
      uploadedList.find((u) => u.id === req.query.extId) ||
      extList.find((s) => s.id === req.query.extId);

    if (!found || !fs.existsSync(found.filePath)) {
      return res.status(404).send('Subtítulo externo no encontrado');
    }

    const rawText = decodeSubtitleBuffer(fs.readFileSync(found.filePath));
    const vtt = convertSrtToVtt(rawText, { seekStartSec: startSec, delaySec });
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    return res.send(vtt);
  }

  if (req.query.track !== undefined && entry && fs.existsSync(entry.filePath)) {
    const info = await probeMediaFile(entry.filePath);
    const trackIdx = parseInt(req.query.track, 10) || 0;
    const subTrack = info.subtitleTracks[trackIdx];
    if (!subTrack) {
      return res.status(404).send('Pista de subtítulo no encontrada');
    }

    const cachedVttPath = path.join(SUB_CACHE_DIR, `${epId}-track-${trackIdx}.vtt`);
    if (fs.existsSync(cachedVttPath)) {
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      return res.sendFile(cachedVttPath);
    }

    if (!activeExtractions.has(epId)) {
      const promise = new Promise((resolve) => {
        const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', entry.filePath];
        for (const st of info.subtitleTracks) {
          const outPath = path.join(SUB_CACHE_DIR, `${epId}-track-${st.index}.vtt`);
          args.push('-map', st.streamId, '-f', 'webvtt', outPath);
        }
        const ff = spawn(ffmpegPath, args);
        ff.on('close', () => {
          activeExtractions.delete(epId);
          resolve();
        });
        ff.on('error', () => {
          activeExtractions.delete(epId);
          resolve();
        });
      });
      activeExtractions.set(epId, promise);
    }

    await activeExtractions.get(epId);
    if (fs.existsSync(cachedVttPath)) {
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      return res.sendFile(cachedVttPath);
    }
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    return res.send('WEBVTT\n\n');
  }

  const firstExt = entry?.externalSubs?.[0];
  if (firstExt && fs.existsSync(firstExt.filePath)) {
    const rawText = decodeSubtitleBuffer(fs.readFileSync(firstExt.filePath));
    const vtt = convertSrtToVtt(rawText, { seekStartSec: startSec, delaySec });
    res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
    return res.send(vtt);
  }

  res.status(404).send('Subtítulo no encontrado');
});

// --- Captura real de fotograma HD del propio archivo de video (sin fotos de stock/mockup) ---
app.get('/posters/auto/:epId', async (req, res) => {
  const { epId } = req.params;
  const cachedThumb = path.join(THUMB_CACHE_DIR, `${epId}.jpg`);
  if (fs.existsSync(cachedThumb)) {
    return res.sendFile(cachedThumb);
  }

  const entry = cachedScan.episodeFileMap.get(epId);
  if (!entry || !fs.existsSync(entry.filePath)) {
    return res.status(404).send('Video no encontrado');
  }

  if (!activeThumbJobs.has(epId)) {
    const job = (async () => {
      const info = await probeMediaFile(entry.filePath);
      // Tomamos un fotograma real a los 3 minutos (o al 15% si dura menos) para evitar pantallas negras de inicio
      const captureSec = info.duration > 300 ? 180 : Math.max(5, Math.floor((info.duration || 30) * 0.15));
      await new Promise((resolve) => {
        const ff = spawn(ffmpegPath, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-ss',
          String(captureSec),
          '-i',
          entry.filePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=1280:-1',
          '-q:v',
          '3',
          cachedThumb
        ]);
        ff.on('close', resolve);
        ff.on('error', resolve);
      });
      activeThumbJobs.delete(epId);
    })();
    activeThumbJobs.set(epId, job);
  }

  await activeThumbJobs.get(epId);
  if (fs.existsSync(cachedThumb)) {
    return res.sendFile(cachedThumb);
  }
  res.status(404).send('No se pudo generar miniatura');
});

// --- Proxy de miniaturas HD y portadas desde Google Drive ---
app.get('/posters/drive/:imgKey', async (req, res) => {
  if (cachedDrive.driveImageMap.size === 0) {
    await refreshDriveLibrary(false);
  }
  const imgEntry = cachedDrive.driveImageMap.get(req.params.imgKey);
  if (!imgEntry) return res.status(404).send('Miniatura no encontrada');

  if (!imgEntry.driveFileId && imgEntry.thumbnailLink) {
    return res.redirect(302, imgEntry.thumbnailLink);
  }

  try {
    const cfg = getDriveConfig();
    const { headers, querySuffix } = await getDriveAuthHeadersAndQuery(cfg);
    const targetUrl = imgEntry.driveFileId
      ? `https://www.googleapis.com/drive/v3/files/${imgEntry.driveFileId}?alt=media&supportsAllDrives=true${querySuffix}`
      : imgEntry.thumbnailLink;

    const upstream = await fetch(targetUrl, imgEntry.driveFileId ? { headers } : {});
    if (!upstream.ok) return res.status(404).send('No se pudo cargar imagen de Drive');

    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.send(buf);
  } catch {
    res.status(502).send('Error cargando miniatura de Drive');
  }
});

app.get('/posters/:imgId', (req, res) => {
  const imgPath = cachedScan.imageFileMap.get(req.params.imgId);
  if (!imgPath || !fs.existsSync(imgPath)) {
    return res.status(404).send('Imagen no encontrada');
  }
  res.sendFile(imgPath);
});

const DIST_DIR = path.join(PROJECT_ROOT, 'dist');
const SRC_DIR = path.join(PROJECT_ROOT, 'src');

// Recompilar automáticamente el frontend si algún archivo en src/ es más nuevo que dist/index.html
function getLatestMtime(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let latest = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      latest = Math.max(latest, getLatestMtime(full));
    } else {
      latest = Math.max(latest, fs.statSync(full).mtimeMs);
    }
  }
  return latest;
}

function ensureFreshFrontendBuild() {
  if (IS_VERCEL) return;
  const distIndex = path.join(DIST_DIR, 'index.html');
  // En servidores en la nube (Render/Docker), el build ya se ejecutó en la fase de compilación:
  // jamás recompilar en el arranque para que el puerto abra en <100ms y nunca dé 502 Bad Gateway.
  if (
    fs.existsSync(distIndex) &&
    (process.env.RENDER || process.env.NODE_ENV === 'production' || process.env.LOCAL_MEDIA_ENABLED === 'false')
  ) {
    return;
  }

  const distMtime = fs.existsSync(distIndex) ? fs.statSync(distIndex).mtimeMs : 0;
  const srcMtime = getLatestMtime(SRC_DIR);

  if (srcMtime > distMtime) {
    console.log('⚡ Actualizando interfaz visual de SnowTV (compilando cambios nuevos)...');
    const brandScript = path.join(PROJECT_ROOT, 'scripts', 'prepare-brand-assets.mjs');
    if (fs.existsSync(brandScript)) {
      spawnSync(process.execPath, [brandScript], { cwd: PROJECT_ROOT, stdio: 'inherit' });
    }
    const viteBin = path.join(PROJECT_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    if (fs.existsSync(viteBin)) {
      spawnSync(process.execPath, [viteBin, 'build'], {
        cwd: PROJECT_ROOT,
        stdio: 'inherit'
      });
    }
  }
}

ensureFreshFrontendBuild();

if (fs.existsSync(DIST_DIR)) {
  app.use(
    express.static(DIST_DIR, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      }
    })
  );
  app.get('*', (req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/stream') ||
      req.path.startsWith('/subtitles') ||
      req.path.startsWith('/posters')
    ) {
      return next();
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

if (!IS_VERCEL) {
  app.listen(PORT, '0.0.0.0', () => {
    const lan = getLocalNetworkUrls(PORT);
    console.log(`\n====================================================`);
    console.log(`❄️  SnowTV Server activo en http://localhost:${PORT}`);
    if (lan.length > 0) {
      console.log(`📺 En tu Smart TV (misma red Wi-Fi): ${lan[0].url}`);
    }
    console.log(`💽 Unidad principal configurada: ${DEFAULT_MEDIA_DIR}`);
    console.log(`====================================================\n`);
  });
}

export default app;
