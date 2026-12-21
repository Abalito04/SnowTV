// =========================================================================
// ❄️ SnowTV — Cloudflare Worker de Streaming Ilimitado desde Google Drive
// =========================================================================
// 1. Pegá este archivo completo en Cloudflare -> Workers & Pages -> Edit Code -> Deploy
// 2. En Settings -> Variables and Secrets agregá:
//      - GOOGLE_SERVICE_ACCOUNT_JSON  (tu JSON completo de Cuenta de Servicio, recomendado)
//      - (o GOOGLE_DRIVE_API_KEY si todavía usás API Key)
// 3. Copiá la URL del Worker (ej: https://snowtv-stream.tu-usuario.workers.dev)
//    y pegala en Vercel -> Environment Variables como: STREAM_BASE_URL
// =========================================================================

let cachedToken = { token: null, expiresAt: 0 };

function base64UrlFromAscii(str) {
  return btoa(str).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlFromBuffer(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function pemToArrayBuffer(pem) {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getServiceAccountToken(saJson) {
  if (cachedToken.token && Date.now() < cachedToken.expiresAt - 60000) {
    return cachedToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlFromAscii(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64UrlFromAscii(
    JSON.stringify({
      iss: saJson.client_email,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600
    })
  );

  const signingInput = `${header}.${payload}`;
  const keyData = pemToArrayBuffer(saJson.private_key);
  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    keyData,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlFromBuffer(signatureBuf)}`;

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
    throw new Error(`OAuth Service Account error (${res.status}): ${txt}`);
  }

  const data = await res.json();
  cachedToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000
  };
  return data.access_token;
}

async function getDriveAuth(env) {
  const rawSa = (env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawSa) {
    const parsed = JSON.parse(rawSa);
    if (parsed.client_email && parsed.private_key) {
      const token = await getServiceAccountToken(parsed);
      return { headers: { Authorization: `Bearer ${token}` }, querySuffix: '' };
    }
  }

  const apiKey = (env.GOOGLE_DRIVE_API_KEY || '').trim();
  if (apiKey) {
    return { headers: {}, querySuffix: `&key=${encodeURIComponent(apiKey)}` };
  }
  return null;
}

export default {
  async fetch(req, env) {
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Range, Content-Type',
      'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
    };

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      const hasAuth = Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON || env.GOOGLE_DRIVE_API_KEY);
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'SnowTV Cloudflare Stream Worker',
          driveAuthConfigured: hasAuth
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ...corsHeaders } }
      );
    }

    const rawId = url.pathname.replace(/^\/stream\//, '').replace(/^\//, '');
    const isAudio = rawId.startsWith('gdaud-');
    const isVideo = rawId.startsWith('gdep-');

    if (!isVideo && !isAudio) {
      return new Response('Stream ID inválido', { status: 400, headers: corsHeaders });
    }

    const driveFileId = isAudio ? rawId.slice(6) : rawId.slice(5);
    const contentType = isAudio ? 'audio/mp4' : 'video/mp4';

    let auth;
    try {
      auth = await getDriveAuth(env);
    } catch (err) {
      return new Response(`Error de autenticación Drive: ${err.message}`, {
        status: 500,
        headers: corsHeaders
      });
    }

    if (!auth) {
      return new Response('Falta configurar GOOGLE_SERVICE_ACCOUNT_JSON en Cloudflare Worker.', {
        status: 503,
        headers: corsHeaders
      });
    }

    const upstreamHeaders = { ...auth.headers };
    const CHUNK_SIZE = 64 * 1024 * 1024; // Bloques continuos de 64 MB (mínimas peticiones a Google Drive)
    const incomingRange = req.headers.get('range');

    if (req.method === 'HEAD' && !incomingRange) {
      upstreamHeaders.Range = 'bytes=0-0';
    } else if (incomingRange) {
      const parts = incomingRange.replace(/bytes=/i, '').split('-');
      const start = Math.max(0, parseInt(parts[0], 10) || 0);
      const requestedEnd = parts[1] ? parseInt(parts[1], 10) : start + CHUNK_SIZE - 1;
      const end = Math.min(requestedEnd, start + CHUNK_SIZE - 1);
      upstreamHeaders.Range = `bytes=${start}-${end}`;
    } else {
      upstreamHeaders.Range = `bytes=0-${CHUNK_SIZE - 1}`;
    }

    const driveUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      driveFileId
    )}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true${auth.querySuffix}`;

    const upstream = await fetch(driveUrl, {
      method: 'GET',
      headers: upstreamHeaders
    });

    if (!upstream.ok && upstream.status !== 206) {
      const errText = await upstream.text().catch(() => '');
      return new Response(`Error Google Drive (${upstream.status}): ${errText.slice(0, 300)}`, {
        status: upstream.status,
        headers: corsHeaders
      });
    }

    const resHeaders = new Headers({
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...corsHeaders
    });

    const contentRange = upstream.headers.get('content-range');
    if (req.method === 'HEAD') {
      const totalMatch = contentRange?.match(/\/(\d+)$/);
      if (totalMatch) {
        resHeaders.set('Content-Length', totalMatch[1]);
      }
      return new Response(null, { status: 200, headers: resHeaders });
    }

    if (contentRange) {
      resHeaders.set('Content-Range', contentRange);
    }
    const contentLen = upstream.headers.get('content-length');
    if (contentLen) {
      resHeaders.set('Content-Length', contentLen);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: resHeaders
    });
  }
};
