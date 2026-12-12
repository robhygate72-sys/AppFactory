// A public App Factory: people invited by email from any domain, and apps their owners
// open to the whole web. These settings are off on the eWATER instance, which must not change.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { loadConfig, emailAllowed, whoMaySignIn } from '../src/config.js';
import { createGate, parseAccess, canOpen, isPublicApp, openToAll } from '../src/gate.js';
import { createGoogleAuth } from '../src/auth.js';
import { sign } from '../src/session.js';
import crypto from 'node:crypto';

const base = {
  PUBLIC_URL: 'https://factory.161.35.149.92.sslip.io',
  SESSION_SECRET: 'y'.repeat(40),
  APPS_DOMAIN: '161.35.149.92.sslip.io',
};
const publicCfg = loadConfig({ ...base, ALLOWED_EMAILS: 'Rob@Gmail.com, friend@outlook.com', PUBLIC_APPS: 'true', ORG_NAME: 'AppFactory.build' });
const ewaterCfg = loadConfig({ ...base, ALLOWED_GOOGLE_DOMAINS: 'ewater.services' });

test('listed addresses sign in from any domain; the eWATER instance is unchanged', () => {
  assert.equal(emailAllowed(publicCfg, 'rob@gmail.com'), true);
  assert.equal(emailAllowed(publicCfg, 'ROB@gmail.com'), true);
  assert.equal(emailAllowed(publicCfg, 'stranger@gmail.com'), false);
  assert.equal(emailAllowed(publicCfg, 'x@ewater.services'), false);
  assert.equal(emailAllowed(ewaterCfg, 'x@ewater.services'), true);
  assert.equal(emailAllowed(ewaterCfg, 'rob@gmail.com'), false);
  assert.equal(whoMaySignIn(publicCfg), 'invited people');
  assert.equal(whoMaySignIn(ewaterCfg), '@ewater.services');
  assert.equal(publicCfg.orgName, 'AppFactory.build');
  assert.equal(ewaterCfg.orgName, 'eWATER');
  assert.equal(ewaterCfg.publicApps, false);
});

test('"public" is a choice only where PUBLIC_APPS is on, and selected people can be any invited address', () => {
  assert.ok(parseAccess('public', '', ewaterCfg).error);
  assert.deepEqual(parseAccess('public', '', publicCfg), { mode: 'public', emails: [] });
  assert.deepEqual(parseAccess('selected', 'friend@outlook.com', publicCfg), { mode: 'selected', emails: ['friend@outlook.com'] });
  assert.match(parseAccess('selected', 'stranger@gmail.com', publicCfg).error, /can't sign in/);
  assert.match(parseAccess('selected', 'x@gmail.com', ewaterCfg).error, /isn't an eWATER email address/);
  const app = { access: { mode: 'public' }, createdBy: 'rob@gmail.com' };
  assert.equal(isPublicApp(app, publicCfg), true);
  assert.equal(isPublicApp(app, ewaterCfg), false, 'an app marked public stays behind sign-in where the setting is off');
  assert.equal(openToAll(app), true);
  assert.equal(canOpen(app, 'friend@outlook.com'), true);
});

// Calls the gate as Traefik would, and returns what it answered.
async function ask(gate, host, uri, headers = {}) {
  const out = { status: 0, headers: {} };
  const res = { writeHead(s, h = {}) { out.status = s; out.headers = h; }, end() {} };
  await gate.verify({ headers: { 'x-forwarded-host': host, 'x-forwarded-uri': uri, 'x-forwarded-method': 'GET', ...headers } }, res);
  return out;
}

test('gate: a public app lets everyone in with blank identity; signed-in visitors are still named', async () => {
  const host = `shop.${publicCfg.appsDomain}`;
  const apps = {
    shop: { slug: 'shop', url: `https://${host}`, createdBy: 'rob@gmail.com', access: { mode: 'public' } },
    private: { slug: 'private', url: `https://private.${publicCfg.appsDomain}`, createdBy: 'rob@gmail.com', access: { mode: 'owner' } },
  };
  const registry = { get: async (slug) => apps[slug] || null, all: async () => Object.values(apps) };
  const gate = createGate({ cfg: publicCfg, registry, log: { info() {}, error() {} } });

  // No sign-in at all: in, and anything the caller claims about itself is blanked.
  let r = await ask(gate, host, '/', { 'x-auth-email': 'forged@evil.test' });
  assert.equal(r.status, 200);
  assert.equal(r.headers['x-auth-email'], '');

  // Signing in on purpose: /_af/login goes to App Factory's sign-in, then back to the page.
  r = await ask(gate, host, '/_af/login?rd=/basket');
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, `${publicCfg.publicUrl}/gate/login?host=${encodeURIComponent(host)}&rd=${encodeURIComponent('/basket')}`);

  // With this app's cookie the visitor is named to the app.
  const cookieKey = crypto.createHmac('sha256', publicCfg.sessionSecret).update('app-factory:gate-cookie').digest('base64url');
  const cookie = `af_app=${sign(cookieKey, { host, email: 'friend@outlook.com', name: 'Friend' }, 3600)}`;
  r = await ask(gate, host, '/', { cookie });
  assert.equal(r.status, 200);
  assert.equal(r.headers['x-auth-email'], 'friend@outlook.com');

  // Other apps keep their sign-in.
  r = await ask(gate, `private.${publicCfg.appsDomain}`, '/');
  assert.equal(r.status, 302);

  // The same public app on an instance without PUBLIC_APPS asks for sign-in.
  const strict = createGate({ cfg: { ...publicCfg, publicApps: false }, registry, log: { info() {}, error() {} } });
  r = await ask(strict, host, '/');
  assert.equal(r.status, 302);
});

// A stand-in for Google, to check who App Factory lets in.
const keys = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
let nextToken = null;
const google = http.createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/jwks') return res.end(JSON.stringify({ keys: [jwk] }));
  return res.end(JSON.stringify({ id_token: nextToken }));
});
await new Promise((r) => google.listen(0, '127.0.0.1', r));
const gUrl = `http://127.0.0.1:${google.address().port}`;
after(() => google.close());

