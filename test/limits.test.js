// Plan limits, the build queue, the "Built with" line, the service checks, sharing and
// the OpenAI option.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { createLimits, BUILTIN } from '../src/limits.js';
import { createBuildQueue } from '../src/queue.js';
import { createBadge, addBadge, badgeHtml } from '../src/badge.js';
import { createGate } from '../src/gate.js';
import { createService } from '../src/service.js';
import { sign } from '../src/session.js';

const quiet = { info() {}, error() {} };
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'af-limits-'));
const base = { PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 'z'.repeat(40), APPS_DOMAIN: 'apps.appfactory.build', ORG_NAME: 'AppFactory.build', PUBLIC_APPS: 'true', MARKETING_HOST: 'appfactory.build', ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'friend@gmail.com', REQUIRE_TERMS: 'false' };
const bigHost = async () => ({ totalMb: 4096, availableMb: 3000, load: 0.1, cpus: 2, diskFreeGb: 60, diskTotalGb: 80 });

// Who is on which plan, standing in for Stripe.
function fakeBilling(members = {}) {
  const plans = [{ id: 'starter', priceId: 'price_s', maxApps: 3 }, { id: 'pro', priceId: 'price_p', maxApps: 15 }];
  return { members, enabled: () => true, plans: () => plans, planOf: (e) => plans.find((p) => p.id === members[e]) || null, isMember: (e) => !!members[e], refresh: async () => {} };
}
function fakeRegistry(apps = {}, users = {}) {
  return { apps, users, all: async () => Object.values(apps), get: async (s) => apps[s] || null, put: async (a) => { apps[a.slug] = a; return a; }, getUser: async (e) => users[e] || null };
}

test('limits: Starter is 2 apps with the line, Pro is 5 without; admins and invited people are not on a plan', async () => {
  const cfg = loadConfig({ ...base, DATA_DIR: await tmp(), PLAN_LIMITS: '{"pro":{"storageMb":5000}}' });
  const limits = createLimits({ cfg, billing: fakeBilling({ 's@x.com': 'starter', 'p@x.com': 'pro' }), registry: fakeRegistry(), log: quiet, host: bigHost });
  await limits.ready;
  const s = limits.forEmail('s@x.com');
  const p = limits.forEmail('P@x.com');
  assert.equal(s.apps, 2);
  assert.equal(s.badge, true);
  assert.equal(s.memoryMb, BUILTIN.starter.memoryMb);
  assert.equal(p.apps, 5);
  assert.equal(p.badge, false);
  assert.ok(p.memoryMb > s.memoryMb && p.cpus > s.cpus && p.buildsPerDay > s.buildsPerDay, 'Pro has better limits');
  assert.equal(p.storageMb, 5000, 'PLAN_LIMITS changes a built-in value');
  assert.equal(limits.forEmail('rob@gmail.com').kind, 'admin');
  assert.equal(limits.forEmail('rob@gmail.com').apps, null);
  assert.equal(limits.forEmail('friend@gmail.com').kind, 'invited');
  assert.equal(limits.forEmail('friend@gmail.com').badge, true, 'every app shows the line unless the plan turns it off');
  assert.equal(limits.forEmail('rob@gmail.com').badge, true);
  assert.equal(limits.forEmail('nobody@x.com').apps, 0, 'no plan: nothing new');

  // An admin's change wins, survives a restart, and bad values are refused.
  assert.match((await limits.save('starter', { memoryMb: 'lots' })).error, /Memory per app/);
  assert.deepEqual(await limits.save('starter', { memoryMb: '384', apps: '3', badge: 'on' }), { plan: 'starter' });
  assert.equal(limits.forEmail('s@x.com').memoryMb, 384);
  assert.equal(limits.forEmail('s@x.com').cpus, BUILTIN.starter.cpus, 'a box left empty keeps the built-in value');
  const again = createLimits({ cfg, billing: fakeBilling({ 's@x.com': 'starter' }), registry: fakeRegistry(), log: quiet, host: bigHost });
  await again.ready;
  assert.equal(again.forEmail('s@x.com').apps, 3);
});

test('limits: builds a day are counted against the app\'s owner, and capacity says when the server is full', async () => {
  const cfg = loadConfig({ ...base, DATA_DIR: await tmp(), PLAN_LIMITS: '{"starter":{"buildsPerDay":2}}' });
  const apps = { a: { slug: 'a', createdBy: 's@x.com', coolifyUuid: 'u1' } };
  const limits = createLimits({ cfg, billing: fakeBilling({ 's@x.com': 'starter' }), registry: fakeRegistry(apps), log: quiet, host: bigHost });
  await limits.ready;
  assert.equal(limits.buildRefusal(apps.a), null);
  await limits.countBuild(apps.a);
  await limits.countBuild(apps.a);
  assert.match(limits.buildRefusal(apps.a), /allows 2 builds a day/);
  assert.equal(limits.buildRefusal({ slug: 'x', createdBy: 'rob@gmail.com' }), null, 'no limit for admins');

  // 4096 MB server, 1536 kept back, promised 1.5 times over = 3840 MB to promise.
  const c = await limits.capacity();
  assert.equal(c.budgetMb, 3840);
  assert.equal(c.committedMb, 256);
  assert.equal(await limits.roomRefusal(512), null);
  for (let i = 0; i < 14; i++) apps[`s${i}`] = { slug: `s${i}`, createdBy: 's@x.com', coolifyUuid: `c${i}` };
  assert.equal(await limits.roomRefusal(256), 'The server is full');
  apps.s0.suspended = { at: 'now' };
  assert.equal(await limits.roomRefusal(256), null, 'a paused app gives its memory back');
});

