import 'dotenv/config';
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const SAVED_SA_PATH = path.join(DATA_DIR, 'service-account.json');
const PORT = 3056;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

fs.mkdirSync(DATA_DIR, { recursive: true });

let cachedWriteToken = { token: null, expiresAt: 0, email: '' };

function loadServiceAccount() {
  if (fs.existsSync(SAVED_SA_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(SAVED_SA_PATH, 'utf-8'));
      if (parsed.client_email && parsed.private_key) return parsed;
    } catch {
      // ignore
    }
  }
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
      if (parsed.client_email && parsed.private_key) return parsed;
    } catch {
      // ignore
    }
  }
  return null;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getDriveWriteToken(saJson) {
  if (
    cachedWriteToken.token &&
    cachedWriteToken.email === saJson.client_email &&
    Date.now() < cachedWriteToken.expiresAt - 60000
  ) {
    return cachedWriteToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: saJson.client_email,
      // Permiso completo de Drive para poder renombrar archivos (requiere rol Editor en la carpeta)
      scope: 'https://www.googleapis.com/auth/drive',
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
    const txt = await res.text();
    throw new Error(`Error autenticando Cuenta de Servicio: ${txt}`);
  }

  const data = await res.json();
  cachedWriteToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
    email: saJson.client_email
  };
  return data.access_token;
}

function extractFolderId(input = '') {
  const clean = input.trim();
  const match = clean.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : clean;
}

async function listDriveFilesRecursive(folderId, token, includeSubfolders = true, relFolder = '') {
  const out = [];
  let pageToken = '';

  do {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
    const fields = encodeURIComponent('nextPageToken,files(id,name,mimeType)');
    const pageParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageParam}`;

    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Drive API (${res.status}): ${txt}`);
    }
    const data = await res.json();
    const files = (data.files || []).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true })
    );

    for (const f of files) {
      if (f.mimeType === FOLDER_MIME) {
        if (includeSubfolders && !f.name.startsWith('.')) {
          const nextRel = relFolder ? `${relFolder} / ${f.name}` : f.name;
          const sub = await listDriveFilesRecursive(f.id, token, true, nextRel);
          out.push(...sub);
        }
      } else {
        out.push({
          source: 'drive',
          id: f.id,
          name: f.name,
          folderLabel: relFolder
        });
      }
    }

    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return out;
}

function listLocalFilesRecursive(rootDir, includeSubfolders = true, relFolder = '') {
  const out = [];
  const currentDir = relFolder ? path.join(rootDir, relFolder) : rootDir;
  let entries = [];
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return out;
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory()) {
      if (includeSubfolders) {
        const nextRel = relFolder ? path.join(relFolder, e.name) : e.name;
        out.push(...listLocalFilesRecursive(rootDir, true, nextRel));
      }
    } else if (e.isFile()) {
      out.push({
        source: 'local',
        id: path.join(currentDir, e.name),
        fullPath: path.join(currentDir, e.name),
        name: e.name,
        folderLabel: relFolder
      });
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
        if (err || !stdout) return resolve('');
        resolve(stdout.trim());
      }
    );
  });
}

const app = express();
app.use(express.json({ limit: '5mb' }));

app.get('/api/status', (_req, res) => {
  const sa = loadServiceAccount();
  res.json({
    hasServiceAccount: Boolean(sa),
    serviceAccountEmail: sa?.client_email || '',
    defaultFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID || '1bVOGAEcZXkq65NVmtyBl7lCT3wF8YLPC'
  });
});

