import { spawn } from 'node:child_process';
import ffmpegPath from 'ffmpeg-static';

const probeCache = new Map();

export function probeMediaFile(filePath) {
  if (probeCache.has(filePath)) {
    return Promise.resolve(probeCache.get(filePath));
  }

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, ['-hide_banner', '-i', filePath]);
    let stderr = '';

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('close', () => {
      let duration = 0;
      const durMatch = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2})\.(\d{2})/);
      if (durMatch) {
        duration =
          parseInt(durMatch[1], 10) * 3600 +
          parseInt(durMatch[2], 10) * 60 +
          parseInt(durMatch[3], 10) +
          parseInt(durMatch[4], 10) / 100;
      }

      let videoCodec = 'h264';
      const vMatch = stderr.match(/Stream #\d+:\d+.*?: Video:\s*([a-zA-Z0-9_]+)/);
      if (vMatch) {
        videoCodec = vMatch[1].toLowerCase();
      }

      const audioTracks = [];
      const subtitleTracks = [];

      // Separar bloques por cada Stream #0:X
      const lines = stderr.split(/\r?\n/);
      let currentTrack = null;

      for (const line of lines) {
        const streamMatch = line.match(
          /^\s*Stream #(\d+:\d+)(?:\[0x[0-9a-fA-F]+\])?(?:\(([a-zA-Z]{2,3})\))?:\s*(Audio|Subtitle):\s*([a-zA-Z0-9_]+)/
        );
        if (streamMatch) {
          const [, streamId, lang = 'und', kind, codec] = streamMatch;
          if (kind === 'Audio') {
            currentTrack = {
              type: 'audio',
              index: audioTracks.length,
              streamId,
              lang,
              codec: codec.toLowerCase(),
              title: null
            };
            audioTracks.push(currentTrack);
          } else if (kind === 'Subtitle') {
            const subCodec = codec.toLowerCase();
            // Solo pistas de texto convertibles a WebVTT (subrip/srt, ass, ssa, webvtt, mov_text)
            if (['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text'].includes(subCodec)) {
              currentTrack = {
                type: 'subtitle',
                index: subtitleTracks.length,
                streamId,
                lang,
                codec: subCodec,
                title: null
              };
              subtitleTracks.push(currentTrack);
            } else {
              currentTrack = null;
            }
          }
          continue;
        }

        if (currentTrack) {
          const titleMatch = line.match(/^\s*title\s*:\s*(.+)$/i);
          if (titleMatch && !currentTrack.title) {
            currentTrack.title = titleMatch[1].trim();
          }
          // En .mp4 el nombre de la pista suele venir en handler_name (ignorar los genéricos)
          const handlerMatch = line.match(/^\s*handler_name\s*:\s*(.+)$/i);
          if (
            handlerMatch &&
            !currentTrack.title &&
            !/sound\s*handler|sound\s*media|core\s*media|subtitle\s*handler|text\s*handler|video\s*handler|isom|iso\s*media/i.test(
              handlerMatch[1]
            )
          ) {
            currentTrack.title = handlerMatch[1].trim();
          }
          if (/^\s*Stream #/.test(line)) {
            currentTrack = null;
          }
        }
      }

      // Asignar nombres amigables si no traen etiqueta title
      const LANG_NAMES = { spa: 'Español', lat: 'Latino', eng: 'Inglés', jpn: 'Japonés', por: 'Portugués' };
      audioTracks.forEach((t, idx) => {
        if (!t.title) {
          t.title = `${LANG_NAMES[t.lang] || `Pista ${idx + 1}`} (${t.codec.toUpperCase()})`;
        }
      });
      subtitleTracks.forEach((t, idx) => {
        if (!t.title) {
          t.title = LANG_NAMES[t.lang] || `Subtítulo ${idx + 1}`;
        }
        if (t.codec === 'ass' || t.codec === 'ssa') {
          t.title = `${t.title} (ASS)`;
        }
      });

      const incompatibleAudio = audioTracks.some((a) =>
        ['ac3', 'eac3', 'dts', 'truehd', 'mlp', 'flac'].includes(a.codec)
      );
      const isMkvOrAvi = /\.(mkv|avi)$/i.test(filePath);

      const info = {
        duration,
        videoCodec,
        audioTracks,
        subtitleTracks,
        needsRemux: isMkvOrAvi || incompatibleAudio || audioTracks.length > 1
      };

      probeCache.set(filePath, info);
      resolve(info);
    });

    proc.on('error', () => {
      resolve({
        duration: 0,
        videoCodec: 'h264',
        audioTracks: [],
        subtitleTracks: [],
        needsRemux: /\.(mkv|avi)$/i.test(filePath)
      });
    });
  });
}

/**
 * Encuentra el segundo exacto (pts_time) del fotograma clave (I-frame) desde donde FFmpeg
 * arranca con `-noaccurate_seek -ss <targetSec>`, garantizando sincronización exacta con los subtítulos.
 */
export function findKeyframeStartTime(filePath, targetSec) {
  const sec = Math.max(0, Number(targetSec) || 0);
  if (sec <= 0.5) return Promise.resolve(0);

  return new Promise((resolve) => {
    const proc = spawn(ffmpegPath, [
      '-hide_banner',
      '-noaccurate_seek',
      '-ss',
      String(sec),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-copyts',
      '-vf',
      'showinfo',
      '-an',
      '-sn',
      '-f',
      'null',
      '-'
    ]);

    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    proc.on('close', () => {
      const match = stderr.match(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/);
      if (match) {
        const pts = parseFloat(match[1]);
        if (Number.isFinite(pts) && pts >= 0) {
          return resolve(pts);
        }
      }
      resolve(sec);
    });

    proc.on('error', () => resolve(sec));
  });
}

export { ffmpegPath };
