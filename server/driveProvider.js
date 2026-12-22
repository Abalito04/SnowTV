import crypto from 'node:crypto';
import path from 'node:path';
import {
  cleanMovieTitle,
  hasEpisodePattern,
  parseEpisodeFilename,
  parseSeasonFolderName,
  isMovieCollectionDir,
  isSeriesCollectionDir,
  isGenreCategoryDir,
  cleanCategoryLabel,
  buildExternalSubLabel
} from './scanner.js';

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mkv', '.m4v', '.ogg', '.mov']);
const AUDIO_EXTS = new Set(['.m4a', '.aac', '.mp3']);
const SUBTITLE_EXTS = new Set(['.srt', '.vtt']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const FOLDER_MIME = 'application/vnd.google-apps.folder';

let cachedServiceToken = { token: null, expiresAt: 0 };

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

// Genera token OAuth2 nativo para Cuenta de Servicio de Google (sin librerías externas pesadas)
async function getServiceAccountAccessToken(saJson) {
  if (cachedServiceToken.token && Date.now() < cachedServiceToken.expiresAt - 60000) {
    return cachedServiceToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: saJson.client_email,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    })
  );

  const signingInput = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  const signature = signer
    .sign(saJson.private_key, 'base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const jwt = `${signingInput}.${signature}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Error autenticando Service Account de Google Drive: ${errText}`);
  }

  const data = await res.json();
  cachedServiceToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000
  };
  return data.access_token;
}

export function getDriveConfig() {
  const rawFolder = (process.env.GOOGLE_DRIVE_FOLDER_ID || '').trim();
  // Permite pegar tanto el ID puro como el link completo de Google Drive
  const linkMatch = rawFolder.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  const folderId = linkMatch ? linkMatch[1] : rawFolder;

  const apiKey = (process.env.GOOGLE_DRIVE_API_KEY || '').trim();
  const streamBaseUrl = (process.env.STREAM_BASE_URL || '').trim().replace(/\/+$/, '');
  let serviceAccount = null;

  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    try {
      serviceAccount = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    } catch {
      serviceAccount = null;
    }
  }

  return {
    enabled: Boolean(folderId && (apiKey || serviceAccount)),
    folderId,
    apiKey,
    serviceAccount,
    streamBaseUrl
  };
}

export async function getDriveAuthHeadersAndQuery(config) {
  if (config.serviceAccount) {
    const token = await getServiceAccountAccessToken(config.serviceAccount);
    return {
      headers: { Authorization: `Bearer ${token}` },
      querySuffix: ''
    };
  }
  return {
    headers: {},
    querySuffix: `&key=${encodeURIComponent(config.apiKey)}`
  };
}

// Lista todos los archivos y subcarpetas dentro de una carpeta de Google Drive (paginando automáticamente)
async function listDriveFolder(folderId, config) {
  const { headers, querySuffix } = await getDriveAuthHeadersAndQuery(config);
  const items = [];
  let pageToken = '';

  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const fields = encodeURIComponent(
      'nextPageToken,files(id,name,mimeType,size,thumbnailLink,videoMediaMetadata)'
    );
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${tokenParam}${querySuffix}`;

    const res = await fetch(url, { headers });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Google Drive API error (${res.status}): ${txt}`);
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      items.push(...data.files);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return items;
}