test('build queue: one at a time, higher plans first, and held back while the server is busy', async () => {
  const order = [];
  let busy = null;
  let clock = 0;
  const timers = [];
  const q = createBuildQueue({ max: 1, canStart: async () => busy, log: quiet, now: () => clock, timer: (fn) => { timers.push(fn); return {}; }, maxHoldMs: 600000 });
  const run = (slug, priority) => q.acquire({ slug, priority }).then((release) => { order.push(slug); return release; });
  const first = await run('starter-1', 0);
  const waits = [run('starter-2', 0), run('pro-1', 1), run('starter-3', 0)];
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, ['starter-1'], 'only one runs');
  assert.deepEqual(q.state().waiting.map((w) => w.slug), ['pro-1', 'starter-2', 'starter-3'], 'Pro jumps the queue; the rest keep their order');
  first();
  (await waits[1])();
  (await waits[0])();
  (await waits[2])();
  assert.deepEqual(order, ['starter-1', 'pro-1', 'starter-2', 'starter-3']);

  // A busy server holds the next build, but not for ever.
  busy = 'the server is busy';
  const held = run('late', 0);
  await new Promise((r) => setImmediate(r));
  assert.equal(q.state().held, 'the server is busy');
  assert.equal(order.includes('late'), false);
  clock = 700000;
  timers.pop()();
  (await held)();
  assert.equal(order.at(-1), 'late', 'it starts anyway after the longest hold');
});

test('"Built with" line: added to Starter pages on the way out, never to Pro, and nothing else is touched', async (t) => {
  assert.match(addBadge('<!doctype html><html><head><title>x</title></head><body class="a"><h1>Hi</h1></body></html>', '<i data-af-badge></i>'), /<body class="a"><i data-af-badge><\/i><h1>/);
  assert.match(addBadge('<!doctype html><p>no body tag', '<i data-af-badge></i>'), /^<!doctype html><i data-af-badge>/, 'the doctype stays first');
  assert.equal(addBadge('<body><div data-af-badge></div></body>', 'X'), '<body><div data-af-badge></div></body>', 'never twice');

  // A stand-in for the customer's app.
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ url: req.url, email: req.headers['x-auth-email'], enc: req.headers['accept-encoding'] });
    if (req.url === '/api') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}'); }
    if (req.url === '/gz') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' }); return res.end(zlib.gzipSync('<html><body>zipped</body></html>')); }
    if (req.url === '/go') { res.writeHead(302, { location: '/there', 'set-cookie': ['a=1', 'b=2'] }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'sid=9' });
    res.end('<!doctype html><html><body><h1>My shop</h1></body></html>');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const cfg = loadConfig({ ...base, DATA_DIR: await tmp() });
  const apps = {
    shop: { slug: 'shop', name: 'Shop', createdBy: 's@x.com', coolifyUuid: 'u1', url: 'https://shop.apps.appfactory.build' },
    pro: { slug: 'pro', name: 'Pro', createdBy: 'p@x.com', coolifyUuid: 'u2', url: 'https://pro.apps.appfactory.build' },
  };
  const registry = fakeRegistry(apps);
  const limits = createLimits({ cfg, billing: fakeBilling({ 's@x.com': 'starter', 'p@x.com': 'pro' }), registry, log: quiet, host: bigHost });
  const badge = createBadge({ cfg, registry, limits, log: quiet, address: () => ({ host: '127.0.0.1', port: upstream.address().port }) });
  const front = http.createServer(async (req, res) => {
    const app = await badge.appFor(req.headers.host);
    if (!app) { res.writeHead(404); return res.end('not an app'); }
    return badge.proxy(req, res, app);
  });
  await new Promise((r) => front.listen(0, '127.0.0.1', r));
  t.after(() => front.close());
  const get = (host, p, headers = {}) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: front.address().port, path: p, headers: { host, ...headers } }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
  }).on('error', reject));

  let r = await get('shop.apps.appfactory.build', '/', { 'x-auth-email': 'visitor@x.com', 'accept-encoding': 'gzip, br' });
  assert.equal(r.status, 200);
  assert.match(r.body, /<body><div data-af-badge[^>]*>Built with <a href="https:\/\/appfactory\.build\/\?ref=app-shop"[^>]*>https:\/\/AppFactory\.Build<\/a><\/div><h1>My shop/);
  assert.equal(r.headers['content-length'], String(Buffer.byteLength(r.body)));
  assert.deepEqual(r.headers['set-cookie'], ['sid=9'], 'the app\'s own headers pass through');
  assert.equal(seen.at(-1).email, 'visitor@x.com', 'the app still sees who is visiting');
  assert.equal(seen.at(-1).enc, 'identity');

  r = await get('shop.apps.appfactory.build', '/gz');
  assert.match(r.body, /<body><div data-af-badge.*zipped/, 'a compressed page is opened, given the line and sent plain');
  assert.equal(r.headers['content-encoding'], undefined);

  r = await get('shop.apps.appfactory.build', '/api');
  assert.equal(r.body, '{"ok":true}', 'anything that isn\'t a page is passed on as it is');
  r = await get('shop.apps.appfactory.build', '/go');
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, '/there');
  assert.deepEqual(r.headers['set-cookie'], ['a=1', 'b=2']);

  r = await get('pro.apps.appfactory.build', '/');
  assert.equal(r.body.includes('data-af-badge'), false, 'Pro pages are never given the line');
  assert.equal((await get('factory.appfactory.build', '/')).status, 404, 'other addresses are not apps');
  assert.match(badgeHtml(cfg, apps.shop), /color:#8a94a0/, 'small and grey');
});

