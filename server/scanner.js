import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mkv', '.m4v', '.ogg', '.mov', '.avi']);
const SUBTITLE_EXTS = new Set(['.srt', '.vtt']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

const SYSTEM_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'found.000',
  'recovery',
  'msocache',
  'config.msi'
]);

const SUBS_FOLDER_NAMES = new Set(['subs', 'sub', 'subtitles', 'subtitulos', 'subtítulos']);

export function isMovieCollectionDir(name) {
  return /^(pelis?|pel[ií]culas?|movies?|films?|cine)\b/i.test(name.trim());
}

export function isSeriesCollectionDir(name) {
  return /^(series?|tv(\s*shows?)?|novelas?)\b/i.test(name.trim());
}

// Nombres típicos de carpetas de Género / Categoría (ej: E:\Anime, E:\Ciencia Ficción, E:\Fantasía)
const GENRE_FOLDER_REGEX =
  /^(anime|animes|acci[oó]n|aventura|aventuras|ciencia\s*ficci[oó]n|sci[\s-]*fi|comedia|comedias|drama|dramas|fantas[ií]a|terror|horror|suspenso|thriller|romance|documentales?|infantil|ni[ñn]os|animaci[oó]n|cl[aá]sicos?|superh[eé]roes?|marvel|dc|sagas?|policial|crimen|guerra|musical|western)$/i;

export function isGenreCategoryDir(name) {
  return GENRE_FOLDER_REGEX.test(name.trim());
}

export function cleanCategoryLabel(folderName) {
  return folderName
    .replace(/^(pelis?|pel[ií]culas?|series?)\s+(de\s+)?/i, '')
    .trim();
}

function hashId(prefix, input) {
  const hash = crypto
    .createHash('md5')
    .update(input.replace(/\\/g, '/').toLowerCase())
    .digest('hex')
    .slice(0, 10);
  return `${prefix}-${hash}`;
}

export function cleanMovieTitle(filename) {
  const rawBase = path.parse(filename).name;
  let year = null;
  const yearMatch = rawBase.match(/(?:^|[\s._([\-])((?:19|20)\d{2})(?:[\s._)\]\-]|$)/);
  if (yearMatch) {
    year = parseInt(yearMatch[1], 10);
  }

  let cleaned = rawBase
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?!(?:19|20)\d{2}\))[^)]*\)/g, ' ')
    .replace(
      /\b(1080p|720p|2160p|4k|uhd|hdr|bluray|brrip|web-dl|webrip|hdrip|dvdrip|x264|x265|h264|h265|hevc|aac|ac3|eac3|dts|dual|latino|spanish|castellano|subtitulado|remux|proper|repack)\b.*/i,
      ''
    )
    .replace(/[._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    cleaned = rawBase.replace(/[._]+/g, ' ').trim();
  }

  return {
    title: cleaned,
    year: year || new Date().getFullYear()
  };
}

function stripBracketNoise(str) {
  return str
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:1080p|720p|480p|2160p|4k|bd|bluray|web-?dl|webrip|x264|x265|hevc|latino|dual|sub|esp)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Detecta si un archivo tiene numeración explícita de capítulo de serie (S01E02, 1x02, Cap 3, Ep 04, 01 - Piloto, Anime - 07 [BD])
export function hasEpisodePattern(filename) {
  const base = stripBracketNoise(path.parse(filename).name);
  return (
    /[sS]\d{1,2}\s*[eE]\d{1,3}/.test(base) ||
    /\b\d{1,2}x\d{1,3}\b/i.test(base) ||
    /\b(?:ep(?:isodio)?|cap(?:[ií]tulo)?)\s*\d{1,3}\b/i.test(base) ||
    /^(?:e|ep)?\d{1,3}\s*[-._]\s*\S+/i.test(base) ||
    /\s-\s*(?:0\d|[1-9]\d{1,2})(?:v\d)?$/i.test(base)
  );
}

