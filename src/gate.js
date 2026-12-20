// The eWATER sign-in gate in front of every app.
//
// Apps made by App Factory get NO public address in Coolify, so Coolify's proxy
// (Traefik) has no route to them of its own. App Factory writes the only route,
// as a file in Traefik's dynamic-configuration folder, and that route always
// passes through a forward-auth check against App Factory (/_gate/verify).
// App code can't change this: it lives outside the repo, on the server.
//
// Sign-in flow for https://app.<APPS_DOMAIN>/some/page:
//  1. Traefik asks /_gate/verify. No valid app cookie -> 302 to App Factory /gate/login.
//  2. /gate/login signs the person in with Google (allowed accounts only), then sends them to
//     https://app/_af/callback?t=<short-lived token>&rd=/some/page
//  3. Traefik asks /_gate/verify about the callback; it checks the token, sets a
//     cookie that is valid for this one app's host only, and redirects to /some/page.
//     The app itself never sees the token.
//  4. Later requests carry the cookie; /_gate/verify answers 200 and passes
//     X-Auth-Email / X-Auth-Name to the app.
//
// Public apps (only where PUBLIC_APPS is on): the check lets every request through, with
// the identity headers blanked unless the visitor signed in at /_af/login.
//
// Who can open an app: by default everyone signed in with an allowed account.
// The owner can limit it to themselves, or to themselves plus chosen people; App Factory
// admins can always open it. The gate
// checks this on every request, so a change takes effect at once.
//
// Open paths: callers that can't do a Google sign-in (Claude connectors at /mcp,
// OAuth discovery at /.well-known, webhooks) need a way in. An admin can open named
// paths of one app in App Factory. /_gate/verify then lets requests to those paths
// through with no sign-in and with X-Auth-Email / X-Auth-Name blanked, so the app can
// tell them apart and must check their credentials itself. The list lives in App
// Factory's registry, never in the app's repo, so app code still can't open anything.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { sign, unsign, parseCookies } from './session.js';
import { noAccessPage, pausedPage, wakingPage, limitPage } from './views.js';
import { emailAllowed as allowedIn, accountPhrase, validEmail } from './config.js';

export const APP_COOKIE = 'af_app';

// Each app's own secret for checking who a visitor is (AF_IDENTITY_SECRET in the app's
// settings). The gate signs the identity it passes on with it, so an app can tell a
// request that came through the gate from one another app sent straight to it inside the
// server with made-up X-Auth-Email headers. Derived, so nothing extra is stored.
export const appIdentitySecret = (cfg, slug) => crypto.createHmac('sha256', cfg.sessionSecret).update(`app-factory:app-identity:${slug}`).digest('hex');

// X-Auth-Signature = hex HMAC-SHA256(AF_IDENTITY_SECRET, "<host>\n<email>\n<name>\n<time>"),
// where <name> is X-Auth-Name exactly as sent (URL-encoded) and <time> is X-Auth-Time
// (Unix seconds). An app accepts the identity only if this matches and the time is recent.
export function identityHeaders(cfg, app, host, email, nameEncoded, now = Date.now()) {
  const time = String(Math.floor(now / 1000));
  const signature = crypto.createHmac('sha256', appIdentitySecret(cfg, app.slug)).update(`${host}\n${email}\n${nameEncoded}\n${time}`).digest('hex');
  return { 'x-auth-email': email, 'x-auth-name': nameEncoded, 'x-auth-time': time, 'x-auth-signature': signature };
}
const APP_COOKIE_HOURS = 12;
const NATIVE_TOKEN_DAYS = 30;

// Separate keys per purpose, so a token or cookie made for one use can never be
// replayed as another (e.g. an app cookie as an App Factory session).
const subkey = (secret, purpose) => crypto.createHmac('sha256', secret).update(`app-factory:${purpose}`).digest('base64url');