test('gate: writes the "Built with" route for Starter only, and a paused app shows a paused page', async () => {
  const dir = await tmp();
  const cfg = loadConfig({ ...base, DATA_DIR: dir, TRAEFIK_DYNAMIC_DIR: dir, GATE_URL: 'http://appfactory:3000' });
  const apps = { shop: { slug: 'shop', name: 'Shop', createdBy: 's@x.com', coolifyUuid: 'u1', url: 'https://shop.apps.appfactory.build' } };
  let line = true;
  const gate = createGate({ cfg, registry: fakeRegistry(apps), log: quiet, wantsBadge: () => line });
  await gate.writeRoute(apps.shop);
  const yaml = await fs.readFile(path.join(dir, 'af--b-shop.yml'), 'utf8');
  assert.match(yaml, /rule: "Host\(`shop\.apps\.appfactory\.build`\) && Method\(`GET`\) && HeaderRegexp\(`Accept`, `text\/html`\)"/);
  assert.match(yaml, /- af-gate/, 'sign-in still runs in front of it');
  assert.match(yaml, /url: "http:\/\/appfactory:3000"/);
  assert.equal(await gate.badgeRouteExists('shop'), true);
  line = false; // moved to Pro
  await gate.writeRoute(apps.shop);
  assert.equal(await gate.badgeRouteExists('shop'), false);
  assert.ok(await gate.routeExists('shop'), 'the app\'s own route is untouched');

  apps.shop.suspended = { at: '2026-12-01T00:00:00Z', reason: 'plan ended' };
  const out = { status: 0, body: '' };
  await gate.verify({ headers: { 'x-forwarded-host': 'shop.apps.appfactory.build', 'x-forwarded-uri': '/', 'x-forwarded-method': 'GET' } }, { writeHead(s) { out.status = s; }, end(b) { out.body = b; } });
  assert.equal(out.status, 503);
  assert.match(out.body, /Shop is paused/);
});

test('service checks: a plan that ended pauses apps after the grace period and a new plan starts them; a full database goes read-only', async () => {
  const dir = await tmp();
  const cfg = loadConfig({ ...base, DATA_DIR: dir, SUSPEND_AFTER_DAYS: '7', PLAN_LIMITS: '{"starter":{"storageMb":100}}' });
  let clock = Date.parse('2026-12-12T12:00:00Z');
  const apps = {
    gone: { slug: 'gone', name: 'Gone', createdBy: 'left@x.com', coolifyUuid: 'u1', url: 'https://gone.apps.appfactory.build', status: 'ready', steps: { gated: true, repo: true } },
    recent: { slug: 'recent', name: 'Recent', createdBy: 'justleft@x.com', coolifyUuid: 'u2', url: 'https://recent.apps.appfactory.build', status: 'ready', steps: { gated: true, repo: true } },
    data: { slug: 'data', name: 'Data', createdBy: 's@x.com', coolifyUuid: 'u3', url: 'https://data.apps.appfactory.build', status: 'ready', steps: { gated: true, repo: true }, database: { name: 'app_data' } },
    staff: { slug: 'staff', name: 'Staff', createdBy: 'friend@gmail.com', coolifyUuid: 'u4', url: 'https://staff.apps.appfactory.build', status: 'ready', steps: { gated: true, repo: true } },
  };
  const users = {
    'left@x.com': { subscription: { id: 'sub_1', status: 'canceled', plan: 'starter', at: '2026-12-01T00:00:00Z' } },
    'justleft@x.com': { subscription: { id: 'sub_2', status: 'canceled', plan: 'starter', at: '2026-12-10T00:00:00Z' } },
  };
  const registry = fakeRegistry(apps, users);
  const billing = fakeBilling({ 's@x.com': 'starter' });
  const limits = createLimits({ cfg, billing, registry, log: quiet, host: bigHost, now: () => clock });
  const did = [];
  let dbBytes = 150 * 1048576;
  const badgeRoutes = new Set();
  const service = createService({
    cfg, registry, billing, limits, log: quiet, now: () => clock,
    coolify: { stopApp: async (u) => did.push(`stop ${u}`) },
    databases: { configured: () => true, status: async () => ({ ok: true, databases: [{ name: 'app_data', bytes: dbBytes }] }), setReadOnly: async (n, on) => did.push(`readonly ${n} ${on}`) },
    github: { getRepo: async () => ({ size: 2048 }) },
    provisioner: { isRunning: () => false, limitsDrift: () => false, run: (a, o) => did.push(`run ${a.slug} ${JSON.stringify(o || {})}`) },
    gate: { badgeRouteExists: async (s) => badgeRoutes.has(s), writeRoute: async (a) => { badgeRoutes.add(a.slug); did.push(`route ${a.slug}`); } },
    queue: createBuildQueue({ log: quiet }),
    mailer: { notify: async (to, subject) => did.push(`mail ${to}: ${subject}`) },
  });

  let r = await service.check();
  assert.deepEqual(r.problems, []);
  assert.ok(did.includes('stop u1'), 'ended 11 days ago: paused');
  assert.ok(apps.gone.suspended);
  assert.ok(did.includes('mail left@x.com: Gone is paused'));
  assert.equal(apps.recent.suspended, undefined, 'ended 2 days ago: still inside the 7 days');
  assert.equal(apps.staff.suspended, undefined, 'invited people are never paused');
  assert.ok(did.includes('route data'), 'the Starter app gets its "Built with" route');
  assert.ok(did.includes('route staff'), 'apps of people not on a plan show the line too');
  assert.ok(did.includes('readonly app_data true'), '150 MB in a 100 MB allowance: read-only');
  assert.ok(apps.data.quota.storageOver);
  assert.equal(apps.data.usage.repoKb, 2048);

  // Nothing is done twice.
  did.length = 0;
  await service.check();
  assert.deepEqual(did, []);

  // They come back, and clear some data.
  billing.members['left@x.com'] = 'pro';
  dbBytes = 50 * 1048576;
  await service.check();
  assert.equal(apps.gone.suspended, undefined);
  assert.ok(did.includes('run gone {"rebuild":true,"resume":true}'));
  assert.ok(did.includes('readonly app_data false'));

  // If the plans can't be read, nothing is paused.
  billing.members = {};
  billing.refresh = async () => { throw new Error('Stripe is down'); };
  did.length = 0;
  r = await service.check();
  assert.deepEqual(did, []);
  assert.match(r.problems[0], /Stripe is down/);

  const report = await service.report();
  assert.equal(report.apps.find((a) => a.slug === 'data').dbMb, 50);
  assert.equal(report.capacity.budgetMb, 3840);
});

