import fs from 'node:fs';
import path from 'node:path';

/**
 * Motor inteligente de metadatos para SnowTV:
 * Busca automáticamente portadas oficiales (verticales), banners 16:9 HD, sinopsis en español y año real.
 * Orden de fuentes:
 *  1. TMDB API v3 (si está configurada TMDB_API_KEY) -> mejor calidad 16:9 + póster + sinopsis en español
 *  2. iTunes Search API (Argentina/Latino, sin API Key) -> póster oficial de estudio + sinopsis en español + año
 *  3. AniList GraphQL (sin API Key) -> póster + banner panorámico 16:9 oficial para Anime
 *  4. TVMaze API (sin API Key) -> póster oficial para Series
 */

const memoryCache = new Map();
let cacheFilePath = null;

export function initMetadataCache(dataDir) {
  cacheFilePath = path.join(dataDir, 'metadata_cache.json');
  if (fs.existsSync(cacheFilePath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(cacheFilePath, 'utf-8'));
      for (const [k, v] of Object.entries(raw)) {
        memoryCache.set(k, v);
      }
    } catch {
      // ignorar caché corrupta
    }
  }
}

function persistMetadataCache() {
  if (!cacheFilePath) return;
  try {
    const obj = Object.fromEntries(memoryCache.entries());
    fs.writeFileSync(cacheFilePath, JSON.stringify(obj, null, 2), 'utf-8');
  } catch {
    // ignorar en entornos read-only
  }
}

