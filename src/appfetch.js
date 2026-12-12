// Lets a connected AI look at a running app: one GET to the app's own address inside
// the server, made as the signed-in person, exactly as the sign-in gate would pass it on.
//
// What keeps this safe:
//   - GET only, no body, and no headers from the caller. The identity headers are set
//     here from the connector's verified sign-in, the same two the gate sets.
//   - The address is always the named app's own container; the caller gives a path only.
//   - Redirects are never followed. They are reported instead.
//   - Fixed time and size limits, and what comes back must be what it says it is.

export const FETCH_TIMEOUT_MS = 15000;
export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PATH = 2000;

const IMAGE_TYPES = {
  'image/png': (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};
const isText = (type) => type.startsWith('text/') || /^application\/(json|xml|javascript|x-ndjson|x-www-form-urlencoded|[a-z0-9.+-]+\+(json|xml))$/.test(type);

// A path on the app, or a reason it is refused. Anything that could point the request
// somewhere else is turned away rather than tidied up.
export function checkAppPath(input) {
  if (typeof input !== 'string' || !input) return { error: 'Give a path on the app, such as "/api/view".' };
  if (input.length > MAX_PATH) return { error: 'That path is too long.' };
  if (!input.startsWith('/') || input.startsWith('//')) return { error: 'The path must start with a single "/". Give a path on the app, not a web address.' };
  // eslint-disable-next-line no-control-regex
  if (/[\\@#\s\x00-\x1f\x7f]/.test(input)) return { error: 'The path can\'t contain "\\", "@", "#", spaces or control characters.' };
  const pathPart = input.split('?')[0];
  let decoded = pathPart;
  try { for (let i = 0; i < 3; i++) decoded = decodeURIComponent(decoded); } catch { return { error: 'The path has a broken % code in it.' }; }
  if (/[\\@]/.test(decoded) || decoded.includes('//') || decoded.split('/').some((s) => s === '..' || s === '.')) return { error: 'The path can\'t contain "..", "//", "\\" or "@", plain or %-encoded.' };
  if (pathPart === '/_af' || pathPart.startsWith('/_af/')) return { error: 'Paths under /_af belong to App Factory\'s sign-in, not the app.' };
  return { path: input };
}

export function createAppFetch({ cfg, address = (app) => `http://${app.coolifyUuid}:${cfg.appPort}`, fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS }) {
  // Reads at most `limit` bytes of the answer, then stops listening.
  async function readUpTo(res, limit) {
    const chunks = [];
    let size = 0;
    let over = false;
    if (res.body) {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) { over = true; chunks.push(Buffer.from(value.subarray(0, value.length - (size - limit)))); await reader.cancel().catch(() => {}); break; }
        chunks.push(Buffer.from(value));
      }
    }
    return { bytes: Buffer.concat(chunks), over };
  }

  // -> { status, type, kind: 'text'|'image'|'redirect'|'other', ... } or { error }
  return async function appFetch(app, user, rawPath) {
    const checked = checkAppPath(rawPath);
    if (checked.error) return { error: checked.error };
    if (!/^[a-z0-9][a-z0-9.-]{0,62}$/i.test(String(app.coolifyUuid || ''))) return { error: `${app.name} isn't running yet.` };
    const base = new URL(address(app));
    const url = new URL(base.origin + checked.path);
    // Belt and braces: whatever the path was, the request goes to this app and nowhere else.
    if (url.origin !== base.origin || url.username || url.password) return { error: 'That path is not on the app.' };

    let res;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      res = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        signal: ctl.signal,
        headers: { 'x-auth-email': user.email, 'x-auth-name': encodeURIComponent(user.name || ''), accept: '*/*', 'user-agent': 'AppFactory-Connector' },
      });
      const status = res.status;
      const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (status >= 300 && status < 400) {
        await res.body?.cancel().catch(() => {});
        return { status, kind: 'redirect', location: String(res.headers.get('location') || '').slice(0, 500), size: 0 };
      }
      if (Object.hasOwn(IMAGE_TYPES, type)) {
        const { bytes, over } = await readUpTo(res, MAX_IMAGE_BYTES);
        if (over) return { status, type, kind: 'other', size: null, note: `The image is over ${MAX_IMAGE_BYTES / 1024 / 1024} MB, too big to show here.` };
        if (!IMAGE_TYPES[type](bytes)) return { status, type, kind: 'other', size: bytes.length, note: `The app says this is ${type}, but the content isn't. Not shown.` };
        return { status, type, kind: 'image', size: bytes.length, bytes };
      }
      if (isText(type)) {
        const { bytes, over } = await readUpTo(res, MAX_TEXT_BYTES);
        if (bytes.includes(0)) return { status, type, kind: 'other', size: bytes.length, note: `The app says this is ${type}, but the content is not text. Not shown.` };
        return { status, type, kind: 'text', size: bytes.length, text: bytes.toString('utf8'), truncated: over };
      }
      await res.body?.cancel().catch(() => {});
      return { status, type: type || null, kind: 'other', size: null, note: 'Only text, JSON and PNG, JPEG or WebP images can be shown here.' };
    } catch (e) {
      if (ctl.signal.aborted) return { error: `${app.name} didn't answer within ${Math.round(timeoutMs / 1000)} seconds.` };
      return { error: `Couldn't reach ${app.name}. It may be stopped or still starting.` };
    } finally {
      clearTimeout(timer);
    }
  };
}