test('pages: OpenAI beside Claude, a Share button, the plans\' limits, and the admin can change them', async (t) => {
  const { createApp } = await import('../src/server.js');
  const dir = await tmp();
  const prices = { price_s: { unit_amount: 1500, nickname: 'Starter' }, price_p: { unit_amount: 3500, nickname: 'Pro' } };
  const sent = [];
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    sent.push({ path: u.pathname, body: opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null });
    const id = u.pathname.split('/').pop();
    if (u.pathname.startsWith('/v1/prices/')) return { ok: true, json: async () => ({ ...prices[id], currency: 'gbp', recurring: { interval: 'month' }, product: { name: 'AppFactory' } }) };
    if (u.pathname === '/v1/checkout/sessions') return { ok: true, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }) };
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };
  const cfg = loadConfig({ ...base, DATA_DIR: dir, STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec', PLANS: 'starter=price_s:3,pro=price_p:15' });
  let host = await bigHost();
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({
    apps: { shop: { slug: 'shop', name: 'Shop', description: 'Sells things', repo: 'shop', repoUrl: 'https://github.com/o/shop', url: 'https://shop.apps.appfactory.build', createdBy: 'rob@gmail.com', createdAt: '2026-12-01T00:00:00Z', coolifyUuid: null, status: 'ready', access: { mode: 'public', emails: [] }, steps: { repo: true } } },
    users: {},
  }));
  const srv = createApp(cfg, { log: quiet, stripeFetch, host: async () => host });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email, name = 'Rob Hygate') => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name, sid: 'sid1' }, 3600))}`;
  const csrfOf = (html) => /name="csrf" value="([^"]+)"/.exec(html)[1];
  const asHost = (h, p) => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: srv.address().port, path: p, headers: { host: h } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve(b)); }).on('error', reject));

  // The sales page: both AIs, MCP explained, the plans with their limits, a share button.
  const landing = await asHost('appfactory.build', '/?ref=app-shop');
  assert.match(landing, />Build it with Claude<\/a><a class="btn" href="[^"]*\/auth\/login\?ref=app-shop">Build it with OpenAI<\/a>/);
  assert.match(landing, /Claude and ChatGPT both connect to it with an MCP connector/);
  assert.match(landing, /£15/);
  assert.match(landing, /£35/);
  assert.match(landing, /Up to <b>2<\/b> apps/);
  assert.match(landing, /Up to <b>5<\/b> apps/);
  assert.match(landing, /A small grey "Built with AppFactory\.build" line/);
  assert.match(landing, /<b>No "Built with" line<\/b>/);
  assert.match(landing, /billing\/start\?plan=pro&amp;ref=app-shop/, 'the share code is carried to checkout');
  assert.match(landing, /class="share"/);

  // The dashboard: OpenAI next to Claude on the app, MCP explained for both, Share.
  const home = await (await fetch(url, { headers: { cookie: session('rob@gmail.com') } })).text();
  assert.match(home, />Build with Claude<\/a>\s*<a class="btn" href="#connector">Build it with OpenAI<\/a>/, 'not connected yet: both lead to the steps');
  assert.match(home, /<h3>Connect Claude or OpenAI<\/h3>/);
  assert.match(home, /<b>ChatGPT \(OpenAI\):<\/b>/);
  assert.match(home, /Both connect with an MCP connector/);
  const { openaiLink } = await import('../src/views.js');
  assert.match(openaiLink({ slug: 'shop', name: 'Shop', url: 'https://shop.x' }, { cfg }), /^https:\/\/chatgpt\.com\/\?q=Use%20the%20.*connector/);
  assert.match(home, /data-url="https:\/\/shop\.apps\.appfactory\.build" data-title="Shop"/);
  assert.match(home, /wa\.me\/\?text=/);
  assert.match(home, /Anyone with the link can open it/);
  assert.match(home, /appfactory\.build\/\?ref=u-[0-9a-f]{10}/, 'their own share link for AppFactory itself');

  // A share code set at sign-in reaches Stripe with the checkout.
  let r = await fetch(`${url}/auth/login?ref=app-shop`, { redirect: 'manual' });
  assert.match(r.headers.getSetCookie().join(';'), /af_ref=app-shop/);
  r = await fetch(`${url}/billing/start?plan=starter`, { headers: { cookie: `${session('new@x.com', 'New Person')}; af_ref=app-shop` }, redirect: 'manual' });
  assert.equal(r.headers.get('location'), 'https://checkout.stripe.test/cs_1');
  assert.equal(sent.find((s) => s.path === '/v1/checkout/sessions').body['metadata[ref]'], 'app-shop');

  // The admin page: capacity, and the limits can be changed.
  let page = await (await fetch(`${url}/admin/limits`, { headers: { cookie: session('rob@gmail.com') } })).text();
  assert.match(page, /Memory promised to apps/);
  assert.match(page, /Save starter limits/);
  r = await fetch(`${url}/admin/limits/save`, { method: 'POST', redirect: 'manual', headers: { cookie: session('rob@gmail.com'), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: csrfOf(page), plan: 'starter', memoryMb: '300', badge: 'on' }).toString() });
  assert.equal(r.headers.get('location'), '/admin/limits?saved=1');
  assert.equal(srv.limits.ofPlan('starter').memoryMb, 300);
  r = await fetch(`${url}/admin/limits`, { headers: { cookie: session('new@x.com', 'New Person') }, redirect: 'manual' });
  assert.equal(r.status, 303, 'not for customers');

  // A full server takes no new customers (and no money).
  host = { ...host, totalMb: 1600 };
  r = await fetch(`${url}/billing/start?plan=starter`, { headers: { cookie: session('new@x.com', 'New Person') }, redirect: 'manual' });
  assert.equal(r.status, 503);
  assert.match(await r.text(), /We&#39;re full right now|We're full right now/);
});

test('gate: an app\'s own domain, a sleeping app and a month\'s requests used up', async () => {
  const { parseDomain } = await import('../src/gate.js');
  const dir = await tmp();
  const cfg = loadConfig({ ...base, DATA_DIR: dir, TRAEFIK_DYNAMIC_DIR: dir, GATE_URL: 'http://appfactory:3000' });
  assert.deepEqual(parseDomain(' https://App.Shop.com/path ', cfg), { host: 'app.shop.com' });
  assert.deepEqual(parseDomain('', cfg), { host: '' });
  assert.match(parseDomain('not a domain', cfg).error, /isn't a domain name/);
  assert.match(parseDomain('x.apps.appfactory.build', cfg).error, /belongs to App Factory/);
  assert.match(parseDomain('appfactory.build', cfg).error, /belongs to App Factory/);

  const apps = { shop: { slug: 'shop', name: 'Shop', createdBy: 'p@x.com', coolifyUuid: 'u1', url: 'https://shop.apps.appfactory.build', access: { mode: 'public' }, domain: { host: 'app.shop.com' } } };
  const registry = { ...fakeRegistry(apps), forDomain: (h) => Object.values(apps).find((a) => a.domain?.host === h) || null };
  const state = { allowed: true, over: false, seen: 0, woke: 0 };
  const gate = createGate({ cfg, registry, log: quiet, hooks: { allowsDomain: () => state.allowed, over: () => state.over, seen: () => { state.seen += 1; }, wake: () => { state.woke += 1; } } });
  const ask = async (host, uri = '/') => {
    const out = { status: 0, body: '', headers: {} };
    await gate.verify({ headers: { 'x-forwarded-host': host, 'x-forwarded-uri': uri, 'x-forwarded-method': 'GET' } }, { writeHead(s, h = {}) { out.status = s; out.headers = h; }, end(b) { out.body = b || ''; } });
    return out;
  };

  // The route answers on both addresses, and so does the gate.
  await gate.writeRoute(apps.shop);
  const yaml = await fs.readFile(path.join(dir, 'af-shop.yml'), 'utf8');
  assert.match(yaml, /rule: "\(Host\(`shop\.apps\.appfactory\.build`\) \|\| Host\(`app\.shop\.com`\)\)"/);
  assert.equal((await ask('app.shop.com')).status, 200);
  assert.equal((await ask('other.shop.com')).status, 403);
  assert.equal(state.seen, 1, 'every request to an app is counted');

  // The plan no longer includes it: the domain stops answering, the app's own address stays.
  state.allowed = false;
  await gate.writeRoute(apps.shop);
  assert.match(await fs.readFile(path.join(dir, 'af-shop.yml'), 'utf8'), /rule: "Host\(`shop\.apps\.appfactory\.build`\)"/);
  assert.equal((await ask('app.shop.com')).status, 403);
  assert.equal((await ask('shop.apps.appfactory.build')).status, 200);

  // Asleep: the visitor waits on a page that reloads, and the app is started.
  apps.shop.asleep = { at: 'now' };
  let r = await ask('shop.apps.appfactory.build');
  assert.equal(r.status, 503);
  assert.match(r.body, /Waking Shop/);
  assert.match(r.body, /http-equiv="refresh"/);
  assert.equal(state.woke, 1);
  delete apps.shop.asleep;

  // The month's requests are used up.
  state.over = true;
  r = await ask('shop.apps.appfactory.build');
  assert.equal(r.status, 429);
  assert.match(r.body, /reached the number of visits its plan allows this month/);
});

test('service checks: Starter apps sleep when idle and wake on a visit; requests are counted; connectors need Pro', async () => {
  const cfg = loadConfig({ ...base, DATA_DIR: await tmp(), PLAN_LIMITS: '{"starter":{"requestsPerMonth":1000,"sleepAfterMinutes":60}}' });
  let clock = Date.parse('2026-12-12T12:00:00Z');
  const mk = (slug, owner, extra = {}) => ({ slug, name: slug, createdBy: owner, coolifyUuid: `u-${slug}`, url: `https://${slug}.apps.appfactory.build`, status: 'ready', steps: { gated: true, repo: true }, ...extra });
  const apps = {
    quiet: mk('quiet', 's@x.com'),
    busy: mk('busy', 's@x.com'),
    hook: mk('hook', 's@x.com', { open: { paths: ['/mcp'] } }),
    pro: mk('pro', 'p@x.com', { domain: { host: 'app.pro.com', live: true } }),
  };
  const registry = fakeRegistry(apps);
  const billing = fakeBilling({ 's@x.com': 'starter', 'p@x.com': 'pro' });
  const limits = createLimits({ cfg, billing, registry, log: quiet, host: bigHost, now: () => clock });
  await limits.ready;
  const did = [];
  let healthy = false;
  const service = createService({
    cfg, registry, billing, limits, log: quiet, now: () => clock, sleep: async () => { clock += 3000; healthy = true; },
    coolify: { stopApp: async (u) => did.push(`stop ${u}`), restartApp: async (u) => did.push(`restart ${u}`) },
    databases: { configured: () => false },
    github: { getRepo: async () => ({ size: 10 }) },
    provisioner: { isRunning: () => false, limitsDrift: () => false, run: (a) => did.push(`run ${a.slug}`), checkInternal: async () => ({ ok: healthy }) },
    gate: { badgeRouteExists: async () => true, writeRoute: async (a) => did.push(`route ${a.slug}`) },
    queue: createBuildQueue({ log: quiet }),
    mailer: { notify: async (to, subject) => did.push(`mail: ${subject}`) },
  });

  // An hour and a bit later, only "busy" has had visitors.
  clock += 61 * 60000;
  for (let i = 0; i < 850; i++) limits.seen(apps.busy);
  await service.check();
  assert.ok(apps.quiet.asleep, 'nobody opened it for an hour: asleep');
  assert.ok(did.includes('stop u-quiet'));
  assert.equal(apps.busy.asleep, undefined);
  assert.equal(apps.pro.asleep, undefined, 'Pro apps never sleep');
  assert.equal(apps.hook.asleep, undefined, 'an app with a connector or webhook stays up');
  assert.match(apps.hook.open.closed, /no longer includes connectors/, 'but Starter doesn\'t include open paths, so they are closed');
  assert.ok(did.includes('mail: busy is close to its monthly limit'), '850 of 1,000 requests');
  assert.equal(limits.overRequests(apps.busy), false);
  for (let i = 0; i < 150; i++) limits.seen(apps.busy);
  assert.equal(limits.overRequests(apps.busy), true);
  assert.equal(limits.overRequests(apps.pro), false);

  // A visit wakes it without a build.
  await service.wake(apps.quiet);
  assert.ok(did.includes('restart u-quiet'));
  assert.equal(apps.quiet.asleep, undefined);
  assert.equal(did.includes('run quiet'), false, 'no rebuild needed');

  // Pro moves down to Starter: its own domain is disconnected.
  billing.members['p@x.com'] = 'starter';
  await service.check();
  assert.equal(apps.pro.domain.live, false);
  assert.ok(did.includes('route pro'));

  const report = await service.report();
  assert.equal(report.apps.find((a) => a.slug === 'busy').requests, 1000);
  assert.equal(report.apps.find((a) => a.slug === 'busy').over, true);
});

