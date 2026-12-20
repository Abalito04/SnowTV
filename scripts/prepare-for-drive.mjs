import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { probeMediaFile, ffmpegPath } from '../server/mediaProbe.js';

/**
 * Convierte películas/capítulos .mkv de E:\ a .mp4 (video copiado intacto + audio AAC estéreo)
 * y extrae sus pistas de subtítulos internos a .vtt para subirlas a Google Drive y reproducirlas
 * 24/7 en Smart TV y Celular SIN necesidad de tener la PC prendida ni gastar CPU en un servidor.
 *
 * Uso: node scripts/prepare-for-drive.mjs "E:\" "E:\ParaSubirADrive"
 */

const SOURCE_DIR = path.resolve(process.argv[2] || 'E:\\');
const OUTPUT_DIR = path.resolve(process.argv[3] || 'E:\\SnowTV_ParaDrive');

const VIDEO_EXTS = new Set(['.mkv', '.avi', '.mp4', '.m4v', '.webm']);
const IGNORE_DIRS = new Set([
  '$recycle.bin',
  'system volume information',
  'snowtv_paradrive',
  'found.000'
]);

function walkVideos(dir, rel = '') {
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const nextRel = rel ? path.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.') || IGNORE_DIRS.has(entry.name.toLowerCase())) continue;
      results.push(...walkVideos(full, nextRel));
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (VIDEO_EXTS.has(ext)) {
        results.push({ full, rel: nextRel, ext });
      }
    }
  }
  return results;
}

async function run() {
  console.log(`\n❄️  SnowTV — Preparador de archivos para Google Drive (5 TB)`);
  console.log(`📂 Origen : ${SOURCE_DIR}`);
  console.log(`☁️  Destino: ${OUTPUT_DIR}\n`);

  const files = walkVideos(SOURCE_DIR);
  if (files.length === 0) {
    console.log('No se encontraron videos en la carpeta origen.');
    return;
  }

  console.log(`Se encontraron ${files.length} archivo(s) de video.\n`);

  for (let i = 0; i < files.length; i++) {
    const item = files[i];
    const parsed = path.parse(item.rel);
    const targetDir = path.join(OUTPUT_DIR, parsed.dir);
    fs.mkdirSync(targetDir, { recursive: true });

    const outMp4 = path.join(targetDir, `${parsed.name}.mp4`);
    if (fs.existsSync(outMp4)) {
      console.log(`[${i + 1}/${files.length}] ⏭️  Ya existe, saltando: ${parsed.name}.mp4`);
      continue;
    }

    console.log(`[${i + 1}/${files.length}] 🎬 Procesando: ${item.rel}`);
    const info = await probeMediaFile(item.full);

    // 1. Elegir Español/Latino como pista principal del .mp4 (si existe) y separar las demás pistas como .audio.<Idioma>.m4a
    const spaIdx = info.audioTracks.findIndex((t) => {
      const lang = (t.lang || '').toLowerCase();
      const title = (t.title || '').toLowerCase();
      return (
        lang === 'spa' ||
        lang === 'es' ||
        lang === 'lat' ||
        title.includes('latino') ||
        title.includes('español') ||
        title.includes('castellano')
      );
    });
    const primaryIdx = spaIdx >= 0 ? spaIdx : 0;

    const args = ['-hide_banner', '-loglevel', 'warning', '-stats', '-y', '-i', item.full, '-map', '0:v:0'];

    if (info.audioTracks.length > 0) {
      args.push('-map', info.audioTracks[primaryIdx].streamId);
    } else {
      args.push('-map', '0:a:0?');
    }

    if (info.videoCodec === 'h264') {
      args.push('-c:v', 'copy');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p');
    }

    args.push('-c:a', 'aac', '-ac', '2', '-b:a', '192k', '-movflags', '+faststart', outMp4);

    const res = spawnSync(ffmpegPath, args, { stdio: 'inherit' });
    if (res.status !== 0) {
      console.error(`❌ Error convirtiendo ${item.rel}`);
      continue;
    }

    // 1b. Separar pistas de audio secundarias a .m4a al lado del .mp4
    if (info.audioTracks.length > 1) {
      info.audioTracks.forEach((track, idx) => {
        if (idx === primaryIdx) return;
        const cleanTag = (track.title || `Pista_${idx + 1}`)
          .replace(/\((?:ac3|eac3|dts|aac|truehd|flac|mp3|opus|vorbis|pcm)[^)]*\)/gi, '')
          .replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ _-]/g, '')
          .trim()
          .replace(/\s+/g, '_') || `Pista_${idx + 1}`;
        const outM4a = path.join(targetDir, `${parsed.name}.audio.${cleanTag}.m4a`);
        spawnSync(
          ffmpegPath,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-y',
            '-i',
            item.full,
            '-vn',
            '-map',
            track.streamId,
            '-c:a',
            'aac',
            '-ac',
            '2',
            '-b:a',
            '160k',
            '-movflags',
            '+faststart',
            outM4a
          ],
          { stdio: 'inherit' }
        );
      });
    }

    // 2. Extraer subtítulos internos de texto a archivos .vtt al lado del .mp4
    if (info.subtitleTracks.length > 0) {
      const subArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-i', item.full];
      for (const st of info.subtitleTracks) {
        const safeSubTag = st.title.replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ_-]/g, '_');
        const subOut = path.join(targetDir, `${parsed.name}.${safeSubTag}.vtt`);
        subArgs.push('-map', st.streamId, '-f', 'webvtt', subOut);
      }
      spawnSync(ffmpegPath, subArgs, { stdio: 'inherit' });
    }

    console.log(`✅ Listo: ${parsed.name}.mp4\n`);
  }

  console.log(`\n🎉 ¡Proceso terminado! Subí la carpeta "${OUTPUT_DIR}" a tu Google Drive.`);
}

run();