// Is `dir` a mount point inside this container? (/proc/self/mountinfo field 5)
export async function isMountPoint(dir) {
  try {
    const info = await fs.readFile('/proc/self/mountinfo', 'utf8');
    const target = path.resolve(dir);
    return info.split('\n').some((line) => (line.split(' ')[4] || '').replace(/\\040/g, ' ') === target);
  } catch {
    return false;
  }
}

export function safePath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.startsWith('//') || p.includes('\\')) return '/';
  return p;
}

// ---- Who can open an app ----
// 'public' (anyone on the web, no sign-in) exists only where PUBLIC_APPS is on.
export const ACCESS_MODES = ['all', 'selected', 'owner', 'public'];
export const MAX_ACCESS_EMAILS = 100;
export const accessMode = (app) => (ACCESS_MODES.includes(app?.access?.mode) ? app.access.mode : 'all');
// Open to everyone who signs in, or to everyone at all: nobody is shut out.
export const openToAll = (app) => ['all', 'public'].includes(accessMode(app));
// Really public right now: the app chose it AND this App Factory allows public apps. An app
// marked public on an instance where the setting is off stays behind sign-in.
export const isPublicApp = (app, cfg) => !!cfg?.publicApps && accessMode(app) === 'public';

// May this signed-in person open the app? The owner always can, and so can App Factory
// admins, so that they can support and debug any app.
export function canOpen(app, email, adminEmails = []) {
  const who = String(email || '').toLowerCase();
  if (!who) return false;
  if (adminEmails.includes(who)) return true;
  if (openToAll(app) || who === String(app.createdBy || '').toLowerCase()) return true;
  return accessMode(app) === 'selected' && (app.access.emails || []).includes(who);
}

