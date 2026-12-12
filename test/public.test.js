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
  // The identity comes signed with this app's own secret, so another app can't fake it.
  const { appIdentitySecret } = await import('../src/gate.js');
  const h = r.headers;
  const expect = crypto.createHmac('sha256', appIdentitySecret(publicCfg, 'shop')).update(`${host}\n${h['x-auth-email']}\n${h['x-auth-name']}\n${h['x-auth-time']}`).digest('hex');
  assert.equal(h['x-auth-signature'], expect);
  assert.notEqual(appIdentitySecret(publicCfg, 'shop'), appIdentitySecret(publicCfg, 'private'));
  assert.ok(Math.abs(Number(h['x-auth-time']) - Date.now() / 1000) < 5);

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

test('paid plans: guests see plans only; Stripe signs in members and takes them out again', async (t) => {
  const { createApp } = await import('../src/server.js');
  const { verifyStripeSignature, parsePlans } = await import('../src/billing.js');
  const crypto = (await import('node:crypto')).default;
  const os = (await import('node:os')).default;
  const fs = (await import('node:fs/promises')).default;
  const path = (await import('node:path')).default;
  const { sign } = await import('../src/session.js');

  assert.deepEqual(parsePlans('starter=price_A1:3, pro=price_B2:15, bad=nope:1'), [{ id: 'starter', priceId: 'price_A1', maxApps: 3 }, { id: 'pro', priceId: 'price_B2', maxApps: 15 }]);

  const whsec = 'whsec_test';
  const signed = (body, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${crypto.createHmac('sha256', whsec).update(`${t}.${body}`).digest('hex')}`;
  assert.equal(verifyStripeSignature(whsec, '{"a":1}', signed('{"a":1}')), true);
  assert.equal(verifyStripeSignature(whsec, '{"a":2}', signed('{"a":1}')), false, 'a changed body is refused');
  assert.equal(verifyStripeSignature(whsec, '{"a":1}', signed('{"a":1}', Math.floor(Date.now() / 1000) - 3600)), false, 'an old signature is refused');

  // A stand-in for Stripe's API.
  const subs = new Map();
  const sent = [];
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    sent.push({ method: opts.method, path: u.pathname, body });
    const json = (o) => ({ ok: true, json: async () => o });
    if (u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') return json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
    if (u.pathname.startsWith('/v1/subscriptions/')) return json(subs.get(u.pathname.split('/').pop()));
    if (u.pathname.startsWith('/v1/prices/')) return json({ unit_amount: 1000, currency: 'gbp', recurring: { interval: 'month' }, product: { name: 'Starter' } });
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-pay-'));
  const cfg = loadConfig({ ...base, DATA_DIR: dir, ALLOWED_EMAILS: 'rob@gmail.com', ADMIN_EMAILS: 'rob@gmail.com', STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: whsec, PLANS: 'starter=price_A1:3,pro=price_B2:15', MARKETING_HOST: 'appfactory.build' });
  const srv = createApp(cfg, { log: { info() {}, error() {} }, stripeFetch });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: 'sid1' }, 3600))}`;
  const pat = session('pat@outlook.com');

  // The sales page shows Stripe's price, on its own address only.
  const landing = await new Promise((resolve, reject) => {
    // fetch() won't send a different Host header, so ask the way a proxy would.
    import('node:http').then(({ default: http }) => http.get({ host: '127.0.0.1', port: srv.address().port, path: '/', headers: { host: 'appfactory.build' } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(t));
    }).on('error', reject));
  });
  assert.match(landing, /£10/);
  assert.match(landing, /billing\/start\?plan=starter/);

  // A guest sees the plans, and nothing else.
  let r = await fetch(url, { headers: { cookie: pat } });
  assert.match(await r.text(), /Choose a plan/);
  r = await fetch(`${url}/admin`, { headers: { cookie: pat }, redirect: 'manual' });
  assert.equal(r.status, 303);
  r = await fetch(`${url}/gate/login?host=x.appfactory.build`, { headers: { cookie: pat }, redirect: 'manual' });
  assert.equal(new URL(r.headers.get('location'), url).pathname, '/');

  // Choosing a plan opens Checkout with their own email fixed.
  r = await fetch(`${url}/billing/start?plan=pro`, { headers: { cookie: pat }, redirect: 'manual' });
  assert.equal(r.headers.get('location'), 'https://checkout.stripe.test/cs_1');
  const checkout = sent.find((s) => s.path === '/v1/checkout/sessions');
  assert.equal(checkout.body.customer_email, 'pat@outlook.com');
  assert.equal(checkout.body['line_items[0][price]'], 'price_B2');
  assert.equal(checkout.body.client_reference_id, 'pat@outlook.com');

  // A forged webhook changes nothing.
  subs.set('sub_1', { id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { email: 'pat@outlook.com' }, items: { data: [{ price: { id: 'price_B2' } }] } });
  const event = JSON.stringify({ type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_1', client_reference_id: 'pat@outlook.com' } } });
  r = await fetch(`${url}/stripe/webhook`, { method: 'POST', body: event, headers: { 'stripe-signature': 't=1,v1=00' } });
  assert.equal(r.status, 400);
  assert.match(await (await fetch(url, { headers: { cookie: pat } })).text(), /Choose a plan/);

  // Stripe's signed webhook makes Pat a Pro member: in, with Pro's limit.
  r = await fetch(`${url}/stripe/webhook`, { method: 'POST', body: event, headers: { 'stripe-signature': signed(event) } });
  assert.equal(r.status, 200);
  const home = await (await fetch(url, { headers: { cookie: pat } })).text();
  assert.match(home, /Plan: <b>Pro<\/b> · up to 15 apps/);

  // Cancelled: out again at once.
  subs.set('sub_1', { ...subs.get('sub_1'), status: 'canceled' });
  const ended = JSON.stringify({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } });
  r = await fetch(`${url}/stripe/webhook`, { method: 'POST', body: ended, headers: { 'stripe-signature': signed(ended) } });
  assert.equal(r.status, 200);
  assert.match(await (await fetch(url, { headers: { cookie: pat } })).text(), /Choose a plan/);

  // Invited people are unaffected.
  assert.match(await (await fetch(url, { headers: { cookie: session('rob@gmail.com') } })).text(), /Hi Pat/);
  srv.close();
});

test('without paid plans, someone removed from the invite list is out at once', async () => {
  const { createApp } = await import('../src/server.js');
  const os = (await import('node:os')).default;
  const fs = (await import('node:fs/promises')).default;
  const path = (await import('node:path')).default;
  const { sign } = await import('../src/session.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-rm-'));
  const cfg = loadConfig({ ...base, DATA_DIR: dir, ALLOWED_EMAILS: 'rob@gmail.com' });
  const srv = createApp(cfg, { log: { info() {}, error() {} } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const cookie = `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email: 'gone@gmail.com', name: 'Gone', sid: 's' }, 3600))}`;
  assert.match(await (await fetch(url, { headers: { cookie } })).text(), /Sign in with Google/);
  srv.close();
});