function normalizeQueryTitle(rawTitle) {
  return (rawTitle || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(hd|full\s*hd|4k|1080p|720p|dual|latino|castellano|sub|subtitulado|extendida|extended)\b/gi, ' ')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripHtml(text = '') {
  return text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// 1. TMDB API v3 (Opcional si existe TMDB_API_KEY)
async function searchTmdb(title, mediaType) {
  const apiKey = (process.env.TMDB_API_KEY || '').trim();
  if (!apiKey) return null;

  const endpoint = mediaType === 'movie' ? 'movie' : 'tv';
  const q = encodeURIComponent(title);

  for (const lang of ['es-MX', 'es-ES', 'en-US']) {
    const data = await fetchJsonWithTimeout(
      `https://api.themoviedb.org/3/search/${endpoint}?api_key=${encodeURIComponent(
        apiKey
      )}&query=${q}&language=${lang}&include_adult=false`
    );
    const hit = data?.results?.[0];
    if (hit && (hit.poster_path || hit.backdrop_path)) {
      const dateStr = hit.release_date || hit.first_air_date || '';
      return {
        poster: hit.poster_path ? `https://image.tmdb.org/t/p/w780${hit.poster_path}` : null,
        backdrop: hit.backdrop_path ? `https://image.tmdb.org/t/p/w1280${hit.backdrop_path}` : null,
        synopsis: hit.overview || '',
        year: dateStr ? parseInt(dateStr.slice(0, 4), 10) : null,
        source: 'tmdb'
      };
    }
  }
  return null;
}

// 2. AniList GraphQL (Gratis sin API Key — devuelve póster vertical + banner 16:9 oficial para Anime)
async function searchAniList(title) {
  const query = `
    query ($search: String) {
      Media(search: $search, type: ANIME) {
        title { romaji english native }
        seasonYear
        coverImage { extraLarge large }
        bannerImage
      }
    }
  `;
  const data = await fetchJsonWithTimeout('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query, variables: { search: title } })
  });

  const media = data?.data?.Media;
  if (!media) return null;

  return {
    poster: media.coverImage?.extraLarge || media.coverImage?.large || null,
    backdrop: media.bannerImage || null,
    synopsis: '',
    year: media.seasonYear || null,
    source: 'anilist'
  };
}

// 3. Apple iTunes Search API (Gratis sin API Key — soporta títulos en español de Argentina/Latinoamérica!)
async function searchItunes(title, mediaType) {
  const mediaParam = mediaType === 'movie' ? 'movie' : 'tvShow';
  const entityParam = mediaType === 'movie' ? 'movie' : 'tvSeason';
  const q = encodeURIComponent(title);

  for (const [country, lang] of [
    ['ar', 'es_ar'],
    ['mx', 'es_mx'],
    ['us', 'es_es']
  ]) {
    const data = await fetchJsonWithTimeout(
      `https://itunes.apple.com/search?term=${q}&media=${mediaParam}&entity=${entityParam}&country=${country}&lang=${lang}&limit=5`
    );
    const results = data?.results || [];
    if (results.length === 0) continue;

    // Priorizar el resultado que mejor coincida con el título buscado
    const lowerQ = title.toLowerCase();
    const hit =
      results.find((r) => (r.trackName || r.collectionName || '').toLowerCase().includes(lowerQ)) ||
      results[0];

    const rawArt = hit.artworkUrl100 || hit.artworkUrl60;
    const hiResPoster = rawArt ? rawArt.replace(/\d+x\d+bb/, '800x1200bb') : null;
    const year = hit.releaseDate ? parseInt(hit.releaseDate.slice(0, 4), 10) : null;

    if (hiResPoster) {
      return {
        poster: hiResPoster,
        backdrop: null,
        synopsis: hit.longDescription || hit.shortDescription || '',
        year,
        source: 'itunes'
      };
    }
  }
  return null;
}

// 4. TVMaze API (Gratis sin API Key — excelente para Series)
async function searchTvMaze(title) {
  const data = await fetchJsonWithTimeout(
    `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(title)}`
  );
  if (!data) return null;
  const poster = data.image?.original || data.image?.medium || null;
  const year = data.premiered ? parseInt(data.premiered.slice(0, 4), 10) : null;
  return {
    poster,
    backdrop: null,
    synopsis: stripHtml(data.summary || ''),
    year,
    source: 'tvmaze'
  };
}

export async function lookupSmartMetadata(item) {
  const cleanTitle = normalizeQueryTitle(item.title);
  if (!cleanTitle) return null;

  const cacheKey = `${item.mediaType || 'movie'}:${cleanTitle.toLowerCase()}`;
  if (memoryCache.has(cacheKey)) {
    return memoryCache.get(cacheKey);
  }

  let result = null;
  const isAnime = (item.categories || []).some((c) => /anime/i.test(c));

  // Paso 1: TMDB (si el usuario configuró TMDB_API_KEY)
  result = await searchTmdb(cleanTitle, item.mediaType);

  // Paso 2: Si no hubo TMDB, combinamos iTunes (en español) + AniList (banners 16:9 de anime) o TVMaze (series)
  if (!result) {
    const itunesRes = await searchItunes(cleanTitle, item.mediaType);

    if (isAnime) {
      // Probar también con la primera parte del título si tiene guion (ej: "Chainsaw Man - Arco de Reze" -> "Chainsaw Man")
      const mainPart = cleanTitle.split(/\s+[-:]\s+/)[0] || cleanTitle;
      const aniRes = (await searchAniList(cleanTitle)) || (mainPart !== cleanTitle ? await searchAniList(mainPart) : null);

      if (itunesRes || aniRes) {
        result = {
          poster: itunesRes?.poster || aniRes?.poster || null,
          backdrop: aniRes?.backdrop || null,
          synopsis: itunesRes?.synopsis || '',
          year: itunesRes?.year || aniRes?.year || null,
          source: aniRes ? 'anilist+itunes' : 'itunes'
        };
      }
    } else if (item.mediaType === 'series') {
      const tvRes = await searchTvMaze(cleanTitle);
      if (itunesRes || tvRes) {
        result = {
          poster: itunesRes?.poster || tvRes?.poster || null,
          backdrop: null,
          synopsis: itunesRes?.synopsis || tvRes?.synopsis || '',
          year: itunesRes?.year || tvRes?.year || null,
          source: itunesRes ? 'itunes' : 'tvmaze'
        };
      }
    } else if (itunesRes) {
      result = itunesRes;
    } else {
      // Último intento: quizás es un anime que no estaba dentro de la carpeta "Anime"
      const aniFallback = await searchAniList(cleanTitle);
      if (aniFallback) result = aniFallback;
    }
  }

  // Guardar en caché (incluso si fue null para no repetir búsquedas fallidas en cada request)
  const finalRecord = result || { notFound: true, checkedAt: Date.now() };
  memoryCache.set(cacheKey, finalRecord);
  persistMetadataCache();
  return finalRecord;
}

/**
 * Enriquece una lista de títulos en paralelo controlado (sin bloquear ni saturar APIs).
 */
export async function enrichCatalogItems(items = []) {
  const BATCH_SIZE = 4;
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const batch = items.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map((item) => lookupSmartMetadata(item)));
  }
}

export function getCachedMetadataForItem(item) {
  const cleanTitle = normalizeQueryTitle(item.title);
  if (!cleanTitle) return null;
  const cacheKey = `${item.mediaType || 'movie'}:${cleanTitle.toLowerCase()}`;
  const hit = memoryCache.get(cacheKey);
  if (!hit || hit.notFound) return null;
  return hit;
}