// Turns the access form into { mode, emails }, or says what's wrong. `cfg` decides which
// addresses can be chosen (those that can sign in) and whether 'public' is on offer.
export function parseAccess(mode, emailsInput, cfg) {
  if (!ACCESS_MODES.includes(mode) || (mode === 'public' && !cfg.publicApps)) return { error: 'Choose who can open the app.' };
  if (mode !== 'selected') return { mode, emails: [] };
  const emails = [];
  for (const raw of String(emailsInput || '').split(/[\s,;]+/).filter(Boolean)) {
    const e = raw.toLowerCase();
    if (cfg.inviteAnyone) {
      if (!validEmail(e)) return { error: `"${raw.slice(0, 80)}" isn't an email address.` };
      if (!emails.includes(e)) emails.push(e);
      continue;
    }
    const at = e.split('@');
    if (at.length !== 2 || !/^[a-z0-9._%+-]+$/.test(at[0]) || !allowedIn(cfg, e)) {
      const domains = cfg.allowedDomains.map((d) => '@' + d).join(', ');
      return { error: cfg.allowedEmails.length
        ? `"${raw.slice(0, 80)}" can't sign in to App Factory${domains ? ` (it isn't ${domains} or an invited address)` : ' (it hasn\'t been invited)'}.`
        : `"${raw.slice(0, 80)}" isn't an ${cfg.orgName} email address (${domains}).` };
    }
    if (!emails.includes(e)) emails.push(e);
  }
  if (!emails.length) return { error: 'Add at least one email address, or choose "Only me".' };
  if (emails.length > MAX_ACCESS_EMAILS) return { error: `Choose at most ${MAX_ACCESS_EMAILS} people.` };
  return { mode, emails };
}

// ---- Open paths ----
export const MAX_OPEN_PATHS = 8;
const OPEN_PATH_RE = /^(\/[A-Za-z0-9._~-]+)+$/;

// Turns what an admin typed ("/mcp, /.well-known/*") into a clean list, or says what's wrong.
export function parseOpenPaths(input) {
  const paths = [];
  for (const raw of String(input || '').split(/[\s,]+/).filter(Boolean)) {
    const p = raw.replace(/\/?\*$/, '').replace(/\/+$/, '');
    if (!p) return { error: 'Opening "/" would switch off sign-in for the whole app. Name the paths that need it, such as /mcp.' };
    if (p.length > 80 || !OPEN_PATH_RE.test(p) || p.split('/').some((seg) => seg === '.' || seg === '..')) {
      return { error: `"${raw.slice(0, 80)}" isn't a path App Factory can open. Use plain paths such as /mcp or /.well-known (letters, numbers, dots, hyphens and underscores).` };
    }
    if (p === '/_af' || p.startsWith('/_af/')) return { error: '/_af belongs to the sign-in gate and can\'t be opened.' };
    if (!paths.includes(p)) paths.push(p);
  }
  if (paths.length > MAX_OPEN_PATHS) return { error: `Open at most ${MAX_OPEN_PATHS} paths per app.` };
  return { paths };
}

// The paths that are open right now. A list that failed its check is stored but closed.
export const openPathsOf = (app) => (app?.open && !app.open.closed && Array.isArray(app.open.paths) ? app.open.paths : []);

// Is this request (the exact URI the visitor sent) under one of the app's open paths?
// Anything that an app might read as a different path than the one written (dot
// segments, encoded dots and slashes, doubled slashes, backslashes) is never open.
export function isOpenPath(app, rawUri) {
  const raw = String(rawUri || '').split('?')[0];
  if (!raw.startsWith('/') || /%2e|%2f|%5c|%00|\\|\/\/|\/\.{1,2}(\/|$)/i.test(raw)) return false;
  return openPathsOf(app).some((p) => raw === p || raw.startsWith(`${p}/`));
}

// A domain an owner may point at their app: a plain host name, not one of ours.
export function parseDomain(input, cfg) {
  const host = String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:?#].*$/, '').replace(/\.$/, '');
  if (!host) return { host: '' };
  if (host.length > 253 || !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(host)) return { error: `"${String(input).slice(0, 80)}" isn't a domain name. Use something like app.yourname.com.` };
  const ours = [cfg.appsDomain, cfg.marketingHost, new URL(cfg.publicUrl).hostname].filter(Boolean);
  if (ours.some((d) => host === d || host.endsWith(`.${d}`))) return { error: 'That address belongs to App Factory. Use a domain of your own.' };
  if (/\.(sslip|nip)\.io$/.test(host)) return { error: 'Use a domain of your own.' };
  return { host };
}

// hooks: what the limits need from the gate. seen(app) for every request; over(app) says
// the app has used its month's requests; wake(app) starts an app that is asleep;
// allowsDomain(app) says the owner's plan includes their own web address.
export function createGate({ cfg, registry, log = console, wantsBadge = () => false, hooks = {} }) {
  // The app's own domain, while its owner's plan allows one.
  const customHost = (app) => (app?.domain?.host && hooks.allowsDomain?.(app) ? app.domain.host : null);
  const hostsOf = (app) => [new URL(app.url).host, ...(customHost(app) ? [customHost(app)] : [])];
  const hostRule = (app) => {
    const r = hostsOf(app).map((h) => `Host(\`${h}\`)`).join(' || ');
    return hostsOf(app).length > 1 ? `(${r})` : r;
  };
  const tokenKey = subkey(cfg.sessionSecret, 'gate-token');
  const cookieKey = subkey(cfg.sessionSecret, 'gate-cookie');
  // Where visitors are sent to sign in: App Factory's public address.
  const gateUrlOf = () => cfg.publicUrl.replace(/\/$/, '');
  // Where the proxy asks "is this visitor signed in?". This must NOT go back through
  // the proxy (it would overwrite X-Forwarded-Host with App Factory's own name), so it
  // is App Factory's address on the server's internal Docker network.
  const verifyBaseOf = () => {
    if (cfg.gateUrl) return cfg.gateUrl.replace(/\/$/, '');
    if (process.env.COOLIFY_CONTAINER_NAME) return `http://${process.env.COOLIFY_CONTAINER_NAME}:${cfg.port}`;
    const ip = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
    return `http://${ip || '127.0.0.1'}:${cfg.port}`;
  };

  const emailAllowed = (email) => allowedIn(cfg, email);

  async function appForHost(rawHost) {
    const host = String(rawHost || '').toLowerCase().replace(/:\d+$/, '');
    const suffix = `.${cfg.appsDomain}`;
    if (!cfg.appsDomain || !host.endsWith(suffix)) {
      // Not one of our addresses: an app's own domain, perhaps.
      const own = registry.forDomain?.(host);
      return own && customHost(own) === host ? { app: own, host } : null;
    }
    const slug = host.slice(0, -suffix.length);
    if (!/^[a-z0-9-]+$/.test(slug)) return null;
    const app = await registry.get(slug);
    return app && app.url === `https://${host}` ? { app, host } : null;
  }

  // Called by Traefik (forwardAuth) for every request to every app.
  async function verify(req, res) {
    const found = await appForHost(req.headers['x-forwarded-host']);
    if (!found) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      return res.end('Unknown app');
    }
    const { app, host } = found;
    const uri = new URL(req.headers['x-forwarded-uri'] || '/', `https://${host}`);
    const cookieAttrs = 'Path=/; HttpOnly; Secure; SameSite=Lax';
    const toLogin = () => {
      const method = String(req.headers['x-forwarded-method'] || 'GET').toUpperCase();
      // A program (a native app, say) can't follow a sign-in page: tell it plainly instead.
      if ((method !== 'GET' && method !== 'HEAD') || req.headers.authorization) {
        res.writeHead(401, { 'content-type': 'text/plain' });
        return res.end(`Sign in with ${accountPhrase(cfg)}`);
      }
      const next = `${gateUrlOf()}/gate/login?host=${encodeURIComponent(host)}&rd=${encodeURIComponent(uri.pathname + uri.search)}`;
      res.writeHead(302, { location: next, 'cache-control': 'no-store' });
      return res.end();
    };

    if (uri.pathname === '/_af/callback') {
      const t = unsign(tokenKey, uri.searchParams.get('t'));
      if (!t || t.host !== host || !emailAllowed(t.email)) return toLogin();
      const value = sign(cookieKey, { host, email: t.email, name: t.name || '' }, APP_COOKIE_HOURS * 3600);
      res.writeHead(302, {
        // Always a full URL: the proxy resolves relative redirects against the address it
        // used to reach App Factory, which would send the visitor to an internal name.
        location: `https://${host}${safePath(uri.searchParams.get('rd'))}`,
        'set-cookie': `${APP_COOKIE}=${value}; ${cookieAttrs}; Max-Age=${APP_COOKIE_HOURS * 3600}`,
        'cache-control': 'no-store',
      });
      return res.end();
    }
    if (uri.pathname === '/_af/login') {
      // Sign in on purpose (for a public app, which never asks): back to the app afterwards.
      const method = String(req.headers['x-forwarded-method'] || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') return toLogin();
      const rd = safePath(uri.searchParams.get('rd') || '/');
      res.writeHead(302, { location: `${gateUrlOf()}/gate/login?host=${encodeURIComponent(host)}&rd=${encodeURIComponent(rd)}`, 'cache-control': 'no-store' });
      return res.end();
    }
    if (uri.pathname === '/_af/logout') {
      res.writeHead(302, { location: `${gateUrlOf()}/`, 'set-cookie': `${APP_COOKIE}=; ${cookieAttrs}; Max-Age=0` });
      return res.end();
    }

    // Paused (its owner's plan has ended): nobody reaches the app, and visitors are told why.
    if (app.suspended) {
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '3600' });
      return res.end(pausedPage({ app, factoryUrl: gateUrlOf() }));
    }

    hooks.seen?.(app);
    // Asleep (nobody had opened it for a while): start it, and ask the visitor to wait.
    if (app.asleep) {
      hooks.wake?.(app);
      res.writeHead(503, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '10' });
      return res.end(wakingPage({ app }));
    }
    // Over its plan's requests for the month.
    if (hooks.over?.(app)) {
      res.writeHead(429, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '3600' });
      return res.end(limitPage({ app, factoryUrl: gateUrlOf() }));
    }

    // Open paths: no sign-in, and no identity either. The blank headers replace anything
    // the caller sent, so nobody can claim to be a signed-in person on these paths.
    if (isOpenPath(app, req.headers['x-forwarded-uri'])) {
      res.writeHead(200, { 'content-type': 'text/plain', ...identityHeaders(cfg, app, host, '', '') });
      return res.end('open');
    }

    // A native Android app signs in with a token from /native/token (see nativeExchange), sent as
    // "Authorization: Bearer". It stands for its person as the app cookie does. Any other bearer
    // (an app's own API keys, say) is left alone and passed through to the app.
    const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
    const n = bearer ? unsign(cookieKey, bearer) : null;
    const c = n?.kind === 'native' ? n : unsign(cookieKey, parseCookies(req.headers.cookie)[APP_COOKIE]);
    const signedIn = c && c.host === host && emailAllowed(c.email);

    // A public app: everyone gets in with no sign-in. Someone who has signed in to it
    // (through /_af/login) is still named to the app; everyone else arrives with blank
    // identity headers, replacing anything the caller sent.
    if (isPublicApp(app, cfg)) {
      res.writeHead(200, {
        'content-type': 'text/plain',
        ...identityHeaders(cfg, app, host, signedIn ? c.email : '', signedIn ? encodeURIComponent(c.name || '') : ''),
      });
      return res.end('public');
    }

    if (signedIn) {
      // Signed in, but the owner has limited who can open this app.
      if (!canOpen(app, c.email, cfg.adminEmails)) {
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' });
        return res.end(noAccessPage({ app, email: c.email, factoryUrl: gateUrlOf() }));
      }
      res.writeHead(200, {
        'content-type': 'text/plain',
        ...identityHeaders(cfg, app, host, c.email, encodeURIComponent(c.name || '')),
      });
      return res.end('ok');
    }
    return toLogin();
  }

  // App Factory side: the person is signed in to App Factory; hand them to the app.
  async function loginRedirect(user, query) {
    const found = await appForHost(query.get('host'));
    if (!found) return null;
    const token = sign(tokenKey, { host: found.host, email: user.email, name: user.name }, 120);
    const rd = safePath(query.get('rd') || '/');
    return `https://${found.host}/_af/callback?t=${encodeURIComponent(token)}&rd=${encodeURIComponent(rd)}`;
  }

  // ---- Native apps: sign in with a one-time code and a PKCE challenge ----
  // 1. The app opens App Factory's /native/login in a browser tab (the person signs in with Google
  //    as usual). nativeStart checks the app and that the way back is the app's own address
  //    (<package id>://auth), then makes a code that lives 2 minutes and works once.
  // 2. The app swaps the code and its secret (the verifier of the challenge it sent) for a token.
  //    Another app that grabbed the code can't, because it never had the verifier.
  const usedCodes = new Map();
  const b64sha = (s) => crypto.createHash('sha256').update(s).digest('base64url');
  async function nativeCheck(user, query) {
    const app = await registry.get(String(query.get('app') || ''));
    // A web address's scheme can't hold "_", which package ids do: the app's is its id with "-".
    const pkg = app?.android?.packageId?.replace(/_/g, '-');
    if (!app || app.android?.source !== 'native' || !pkg) return { error: 'That isn\'t a native Android app made here.' };
    if (!(isPublicApp(app, cfg) || canOpen(app, user.email, cfg.adminEmails)) || !emailAllowed(user.email)) return { error: 'You can\'t open that app.' };
    if (query.get('redirect') !== `${pkg}://auth`) return { error: 'That app can only be signed in from itself.' };
    const challenge = String(query.get('challenge') || '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) return { error: 'The sign-in request is incomplete.' };
    return { app, pkg, challenge };
  }
  async function nativeStart(user, query) {
    const ok = await nativeCheck(user, query);
    if (ok.error) return ok;
    const { app, pkg, challenge } = ok;
    const code = sign(tokenKey, { kind: 'ncode', slug: app.slug, email: user.email, name: user.name || '', challenge, id: crypto.randomBytes(9).toString('base64url') }, 120);
    const state = String(query.get('state') || '').slice(0, 100);
    return { location: `${pkg}://auth?code=${encodeURIComponent(code)}${/^[A-Za-z0-9_-]*$/.test(state) && state ? `&state=${state}` : ''}` };
  }
  async function nativeExchange(code, verifier) {
    const c = unsign(tokenKey, String(code || ''));
    if (!c || c.kind !== 'ncode' || typeof verifier !== 'string' || verifier.length < 43 || verifier.length > 128) return { error: 'invalid_grant' };
    if (b64sha(verifier) !== c.challenge) return { error: 'invalid_grant' };
    const now = Date.now();
    for (const [k, exp] of usedCodes) if (exp < now) usedCodes.delete(k);
    if (usedCodes.has(c.id)) return { error: 'invalid_grant' };
    usedCodes.set(c.id, now + 130000);
    const app = await registry.get(c.slug);
    if (!app || !emailAllowed(c.email) || !(isPublicApp(app, cfg) || canOpen(app, c.email, cfg.adminEmails))) return { error: 'invalid_grant' };
    // The address the app was built to call (its own domain, if it has one).
    const host = app.android?.host || new URL(app.url).host;
    const ttl = NATIVE_TOKEN_DAYS * 86400;
    return { token: sign(cookieKey, { kind: 'native', host, email: c.email, name: c.name }, ttl), expires_in: ttl, email: c.email, name: c.name, host };
  }

  // ---- Traefik route files ----
  const dir = cfg.traefikDir;
  const routeFile = (slug) => path.join(dir, `af-${slug}.yml`);
  const gateFile = () => path.join(dir, 'af-gate.yml');
  // The "Built with" route of an app whose plan shows the line (see badge.js). App names
  // never contain "--", so this can't be mistaken for another app's route file.
  const badgeFile = (slug) => path.join(dir, `af--b-${slug}.yml`);

  // The route that answers /.well-known/assetlinks.json for an app with an Android app
  // (see android.js): Android reads it, with no sign-in, to show the app full screen.
  const assetFile = (slug) => path.join(dir, `af--a-${slug}.yml`);

  async function writeAtomic(file, text) {
    const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
    await fs.writeFile(tmp, text);
    await fs.rename(tmp, file);
  }

  function gateYaml() {
    return `# Written by eWATER App Factory. Do not edit; it is rewritten automatically.
http:
  middlewares:
    af-gate:
      forwardAuth:
        address: "${verifyBaseOf()}/_gate/verify"
        trustForwardHeader: false
        authResponseHeaders:
          - X-Auth-Email
          - X-Auth-Name
          - X-Auth-Time
          - X-Auth-Signature
    af-https:
      redirectScheme:
        scheme: https
`;
  }

  function routeYaml(app) {
    const n = `af-${app.slug}`;
    return `# Written by eWATER App Factory for ${app.slug}. Do not edit; it is rewritten automatically.
# This is the only public route to the app, and every request passes App Factory's sign-in check.
http:
  routers:
    ${n}:
      rule: "${hostRule(app)}"
      entryPoints:
        - https
      service: ${n}
      middlewares:
        - af-gate
      tls:
        certResolver: letsencrypt
    ${n}-http:
      rule: "${hostRule(app)}"
      entryPoints:
        - http
      service: ${n}
      middlewares:
        - af-https
  services:
    ${n}:
      loadBalancer:
        servers:
          - url: "http://${app.coolifyUuid}:${cfg.appPort}"
`;
  }

  // Page loads (GET requests that ask for HTML) go through App Factory, which adds the
  // "Built with" line; the longer rule wins over the app's own route for those requests
  // only. It is a file of its own, so a proxy that can't read it still serves the app.
  function badgeYaml(app) {
    const n = `afb-${app.slug}`;
    return `# Written by App Factory for ${app.slug}. Do not edit; it is rewritten automatically.
# Page loads pass through App Factory, which adds the "Built with" line of this app's plan.
http:
  routers:
    ${n}:
      rule: "${hostRule(app)} && Method(\`GET\`) && HeaderRegexp(\`Accept\`, \`text/html\`)"
      priority: 10000
      entryPoints:
        - https
      service: ${n}
      middlewares:
        - af-gate
      tls:
        certResolver: letsencrypt
  services:
    ${n}:
      loadBalancer:
        servers:
          - url: "${verifyBaseOf()}"
`;
  }

  function assetYaml(app) {
    const n = `afa-${app.slug}`;
    return `# Written by App Factory for ${app.slug}. Do not edit; it is rewritten automatically.
# Android asks the app's address for this one file, to check the Android app belongs to it.
http:
  routers:
    ${n}:
      rule: "${hostRule(app)} && Path(\`/.well-known/assetlinks.json\`)"
      priority: 20000
      entryPoints:
        - https
      service: ${n}
      tls:
        certResolver: letsencrypt
  services:
    ${n}:
      loadBalancer:
        servers:
          - url: "${verifyBaseOf()}"
`;
  }

  return {
    verify,
    loginRedirect,
    verifyAddress: () => `${verifyBaseOf()}/_gate/verify`,
    async ensureGate() {
      await writeAtomic(gateFile(), gateYaml());
    },
    async writeRoute(app) {
      await writeAtomic(gateFile(), gateYaml());
      await writeAtomic(routeFile(app.slug), routeYaml(app));
      if (wantsBadge(app)) await writeAtomic(badgeFile(app.slug), badgeYaml(app));
      else await fs.rm(badgeFile(app.slug), { force: true });
      if (app.android?.fingerprint) await writeAtomic(assetFile(app.slug), assetYaml(app));
      else await fs.rm(assetFile(app.slug), { force: true });
    },
    async removeRoute(slug) {
      await fs.rm(routeFile(slug), { force: true });
      await fs.rm(badgeFile(slug), { force: true });
      await fs.rm(assetFile(slug), { force: true });
    },
    async badgeRouteExists(slug) {
      try { await fs.access(badgeFile(slug)); return true; } catch { return false; }
    },
    async routeExists(slug) {
      try { await fs.access(routeFile(slug)); return true; } catch { return false; }
    },
    // True only when the folder really is Coolify's proxy folder (it holds Coolify's own
    // route files), not an empty folder inside App Factory's container.
    async proxyFolderReady() {
      if (!dir) return 'TRAEFIK_DYNAMIC_DIR is not set';
      let names;
      try { names = await fs.readdir(dir); } catch (e) { return e.message; }
      // Mounted from the server (checked in the kernel's mount table), or already holds
      // files that aren't ours. Either way it isn't just an empty folder in this container.
      const mounted = await isMountPoint(dir);
      const hasOthers = names.some((n) => !n.startsWith('af-') && !n.startsWith('.'));
      if (!mounted && !hasOthers) {
        return `${dir} is not mounted from the server. In Coolify add Persistent Storage → Directory mount: source /data/coolify/proxy/dynamic, destination ${dir}, then redeploy App Factory`;
      }
      return this.dirWritable();
    },
    async dirWritable() {
      try {
        const probe = path.join(dir, `.af-probe-${process.pid}`);
        await fs.writeFile(probe, 'x');
        await fs.rm(probe);
        return true;
      } catch (e) {
        return e.message;
      }
    },
    // Re-write every app's route at start-up, in case a file was deleted.
    nativeCheck,
    nativeStart,
    nativeExchange,
    async healAll() {
      try {
        await this.ensureGate();
        for (const app of await registry.all()) if (app.coolifyUuid && app.steps?.gated) await this.writeRoute(app);
      } catch (e) {
        log.error?.(`[gate] could not write route files: ${e.message}`);
      }
    },
  };
}
