import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { probeMediaFile, ffmpegPath } from '../server/mediaProbe.js';
import {
  decodeSubtitleBuffer,
  convertSrtToVtt,
  buildExternalSubLabel
} from '../server/scanner.js';

const PORT = 3055;
const VIDEO_EXTS = new Set(['.mkv', '.avi', '.mp4', '.m4v', '.mov', '.webm']);
const SUB_EXTS = new Set(['.srt', '.vtt']);

const defaultE = 'E:\\SnowTV_ParaDrive';
let outputDir = fs.existsSync('E:\\')
  ? defaultE
  : path.join(os.homedir(), 'Desktop', 'SnowTV_ParaDrive');

// Cola en memoria: id -> item
const items = new Map();
let nextId = 1;
let activeJob = { running: false, currentId: null, proc: null, cancelRequested: false };

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatDuration(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s <= 0) return '—';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${m}min`;
  return `${m} min`;
}

function detectPreferredSpanishIdx(audioTracks = []) {
  const idx = audioTracks.findIndex((t) => {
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
  return idx >= 0 ? idx : 0;
}

function findExternalSubFiles(videoFullPath) {
  const dir = path.dirname(videoFullPath);
  const base = path.parse(videoFullPath).name;
  const lowerBase = base.toLowerCase();
  const found = [];

  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      const ext = path.extname(e.name).toLowerCase();
      if (!SUB_EXTS.has(ext)) continue;
      const subBase = path.parse(e.name).name.toLowerCase();
      if (
        subBase === lowerBase ||
        subBase.startsWith(lowerBase + '.') ||
        subBase.startsWith(lowerBase + ' ') ||
        subBase.startsWith(lowerBase + '_') ||
        subBase.startsWith(lowerBase + '-')
      ) {
        found.push({
          fullPath: path.join(dir, e.name),
          filename: e.name,
          label: buildExternalSubLabel(base, e.name)
        });
      }
    }
  } catch {
    // ignore
  }
  return found;
}

async function addVideoFile(fullPath, relativeSubdir = '') {
  const resolved = path.resolve(fullPath);
  if (!fs.existsSync(resolved)) return null;
  const ext = path.extname(resolved).toLowerCase();
  if (!VIDEO_EXTS.has(ext)) return null;

  // Evitar duplicar el mismo archivo si ya está en la lista
  for (const existing of items.values()) {
    if (existing.fullPath.toLowerCase() === resolved.toLowerCase()) {
      return existing;
    }
  }

  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(resolved).size;
  } catch {
    sizeBytes = 0;
  }

  const info = await probeMediaFile(resolved);
  const extSubs = findExternalSubFiles(resolved);
  const id = String(nextId++);

  const item = {
    id,
    fullPath: resolved,
    filename: path.basename(resolved),
    relativeSubdir,
    sizeLabel: formatBytes(sizeBytes),
    duration: info.duration || 0,
    durationLabel: formatDuration(info.duration),
    videoCodec: (info.videoCodec || 'h264').toUpperCase(),
    fastCopy: (info.videoCodec || '').toLowerCase() === 'h264',
    audioTracks: info.audioTracks || [],
    selectedAudioIdx: detectPreferredSpanishIdx(info.audioTracks || []),
    subtitleTracks: info.subtitleTracks || [],
    externalSubs: extSubs,
    selected: true,
    status: 'pending', // pending | converting | done | skipped | error
    progress: 0,
    speed: '',
    message: ''
  };

  items.set(id, item);
  return item;
}

function walkFolderVideos(rootFolder, sub = '') {
  const current = sub ? path.join(rootFolder, sub) : rootFolder;
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) {
      out.push(...walkFolderVideos(rootFolder, sub ? path.join(sub, e.name) : e.name));
    } else if (e.isFile() && VIDEO_EXTS.has(path.extname(e.name).toLowerCase())) {
      out.push({ fullPath: path.join(current, e.name), relDir: sub });
    }
  }
  return out;
}

function runPowerShellPicker(psScript) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        resolve(lines);
      }
    );
  });
}

function cleanAudioTag(rawTitle = '', fallbackIdx = 1) {
  const withoutCodec = rawTitle
    .replace(/\((?:ac3|eac3|dts|aac|truehd|flac|mp3|opus|vorbis|pcm)[^)]*\)/gi, '')
    .replace(/\b(?:5\.1|7\.1|2\.0|stereo|surround)\b/gi, '')
    .trim();
  const base = withoutCodec || `Pista_${fallbackIdx}`;
  return base
    .replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ _-]/g, '')
    .trim()
    .replace(/\s+/g, '_');
}

function convertSingleItem(
  item,
  { overwrite = false, separateExtraAudio = true, onlyAudioM4a = false } = {}
) {
  return new Promise((resolve) => {
    const baseName = path.parse(item.filename).name;
    const targetFolder = item.relativeSubdir
      ? path.join(outputDir, item.relativeSubdir)
      : outputDir;

    fs.mkdirSync(targetFolder, { recursive: true });
    const outMp4 = path.join(targetFolder, `${baseName}.mp4`);

    // Modo ultrarrápido: solo extraer los .m4a de pistas secundarias para .MP4 que ya fueron convertidos y subidos a Google Drive.
    // En un .MP4 ya subido a Drive, el navegador reproduce siempre la pista 0 (idx === 0), así que extraemos todas las pistas idx > 0!
    if (onlyAudioM4a) {
      (async () => {
        const isAlreadyMp4 = path.extname(item.fullPath).toLowerCase() === '.mp4';
        const extraAudios = isAlreadyMp4
          ? item.audioTracks.filter((_, idx) => idx > 0)
          : item.audioTracks.filter((_, idx) => idx !== item.selectedAudioIdx);

        if (extraAudios.length === 0) {
          item.status = 'skipped';
          item.progress = 100;
          item.message = 'Tiene 1 sola pista de audio adentro (no hay pistas extra para separar)';
          return resolve();
        }

        item.status = 'converting';
        item.progress = 15;
        const usedTags = new Set();

        for (let aIdx = 0; aIdx < extraAudios.length; aIdx++) {
          if (activeJob.cancelRequested) break;
          const track = extraAudios[aIdx];
          let tag = cleanAudioTag(track.title, aIdx + 2);
          if (usedTags.has(tag.toLowerCase())) tag = `${tag}_${aIdx + 2}`;
          usedTags.add(tag.toLowerCase());

          const outM4a = path.join(targetFolder, `${baseName}.audio.${tag}.m4a`);
          if (!overwrite && fs.existsSync(outM4a)) continue;

          item.progress = Math.round(((aIdx + 0.5) / extraAudios.length) * 100);
          item.message = `Extrayendo pista secundaria (${track.title}) a .m4a...`;

          const audioCodecArgs =
            track.codec === 'aac'
              ? ['-c:a', 'copy']
              : ['-c:a', 'aac', '-ac', '2', '-b:a', '160k'];

          await new Promise((resAud) => {
            const audProc = spawn(ffmpegPath, [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              item.fullPath,
              '-vn',
              '-map',
              track.streamId,
              ...audioCodecArgs,
              '-movflags',
              '+faststart',
              outM4a
            ]);
            activeJob.proc = audProc;
            audProc.on('close', resAud);
            audProc.on('error', resAud);
          });
        }

        activeJob.proc = null;
        item.status = 'done';
        item.progress = 100;
        item.message = '¡Audios .M4A listos! Subí solo los .m4a a Drive en la misma carpeta de tus .mp4';
        resolve();
      })();
      return;
    }

    if (!overwrite && fs.existsSync(outMp4)) {
      item.status = 'skipped';
      item.progress = 100;
      item.message = 'Ya existía en destino (saltado)';
      return resolve();
    }

    item.status = 'converting';
    item.progress = 1;
    item.speed = '';
    item.message = 'Convirtiendo video y audio...';

    const args = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostats',
      '-progress',
      'pipe:1',
      '-y',
      '-i',
      item.fullPath,
      '-map',
      '0:v:0'
    ];

    if (item.audioTracks.length > 0) {
      const primary = item.audioTracks[item.selectedAudioIdx] || item.audioTracks[0];
      args.push('-map', primary.streamId);
    } else {
      args.push('-map', '0:a:0?');
    }

    if (item.fastCopy) {
      args.push('-c:v', 'copy');
    } else {
      args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p');
    }

    args.push(
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-b:a',
      '192k',
      '-disposition:a:0',
      'default',
      '-movflags',
      '+faststart',
      outMp4
    );

    const proc = spawn(ffmpegPath, args);
    activeJob.proc = proc;

    let stdoutBuf = '';
    let stderrBuf = '';

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = parseInt(line.split('=')[1], 10);
          if (Number.isFinite(us) && item.duration > 0) {
            const sec = us / 1_000_000;
            item.progress = Math.max(1, Math.min(98, Math.round((sec / item.duration) * 100)));
          }
        } else if (line.startsWith('speed=')) {
          item.speed = line.split('=')[1].trim();
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });

    proc.on('close', async (code) => {
      activeJob.proc = null;

      if (activeJob.cancelRequested) {
        try {
          if (fs.existsSync(outMp4)) fs.unlinkSync(outMp4);
        } catch {
          // ignore
        }
        item.status = 'pending';
        item.progress = 0;
        item.speed = '';
        item.message = 'Cancelado';
        return resolve();
      }

      if (code !== 0) {
        item.status = 'error';
        item.message = stderrBuf.slice(0, 160) || `Error FFmpeg (código ${code})`;
        return resolve();
      }

      // Separar pistas de audio secundarias en archivos .m4a independientes para poder cambiar de idioma en SnowTV + Google Drive
      const extraAudios = separateExtraAudio
        ? item.audioTracks.filter((_, idx) => idx !== item.selectedAudioIdx)
        : [];

      if (extraAudios.length > 0) {
        const usedTags = new Set();
        for (let aIdx = 0; aIdx < extraAudios.length; aIdx++) {
          if (activeJob.cancelRequested) break;
          const track = extraAudios[aIdx];
          let tag = cleanAudioTag(track.title, aIdx + 2);
          if (usedTags.has(tag.toLowerCase())) {
            tag = `${tag}_${aIdx + 2}`;
          }
          usedTags.add(tag.toLowerCase());

          item.progress = 98;
          item.message = `Separando pista de audio extra (${track.title}) a .m4a...`;
          const outM4a = path.join(targetFolder, `${baseName}.audio.${tag}.m4a`);

          await new Promise((resAud) => {
            const audProc = spawn(ffmpegPath, [
              '-hide_banner',
              '-loglevel',
              'error',
              '-y',
              '-i',
              item.fullPath,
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
            ]);
            audProc.on('close', resAud);
            audProc.on('error', resAud);
          });
        }
      }

      // Extraer subtítulos internos de texto a .vtt
      if (item.subtitleTracks.length > 0) {
        item.message = 'Extrayendo subtítulos internos (.vtt)...';
        await new Promise((resSub) => {
          const subArgs = ['-hide_banner', '-loglevel', 'error', '-y', '-i', item.fullPath];
          for (const st of item.subtitleTracks) {
            const safeTag = (st.title || `Sub_${st.index + 1}`)
              .replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ_-]/g, '_')
              .replace(/_+/g, '_');
            const outVtt = path.join(targetFolder, `${baseName}.${safeTag}.vtt`);
            subArgs.push('-map', st.streamId, '-f', 'webvtt', outVtt);
          }
          const subProc = spawn(ffmpegPath, subArgs);
          subProc.on('close', resSub);
          subProc.on('error', resSub);
        });
      }

      // Convertir también cualquier archivo .srt / .vtt externo que estuviera junto al video original
      for (const extSub of item.externalSubs) {
        try {
          const rawBuf = fs.readFileSync(extSub.fullPath);
          const decoded = decodeSubtitleBuffer(rawBuf);
          const vttContent = convertSrtToVtt(decoded);
          const subParsed = path.parse(extSub.filename);
          const outExtVtt = path.join(targetFolder, `${subParsed.name}.vtt`);
          fs.writeFileSync(outExtVtt, vttContent, 'utf-8');
        } catch {
          // ignore
        }
      }

      item.status = 'done';
      item.progress = 100;
      item.message = '¡Convertido y listo para subir a Drive!';
      resolve();
    });

    proc.on('error', (err) => {
      activeJob.proc = null;
      item.status = 'error';
      item.message = err.message;
      resolve();
    });
  });
}

async function processQueue(options) {
  if (activeJob.running) return;
  activeJob.running = true;
  activeJob.cancelRequested = false;

  const queue = Array.from(items.values()).filter(
    (it) => it.selected && it.status !== 'done'
  );

  for (const item of queue) {
    if (activeJob.cancelRequested) break;
    activeJob.currentId = item.id;
    await convertSingleItem(item, options);
  }

  activeJob.running = false;
  activeJob.currentId = null;
  activeJob.cancelRequested = false;
}

const app = express();
app.use(express.json());

app.get('/api/state', (_req, res) => {
  res.json({
    outputDir,
    running: activeJob.running,
    currentId: activeJob.currentId,
    items: Array.from(items.values())
  });
});

app.post('/api/pick-files', async (_req, res) => {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.OpenFileDialog
$f.Title = 'Elegí las películas o capítulos a convertir para SnowTV'
$f.Filter = 'Videos (*.mkv;*.avi;*.mp4;*.mov;*.webm;*.m4v)|*.mkv;*.avi;*.mp4;*.mov;*.webm;*.m4v|Todos los archivos (*.*)|*.*'
$f.Multiselect = $true
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
if ($f.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {
  $f.FileNames | ForEach-Object { Write-Output $_ }
}
$top.Dispose()
`;
  const picked = await runPowerShellPicker(ps);
  for (const file of picked) {
    await addVideoFile(file, '');
  }
  res.json({ ok: true, added: picked.length });
});

