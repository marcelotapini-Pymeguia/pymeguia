// Comprueba en el servidor el token de sesión de Firebase (sin dependencias).
// Pasos de verificación: https://firebase.google.com/docs/auth/admin/verify-id-tokens
const crypto = require('node:crypto');

const PROJECT_ID = 'pymeguia-f51ea';
const KEYS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const CLOCK_SKEW_S = 60;

let cache = { keys: new Map(), expires: 0, fetched: 0 };

async function loadKeys() {
  const res = await fetch(KEYS_URL);
  if (!res.ok) throw new Error('keys ' + res.status);
  const { keys } = await res.json();
  const maxAge = Number((/max-age=(\d+)/.exec(res.headers.get('cache-control') || '') || [])[1]) || 3600;
  const now = Date.now();
  cache = {
    keys: new Map(keys.map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })])),
    expires: now + maxAge * 1000,
    fetched: now
  };
}

async function getKey(kid) {
  const now = Date.now();
  // Se vuelve a pedir si caducó la copia, o si aparece una clave nueva (como mucho una vez por minuto)
  if (now >= cache.expires || (!cache.keys.has(kid) && now - cache.fetched > 60000)) await loadKeys();
  return cache.keys.get(kid);
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

// Devuelve el uid si el token es válido; null si no lo es.
async function verifyToken(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = decode(parts[0]);
    payload = decode(parts[1]);
  } catch (e) {
    return null;
  }
  if (!header || !payload || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const key = await getKey(header.kid);
  if (!key) return null;
  const signed = Buffer.from(parts[0] + '.' + parts[1]);
  if (!crypto.verify('RSA-SHA256', signed, key, Buffer.from(parts[2], 'base64url'))) return null;

  const now = Math.floor(Date.now() / 1000);
  if (!(payload.exp > now)) return null;
  if (!(payload.iat <= now + CLOCK_SKEW_S) || !(payload.auth_time <= now + CLOCK_SKEW_S)) return null;
  if (payload.aud !== PROJECT_ID || payload.iss !== 'https://securetoken.google.com/' + PROJECT_ID) return null;
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) return null;
  // La app solo ofrece entrar con Google
  if (payload.firebase?.sign_in_provider !== 'google.com') return null;
  return payload.sub;
}

function fail(statusCode, type, message) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: { type, message } })
  };
}

// Devuelve { uid } o { response } con el rechazo ya armado.
async function requireUser(event) {
  const header = event.headers?.authorization || event.headers?.Authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const rejected = { response: fail(401, 'sin_sesion', 'Inicia sesión y recarga la página para continuar.') };
  if (!token || token.length > 4096) return rejected;
  try {
    const uid = await verifyToken(token);
    return uid ? { uid } : rejected;
  } catch (e) {
    // No se pudieron obtener las claves de Google: no es culpa de la sesión
    console.error('auth:', e.message);
    return { response: fail(503, 'no_disponible', 'No pudimos comprobar tu sesión. Vuelve a intentarlo en un momento.') };
  }
}

module.exports = { requireUser, fail };