function formatDurationLabel(seconds) {
  const totalMins = Math.round((Number(seconds) || 0) / 60);
  if (totalMins <= 0) return '';
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}min`;
  if (hrs > 0) return `${hrs}h`;
  return `${mins} min`;
}

function buildExternalAudioLabel(videoBase, audioFilename) {
  const audBase = path.parse(audioFilename).name;
  let suffix = audBase;
  if (audBase.toLowerCase().startsWith(videoBase.toLowerCase())) {
    suffix = audBase.slice(videoBase.length);
  }
  suffix = suffix
    .replace(/^[\s._\-]+/, '')
    .replace(/^audio[\s._\-]+/i, '')
    .replace(/[._]+/g, ' ')
    .trim();

  if (!suffix) return 'Audio Secundario';
  return suffix
    .replace(/\b(es|spa|esp|spanish)\b/i, 'Español')
    .replace(/\b(lat|latino)\b/i, 'Español Latino')
    .replace(/\b(en|eng|english)\b/i, 'Inglés')
    .replace(/\b(jp|jpn|jap|japanese)\b/i, 'Japonés')
    .trim();
}

// Devuelve true si el archivo auxiliar (audio/sub) pertenece a ESTE video y no a otro hermano de nombre más largo
// (ej: "Saga 2.audio.Inglés.m4a" pertenece a "Saga 2.mp4" y NO a "Saga.mp4")
function ownedByVideo(siblingFiles, videoFilename, auxBaseLower, allowExact = false) {
  const SEPS = ['.', ' ', '_', '-'];
  const matchLen = (videoName) => {
    const base = path.parse(videoName).name.toLowerCase();
    if (allowExact && auxBaseLower === base) return base.length;
    return SEPS.some((s) => auxBaseLower.startsWith(base + s)) ? base.length : -1;
  };

  const myLen = matchLen(videoFilename);
  if (myLen < 0) return false;

  for (const other of siblingFiles) {
    if (other.mimeType === FOLDER_MIME || other.name === videoFilename) continue;
    if (!VIDEO_EXTS.has(path.extname(other.name).toLowerCase())) continue;
    if (matchLen(other.name) > myLen) return false;
  }
  return true;
}

function findMatchingDriveAudios(
  siblingFiles,
  videoFilename,
  driveEpisodeMap,
  streamBaseUrl = '',
  singleMovieFolder = false
) {
  const videoBase = path.parse(videoFilename).name;
  const audios = [];

  for (const f of siblingFiles) {
    if (f.mimeType === FOLDER_MIME) continue;
    const ext = path.extname(f.name).toLowerCase();
    if (!AUDIO_EXTS.has(ext)) continue;
    const audBase = path.parse(f.name).name.toLowerCase();

    if (singleMovieFolder || ownedByVideo(siblingFiles, videoFilename, audBase)) {
      const audId = `gdaud-${f.id}`;
      driveEpisodeMap.set(audId, {
        driveFileId: f.id,
        filename: f.name,
        ext,
        mimeType: f.mimeType || 'audio/mp4',
        size: Number(f.size) || 0,
        duration: 0,
        externalSubs: [],
        externalAudios: []
      });

      audios.push({
        id: audId,
        driveFileId: f.id,
        filename: f.name,
        title: buildExternalAudioLabel(videoBase, f.name),
        streamUrl: `${streamBaseUrl}/stream/${audId}`
      });
    }
  }
  return audios;
}

function findMatchingDriveSubs(siblingFiles, videoFilename, singleMovieFolder = false) {
  const videoBase = path.parse(videoFilename).name;
  const subs = [];

  for (const f of siblingFiles) {
    if (f.mimeType === FOLDER_MIME) continue;
    const ext = path.extname(f.name).toLowerCase();
    if (!SUBTITLE_EXTS.has(ext)) continue;
    const subBase = path.parse(f.name).name.toLowerCase();

    if (singleMovieFolder || ownedByVideo(siblingFiles, videoFilename, subBase, true)) {
      subs.push({
        id: `gdsub-${f.id}`,
        driveFileId: f.id,
        filename: f.name,
        title: buildExternalSubLabel(videoBase, f.name)
      });
    }
  }
  return subs;
}

export async function scanGoogleDriveLibrary() {
  const config = getDriveConfig();
  if (!config.enabled) {
    return { seriesList: [], driveEpisodeMap: new Map(), driveImageMap: new Map() };
  }

  const seriesList = [];
  const driveEpisodeMap = new Map(); // epId -> { driveFileId, mimeType, size, duration, externalSubs }
  const driveImageMap = new Map(); // imgKey -> { driveFileId, thumbnailLink }

  const registerThumb = (file) => {
    const key = `gd-${file.id}`;
    if (file.thumbnailLink) {
      // Mejorar resolución de la miniatura automática de Google Drive (=s220 -> =s1280)
      const hiRes = file.thumbnailLink.replace(/=s\d+.*$/, '=s1280');
      driveImageMap.set(key, { thumbnailLink: hiRes, driveFileId: null });
      return `/posters/drive/${key}`;
    }
    return '';
  };

  const registerCustomImage = (file) => {
    const key = `gdimg-${file.id}`;
    driveImageMap.set(key, { driveFileId: file.id, thumbnailLink: null });
    return `/posters/drive/${key}`;
  };

  const addDriveMovie = (
    videoFile,
    siblingFiles,
    extraCategory = null,
    customImages = {},
    singleMovieFolder = false
  ) => {
    const ext = path.extname(videoFile.name).toLowerCase();
    const { title, year } = cleanMovieTitle(videoFile.name);
    const movieId = `gdmovie-${videoFile.id}`;
    const epId = `gdep-${videoFile.id}`;
    const durationSec = videoFile.videoMediaMetadata?.durationMillis
      ? Number(videoFile.videoMediaMetadata.durationMillis) / 1000
      : 0;
    const durationLabel = formatDurationLabel(durationSec);

    const externalSubs = findMatchingDriveSubs(siblingFiles, videoFile.name, singleMovieFolder);
    const externalAudios = findMatchingDriveAudios(
      siblingFiles,
      videoFile.name,
      driveEpisodeMap,
      config.streamBaseUrl,
      singleMovieFolder
    );

    driveEpisodeMap.set(epId, {
      driveFileId: videoFile.id,
      filename: videoFile.name,
      ext,
      mimeType: videoFile.mimeType || 'video/mp4',
      size: Number(videoFile.size) || 0,
      duration: durationSec,
      externalSubs,
      externalAudios
    });

    const autoThumb = registerThumb(videoFile);
    const poster = customImages.poster || autoThumb;
    const backdrop = customImages.backdrop || customImages.poster || autoThumb;

    const cleanCat = extraCategory ? cleanCategoryLabel(extraCategory) : null;
    const categories =
      cleanCat && cleanCat.toLowerCase() !== 'películas' && cleanCat.toLowerCase() !== 'peliculas'
        ? ['Películas', cleanCat]
        : ['Películas'];

    seriesList.push({
      id: movieId,
      mediaType: 'movie',
      source: 'gdrive',
      title,
      tagline: durationLabel,
      synopsis: '',
      year,
      rating: 'HD',
      durationSeconds: Math.round(durationSec),
      durationLabel,
      categories,
      accentColor: '#14b8a6',
      isFeatured: true,
      channelName: title,
      channelViewers: durationLabel,
      poster,
      backdrop,
      seasons: [
        {
          seasonNumber: 1,
          title: 'Película Completa',
          episodes: [
            {
              id: epId,
              seasonNumber: 1,
              episodeNumber: 1,
              title,
              filename: videoFile.name,
              isMovie: true,
              requiresTranscode: false,
              synopsis: '',
              durationSeconds: Math.round(durationSec),
              durationLabel,
              thumbnail: backdrop,
              streamUrl: `${config.streamBaseUrl}/stream/${epId}`,
              subtitleUrl:
                externalSubs.length > 0 ? `/subtitles/${epId}?extId=${externalSubs[0].id}` : null
            }
          ]
        }
      ]
    });
  };

  const scanDriveSeriesFolder = async (folder, mode = 'auto', extraCategory = null) => {
    const items = await listDriveFolder(folder.id, config);

    let posterUrl = null;
    let backdropUrl = null;

    for (const item of items) {
      if (item.mimeType === FOLDER_MIME) continue;
      const ext = path.extname(item.name).toLowerCase();
      if (IMAGE_EXTS.has(ext)) {
        const lower = path.parse(item.name).name.toLowerCase();
        const url = registerCustomImage(item);
        if (lower.includes('backdrop') || lower.includes('fanart') || lower.includes('banner')) {
          backdropUrl = url;
        } else if (lower.includes('poster') || lower.includes('cover') || !posterUrl) {
          posterUrl = url;
        }
      }
    }

    const directVideos = items
      .filter(
        (f) => f.mimeType !== FOLDER_MIME && VIDEO_EXTS.has(path.extname(f.name).toLowerCase())
      )
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const subFolders = items
      .filter((f) => f.mimeType === FOLDER_MIME && !f.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    if (
      mode !== 'series' &&
      subFolders.length === 0 &&
      directVideos.length === 1 &&
      !hasEpisodePattern(directVideos[0].name)
    ) {
      addDriveMovie(
        directVideos[0],
        items,
        extraCategory,
        { poster: posterUrl, backdrop: backdropUrl },
        true
      );
      return;
    }

    const hasSeasonDirs = subFolders.some((sf) => parseSeasonFolderName(sf.name) !== null);
    const episodeLikeCount = directVideos.filter((v) => hasEpisodePattern(v.name)).length;

    if (mode === 'auto' && !hasSeasonDirs && directVideos.length >= 2 && episodeLikeCount === 0) {
      for (const vf of directVideos) {
        addDriveMovie(vf, items, extraCategory || folder.name, {}, false);
      }
      for (const sf of subFolders) {
        await scanDriveSeriesFolder(sf, 'auto', extraCategory || folder.name);
      }
      return;
    }

    const episodesRaw = [];
    const seasonCustomTitles = new Map();

    const collectDriveEpisodes = (folderItems, explicitSeasonNum = null) => {
      const vids = folderItems
        .filter(
          (f) => f.mimeType !== FOLDER_MIME && VIDEO_EXTS.has(path.extname(f.name).toLowerCase())
        )
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        );

      vids.forEach((vf, idx) => {
        const ext = path.extname(vf.name).toLowerCase();
        const epId = `gdep-${vf.id}`;
        const parsed = parseEpisodeFilename(vf.name, explicitSeasonNum || 1, idx + 1);
        const seasonNum = explicitSeasonNum || parsed.seasonNumber || 1;
        const durationSec = vf.videoMediaMetadata?.durationMillis
          ? Number(vf.videoMediaMetadata.durationMillis) / 1000
          : 0;
        const durationLabel = formatDurationLabel(durationSec);
        const externalSubs = findMatchingDriveSubs(folderItems, vf.name, false);
        const externalAudios = findMatchingDriveAudios(
          folderItems,
          vf.name,
          driveEpisodeMap,
          config.streamBaseUrl,
          false
        );

        driveEpisodeMap.set(epId, {
          driveFileId: vf.id,
          filename: vf.name,
          ext,
          mimeType: vf.mimeType || 'video/mp4',
          size: Number(vf.size) || 0,
          duration: durationSec,
          externalSubs,
          externalAudios
        });

        const thumb = registerThumb(vf);

        episodesRaw.push({
          id: epId,
          seasonNumber: seasonNum,
          episodeNumber: parsed.episodeNumber,
          title: parsed.title,
          filename: vf.name,
          requiresTranscode: false,
          synopsis: '',
          durationSeconds: Math.round(durationSec),
          durationLabel,
          thumbnail: thumb || backdropUrl || posterUrl,
          streamUrl: `${config.streamBaseUrl}/stream/${epId}`,
          subtitleUrl:
            externalSubs.length > 0 ? `/subtitles/${epId}?extId=${externalSubs[0].id}` : null
        });
      });
    };

    collectDriveEpisodes(items, null);

    for (let i = 0; i < subFolders.length; i++) {
      const sf = subFolders[i];
      const detectedSeason = parseSeasonFolderName(sf.name) || i + 1;
      if (!/^(?:temporada|season|temp|t|s)\s*\d{1,2}$/i.test(sf.name.trim())) {
        seasonCustomTitles.set(detectedSeason, sf.name.trim());
      }
      const subItems = await listDriveFolder(sf.id, config);
      collectDriveEpisodes(subItems, detectedSeason);
    }

    if (episodesRaw.length === 0) return;

    const seasonsMap = new Map();
    for (const ep of episodesRaw) {
      if (!seasonsMap.has(ep.seasonNumber)) seasonsMap.set(ep.seasonNumber, []);
      seasonsMap.get(ep.seasonNumber).push(ep);
    }

    const seasons = Array.from(seasonsMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([seasonNumber, eps]) => ({
        seasonNumber,
        title: seasonCustomTitles.get(seasonNumber) || `Temporada ${seasonNumber}`,
        episodes: eps.sort((a, b) => a.episodeNumber - b.episodeNumber)
      }));

    const firstThumb = seasons[0]?.episodes[0]?.thumbnail || '';
    const cleanCat = extraCategory ? cleanCategoryLabel(extraCategory) : null;
    const defaultCats =
      cleanCat && cleanCat.toLowerCase() !== 'series' ? ['Series', cleanCat] : ['Series'];

    seriesList.push({
      id: `gdseries-${folder.id}`,
      mediaType: 'series',
      source: 'gdrive',
      title: folder.name,
      tagline: `Google Drive • ${episodesRaw.length} episodio(s)`,
      synopsis: '',
      year: new Date().getFullYear(),
      rating: 'HD',
      categories: defaultCats,
      accentColor: '#00e676',
      isFeatured: false,
      channelName: folder.name,
      channelViewers: `${episodesRaw.length} eps`,
      poster: posterUrl || firstThumb,
      backdrop: backdropUrl || posterUrl || firstThumb,
      seasons
    });
  };

  const scanDriveMovieCollection = async (folderId, categoryLabel = null, strictMoviesOnly = false) => {
    const items = await listDriveFolder(folderId, config);

    for (const item of items) {
      if (item.mimeType !== FOLDER_MIME && VIDEO_EXTS.has(path.extname(item.name).toLowerCase())) {
        addDriveMovie(item, items, categoryLabel, {}, false);
      } else if (item.mimeType === FOLDER_MIME && !item.name.startsWith('.')) {
        if (!strictMoviesOnly && isSeriesCollectionDir(item.name)) {
          await scanDriveSeriesCollection(item.id, categoryLabel || cleanCategoryLabel(item.name));
        } else if (isMovieCollectionDir(item.name)) {
          await scanDriveMovieCollection(item.id, categoryLabel || cleanCategoryLabel(item.name), true);
        } else if (strictMoviesOnly || isGenreCategoryDir(item.name)) {
          await scanDriveMovieCollection(item.id, item.name, true);
        } else {
          await scanDriveSeriesFolder(item, 'auto', categoryLabel);
        }
      }
    }
  };

  const scanDriveSeriesCollection = async (folderId, categoryLabel = null) => {
    const items = await listDriveFolder(folderId, config);
    for (const item of items) {
      if (item.mimeType === FOLDER_MIME && !item.name.startsWith('.')) {
        if (isGenreCategoryDir(item.name)) {
          await scanDriveSeriesCollection(item.id, item.name);
        } else {
          await scanDriveSeriesFolder(item, 'series', categoryLabel);
        }
      }
    }
  };

  // Escanear raíz de la carpeta de Google Drive
  const rootItems = await listDriveFolder(config.folderId, config);

  for (const item of rootItems) {
    if (item.mimeType !== FOLDER_MIME && VIDEO_EXTS.has(path.extname(item.name).toLowerCase())) {
      addDriveMovie(item, rootItems, null, {}, false);
    } else if (item.mimeType === FOLDER_MIME && !item.name.startsWith('.')) {
      const rawName = item.name.trim();
      if (isMovieCollectionDir(rawName)) {
        const subCat = cleanCategoryLabel(rawName);
        await scanDriveMovieCollection(item.id, subCat || null, true);
      } else if (isSeriesCollectionDir(rawName)) {
        const subCat = cleanCategoryLabel(rawName);
        await scanDriveSeriesCollection(item.id, subCat || null);
      } else if (isGenreCategoryDir(rawName)) {
        await scanDriveMovieCollection(item.id, rawName, false);
      } else {
        await scanDriveSeriesFolder(item, 'auto', null);
      }
    }
  }

  return { seriesList, driveEpisodeMap, driveImageMap };
}