test('Google sign-in: invited Gmail accounts get in; others are told they have not been invited', async () => {
  const cfg = { ...publicCfg, googleClientId: 'cid', googleClientSecret: 's', googleTokenUrl: `${gUrl}/token`, googleJwksUrl: `${gUrl}/jwks`, googleIssuers: ['https://accounts.google.com'] };
  const auth = createGoogleAuth(cfg);
  const token = (claims) => new SignJWT({ email_verified: true, nonce: 'n', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer('https://accounts.google.com').setAudience('cid').setIssuedAt().setExpirationTime('5m').sign(keys.privateKey);

  nextToken = await token({ email: 'rob@gmail.com', name: 'Rob' });
  assert.equal((await auth.exchange('code', 'n')).email, 'rob@gmail.com');

  nextToken = await token({ email: 'stranger@gmail.com' });
  await assert.rejects(auth.exchange('code', 'n'), (e) => e.forbidden && /hasn't been invited/.test(e.message));

  nextToken = await token({ email: 'rob@gmail.com', email_verified: false });
  await assert.rejects(auth.exchange('code', 'n'), /not verified/);

  // No Workspace hint is sent to Google when people come from any domain.
  assert.equal(new URL(auth.authUrl({ state: 's', nonce: 'n' })).searchParams.get('hd'), null);
});

test('the site icon is served only when SITE_ICON names one, and only that file', async () => {
  const { createApp } = await import('../src/server.js');
  const os = (await import('node:os')).default;
  const fs = (await import('node:fs/promises')).default;
  const path = (await import('node:path')).default;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-icon-'));
  const run = async (env) => {
    const cfg = loadConfig({ ...base, DATA_DIR: dir, ...env });
    const srv = createApp(cfg, { log: { info() {}, error() {} } });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${srv.address().port}`;
    const out = { svg: await fetch(`${url}/icon.svg`), ico: await fetch(`${url}/favicon.ico`), page: await (await fetch(url)).text() };
    srv.close();
    return out;
  };
  const on = await run({ SITE_ICON: 'appfactory-icon.svg', ALLOWED_EMAILS: 'rob@gmail.com' });
  assert.equal(on.svg.status, 200);
  assert.equal(on.svg.headers.get('content-type'), 'image/svg+xml');
  assert.equal(on.ico.status, 200);
  assert.match(on.page, /<link rel="icon" href="\/icon.svg"/);
  const off = await run({ SITE_ICON: '../package.json', ALLOWED_GOOGLE_DOMAINS: 'ewater.services' });
  assert.notEqual(off.svg.headers.get('content-type'), 'image/svg+xml', 'no icon file is served');
  assert.doesNotMatch(off.page, /rel="icon"/);
});

test('two App Factories sharing the data folder (as during a deploy) see each other\'s saves', async () => {
  const { createRegistry } = await import('../src/registry.js');
  const os = (await import('node:os')).default;
  const fs = (await import('node:fs/promises')).default;
  const path = (await import('node:path')).default;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-reg-'));
  const oldOne = createRegistry(dir);
  const newOne = createRegistry(dir);
  assert.deepEqual(await newOne.all(), []); // the new one reads the list first
  await oldOne.put({ slug: 'robs-first-demo', createdAt: '2026-12-12T11:30:00Z' }); // the old one makes an app
  await new Promise((r) => setTimeout(r, 15));
  await newOne.putUser('rob@gmail.com', { githubUser: 'rob' }); // then the new one saves
  const fresh = createRegistry(dir);
  assert.ok(await fresh.get('robs-first-demo'), 'the app made by the old one is kept');
  assert.ok(await fresh.getUser('rob@gmail.com'));
});
