export const config = {
  runtime: 'edge'
};

let cachedEdgeToken = { token: null, expiresAt: 0 };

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

async function getEdgeServiceAccountToken(saJson) {
  if (cachedEdgeToken.token && Date.now() < cachedEdgeToken.expiresAt - 60000) {
    return cachedEdgeToken.token;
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
    throw new Error(`Service Account OAuth error (${res.status}): ${txt}`);
  }

  const data = await res.json();
  cachedEdgeToken = {
    token: data.access_token,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000
  };
  return data.access_token;
}

async function getDriveAuth() {
  const rawSa = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawSa) {
    try {
      const parsed = JSON.parse(rawSa);
      if (parsed.client_email && parsed.private_key) {
        const token = await getEdgeServiceAccountToken(parsed);
        return { headers: { Authorization: `Bearer ${token}` }, querySuffix: '' };
      }
    } catch (err) {
      console.error('⚠️ GOOGLE_SERVICE_ACCOUNT_JSON inválido:', err?.message);
    }
  }

  const apiKey = (process.env.GOOGLE_DRIVE_API_KEY || '').trim();
  if (apiKey) {
    return { headers: {}, querySuffix: `&key=${encodeURIComponent(apiKey)}` };
  }
  return null;
}

export default async function handler(req) {
  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type'
      }
    });
  }

  const url = new URL(req.url);
  const rawId = url.searchParams.get('id') || url.pathname.split('/').pop() || '';
  const isAudio = rawId.startsWith('gdaud-');
  const isVideo = rawId.startsWith('gdep-');

  if (!isVideo && !isAudio) {
    return new Response('Stream ID inválido', { status: 400 });
  }

  const driveFileId = isAudio ? rawId.slice(6) : rawId.slice(5);
  const contentType = isAudio ? 'audio/mp4' : 'video/mp4';

  const auth = await getDriveAuth();
  if (!auth) {
    return new Response('Google Drive no configurado', { status: 503 });
  }

  const upstreamHeaders = { ...auth.headers };
  // Bloques grandes de 64 MB en Edge Streaming: 20x menos peticiones a Google Drive para no disparar downloadQuotaExceeded
  const CHUNK_SIZE = 64 * 1024 * 1024;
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
    console.error(`❌ Edge Drive stream error [${upstream.status}] (${driveFileId}):`, errText.slice(0, 350));
    return new Response(`Error Google Drive (${upstream.status})`, {
      status: upstream.status,
      headers: { 'Access-Control-Allow-Origin': '*' }
    });
  }

  const resHeaders = new Headers({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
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

  // Streaming directo ReadableStream en Vercel Edge (sin límite de 4.5 MB y 0 buffering en memoria)
  return new Response(upstream.body, {
    status: upstream.status,
    headers: resHeaders
  });
}