app.post('/api/pick-folder', async (_req, res) => {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Elegí la carpeta de la serie o temporada a agregar'
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
if ($d.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $d.SelectedPath
}
$top.Dispose()
`;
  const picked = await runPowerShellPicker(ps);
  if (picked[0] && fs.existsSync(picked[0])) {
    const folderPath = picked[0];
    const baseFolderName = path.basename(folderPath);
    const vids = walkFolderVideos(folderPath);
    for (const v of vids) {
      const subDir = v.relDir ? path.join(baseFolderName, v.relDir) : baseFolderName;
      await addVideoFile(v.fullPath, subDir);
    }
  }
  res.json({ ok: true });
});

app.post('/api/pick-output', async (_req, res) => {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Elegí dónde guardar los archivos .MP4 y .VTT convertidos'
$d.SelectedPath = '${outputDir.replace(/'/g, "''")}'
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
if ($d.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $d.SelectedPath
}
$top.Dispose()
`;
  const picked = await runPowerShellPicker(ps);
  if (picked[0]) {
    outputDir = picked[0];
  }
  res.json({ ok: true, outputDir });
});

app.post('/api/open-output', (_req, res) => {
  fs.mkdirSync(outputDir, { recursive: true });
  spawn('explorer.exe', [outputDir], { detached: true, stdio: 'ignore' }).unref();
  res.json({ ok: true });
});