app.post('/api/pick-sa-json', async (_req, res) => {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.OpenFileDialog
$f.Title = 'Seleccioná el archivo .JSON de tu Cuenta de Servicio de Google Cloud'
$f.Filter = 'JSON (*.json)|*.json|Todos (*.*)|*.*'
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
if ($f.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $f.FileName
}
$top.Dispose()
`;
  const pickedPath = await runPowerShellPicker(ps);
  if (!pickedPath || !fs.existsSync(pickedPath)) {
    return res.json({ ok: false });
  }
  try {
    const content = fs.readFileSync(pickedPath, 'utf-8');
    const parsed = JSON.parse(content);
    if (!parsed.client_email || !parsed.private_key) {
      return res.status(400).json({ error: 'El JSON elegido no es una Cuenta de Servicio válida.' });
    }
    fs.writeFileSync(SAVED_SA_PATH, JSON.stringify(parsed, null, 2), 'utf-8');
    cachedWriteToken = { token: null, expiresAt: 0, email: '' };
    return res.json({ ok: true, email: parsed.client_email });
  } catch (err) {
    return res.status(400).json({ error: `No se pudo leer el JSON: ${err.message}` });
  }
});

app.post('/api/scan-drive', async (req, res) => {
  const sa = loadServiceAccount();
  if (!sa) {
    return res.status(400).json({
      error: 'Primero cargá el archivo .JSON de tu Cuenta de Servicio con el botón de arriba.'
    });
  }

  const folderId = extractFolderId(req.body?.folderInput || '');
  if (!folderId) {
    return res.status(400).json({ error: 'Pegá el link o ID de la carpeta de Google Drive.' });
  }

  try {
    const token = await getDriveWriteToken(sa);
    const files = await listDriveFilesRecursive(
      folderId,
      token,
      Boolean(req.body?.includeSubfolders)
    );
    res.json({ ok: true, files });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/pick-local-folder', async (req, res) => {
  const ps = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Elegí la carpeta local cuyos nombres quieras limpiar'
$top = New-Object System.Windows.Forms.Form
$top.TopMost = $true
if ($d.ShowDialog($top) -eq [System.Windows.Forms.DialogResult]::OK) {
  Write-Output $d.SelectedPath
}
$top.Dispose()
`;
  const folderPath = await runPowerShellPicker(ps);
  if (!folderPath || !fs.existsSync(folderPath)) {
    return res.json({ ok: false, files: [] });
  }
  const files = listLocalFilesRecursive(folderPath, Boolean(req.body?.includeSubfolders));
  res.json({ ok: true, folderPath, files });
});