export function parseEpisodeFilename(filename, defaultSeason = 1, fallbackIndex = 1) {
  const base = stripBracketNoise(path.parse(filename).name);

  let match = base.match(/[sS](\d{1,2})\s*[eE](\d{1,3})/);
  if (match) {
    const cleanTitle = base
      .replace(match[0], '')
      .replace(/^[\s\-_.]+|[\s\-_.]+$/g, '')
      .replace(/[._]/g, ' ')
      .trim();
    return {
      seasonNumber: parseInt(match[1], 10),
      episodeNumber: parseInt(match[2], 10),
      title: cleanTitle || `Episodio ${parseInt(match[2], 10)}`
    };
  }

  match = base.match(/(\d{1,2})x(\d{1,3})/i);
  if (match) {
    const cleanTitle = base
      .replace(match[0], '')
      .replace(/^[\s\-_.]+|[\s\-_.]+$/g, '')
      .replace(/[._]/g, ' ')
      .trim();
    return {
      seasonNumber: parseInt(match[1], 10),
      episodeNumber: parseInt(match[2], 10),
      title: cleanTitle || `Episodio ${parseInt(match[2], 10)}`
    };
  }

  // Formato clásico de Anime: "Fullmetal Alchemist - Brotherhood - 14" -> Episodio 14
  match = base.match(/^(.+?)\s+-\s+(\d{1,3})(?:v\d)?$/i);
  if (match) {
    const epNum = parseInt(match[2], 10);
    return {
      seasonNumber: defaultSeason,
      episodeNumber: epNum,
      title: `Episodio ${epNum}`
    };
  }

  match =
    base.match(/(?:ep(?:isodio)?|cap(?:[ií]tulo)?|e)\s*(\d{1,3})/i) ||
    base.match(/^(\d{1,3})(?:[\s\-_.]+|$)/);
  if (match) {
    const epNum = parseInt(match[1], 10);
    const cleanTitle = base
      .replace(match[0], '')
      .replace(/^[\s\-_.]+|[\s\-_.]+$/g, '')
      .replace(/[._]/g, ' ')
      .trim();
    return {
      seasonNumber: defaultSeason,
      episodeNumber: epNum,
      title: cleanTitle || `Episodio ${epNum}`
    };
  }

  return {
    seasonNumber: defaultSeason,
    episodeNumber: fallbackIndex,
    title: base.replace(/[._]/g, ' ').trim() || `Episodio ${fallbackIndex}`
  };
}

export function parseSeasonFolderName(folderName) {
  const match = folderName.match(/^(?:temporada|season|temp|t|s)\s*(\d{1,2})\b/i);
  if (match) return parseInt(match[1], 10);
  return null;
}

export function buildExternalSubLabel(videoBase, subFilename) {
  const subBase = path.parse(subFilename).name;
  let suffix = subBase;
  if (subBase.toLowerCase().startsWith(videoBase.toLowerCase())) {
    suffix = subBase.slice(videoBase.length).replace(/^[\s._\-]+/, '');
  }
  if (!suffix) return `SRT Externo (${path.extname(subFilename).replace('.', '').toUpperCase()})`;
  const pretty = suffix
    .replace(/\b(es|spa|esp|spanish)\b/i, 'Español')
    .replace(/\b(lat|latino)\b/i, 'Latino')
    .replace(/\b(en|eng|english)\b/i, 'Inglés')
    .replace(/\b(forced|forzado|forzados)\b/i, 'Forzados')
    .replace(/[._]+/g, ' ')
    .trim();
  return `SRT: ${pretty}`;
}

function findAllExternalSubtitles(siblingEntries, folderPath, videoFilename, singleMovieFolder = false) {
  const results = [];
  const videoBase = path.parse(videoFilename).name;
  const lowerVideoBase = videoBase.toLowerCase();

  const checkFile = (fileName, dirPath) => {
    const ext = path.extname(fileName).toLowerCase();
    if (!SUBTITLE_EXTS.has(ext)) return;
    const subBase = path.parse(fileName).name.toLowerCase();
    if (
      singleMovieFolder ||
      subBase === lowerVideoBase ||
      subBase.startsWith(lowerVideoBase + '.') ||
      subBase.startsWith(lowerVideoBase + ' ') ||
      subBase.startsWith(lowerVideoBase + '_') ||
      subBase.startsWith(lowerVideoBase + '-')
    ) {
      results.push({
        id: hashId('extsub', path.join(dirPath, fileName)),
        filePath: path.join(dirPath, fileName),
        filename: fileName,
        title: buildExternalSubLabel(videoBase, fileName)
      });
    }
  };

  for (const entry of siblingEntries) {
    if (entry.isFile()) {
      checkFile(entry.name, folderPath);
    } else if (entry.isDirectory() && SUBS_FOLDER_NAMES.has(entry.name.toLowerCase())) {
      const subsDir = path.join(folderPath, entry.name);
      try {
        const subFiles = fs.readdirSync(subsDir, { withFileTypes: true });
        for (const sf of subFiles) {
          if (sf.isFile()) checkFile(sf.name, subsDir);
        }
      } catch {
        // ignore
      }
    }
  }

  return results;
}