app.post('/api/update-item', (req, res) => {
  const { id, selected, selectedAudioIdx } = req.body || {};
  const item = items.get(String(id));
  if (item) {
    if (typeof selected === 'boolean') item.selected = selected;
    if (typeof selectedAudioIdx === 'number') item.selectedAudioIdx = selectedAudioIdx;
    if (item.status === 'skipped' || item.status === 'error') {
      item.status = 'pending';
      item.progress = 0;
      item.message = '';
    }
  }
  res.json({ ok: true });
});

app.post('/api/toggle-all', (req, res) => {
  const { selected } = req.body || {};
  for (const item of items.values()) {
    item.selected = Boolean(selected);
  }
  res.json({ ok: true });
});

app.post('/api/remove-item', (req, res) => {
  const { id } = req.body || {};
  if (!activeJob.running || activeJob.currentId !== String(id)) {
    items.delete(String(id));
  }
  res.json({ ok: true });
});

app.post('/api/clear', (_req, res) => {
  if (!activeJob.running) {
    items.clear();
  }
  res.json({ ok: true });
});

app.post('/api/start', (req, res) => {
  const { overwrite = false, separateExtraAudio = true, onlyAudioM4a = false } = req.body || {};
  for (const it of items.values()) {
    if (
      it.selected &&
      (it.status === 'error' ||
        it.status === 'skipped' ||
        onlyAudioM4a ||
        (overwrite && it.status === 'done'))
    ) {
      it.status = 'pending';
      it.progress = 0;
      it.message = '';
    }
  }
  processQueue({ overwrite, separateExtraAudio, onlyAudioM4a });
  res.json({ ok: true });
});