app.post('/api/apply-renames', async (req, res) => {
  const { renames = [] } = req.body || {};
  if (!Array.isArray(renames) || renames.length === 0) {
    return res.json({ ok: true, renamed: 0, errors: [] });
  }

  let token = null;
  if (renames.some((r) => r.source === 'drive')) {
    const sa = loadServiceAccount();
    if (!sa) {
      return res.status(400).json({ error: 'Falta cargar el JSON de la Cuenta de Servicio.' });
    }
    token = await getDriveWriteToken(sa);
  }

  let renamed = 0;
  const errors = [];

  for (const item of renames) {
    const newName = (item.newName || '').trim();
    if (!newName || newName === item.oldName) continue;

    if (item.source === 'drive') {
      try {
        const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          item.id
        )}?supportsAllDrives=true`;
        const r = await fetch(url, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ name: newName })
        });
        if (!r.ok) {
          const errTxt = await r.text();
          if (r.status === 403) {
            errors.push(
              `Permiso denegado en "${item.oldName}": cambiá el permiso de la Cuenta de Servicio de Lector a EDITOR en Compartir de Google Drive.`
            );
            break;
          }
          errors.push(`Error en "${item.oldName}": ${errTxt.slice(0, 140)}`);
        } else {
          renamed++;
        }
      } catch (err) {
        errors.push(`Error en "${item.oldName}": ${err.message}`);
      }
    } else if (item.source === 'local') {
      try {
        const dir = path.dirname(item.id);
        const dest = path.join(dir, newName);
        fs.renameSync(item.id, dest);
        renamed++;
      } catch (err) {
        errors.push(`Error local en "${item.oldName}": ${err.message}`);
      }
    }
  }

  res.json({ ok: errors.length === 0, renamed, errors });
});

app.post('/api/shutdown', (_req, res) => {
  res.json({ ok: true });
  setTimeout(() => process.exit(0), 200);
});

const HTML_UI = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <title>SnowTV — Limpiador Masivo de Nombres (Google Drive y PC)</title>
  <style>
    :root {
      --bg: #04080a;
      --card: #0a1316;
      --card-hover: #0f1d22;
      --border: rgba(45, 212, 191, 0.22);
      --cyan: #00e5ff;
      --teal: #00f5d4;
      --green: #00e676;
      --text: #f0fdf9;
      --muted: #8fb3ae;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: radial-gradient(circle at 80% 0%, rgba(0,229,255,0.08), transparent 45%), var(--bg);
      color: var(--text);
      font-family: 'Segoe UI', system-ui, sans-serif;
      padding: 26px 20px 60px;
      min-height: 100vh;
    }
    .wrap { max-width: 1020px; margin: 0 auto; }
    .header {
      display: flex; align-items: center; justify-content: space-between;
      flex-wrap: wrap; gap: 14px; margin-bottom: 20px;
      padding-bottom: 16px; border-bottom: 1px solid var(--border);
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .badge-logo {
      width: 40px; height: 40px; border-radius: 11px;
      background: linear-gradient(135deg, var(--cyan), var(--green));
      color: #021410; font-weight: 900; font-size: 1.2rem;
      display: grid; place-items: center;
    }
    h1 { font-size: 1.35rem; font-weight: 800; }
    h1 span { color: var(--teal); }
    .sub { font-size: 0.84rem; color: var(--muted); margin-top: 2px; }
    button {
      font-family: inherit; font-weight: 700; font-size: 0.87rem;
      padding: 9px 15px; border-radius: 10px; cursor: pointer;
      border: 1px solid var(--border); background: var(--card);
      color: var(--text); display: inline-flex; align-items: center; gap: 8px;
    }
    button:hover:not(:disabled) { border-color: var(--teal); background: var(--card-hover); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, var(--cyan), var(--green));
      color: #021510; border-color: transparent; font-weight: 800;
    }
    .btn-danger { border-color: rgba(248,113,113,0.45); color: #fca5a5; }
    .box {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 14px; padding: 16px 18px; margin-bottom: 16px;
    }
    .tabs { display: flex; gap: 10px; margin-bottom: 16px; }
    .tab.active {
      background: linear-gradient(135deg, rgba(0,229,255,0.2), rgba(0,230,118,0.18));
      border-color: var(--teal); color: #fff;
    }
    input[type="text"] {
      background: #04090b; border: 1px solid var(--border); color: #fff;
      padding: 9px 13px; border-radius: 9px; font-size: 0.9rem; width: 100%;
    }
    label.chk {
      display: inline-flex; align-items: center; gap: 7px; cursor: pointer;
      font-size: 0.86rem; color: #cbe5e1; user-select: none;
    }
    input[type="checkbox"] { accent-color: var(--teal); width: 16px; height: 16px; }
    .rules-grid {
      display: flex; flex-wrap: wrap; gap: 14px 22px; margin-bottom: 12px;
    }
    .find-row {
      display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 10px;
    }
    table { width: 100%; border-collapse: collapse; font-size: 0.86rem; }
    th, td {
      padding: 10px 10px; border-bottom: 1px solid rgba(255,255,255,0.06);
      text-align: left; word-break: break-all;
    }
    th { color: var(--muted); font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .old-name { color: #fca5a5; }
    .new-name { color: var(--green); font-weight: 700; }
    .same-name { color: var(--muted); opacity: 0.65; }
    .alert {
      padding: 12px 15px; border-radius: 10px; margin-bottom: 14px; font-size: 0.86rem; line-height: 1.45;
    }
    .alert.err { background: rgba(239,68,68,0.14); border: 1px solid rgba(239,68,68,0.45); color: #fecaca; }
    .alert.ok { background: rgba(0,230,118,0.14); border: 1px solid rgba(0,230,118,0.45); color: #a7f3d0; }
    .hint { font-size: 0.8rem; color: var(--muted); margin-top: 8px; line-height: 1.45; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="header">
      <div class="brand">
        <div class="badge-logo">✨</div>
        <div>
          <h1>SNOW<span>TV</span> • Limpiador Masivo de Nombres</h1>
          <div class="sub">Quitá [BD][Trigo], [1080p] y basura de nombres directo en Google Drive o en tu PC con vista previa</div>
        </div>
      </div>
      <button class="btn-danger" onclick="shutdownApp()">✕ Cerrar</button>
    </div>

    <div class="tabs">
      <button class="tab active" id="tabDrive" onclick="switchMode('drive')">☁️ Renombrar directo en Google Drive</button>
      <button class="tab" id="tabLocal" onclick="switchMode('local')">💻 Renombrar carpeta en mi PC</button>
    </div>

    <div id="alertBox"></div>

    <!-- PANEL GOOGLE DRIVE -->
    <div class="box" id="panelDrive">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px;">
        <div>
          <div style="font-size:0.78rem;color:var(--muted);font-weight:700;">1. CUENTA DE SERVICIO (NECESITA PERMISO "EDITOR" EN TU CARPETA DE DRIVE)</div>
          <div id="saStatusText" style="font-size:0.9rem;margin-top:3px;color:var(--teal);">Verificando...</div>
        </div>
        <button onclick="pickSaJson()">🔑 Cargar archivo .JSON de Cuenta de Servicio</button>
      </div>

      <div style="font-size:0.78rem;color:var(--muted);font-weight:700;margin-bottom:6px;">
        2. PEGÁ EL LINK DE LA CARPETA DE GOOGLE DRIVE (ej: la carpeta de Fullmetal Alchemist o Anime)
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <input type="text" id="driveFolderInput" style="flex:1;min-width:260px;" placeholder="https://drive.google.com/drive/folders/..." />
        <button class="btn-primary" id="btnScanDrive" onclick="scanDrive()">🔍 Analizar Carpeta de Drive</button>
      </div>
      <div style="margin-top:10px;">
        <label class="chk">
          <input type="checkbox" id="chkSubDrive" checked />
          Incluir subcarpetas (Temporada 1, Temporada 2, etc.)
        </label>
      </div>
      <div class="hint">
        Importante: en Google Drive abrí <strong>Compartir</strong> de tu carpeta y cambiá el mail de tu Cuenta de Servicio de <em>Lector</em> a <strong>Editor</strong> para que Google le permita cambiar los nombres.
      </div>
    </div>

    <!-- PANEL LOCAL PC -->
    <div class="box" id="panelLocal" style="display:none;">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
        <div>
          <div style="font-weight:700;">Elegí una carpeta de tu PC antes de subirla a Drive</div>
          <div id="localPathText" class="hint">Ninguna carpeta seleccionada todavía</div>
        </div>
        <button class="btn-primary" onclick="pickLocalFolder()">📁 Elegir Carpeta de mi PC...</button>
      </div>
      <div style="margin-top:10px;">
        <label class="chk">
          <input type="checkbox" id="chkSubLocal" checked />
          Incluir subcarpetas
        </label>
      </div>
    </div>

    <!-- REGLAS DE LIMPIEZA -->
    <div class="box">
      <div style="font-size:0.78rem;color:var(--muted);font-weight:700;text-transform:uppercase;margin-bottom:10px;">
        Reglas de Limpieza Automática (se actualiza la vista previa al instante)
      </div>
      <div class="rules-grid">
        <label class="chk">
          <input type="checkbox" id="ruleBrackets" checked onchange="recomputePreview()" />
          Quitar todo entre corchetes <code>[BD] [Trigo] [1080p]</code>
        </label>
        <label class="chk">
          <input type="checkbox" id="ruleTechParens" checked onchange="recomputePreview()" />
          Quitar paréntesis técnicos <code>(1080p) (BD) (Dual)</code>
        </label>
        <label class="chk">
          <input type="checkbox" id="ruleUnderscores" onchange="recomputePreview()" />
          Cambiar guiones bajos <code>_</code> por espacios
        </label>
        <label class="chk">
          <input type="checkbox" id="ruleOnlyChanged" checked onchange="recomputePreview()" />
          Mostrar solo archivos que tienen cambios
        </label>
      </div>

      <div class="find-row">
        <div>
          <div style="font-size:0.76rem;color:var(--muted);margin-bottom:4px;">Buscar texto extra para borrar o cambiar (opcional)</div>
          <input type="text" id="findText" placeholder="Ej: [BD][Trigo] o cualquier palabra..." oninput="recomputePreview()" />
        </div>
        <div>
          <div style="font-size:0.76rem;color:var(--muted);margin-bottom:4px;">Reemplazar por (dejalo vacío para borrarlo)</div>
          <input type="text" id="replaceText" placeholder="Vacío = borrar" oninput="recomputePreview()" />
        </div>
      </div>
    </div>

    <!-- VISTA PREVIA Y BOTÓN APLICAR -->
    <div class="box">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;">
        <div id="summaryText" style="font-weight:700;color:var(--teal);">0 archivos cargados</div>
        <button class="btn-primary" id="btnApply" disabled onclick="applyRenames()">
          ✨ Renombrar Archivos Seleccionados
        </button>
      </div>

      <div id="tableWrap">
        <p style="color:var(--muted);font-size:0.9rem;padding:16px 0;">
          Analizá una carpeta de Google Drive o de tu PC arriba para ver la vista previa Antes → Después.
        </p>
      </div>
    </div>
  </div>

  <script>
    let mode = 'drive';
    let rawFiles = [];
    let previewRows = [];

    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[c]));
    }

    function showAlert(type, msg) {
      const box = document.getElementById('alertBox');
      if (!msg) { box.innerHTML = ''; return; }
      box.innerHTML = \`<div class="alert \${type}">\${esc(msg)}</div>\`;
    }

    function switchMode(next) {
      mode = next;
      document.getElementById('tabDrive').classList.toggle('active', next === 'drive');
      document.getElementById('tabLocal').classList.toggle('active', next === 'local');
      document.getElementById('panelDrive').style.display = next === 'drive' ? 'block' : 'none';
      document.getElementById('panelLocal').style.display = next === 'local' ? 'block' : 'none';
      showAlert('', '');
    }

    function computeCleanFilename(filename) {
      const lastDot = filename.lastIndexOf('.');
      const hasExt = lastDot > 0;
      let base = hasExt ? filename.slice(0, lastDot) : filename;
      const ext = hasExt ? filename.slice(lastDot) : '';

      if (document.getElementById('ruleBrackets').checked) {
        base = base.replace(/\\[[^\\]]*\\]/g, ' ');
      }
      if (document.getElementById('ruleTechParens').checked) {
        base = base.replace(/\\((?!(?:19|20)\\d{2}\\))[^)]*(?:1080p|720p|480p|2160p|4k|bd|bluray|web|x264|x265|hevc|aac|ac3|latino|dual|sub|trigo)[^)]*\\)/gi, ' ');
      }
      if (document.getElementById('ruleUnderscores').checked) {
        base = base.replace(/_+/g, ' ');
      }

      const findStr = document.getElementById('findText').value;
      const repStr = document.getElementById('replaceText').value;
      if (findStr) {
        base = base.split(findStr).join(repStr);
      }

      // Limpiar espacios múltiples y espacios/guiones sueltos antes de la extensión
      base = base
        .replace(/\\s+/g, ' ')
        .replace(/[\\s._-]+$/g, '')
        .replace(/^[\\s._-]+/g, '')
        .trim();

      if (!base) return filename;
      return base + ext;
    }

    function recomputePreview() {
      const onlyChanged = document.getElementById('ruleOnlyChanged').checked;
      previewRows = rawFiles.map((f, idx) => {
        const newName = computeCleanFilename(f.name);
        const changed = newName !== f.name;
        return {
          idx,
          ...f,
          oldName: f.name,
          newName,
          changed,
          checked: changed
        };
      });

      renderTable(onlyChanged);
    }

    function renderTable(onlyChanged = document.getElementById('ruleOnlyChanged').checked) {
      const changedCount = previewRows.filter((r) => r.changed).length;
      const checkedCount = previewRows.filter((r) => r.changed && r.checked).length;

      document.getElementById('summaryText').textContent =
        rawFiles.length + ' archivo(s) encontrados • ' + changedCount + ' con nombre para limpiar (' + checkedCount + ' marcados)';

      const btn = document.getElementById('btnApply');
      btn.disabled = checkedCount === 0;
      btn.textContent = '✨ Renombrar ' + checkedCount + ' archivo(s)';

      const visible = onlyChanged ? previewRows.filter((r) => r.changed) : previewRows;
      const wrap = document.getElementById('tableWrap');

      if (rawFiles.length === 0) {
        wrap.innerHTML = '<p style="color:var(--muted);padding:12px 0;">Todavía no cargaste ninguna carpeta.</p>';
        return;
      }
      if (visible.length === 0) {
        wrap.innerHTML = '<p style="color:var(--green);padding:12px 0;font-weight:700;">✅ ¡Todos los archivos de esta carpeta ya tienen el nombre limpio!</p>';
        return;
      }

      wrap.innerHTML = \`
        <table>
          <thead>
            <tr>
              <th style="width:36px;"><input type="checkbox" checked onchange="toggleAllRows(this.checked)" /></th>
              <th>Ubicación</th>
              <th>Nombre Actual</th>
              <th>→ Nombre Nuevo Limpio</th>
            </tr>
          </thead>
          <tbody>
            \${visible.map((r) => \`
              <tr>
                <td>
                  <input type="checkbox" \${r.checked ? 'checked' : ''} \${!r.changed ? 'disabled' : ''}
                    onchange="toggleRow(\${r.idx}, this.checked)" />
                </td>
                <td style="color:var(--muted);font-size:0.78rem;">\${esc(r.folderLabel || 'Raíz')}</td>
                <td class="\${r.changed ? 'old-name' : 'same-name'}">\${esc(r.oldName)}</td>
                <td class="\${r.changed ? 'new-name' : 'same-name'}">\${esc(r.newName)}</td>
              </tr>
            \`).join('')}
          </tbody>
        </table>\`;
    }

    function toggleRow(idx, checked) {
      if (previewRows[idx]) previewRows[idx].checked = checked;
      renderTable();
    }

    function toggleAllRows(checked) {
      previewRows.forEach((r) => {
        if (r.changed) r.checked = checked;
      });
      renderTable();
    }

    async function loadInitialStatus() {
      const res = await fetch('/api/status');
      const st = await res.json();
      const saEl = document.getElementById('saStatusText');
      if (st.hasServiceAccount) {
        saEl.textContent = '✅ Cuenta conectada: ' + st.serviceAccountEmail;
      } else {
        saEl.textContent = '⚠️ Todavía no cargaste el archivo .JSON de tu Cuenta de Servicio';
        saEl.style.color = '#fde047';
      }
      if (st.defaultFolderId && !document.getElementById('driveFolderInput').value) {
        document.getElementById('driveFolderInput').value = st.defaultFolderId;
      }
    }

    async function pickSaJson() {
      showAlert('', '');
      const res = await fetch('/api/pick-sa-json', { method: 'POST' });
      const data = await res.json();
      if (data.error) {
        showAlert('err', data.error);
      } else if (data.ok) {
        showAlert('ok', 'Cuenta de servicio guardada localmente: ' + data.email);
        loadInitialStatus();
      }
    }

    async function scanDrive() {
      showAlert('', '');
      const btn = document.getElementById('btnScanDrive');
      btn.disabled = true;
      btn.textContent = '⏳ Leyendo Google Drive...';
      try {
        const res = await fetch('/api/scan-drive', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            folderInput: document.getElementById('driveFolderInput').value,
            includeSubfolders: document.getElementById('chkSubDrive').checked
          })
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          showAlert('err', data.error || 'Error leyendo Drive');
        } else {
          rawFiles = data.files || [];
          recomputePreview();
        }
      } catch (e) {
        showAlert('err', e.message);
      }
      btn.disabled = false;
      btn.textContent = '🔍 Analizar Carpeta de Drive';
    }

    async function pickLocalFolder() {
      showAlert('', '');
      const res = await fetch('/api/pick-local-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          includeSubfolders: document.getElementById('chkSubLocal').checked
        })
      });
      const data = await res.json();
      if (data.ok) {
        document.getElementById('localPathText').textContent = data.folderPath;
        rawFiles = data.files || [];
        recomputePreview();
      }
    }

    async function applyRenames() {
      const toRename = previewRows
        .filter((r) => r.changed && r.checked)
        .map((r) => ({
          source: r.source,
          id: r.id,
          oldName: r.oldName,
          newName: r.newName
        }));

      if (toRename.length === 0) return;

      const btn = document.getElementById('btnApply');
      btn.disabled = true;
      btn.textContent = '⏳ Renombrando ' + toRename.length + ' archivo(s)...';
      showAlert('', '');

      const res = await fetch('/api/apply-renames', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ renames: toRename })
      });
      const data = await res.json();

      if (data.errors && data.errors.length > 0) {
        showAlert('err', 'Renombrados: ' + data.renamed + '. ' + data.errors[0]);
      } else {
        showAlert('ok', '✅ ¡Listo! Se renombraron ' + data.renamed + ' archivo(s) correctamente.');
      }

      if (mode === 'drive') {
        await scanDrive();
      } else {
        rawFiles = rawFiles.map((f) => {
          const done = toRename.find((x) => x.id === f.id);
          return done ? { ...f, name: done.newName } : f;
        });
        recomputePreview();
      }
    }

    async function shutdownApp() {
      await fetch('/api/shutdown', { method: 'POST' });
      document.body.innerHTML = '<div style="padding:80px;text-align:center;color:#94b8b3;"><h2>Limpiador cerrado ✅</h2><p style="margin-top:8px;">Ya podés cerrar esta pestaña.</p></div>';
    }

    loadInitialStatus();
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
  console.log(`✨ SnowTV Limpiador Masivo de Nombres activo en: ${url}`);
  console.log(`======================================================\n`);
  spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
});
