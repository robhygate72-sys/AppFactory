// The "Built with" line on apps whose plan shows it.
//
// An app's code can't be trusted to show the line (its owner's AI could take it out), so
// it is added on the way out instead. For such an app the gate writes a second route
// (see gate.js): page loads, meaning GET requests that ask for text/html, go to App Factory
// here rather than straight to the app. App Factory asks the app for the page on the
// server's internal network, passes on everything exactly as it was, and adds one small
// grey line at the top of an HTML answer. Everything else (the app's API calls, pictures,
// scripts, web sockets, form posts) still goes straight to the app and is untouched.
//
// The sign-in check runs in front of this route as it does in front of the app, and the
// identity headers it adds are passed on, so the app sees the same request either way.
import http from 'node:http';
import zlib from 'node:zlib';

const MAX_PAGE = 3 * 1024 * 1024; // bigger pages are passed on as they are
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length']);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const BADGE_TEXT = 'https://AppFactory.Build';

export function badgeHtml(cfg, app) {
  const site = cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl;
  const href = `${site}/?ref=app-${encodeURIComponent(app.slug)}`;
  const text = cfg.badgeText || BADGE_TEXT;
  return `<div data-af-badge style="all:initial;display:block;font:12px/1.7 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#8a94a0;text-align:center;padding:1px 8px;background:#f6f7f8;border-bottom:1px solid #e6e9ec">Built with <a href="${esc(href)}" target="_blank" rel="noopener" style="color:#8a94a0;text-decoration:underline">${esc(text)}</a></div>`;
}

// Puts the line just inside <body>, or failing that after <html> or the doctype, so the
// page keeps its own doctype first.
export function addBadge(html, line) {
  if (html.includes('data-af-badge')) return html;
  for (const re of [/<body\b[^>]*>/i, /<\/head\s*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]) {
    const m = re.exec(html);
    if (m) return html.slice(0, m.index + m[0].length) + line + html.slice(m.index + m[0].length);
  }
  return line + html;
}

function unpack(buf, encoding) {
  const e = String(encoding || '').trim().toLowerCase();
  if (!e || e === 'identity') return buf;
  if (e === 'gzip' || e === 'x-gzip') return zlib.gunzipSync(buf);
  if (e === 'br') return zlib.brotliDecompressSync(buf);
  if (e === 'deflate') return zlib.inflateSync(buf);
  return null; // an encoding we can't read: pass the page on as it is
}

export function createBadge({ cfg, registry, limits, address = (app) => ({ host: app.coolifyUuid, port: Number(cfg.appPort) }), log = console, timeoutMs = 60000 }) {
  // The app this request is for, if its address is one of ours.
  async function appFor(rawHost) {
    const host = String(rawHost || '').toLowerCase().replace(/:\d+$/, '');
    const suffix = `.${cfg.appsDomain}`;
    if (!cfg.appsDomain || !host.endsWith(suffix)) {
      // An app's own domain (a plan that allows one).
      const own = registry.forDomain?.(host);
      return own?.coolifyUuid && limits?.forApp(own).customDomains ? own : null;
    }
    const slug = host.slice(0, -suffix.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const app = await registry.get(slug);
    return app?.coolifyUuid ? app : null;
  }

  const wants = (app) => { const l = limits?.forApp(app); return l?.kind === 'plan' && !!l.badge; };

  // Answers a page request for an app by fetching it from the app and adding the line.
  async function proxy(req, res, app) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' });
      return res.end('Method not allowed');
    }
    const headers = { ...req.headers, 'accept-encoding': 'identity' };
    delete headers.connection;
    const to = address(app);
    await new Promise((resolve) => {
      const up = http.request({ host: to.host, port: to.port, method: req.method, path: req.url, headers, timeout: timeoutMs }, (r) => {
        const out = {};
        for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k)) out[k] = v;
        const isPage = req.method === 'GET' && /^text\/html\b/i.test(String(r.headers['content-type'] || '')) && r.statusCode !== 304 && r.statusCode !== 204;
        if (!isPage || !wants(app)) {
          if (r.headers['content-length']) out['content-length'] = r.headers['content-length'];
          res.writeHead(r.statusCode, out);
          r.pipe(res);
          r.on('end', resolve);
          r.on('error', resolve);
          return;
        }
        const chunks = [];
        let size = 0;
        let passing = false;
        r.on('data', (c) => {
          if (passing) return void res.write(c);
          size += c.length;
          chunks.push(c);
          if (size > MAX_PAGE) {
            // Too big to hold: send what we have and the rest as it comes, unchanged.
            passing = true;
            res.writeHead(r.statusCode, out);
            for (const x of chunks) res.write(x);
          }
        });
        r.on('error', () => { if (!res.headersSent) { res.writeHead(502, { 'content-type': 'text/plain' }); } res.end(); resolve(); });
        r.on('end', () => {
          if (passing) { res.end(); return resolve(); }
          let body = Buffer.concat(chunks);
          try {
            const plain = unpack(body, r.headers['content-encoding']);
            if (plain) {
              body = Buffer.from(addBadge(plain.toString('utf8'), badgeHtml(cfg, app)), 'utf8');
              delete out['content-encoding'];
              delete out.etag; // the page is no longer byte-for-byte the app's
            }
          } catch (e) {
            log.error?.(`[badge] ${app.slug}: ${e.message}`);
          }
          out['content-length'] = String(body.length);
          res.writeHead(r.statusCode, out);
          res.end(body);
          resolve();
        });
      });
      up.on('timeout', () => up.destroy(new Error('timeout')));
      up.on('error', (e) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(`${app.name} isn't answering right now. Try again in a moment.`);
        } else res.end();
        log.error?.(`[badge] ${app.slug}: ${e.message}`);
        resolve();
      });
      up.end();
    });
  }

  return { appFor, wants, proxy };
}