test('own web address: saved for plans that include it, with a note until the domain points here', async (t) => {
  const { createApp } = await import('../src/server.js');
  const dir = await tmp();
  const tdir = await tmp();
  await fs.writeFile(path.join(tdir, 'coolify.yml'), 'x');
  const cfg = loadConfig({ ...base, DATA_DIR: dir, TRAEFIK_DYNAMIC_DIR: tdir, GATE_URL: 'http://appfactory:3000', STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_s:2,pro=price_p:5' });
  const app = (slug, owner) => ({ slug, name: slug, description: '', repo: slug, repoUrl: `https://github.com/o/${slug}`, url: `https://${slug}.apps.appfactory.build`, createdBy: owner, createdAt: '2026-12-01T00:00:00Z', coolifyUuid: `u-${slug}`, status: 'ready', access: { mode: 'owner', emails: [] }, steps: { repo: true, gated: true } });
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({
    apps: { mine: app('mine', 'p@x.com'), small: app('small', 's@x.com') },
    users: { 'p@x.com': { subscription: { id: 'sub_p', status: 'active', plan: 'pro' } }, 's@x.com': { subscription: { id: 'sub_s', status: 'active', plan: 'starter' } } },
  }));
  const ips = { 'app.pro.com': ['9.9.9.9'], 'mine.apps.appfactory.build': ['1.2.3.4'] };
  const srv = createApp(cfg, { log: quiet, host: bigHost, stripeFetch: async () => ({ ok: false, json: async () => ({}) }), resolveHost: async (h) => { if (!ips[h]) throw new Error('ENOTFOUND'); return ips[h]; }, coolify: { getApp: async () => ({ status: 'running' }) } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: 'sid1' }, 3600))}`;
  const post = async (email, slug, domain) => {
    const home = await (await fetch(url, { headers: { cookie: session(email) } })).text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(home)[1];
    return fetch(`${url}/apps/${slug}/domain`, { method: 'POST', redirect: 'manual', headers: { cookie: session(email), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, domain }).toString() });
  };

  let r = await post('s@x.com', 'small', 'app.small.com');
  assert.equal(r.status, 400);
  assert.match(await r.text(), /an own web address is part of Pro/);

  r = await post('p@x.com', 'mine', 'App.Pro.com');
  assert.equal(r.status, 303);
  let home = await (await fetch(url, { headers: { cookie: session('p@x.com') } })).text();
  assert.match(home, /app\.pro\.com doesn&#39;t point here yet\. Add a CNAME record for it that points to mine\.apps\.appfactory\.build/);
  assert.match(await fs.readFile(path.join(tdir, 'af-mine.yml'), 'utf8'), /Host\(`app\.pro\.com`\)/);

  // Once the domain points at the server the note goes.
  ips['app.pro.com'] = ['1.2.3.4'];
  await post('p@x.com', 'mine', 'app.pro.com');
  home = await (await fetch(url, { headers: { cookie: session('p@x.com') } })).text();
  assert.equal(/point here yet/.test(home), false);
  assert.match(home, /Own web address<\/span><span class="val">app\.pro\.com/);

  // Removed again.
  await post('p@x.com', 'mine', '');
  assert.equal(/app\.pro\.com/.test(await fs.readFile(path.join(tdir, 'af-mine.yml'), 'utf8')), false);
});

test('free month: card taken through a Stripe trial, tight limits while it runs, Starter after, once per account', async (t) => {
  const { createApp } = await import('../src/server.js');
  const dir = await tmp();
  const sent = [];
  const subs = new Map();
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    sent.push({ path: u.pathname, body: opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null });
    const id = u.pathname.split('/').pop();
    if (u.pathname.startsWith('/v1/prices/')) return { ok: true, json: async () => ({ unit_amount: id === 'price_s' ? 1500 : 3500, currency: 'gbp', recurring: { interval: 'month' }, nickname: id === 'price_s' ? 'Starter' : 'Pro' }) };
    if (u.pathname === '/v1/checkout/sessions') return { ok: true, json: async () => ({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }) };
    if (u.pathname.startsWith('/v1/subscriptions/')) return { ok: true, json: async () => subs.get(id) };
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };
  const whsec = 'whsec_t';
  const cfg = loadConfig({ ...base, DATA_DIR: dir, STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: whsec, PLANS: 'starter=price_s:2,pro=price_p:5', TRIAL_DAYS: '30' });
  const srv = createApp(cfg, { log: quiet, stripeFetch, host: bigHost });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Tia Trial', sid: 'sid1' }, 3600))}`;
  const tia = session('tia@x.com');
  const signed = (body) => { const ts = Math.floor(Date.now() / 1000); return `t=${ts},v1=${crypto.createHmac('sha256', whsec).update(`${ts}.${body}`).digest('hex')}`; };
  const hook = (event) => fetch(`${url}/stripe/webhook`, { method: 'POST', body: JSON.stringify(event), headers: { 'stripe-signature': signed(JSON.stringify(event)) } });

  // A guest sees the free month first.
  const plans = await (await fetch(url, { headers: { cookie: tia } })).text();
  assert.match(plans, /<div class="plans"><div class="plan">\n<h3>Free trial<\/h3>/, 'the free trial is a card beside the plans');
  assert.match(plans, /£0<small> for 30 days/);
  assert.match(plans, /Then Starter at £15 \/ month from day 31/);
  assert.match(plans, /<b>1<\/b> app, 192 MB memory/);
  assert.match(plans, /href="\/billing\/start\?plan=trial"/);

  // Starting it opens Checkout on the Starter price with a 30-day trial and the card taken.
  let r = await fetch(`${url}/billing/start?plan=trial`, { headers: { cookie: tia }, redirect: 'manual' });
  assert.equal(r.headers.get('location'), 'https://checkout.stripe.test/cs_1');
  const co = sent.filter((s) => s.path === '/v1/checkout/sessions').at(-1).body;
  assert.equal(co['line_items[0][price]'], 'price_s');
  assert.equal(co['subscription_data[trial_period_days]'], '30');
  assert.equal(co.payment_method_collection, 'always');
  assert.equal(co.allow_promotion_codes, undefined, 'no codes on top of a free month');

  // While Stripe says trialing: the trial plan and its tight limits.
  const trialEnd = Math.floor(Date.now() / 1000) + 30 * 86400;
  subs.set('sub_t', { id: 'sub_t', customer: 'cus_t', status: 'trialing', trial_end: trialEnd, metadata: { email: 'tia@x.com' }, items: { data: [{ price: { id: 'price_s' } }] } });
  assert.equal((await hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_t' } } })).status, 200);
  let l = srv.limits.forEmail('tia@x.com');
  assert.equal(l.plan, 'trial');
  assert.equal(l.apps, 1);
  assert.equal(l.memoryMb, 192);
  assert.equal(l.openPaths, false);
  assert.ok(l.priority < srv.limits.ofPlan('starter').priority, 'last in the build queue');
  const home = await (await fetch(url, { headers: { cookie: tia } })).text();
  assert.match(home, /<b>Free month<\/b> until \d+ \w+, then Starter/);

  // The month ends and Stripe charges the card: Starter.
  subs.set('sub_t', { ...subs.get('sub_t'), status: 'active' });
  await hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_t' } } });
  l = srv.limits.forEmail('tia@x.com');
  assert.equal(l.plan, 'starter');
  assert.equal(l.apps, 2);

  // One free month per account: cancelled and back, there is no second one.
  subs.set('sub_t', { ...subs.get('sub_t'), status: 'canceled' });
  await hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_t' } } });
  assert.equal(/Free trial<\/h3>/.test(await (await fetch(url, { headers: { cookie: tia } })).text()), false);
  r = await fetch(`${url}/billing/start?plan=trial`, { headers: { cookie: tia }, redirect: 'manual' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /free month is for new accounts only/);

  // The admin page lists the trial plan with its limits.
  assert.ok(srv.limits.planIds().includes('trial'));
});

test('Get help: a button on every page, anyone can send a request, enterprise is a card, and customers see replies', async (t) => {
  const { createApp } = await import('../src/server.js');
  const dir = await tmp();
  const mail = [];
  const cfg = loadConfig({ ...base, DATA_DIR: dir, STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_s:2,pro=price_p:5', SUPPORT_EMAIL: 'help@appfactory.build' });
  const stripeFetch = async (u) => (String(u).includes('/v1/prices/') ? { ok: true, json: async () => ({ unit_amount: 1500, currency: 'gbp', recurring: { interval: 'month' } }) } : { ok: false, json: async () => ({}) });
  const srv = createApp(cfg, { log: quiet, stripeFetch, host: bigHost, mailer: { enabled: () => true, notify: async (to, subject, lines) => { mail.push({ to, subject, lines }); return true; }, tellAdded: async () => ({ sent: [], notSent: [] }) } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const port = srv.address().port;
  const req = (h, p, { method = 'GET', body = null, cookie = '' } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: h, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } : {}) } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b })); });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
  const form = (o) => new URLSearchParams(o).toString();

  // The sales page: the button, and an Enterprise card after the plans.
  const landing = (await req('appfactory.build', '/')).body;
  assert.match(landing, /class="afh-btn" href="\/help"[^>]*><i aria-hidden="true">\?<\/i>Get help<\/a>/);
  assert.match(landing, /<h3>Enterprise<\/h3>\n<p class="plan-desc">A custom factory/);
  assert.match(landing, /data-help="enterprise">Contact us<\/a>/);
  assert.match(landing, /name="kind" value="feature"/);

  // Anyone can send one from the sales page; the help inbox hears about it.
  let r = await req('appfactory.build', '/help', { method: 'POST', body: form({ kind: 'enterprise', email: 'cto@bigco.com', name: 'Sam', text: 'We would like our own factory for 300 staff, signing in with Microsoft.' }) });
  assert.equal(r.status, 200);
  assert.match(r.body, /Thanks, it&#39;s with us|Thanks, it's with us/);
  const id = /<b>(R-\d{4})<\/b>/.exec(r.body)[1];
  assert.equal(mail.at(-1).to, 'help@appfactory.build');
  assert.match(mail.at(-1).subject, new RegExp(`\\[${id}\\] Custom factory \\(Enterprise\\): We would like`));
  assert.doesNotMatch(r.body, /class="afh-btn"/, 'no floating button on the help page itself');

  // Bots that fill the hidden field, and empty or emailless requests, get nowhere.
  const before = mail.length;
  await req('appfactory.build', '/help', { method: 'POST', body: form({ kind: 'help', email: 'x@y.com', text: 'Buy cheap things', website: 'http://spam' }) });
  assert.equal(mail.length, before);
  r = await req('appfactory.build', '/help', { method: 'POST', body: form({ kind: 'help', text: 'Help me please' }) });
  assert.equal(r.status, 400);
  assert.match(r.body, /Enter your email address/);

  // A signed-in person: their apps to choose from, the AI shortcut, and their requests.
  const pat = `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email: 'friend@gmail.com', name: 'Pat Friend', sid: 's1' }, 3600))}`;
  const home = (await req('factory.appfactory.build', '/', { cookie: pat })).body;
  assert.match(home, /class="afh-btn"/);
  assert.match(home, /data-ai="claude">Ask Claude<\/a> <a href="#" data-ai="chatgpt">Ask ChatGPT<\/a>/);
  const csrf = /name="csrf" value="([^"]+)"/.exec(home)[1];
  r = await req('factory.appfactory.build', '/help', { method: 'POST', cookie: pat, body: form({ csrf, kind: 'feature', text: 'Please add file uploads to apps.' }) });
  assert.equal(r.status, 303);
  const fid = /help=(R-\d{4})/.exec(r.headers.location)[1];
  r = await req('factory.appfactory.build', `/?help=${fid}`, { cookie: pat });
  assert.match(r.body, new RegExp(`Thanks, request ${fid} is with us`));
  assert.match(r.body, new RegExp(`${fid} · Please add file uploads to apps\\.`), 'listed under Your requests');
  r = await req('factory.appfactory.build', '/help', { method: 'POST', cookie: pat, body: form({ csrf: 'wrong', kind: 'help', text: 'Hello there' }) });
  assert.equal(r.status, 403);

  // They add to it; it reopens and the inbox hears.
  r = await req('factory.appfactory.build', `/help/${fid}`, { method: 'POST', cookie: pat, body: form({ csrf, text: 'Pictures mostly, up to 5 MB.' }) });
  assert.equal(r.status, 303);
  assert.match(mail.at(-1).subject, new RegExp(`\\[${fid}\\] New message on`));

  // /help works without scripts, with the kind chosen.
  r = await req('factory.appfactory.build', '/help?kind=enterprise');
  assert.match(r.body, /value="enterprise" checked/);
});