app.post('/api/cancel', (_req, res) => {
  if (activeJob.running) {
    activeJob.cancelRequested = true;
    try {
      activeJob.proc?.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  res.json({ ok: true });
});

app.post('/api/shutdown', (_req, res) => {
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 200);
});

const HTML_UI = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>SnowTV — Convertidor Visual a MP4</title>
  <style>
    :root {
      --bg: #04080a;
      --card: #0a1316;
      --card-hover: #0e1b1f;
      --border: rgba(45, 212, 191, 0.2);
      --cyan: #00e5ff;
      --teal: #00f5d4;
      --green: #00e676;
      --text: #f0fdf9;
      --muted: #8fb3ae;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 80% 0%, rgba(0,229,255,0.09), transparent 45%), var(--bg);
      color: var(--text);
      font-family: 'Segoe UI', system-ui, sans-serif;
      padding: 28px 20px 60px;
      min-height: 100vh;
    }
    .wrap { max-width: 980px; margin: 0 auto; }
    .header {
      display: flex; align-items: center; justify-content: space-between;
      flex-wrap: wrap; gap: 14px; margin-bottom: 22px;
      padding-bottom: 16px; border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .badge-logo {
      width: 40px; height: 40px; border-radius: 11px;
      background: linear-gradient(135deg, var(--cyan), var(--green));
      color: #021410; font-weight: 900; font-size: 1.25rem;
      display: grid; place-items: center;
    }
    h1 { font-size: 1.4rem; font-weight: 800; letter-spacing: -0.01em; }
    h1 span { color: var(--teal); }
    .sub { font-size: 0.85rem; color: var(--muted); margin-top: 2px; }
    .toolbar {
      display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px;
    }
    button {
      font-family: inherit; font-weight: 700; font-size: 0.88rem;
      padding: 10px 16px; border-radius: 10px; cursor: pointer;
      border: 1px solid var(--border); background: var(--card);
      color: var(--text); display: inline-flex; align-items: center; gap: 8px;
      transition: all 0.15s ease;
    }
    button:hover:not(:disabled) { border-color: var(--teal); background: var(--card-hover); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, var(--cyan), var(--green));
      color: #021510; border-color: transparent; font-weight: 800;
    }
    .btn-primary:hover:not(:disabled) { filter: brightness(1.08); background: linear-gradient(135deg, var(--cyan), var(--green)); }
    .btn-danger { border-color: rgba(248,113,113,0.45); color: #fca5a5; }
    .dest-box {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 13px; padding: 14px 16px; margin-bottom: 18px;
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;
    }
    .dest-path {
      font-family: Consolas, monospace; font-size: 0.9rem; color: var(--teal);
      word-break: break-all; margin-top: 3px;
    }
    .options-bar {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; margin-bottom: 14px; font-size: 0.86rem; color: var(--muted);
    }
    label.chk { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; user-select: none; }
    input[type="checkbox"] { accent-color: var(--teal); width: 16px; height: 16px; cursor: pointer; }
    .empty {
      border: 2px dashed rgba(45,212,191,0.24); border-radius: 16px;
      padding: 48px 20px; text-align: center; color: var(--muted);
      background: rgba(10,19,22,0.5);
    }
    .empty h3 { color: var(--text); margin-bottom: 8px; font-size: 1.1rem; }
    .list { display: flex; flex-direction: column; gap: 10px; }
    .item {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 13px; padding: 14px 16px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .item.converting { border-color: var(--cyan); box-shadow: 0 0 0 1px rgba(0,229,255,0.3); }
    .item.done { border-color: rgba(0,230,118,0.5); }
    .item.error { border-color: rgba(248,113,113,0.6); }
    .item-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .item-left { display: flex; align-items: flex-start; gap: 12px; min-width: 0; flex: 1; }
    .item-title { font-weight: 800; font-size: 0.98rem; word-break: break-word; }
    .meta { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 5px; font-size: 0.77rem; color: var(--muted); }
    .pill {
      padding: 2px 8px; border-radius: 6px; font-weight: 700;
      background: rgba(255,255,255,0.06); color: #cbe5e1;
    }
    .pill.fast { background: rgba(0,230,118,0.15); color: #6ee7b7; border: 1px solid rgba(0,230,118,0.35); }
    .pill.reencode { background: rgba(0,229,255,0.14); color: #67e8f9; border: 1px solid rgba(0,229,255,0.35); }
    .controls-line {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 10px; padding-left: 28px;
    }
    select {
      background: #050b0d; color: var(--text); border: 1px solid var(--border);
      padding: 6px 10px; border-radius: 8px; font-size: 0.83rem; font-weight: 600;
    }
    .prog-wrap { padding-left: 28px; }
    .prog-bar {
      height: 7px; border-radius: 99px; background: rgba(255,255,255,0.09); overflow: hidden;
    }
    .prog-fill {
      height: 100%; background: linear-gradient(90deg, var(--cyan), var(--green));
      transition: width 0.25s ease;
    }
    .status-line {
      display: flex; justify-content: space-between; font-size: 0.78rem;
      margin-top: 5px; color: var(--teal); font-weight: 700;
    }
    .footer-bar {
      margin-top: 20px; display: flex; flex-wrap: wrap; gap: 12px;
      align-items: center; justify-content: space-between;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div class="brand">
        <div class="badge-logo">❄</div>
        <div>
          <h1>SNOW<span>TV</span> • Convertidor Selectivo a MP4</h1>
          <div class="sub">Elegí solo las películas o capítulos nuevos • Extrae audio AAC y subtítulos .VTT listos para Google Drive</div>
        </div>
      </div>
      <button class="btn-danger" onclick="shutdownApp()">✕ Cerrar Convertidor</button>
    </div>

    <div class="dest-box">
      <div>
        <div style="font-size:0.78rem;color:var(--muted);font-weight:700;text-transform:uppercase;">Carpeta donde se guardarán los .MP4 y .VTT</div>
        <div class="dest-path" id="outputDirText">Cargando...</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button onclick="pickOutput()" id="btnPickOut">📁 Cambiar Carpeta...</button>
        <button onclick="openOutput()">📂 Abrir en Explorador</button>
      </div>
    </div>

    <div class="toolbar">
      <button class="btn-primary" onclick="pickFiles()" id="btnPickFiles">🎬 + Elegir Películas / Videos sueltos</button>
      <button onclick="pickFolder()" id="btnPickFolder">📁 + Agregar Carpeta de Serie / Temporada</button>
      <button onclick="clearList()" id="btnClear">🗑️ Vaciar Lista</button>
    </div>

    <div class="options-bar">
      <div style="display:flex;gap:16px;flex-wrap:wrap;">
        <label class="chk">
          <input type="checkbox" id="chkAll" checked onchange="toggleAll(this.checked)" />
          Marcar / Desmarcar todos
        </label>
        <label class="chk">
          <input type="checkbox" id="chkSeparateAudio" checked />
          Separar otros idiomas de audio en .M4A
        </label>
        <label class="chk" style="color:#67e8f9;">
          <input type="checkbox" id="chkOnlyM4a" />
          🔊 Solo extraer .M4A (para pelis cuyo .MP4 ya subiste a Drive)
        </label>
        <label class="chk">
          <input type="checkbox" id="chkOverwrite" />
          Sobrescribir si ya existe
        </label>
      </div>
      <div id="counterText">0 archivos en lista</div>
    </div>

    <div id="listContainer"></div>

    <div class="footer-bar">
      <div style="font-size:0.83rem;color:var(--muted);">
        Tip: Si el video ya es H.264, se copia sin recodificar en ~15 segundos sin perder nada de calidad.
      </div>
      <div style="display:flex;gap:10px;">
        <button class="btn-danger" id="btnCancel" style="display:none;" onclick="cancelJob()">⏹ Cancelar</button>
        <button class="btn-primary" id="btnStart" onclick="startConversion()" style="padding:12px 22px;font-size:0.96rem;">
          ▶ Convertir Seleccionados a MP4
        </button>
      </div>
    </div>
  </div>

  <script>
    let lastState = null;

    function esc(str) {
      return String(str || '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    }

    async function api(path, body) {
      const res = await fetch(path, {
        method: body !== undefined ? 'POST' : 'GET',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      return res.json();
    }

    function render(state) {
      lastState = state;
      document.getElementById('outputDirText').textContent = state.outputDir;
      document.getElementById('btnPickFiles').disabled = state.running;
      document.getElementById('btnPickFolder').disabled = state.running;
      document.getElementById('btnPickOut').disabled = state.running;
      document.getElementById('btnClear').disabled = state.running || state.items.length === 0;

      const selectedCount = state.items.filter((i) => i.selected).length;
      const doneCount = state.items.filter((i) => i.status === 'done').length;
      document.getElementById('counterText').textContent =
        state.items.length + ' archivo(s) • ' + selectedCount + ' seleccionado(s) • ' + doneCount + ' completado(s)';

      document.getElementById('btnStart').style.display = state.running ? 'none' : 'inline-flex';
      document.getElementById('btnStart').disabled = selectedCount === 0;
      document.getElementById('btnCancel').style.display = state.running ? 'inline-flex' : 'none';

      const container = document.getElementById('listContainer');
      if (state.items.length === 0) {
        container.innerHTML = \`
          <div class="empty">
            <h3>Todavía no elegiste ningún video</h3>
            <p>Tocá <strong>"+ Elegir Películas / Videos sueltos"</strong> arriba para seleccionar uno o varios archivos MKV/AVI/MP4 desde Windows.</p>
          </div>\`;
        return;
      }

      container.innerHTML = '<div class="list">' + state.items.map((it) => {
        const totalSubs = (it.subtitleTracks?.length || 0) + (it.externalSubs?.length || 0);
        const extraAudioCount = Math.max(0, (it.audioTracks?.length || 0) - 1);
        const audioOptions = (it.audioTracks || []).length > 0
          ? it.audioTracks.map((t, idx) =>
              \`<option value="\${idx}" \${idx === it.selectedAudioIdx ? 'selected' : ''}>Audio Principal: \${esc(t.title)}</option>\`
            ).join('')
          : '<option value="0">Audio Original</option>';

        let statusBadge = '';
        if (it.status === 'done') statusBadge = '<span style="color:#00e676;">✅ Completado</span>';
        else if (it.status === 'skipped') statusBadge = '<span style="color:#fde047;">⏭️ Ya existía</span>';
        else if (it.status === 'error') statusBadge = '<span style="color:#f87171;">❌ Error</span>';
        else if (it.status === 'converting') statusBadge = \`<span>⚡ \${it.progress}% \${it.speed ? '(' + esc(it.speed) + ')' : ''}</span>\`;

        return \`
          <div class="item \${it.status}">
            <div class="item-top">
              <div class="item-left">
                <input type="checkbox" \${it.selected ? 'checked' : ''} \${state.running ? 'disabled' : ''}
                  onchange="updateItem('\${it.id}', { selected: this.checked })" style="margin-top:3px;" />
                <div style="min-width:0;">
                  <div class="item-title">\${it.relativeSubdir ? '<span style="color:var(--teal);">' + esc(it.relativeSubdir) + ' / </span>' : ''}\${esc(it.filename)}</div>
                  <div class="meta">
                    <span class="pill">\${esc(it.durationLabel)}</span>
                    <span class="pill">\${esc(it.sizeLabel)}</span>
                    <span class="pill \${it.fastCopy ? 'fast' : 'reencode'}">
                      \${it.fastCopy ? '⚡ Copia rápida H.264' : '🔄 Convertir ' + esc(it.videoCodec) + ' → H.264'}
                    </span>
                    <span class="pill">🔊 \${Math.max(1, it.audioTracks?.length || 1)} audio(s)\${extraAudioCount > 0 ? ' (1 en MP4 + ' + extraAudioCount + ' .M4A)' : ''}</span>
                    <span class="pill">💬 \${totalSubs} subtítulo(s) → .VTT</span>
                  </div>
                </div>
              </div>
              <button onclick="removeItem('\${it.id}')" \${state.running && state.currentId === it.id ? 'disabled' : ''} style="padding:5px 10px;">✕</button>
            </div>

            <div class="controls-line">
              <select \${state.running ? 'disabled' : ''} onchange="updateItem('\${it.id}', { selectedAudioIdx: Number(this.value) })">
                \${audioOptions}
              </select>
              <div style="font-size:0.8rem;">\${statusBadge}</div>
            </div>

            \${(it.status === 'converting' || it.status === 'done' || it.message) ? \`
              <div class="prog-wrap">
                <div class="prog-bar"><div class="prog-fill" style="width:\${it.progress}%"></div></div>
                <div class="status-line">
                  <span>\${esc(it.message)}</span>
                  <span>\${it.progress}%</span>
                </div>
              </div>\` : ''}
          </div>\`;
      }).join('') + '</div>';
    }

    async function refresh() {
      try {
        const st = await api('/api/state');
        // No re-renderizar si el usuario tiene abierto un desplegable <select> y no está corriendo un trabajo
        if (document.activeElement?.tagName === 'SELECT' && !st.running) return;
        render(st);
      } catch {}
    }

    async function pickFiles() {
      const btn = document.getElementById('btnPickFiles');
      btn.disabled = true;
      btn.textContent = '⏳ Abriendo selector de Windows...';
      await api('/api/pick-files', {});
      btn.textContent = '🎬 + Elegir Películas / Videos sueltos';
      await refresh();
    }

    async function pickFolder() {
      const btn = document.getElementById('btnPickFolder');
      btn.disabled = true;
      btn.textContent = '⏳ Abriendo carpetas...';
      await api('/api/pick-folder', {});
      btn.textContent = '📁 + Agregar Carpeta de Serie / Temporada';
      await refresh();
    }

    async function pickOutput() {
      await api('/api/pick-output', {});
      await refresh();
    }

    async function openOutput() {
      await api('/api/open-output', {});
    }

    async function updateItem(id, patch) {
      await api('/api/update-item', { id, ...patch });
      await refresh();
    }

    async function toggleAll(checked) {
      await api('/api/toggle-all', { selected: checked });
      await refresh();
    }

    async function removeItem(id) {
      await api('/api/remove-item', { id });
      await refresh();
    }

    async function clearList() {
      await api('/api/clear', {});
      await refresh();
    }

    async function startConversion() {
      const overwrite = document.getElementById('chkOverwrite').checked;
      const separateExtraAudio = document.getElementById('chkSeparateAudio').checked;
      const onlyAudioM4a = document.getElementById('chkOnlyM4a').checked;
      await api('/api/start', { overwrite, separateExtraAudio, onlyAudioM4a });
      await refresh();
    }

    async function cancelJob() {
      await api('/api/cancel', {});
      await refresh();
    }

    async function shutdownApp() {
      await api('/api/shutdown', {});
      document.body.innerHTML = '<div style="padding:80px;text-align:center;color:#94b8b3;"><h2>Convertidor cerrado ✅</h2><p style="margin-top:8px;">Ya podés cerrar esta pestaña.</p></div>';
    }

    refresh();
    setInterval(refresh, 1000);
  </script>
</body>
</html>`;

app.get('/', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(HTML_UI);
});

app.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n======================================================`);
  console.log(`❄️  SnowTV Convertidor Visual activo en: ${url}`);
  console.log(`   (Se abrirá automáticamente en tu navegador)`);
  console.log(`======================================================\n`);
  spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
});
