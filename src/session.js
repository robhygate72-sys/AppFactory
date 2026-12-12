import crypto from 'node:crypto';

// Small signed-cookie helpers. Values are JSON, base64url-encoded, HMAC-SHA256 signed.
const b64 = (buf) => Buffer.from(buf).toString('base64url');

export function sign(secret, value, maxAgeSec) {
  const body = b64(JSON.stringify({ v: value, exp: Math.floor(Date.now() / 1000) + maxAgeSec }));
  const mac = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function unsign(secret, token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const { v, exp } = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (exp < Math.floor(Date.now() / 1000)) return null;
    return v;
  } catch {
    return null;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function cookie(name, value, { maxAge, secure }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function csrfToken(secret, sessionId) {
  return crypto.createHmac('sha256', secret).update(`csrf:${sessionId}`).digest('base64url');
}

export function randomId(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}