export function scanMediaDirectories(directories = []) {
  const seriesList = [];
  const episodeFileMap = new Map();
  const imageFileMap = new Map();

  const addStandaloneMovie = (
    fullVideoPath,
    siblingEntries,
    folderPath,
    customImages = {},
    singleMovieFolder = false,
    extraCategory = null
  ) => {
    const filename = path.basename(fullVideoPath);
    const ext = path.extname(filename).toLowerCase();
    const movieId = hashId('movie', fullVideoPath);
    const epId = hashId('ep', fullVideoPath);
    const { title, year } = cleanMovieTitle(filename);
    const externalSubs = findAllExternalSubtitles(
      siblingEntries,
      folderPath,
      filename,
      singleMovieFolder
    );

    const requiresTranscode = ext === '.mkv' || ext === '.avi';
    episodeFileMap.set(epId, {
      filePath: fullVideoPath,
      externalSubs,
      ext,
      requiresTranscode
    });

    const autoThumb = `/posters/auto/${epId}`;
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
      source: 'local',
      folderPath: fullVideoPath,
      title,
      tagline: '',
      synopsis: '',
      year,
      rating: 'HD',
      durationLabel: '',
      categories,
      accentColor: '#14b8a6',
      isFeatured: true,
      channelName: title,
      channelViewers: '',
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
              filename,
              isMovie: true,
              requiresTranscode,
              synopsis: '',
              durationLabel: '',
              thumbnail: backdrop,
              streamUrl: `/stream/${epId}`,
              subtitleUrl:
                externalSubs.length > 0 ? `/subtitles/${epId}?extId=${externalSubs[0].id}` : null
            }
          ]
        }
      ]
    });
  };

  // Escanea una carpeta específica que representa 1 Serie (o 1 Película en su propia subcarpeta)
  const scanSingleTitleFolder = (folderPath, folderName, mode = 'auto', extraCategory = null) => {
    let subEntries = [];
    try {
      subEntries = fs.readdirSync(folderPath, { withFileTypes: true });
    } catch {
      return;
    }

    let posterUrl = null;
    let backdropUrl = null;
    let infoJson = {};

    for (const item of subEntries) {
      if (!item.isFile()) continue;
      const ext = path.extname(item.name).toLowerCase();
      const lowerName = path.parse(item.name).name.toLowerCase();
      if (item.name.toLowerCase() === 'info.json') {
        try {
          infoJson = JSON.parse(fs.readFileSync(path.join(folderPath, item.name), 'utf-8'));
        } catch {
          infoJson = {};
        }
      } else if (IMAGE_EXTS.has(ext)) {
        const fullImgPath = path.join(folderPath, item.name);
        const imgId = hashId('img', fullImgPath);
        imageFileMap.set(imgId, fullImgPath);
        if (
          lowerName.includes('backdrop') ||
          lowerName.includes('fanart') ||
          lowerName.includes('banner')
        ) {
          backdropUrl = `/posters/${imgId}`;
        } else if (lowerName.includes('poster') || lowerName.includes('cover') || !posterUrl) {
          posterUrl = `/posters/${imgId}`;
        }
      }
    }

    const directVideos = subEntries
      .filter((f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    const subFolders = subEntries
      .filter(
        (e) =>
          e.isDirectory() &&
          !e.name.startsWith('.') &&
          !SYSTEM_DIRS.has(e.name.toLowerCase()) &&
          !SUBS_FOLDER_NAMES.has(e.name.toLowerCase())
      )
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    // Si tiene 1 solo video sin carpetas de temporada ni numeración S01E01 -> es 1 Película en su carpeta
    if (
      mode !== 'series' &&
      subFolders.length === 0 &&
      directVideos.length === 1 &&
      !hasEpisodePattern(directVideos[0].name)
    ) {
      addStandaloneMovie(
        path.join(folderPath, directVideos[0].name),
        subEntries,
        folderPath,
        { poster: posterUrl, backdrop: backdropUrl },
        true,
        extraCategory
      );
      return;
    }

    // Si estamos en modo 'auto' (ej: una carpeta suelta en E:\ como E:\Fantasía o E:\Sagas):
    // Verificamos si realmente parece una Serie (tiene carpetas "Temporada X" o archivos con numeración de capítulo)
    const hasSeasonDirs = subFolders.some((sf) => parseSeasonFolderName(sf.name) !== null);
    const episodeLikeCount = directVideos.filter((v) => hasEpisodePattern(v.name)).length;

    if (
      mode === 'auto' &&
      !infoJson.mediaType &&
      !hasSeasonDirs &&
      directVideos.length >= 2 &&
      episodeLikeCount === 0
    ) {
      // Son varias películas sueltas agrupadas en una carpeta de categoría/género (ej: E:\Fantasía\*.mkv)!
      for (const vf of directVideos) {
        addStandaloneMovie(
          path.join(folderPath, vf.name),
          subEntries,
          folderPath,
          {},
          false,
          extraCategory || folderName
        );
      }
      for (const sf of subFolders) {
        scanSingleTitleFolder(path.join(folderPath, sf.name), sf.name, 'auto', extraCategory || folderName);
      }
      return;
    }

    // Caso Serie con temporadas / episodios
    const seriesId = hashId('local', folderPath);
    const episodesRaw = [];

    const collectVideosInFolder = (targetFolder, explicitSeasonNum = null) => {
      let folderItems = [];
      try {
        folderItems = fs.readdirSync(targetFolder, { withFileTypes: true });
      } catch {
        return;
      }

      const videoFiles = folderItems
        .filter((f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase()))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
        );

      videoFiles.forEach((vf, idx) => {
        const fullVideoPath = path.join(targetFolder, vf.name);
        const ext = path.extname(vf.name).toLowerCase();
        const epId = hashId('ep', fullVideoPath);
        const parsed = parseEpisodeFilename(vf.name, explicitSeasonNum || 1, idx + 1);
        const seasonNum = explicitSeasonNum || parsed.seasonNumber || 1;
        const externalSubs = findAllExternalSubtitles(folderItems, targetFolder, vf.name, false);
        const requiresTranscode = ext === '.mkv' || ext === '.avi';

        episodeFileMap.set(epId, {
          filePath: fullVideoPath,
          externalSubs,
          ext,
          requiresTranscode
        });

        const epAutoThumb = `/posters/auto/${epId}`;

        episodesRaw.push({
          id: epId,
          seasonNumber: seasonNum,
          episodeNumber: parsed.episodeNumber,
          title: parsed.title,
          filename: vf.name,
          requiresTranscode,
          synopsis: '',
          durationLabel: '',
          thumbnail: epAutoThumb,
          streamUrl: `/stream/${epId}`,
          subtitleUrl:
            externalSubs.length > 0 ? `/subtitles/${epId}?extId=${externalSubs[0].id}` : null
        });
      });
    };

    const seasonCustomTitles = new Map();
    collectVideosInFolder(folderPath, null);
    subFolders.forEach((sf, sfIdx) => {
      const detectedSeason = parseSeasonFolderName(sf.name) || sfIdx + 1;
      // Si la carpeta tiene nombre extra (ej: "Temporada 1 - Arco Shibuya"), conservarlo
      if (!/^(?:temporada|season|temp|t|s)\s*\d{1,2}$/i.test(sf.name.trim())) {
        seasonCustomTitles.set(detectedSeason, sf.name.trim());
      }
      collectVideosInFolder(path.join(folderPath, sf.name), detectedSeason);
    });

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

    const firstEpThumb = `/posters/auto/${seasons[0].episodes[0].id}`;
    const cleanCat = extraCategory ? cleanCategoryLabel(extraCategory) : null;
    const defaultCats =
      cleanCat && cleanCat.toLowerCase() !== 'series' ? ['Series', cleanCat] : ['Series'];

    seriesList.push({
      id: seriesId,
      mediaType: 'series',
      source: 'local',
      folderPath,
      title: infoJson.title || folderName,
      tagline: infoJson.tagline || `${episodesRaw.length} episodio(s)`,
      synopsis: infoJson.synopsis || `${folderPath} (${episodesRaw.length} episodios)`,
      year: infoJson.year || new Date().getFullYear(),
      rating: infoJson.rating || 'HD',
      categories: infoJson.categories || defaultCats,
      accentColor: infoJson.accentColor || '#00e5ff',
      isFeatured: Boolean(infoJson.isFeatured),
      channelName: infoJson.title || folderName,
      channelViewers: `${episodesRaw.length} eps`,
      poster: infoJson.poster || posterUrl || firstEpThumb,
      backdrop: infoJson.backdrop || backdropUrl || posterUrl || firstEpThumb,
      seasons
    });
  };

  // Escanea una carpeta de Colección de Películas (100% Películas: ej. E:\Peliculas\Anime\*.mkv)
  const scanMovieCollectionFolder = (collectionPath, categoryLabel = null, strictMoviesOnly = false) => {
    let items = [];
    try {
      items = fs.readdirSync(collectionPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const item of items) {
      if (item.isFile() && VIDEO_EXTS.has(path.extname(item.name).toLowerCase())) {
        addStandaloneMovie(
          path.join(collectionPath, item.name),
          items,
          collectionPath,
          {},
          false,
          categoryLabel
        );
      } else if (
        item.isDirectory() &&
        !item.name.startsWith('.') &&
        !SYSTEM_DIRS.has(item.name.toLowerCase()) &&
        !SUBS_FOLDER_NAMES.has(item.name.toLowerCase())
      ) {
        const childPath = path.join(collectionPath, item.name);
        if (strictMoviesOnly || isGenreCategoryDir(item.name)) {
          // Dentro de E:\Peliculas\<Subcarpeta>, toda subcarpeta funciona como Categoría de películas
          // (salvo que la subcarpeta tenga el mismo nombre que el único archivo de la película)
          let childEntries = [];
          try {
            childEntries = fs.readdirSync(childPath, { withFileTypes: true });
          } catch {
            continue;
          }
          const childVideos = childEntries.filter(
            (f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase())
          );
          const childDirs = childEntries.filter(
            (d) =>
              d.isDirectory() &&
              !d.name.startsWith('.') &&
              !SUBS_FOLDER_NAMES.has(d.name.toLowerCase())
          );

          if (
            childDirs.length === 0 &&
            childVideos.length === 1 &&
            cleanMovieTitle(childVideos[0].name).title.toLowerCase() ===
              cleanMovieTitle(item.name).title.toLowerCase()
          ) {
            scanSingleTitleFolder(childPath, item.name, 'movie', categoryLabel);
          } else {
            scanMovieCollectionFolder(childPath, item.name, true);
          }
        } else {
          scanSingleTitleFolder(childPath, item.name, 'auto', categoryLabel);
        }
      }
    }
  };

  // Escanea E:\Series (soporta E:\Series\Breaking Bad\... y también E:\Series\Anime\Naruto\...)
  const scanSeriesCollectionFolder = (collectionPath, categoryLabel = null) => {
    let items = [];
    try {
      items = fs.readdirSync(collectionPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const item of items) {
      if (
        item.isDirectory() &&
        !item.name.startsWith('.') &&
        !SYSTEM_DIRS.has(item.name.toLowerCase()) &&
        !SUBS_FOLDER_NAMES.has(item.name.toLowerCase())
      ) {
        const childPath = path.join(collectionPath, item.name);
        let childEntries = [];
        try {
          childEntries = fs.readdirSync(childPath, { withFileTypes: true });
        } catch {
          continue;
        }
        const directVids = childEntries.filter(
          (f) => f.isFile() && VIDEO_EXTS.has(path.extname(f.name).toLowerCase())
        );
        const subDirs = childEntries.filter(
          (d) =>
            d.isDirectory() &&
            !d.name.startsWith('.') &&
            !SUBS_FOLDER_NAMES.has(d.name.toLowerCase())
        );
        const hasSeasonSubdirs = subDirs.some((d) => parseSeasonFolderName(d.name) !== null);

        // Si no tiene videos directos ni carpetas "Temporada X", pero sí tiene subcarpetas (ej: E:\Series\Anime\Naruto) -> es una Categoría de Series!
        if (isGenreCategoryDir(item.name) || (directVids.length === 0 && subDirs.length > 0 && !hasSeasonSubdirs)) {
          scanSeriesCollectionFolder(childPath, item.name);
        } else {
          scanSingleTitleFolder(childPath, item.name, 'series', categoryLabel);
        }
      }
    }
  };

  for (const rawDir of directories) {
    if (!rawDir) continue;
    const rootDir = path.resolve(rawDir);
    if (!fs.existsSync(rootDir)) continue;

    let entries = [];
    try {
      entries = fs.readdirSync(rootDir, { withFileTypes: true });
    } catch {
      continue;
    }

    // 1. Videos sueltos en la raíz de E:\ -> Películas
    const rootVideos = entries
      .filter((e) => e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

    for (const vf of rootVideos) {
      addStandaloneMovie(path.join(rootDir, vf.name), entries, rootDir, {}, false, null);
    }

    // 2. Subcarpetas en la raíz de E:\
    const subDirs = entries.filter(
      (e) =>
        e.isDirectory() &&
        !e.name.startsWith('.') &&
        !SYSTEM_DIRS.has(e.name.toLowerCase()) &&
        !SUBS_FOLDER_NAMES.has(e.name.toLowerCase())
    );

    for (const dirEntry of subDirs) {
      const subPath = path.join(rootDir, dirEntry.name);
      const rawName = dirEntry.name.trim();

      if (isMovieCollectionDir(rawName)) {
        // Ej: E:\Peliculas, E:\Pelis Anime, E:\Pelis Terror
        const subCat = cleanCategoryLabel(rawName);
        scanMovieCollectionFolder(subPath, subCat || null, true);
      } else if (isSeriesCollectionDir(rawName)) {
        // Ej: E:\Series, E:\Series Anime
        const subCat = cleanCategoryLabel(rawName);
        scanSeriesCollectionFolder(subPath, subCat || null);
      } else if (isGenreCategoryDir(rawName)) {
        // Ej: E:\Anime, E:\Ciencia Ficción, E:\Fantasía
        // Archivos sueltos adentro -> Películas de esa categoría; subcarpetas con temporadas -> Series de esa categoría
        scanMovieCollectionFolder(subPath, rawName);
      } else {
        // Cualquier otra carpeta en E:\ -> auto-detecta si es Serie (tiene S01E01 / Temporada 1) o carpeta de Películas
        scanSingleTitleFolder(subPath, rawName, 'auto', null);
      }
    }
  }

  return { seriesList, episodeFileMap, imageFileMap };
}

export function decodeSubtitleBuffer(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.slice(3).toString('utf-8');
  }
  const utf8Text = buffer.toString('utf-8');
  if (utf8Text.includes('\uFFFD')) {
    return new TextDecoder('windows-1252').decode(buffer);
  }
  return utf8Text;
}

function parseTimestampSec(hms, ms) {
  const [h, m, s] = hms.split(':').map(Number);
  return h * 3600 + m * 60 + s + Number(ms) / 1000;
}

function formatVttTimestamp(totalSec) {
  const clamped = Math.max(0, totalSec);
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const millis = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}.${String(Math.min(999, millis)).padStart(3, '0')}`;
}

export function convertSrtToVtt(rawContent, { seekStartSec = 0, delaySec = 0 } = {}) {
  const normalized = rawContent.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const body = normalized.replace(/^WEBVTT[^\n]*\n+/, '');
  const totalShift = delaySec - seekStartSec;

  const adjusted = body.replace(
    /(\d{2}:\d{2}:\d{2})[,.](\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2})[,.](\d{3})/g,
    (_full, sHms, sMs, eHms, eMs) => {
      const start = parseTimestampSec(sHms, sMs) + totalShift;
      const end = parseTimestampSec(eHms, eMs) + totalShift;
      return `${formatVttTimestamp(start)} --> ${formatVttTimestamp(Math.max(start + 0.1, end))}`;
    }
  );

  return `WEBVTT\n\n${adjusted}`;
}
