// Own domain names: bought through Cloudflare, paid for yearly through Stripe on top of the plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { cleanDomain, yearlyPrice } from '../src/domains.js';
import { sign } from '../src/session.js';
import { TERMS_VERSION } from '../src/legal.js';

const quiet = { info() {}, error() {} };

test('domain names are cleaned up strictly, and priced from Cloudflare\'s dollars plus the markup', () => {
  assert.equal(cleanDomain(' https://WWW.MyBakery.com/ '), 'mybakery.com');
  assert.equal(cleanDomain('shop.co.uk'), 'shop.co.uk');
  for (const bad of ['my bakery', 'nodot', '-bad.com', 'a`b.com', 'x.com") || Host(`evil', '']) assert.equal(cleanDomain(bad), '', bad);
  const cfg = loadConfig({ DOMAIN_USD_RATE: '0.8', DOMAIN_MARKUP_PERCENT: '20' });
  // $11.17 -> £8.94 -> +20% = £10.72 -> £11
  assert.deepEqual(yearlyPrice(cfg, { registration_cost: '11.17', renewal_cost: '11.17' }), { usd: 11.17, amount: 1100 });
  // A cheap first year never sets the price: renewal does.
  assert.equal(yearlyPrice(cfg, { registration_cost: '8.20', renewal_cost: '14.20' }).amount, 1400);
  assert.equal(yearlyPrice(loadConfig({}), { registration_cost: '10', renewal_cost: '10' }).amount, 1200, 'default: 20% on top, no conversion');
  assert.equal(yearlyPrice(cfg, {}), null);
});

async function setup(t, { certCheck = async () => true, registerFails = false, sandbox = false } = {}) {
  const { createApp } = await import('../src/server.js');
  const whsec = 'whsec_test';
  const signed = (body, at = Math.floor(Date.now() / 1000)) => `t=${at},v1=${crypto.createHmac('sha256', whsec).update(`${at}.${body}`).digest('hex')}`;

  // A stand-in for Stripe.
  const subs = new Map();
  const stripe = [];
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    stripe.push({ method: opts.method, path: u.pathname, body });
    const json = (o) => ({ ok: true, json: async () => o });
    if (u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') return json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
    if (u.pathname.startsWith('/v1/checkout/sessions/')) return json({ status: 'complete', client_reference_id: 'pat@outlook.com', subscription: subs.get('sub_dom') });
    if (u.pathname.startsWith('/v1/subscriptions/') && opts.method === 'DELETE') { const id = u.pathname.split('/').pop(); subs.set(id, { ...subs.get(id), status: 'canceled' }); return json(subs.get(id)); }
    if (u.pathname.startsWith('/v1/subscriptions/')) return json(subs.get(u.pathname.split('/').pop()));
    if (u.pathname.startsWith('/v1/prices/')) return json({ unit_amount: 3500, currency: 'gbp', recurring: { interval: 'month' }, product: { name: 'Pro' } });
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };

  // A stand-in for Cloudflare.
  const cf = [];
  const records = [];
  let zone = null;
  const registered = new Map();
  const cloudflareFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    const p = u.pathname.replace('/client/v4', '');
    cf.push({ method: opts.method, path: p, body, auth: opts.headers?.authorization });
    const ok = (result, status = 200) => ({ ok: true, status, json: async () => ({ success: true, errors: [], result }) });
    const no = (message, status = 400) => ({ ok: false, status, json: async () => ({ success: false, errors: [{ code: 1000, message }] }) });
    const reg = `/accounts/acc1/${sandbox ? 'registrar-sandbox' : 'registrar'}`;
    if (p === `${reg}/domain-search`) return ok({ domains: [{ name: 'patsbakery.com' }, { name: 'patsbakery.app' }, { name: 'patsbakery.co.uk' }] });
    if (p === `${reg}/domain-check`) {
      return ok({ domains: body.domains.map((name) => name === 'taken.com' ? { name, registrable: false, reason: 'domain_unavailable' }
        : name.endsWith('.app') ? { name, registrable: true, tier: 'premium', pricing: { currency: 'USD', registration_cost: '900.00', renewal_cost: '14.20' } }
          : { name, registrable: true, tier: 'standard', pricing: { currency: 'USD', registration_cost: '11.17', renewal_cost: '11.17' } }) });
    }
    if (p === `${reg}/registrations` && opts.method === 'POST') {
      if (registerFails) return ok({ completed: true, state: 'failed', error: { code: 'registry_rejected', message: 'Registry rejected the request.' } }, 201);
      registered.set(body.domain_name, { domain_name: body.domain_name, status: 'active', auto_renew: body.auto_renew });
      // Slow registry: answered 202, finished on the first poll.
      return ok({ completed: false, state: 'in_progress', links: { self: `${reg}/registrations/${body.domain_name}/registration-status` } }, 202);
    }
    const one = p.match(new RegExp(`^${reg}/registrations/([^/]+)(/registration-status)?$`));
    if (one && one[2]) return ok({ completed: true, state: 'succeeded' });
    if (one && opts.method === 'PATCH') { registered.get(one[1]).auto_renew = body.auto_renew; return ok({ completed: true, state: 'succeeded' }); }
    if (one) return registered.has(one[1]) ? ok(registered.get(one[1])) : no('not found', 404);
    if (p === '/zones' && opts.method === 'GET') return ok(zone ? [zone] : []);
    if (p === '/zones' && opts.method === 'POST') { zone = { id: 'z1', name: body.name }; return ok(zone); }
    if (p === '/zones/z1/dns_records' && opts.method === 'GET') return ok(records.filter((r) => r.name === u.searchParams.get('name')));
    if (p === '/zones/z1/dns_records' && opts.method === 'POST') { records.push({ id: `r${records.length}`, ...body }); return ok(body); }
    return no(`unexpected ${opts.method} ${p}`, 404);
  };

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-dom-'));
  const traefik = path.join(dir, 'traefik');
  await fs.mkdir(traefik);
  const cfg = loadConfig({
    PUBLIC_URL: 'https://factory.apps.example.com', SESSION_SECRET: 'd'.repeat(40), APPS_DOMAIN: 'apps.example.com', DATA_DIR: dir, TRAEFIK_DYNAMIC_DIR: traefik,
    ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'rob@gmail.com', PUBLIC_APPS: 'true',
    STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: whsec, PLANS: 'starter=price_A1:2,pro=price_B2:5',
    CLOUDFLARE_API_TOKEN: 'cf_token', CLOUDFLARE_ACCOUNT_ID: 'acc1', DOMAIN_USD_RATE: '0.8', SERVER_IP: '203.0.113.7',
    ...(sandbox ? { CLOUDFLARE_REGISTRAR_SANDBOX: 'true' } : {}),
  });
  const sub = (id, plan) => ({ id, customer: `cus_${id}`, status: 'active', plan, priceId: plan === 'pro' ? 'price_B2' : 'price_A1' });
  const mk = (slug, owner) => ({ slug, name: slug, url: `https://${slug}.apps.example.com`, createdBy: owner, createdAt: '2026-12-01T00:00:00.000Z', status: 'ready', coolifyUuid: `uuid-${slug}`, steps: { repo: true, gated: true }, access: { mode: 'owner', emails: [] }, repoUrl: 'https://github.com/x/y' });
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({
    apps: { bakery: mk('bakery', 'pat@outlook.com'), blog: mk('blog', 'sam@outlook.com') },
    users: { 'pat@outlook.com': { subscription: sub('sub_pat', 'pro'), terms: { version: TERMS_VERSION } }, 'sam@outlook.com': { subscription: sub('sub_sam', 'starter'), terms: { version: TERMS_VERSION } }, 'rob@gmail.com': { terms: { version: TERMS_VERSION } } },
  }));
  const s0 = { certCheck: async () => true, address: '203.0.113.7', later: 0 };
  const srv = createApp(cfg, { log: quiet, stripeFetch, cloudflareFetch, coolify: { getApp: async () => ({ status: 'running:healthy' }) }, domainOptions: { sleep: async () => {}, certCheck: (...a) => s0.certCheck(...a), lookup: async () => ({ address: s0.address }), now: () => Date.now() + s0.later } });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: `sid-${email}` }, 3600))}`;
  const csrfOf = async (cookie) => /name="csrf" value="([^"]+)"/.exec(await (await fetch(url, { headers: { cookie } })).text())[1];
  const app = async (slug) => JSON.parse(await fs.readFile(path.join(dir, 'apps.json'), 'utf8')).apps[slug];
  const user = async (email) => JSON.parse(await fs.readFile(path.join(dir, 'apps.json'), 'utf8')).users[email];
  const until = async (fn) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
  // Plans are read from the shared record just after start-up: wait until Pat's is known.
  await until(async () => /<b>Pro<\/b> plan/.test(await (await fetch(url, { headers: { cookie: session('pat@outlook.com') } })).text()));
  const hook = (event) => { const body = JSON.stringify(event); return fetch(`${url}/stripe/webhook`, { method: 'POST', body, headers: { 'stripe-signature': signed(body) } }); };
  return { srv, s0, cfg, url, session, csrfOf, app, user, until, hook, subs, stripe, cf, records, registered, traefik };
}

const domainSub = (over = {}) => ({ id: 'sub_dom', customer: 'cus_sub_pat', status: 'active', metadata: { kind: 'domain', domain: 'patsbakery.com', slug: 'bakery', email: 'pat@outlook.com' }, items: { data: [{ price: { id: 'price_dyn', unit_amount: 1100, currency: 'gbp' } }] }, ...over });

test('a Pro owner searches, pays through Stripe, and the domain is registered, pointed and routed', async (t) => {
  const s = await setup(t);
  const pat = s.session('pat@outlook.com');

  // Search: priced in the plans' currency, with taken and premium names not on offer.
  let r = await fetch(`${s.url}/apps/bakery/domain/search?q=${encodeURIComponent('pats bakery')}`, { headers: { cookie: pat } });
  let html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /<b>patsbakery\.com<\/b> <span class="meta">£11 a year/);
  assert.match(html, /<s>patsbakery\.app<\/s> a premium name/);
  assert.equal(s.cf[0].auth, 'Bearer cf_token');

  // Nothing is registered by searching, and buying needs the form's token.
  r = await fetch(`${s.url}/apps/bakery/domain/buy`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=patsbakery.com&csrf=wrong', redirect: 'manual' });
  assert.equal(r.status, 403);
  assert.equal(s.registered.size, 0);

  // Buy: off to Stripe for a yearly charge of exactly the price shown, on Pat's customer.
  const csrf = await s.csrfOf(pat);
  r = await fetch(`${s.url}/apps/bakery/domain/buy`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'PatsBakery.com', csrf, ack: '1' }), redirect: 'manual' });
  assert.equal(r.headers.get('location'), 'https://checkout.stripe.test/cs_1');
  const co = s.stripe.find((x) => x.path === '/v1/checkout/sessions').body;
  assert.equal(co.mode, 'subscription');
  assert.equal(co['line_items[0][price_data][unit_amount]'], '1100');
  assert.equal(co['line_items[0][price_data][currency]'], 'gbp');
  assert.equal(co['line_items[0][price_data][recurring][interval]'], 'year');
  assert.equal(co.customer, 'cus_sub_pat');
  assert.equal(co['subscription_data[metadata][kind]'], 'domain');
  assert.equal(co['subscription_data[metadata][domain]'], 'patsbakery.com');
  assert.match(co['custom_text[submit][message]'], /can't be refunded once registered/);
  assert.equal(s.registered.size, 0, 'still nothing registered: payment comes first');

  // Stripe confirms the payment (twice, as it does): registered once, with auto-renew.
  s.subs.set('sub_dom', domainSub());
  const paid = { type: 'checkout.session.completed', data: { object: { mode: 'subscription', subscription: 'sub_dom', client_reference_id: 'pat@outlook.com', metadata: { kind: 'domain' } } } };
  assert.equal((await s.hook(paid)).status, 200);
  assert.equal((await s.hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_dom' } } })).status, 200);
  await s.until(async () => (await s.app('bakery')).bought?.status === 'active');
  // It is now the app's own web address, as if the owner had brought it.
  assert.equal((await s.app('bakery')).domain.host, 'patsbakery.com');
  assert.equal((await s.app('bakery')).domain.bought, true);
  assert.equal(s.cf.filter((x) => x.method === 'POST' && x.path.endsWith('/registrar/registrations')).length, 1);
  assert.deepEqual(s.cf.find((x) => x.method === 'POST' && x.path.endsWith('/registrar/registrations')).body, { domain_name: 'patsbakery.com', auto_renew: true });
  assert.deepEqual(s.records.map((x) => [x.type, x.name, x.content, x.proxied]), [['A', 'patsbakery.com', '203.0.113.7', false]]);

  // The plan is untouched: a domain subscription never replaces it.
  assert.equal((await s.user('pat@outlook.com')).subscription.id, 'sub_pat');

  // The app's route through the sign-in gate now answers on the domain too.
  const route = await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8');
  assert.match(route, /Host\(`bakery\.apps\.example\.com`\) \|\| Host\(`patsbakery\.com`\)/);
  assert.match(route, /- af-gate/);
  r = await fetch(`${s.url}/_gate/verify`, { headers: { 'x-forwarded-host': 'patsbakery.com', 'x-forwarded-uri': '/', 'x-forwarded-method': 'GET' }, redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/gate\/login\?host=patsbakery\.com/);
  r = await fetch(`${s.url}/_gate/verify`, { headers: { 'x-forwarded-host': 'someoneelse.com', 'x-forwarded-uri': '/', 'x-forwarded-method': 'GET' }, redirect: 'manual' });
  assert.equal(r.status, 403);

  html = await (await fetch(s.url, { headers: { cookie: pat } })).text();
  assert.match(html, /This app is also at <a href="https:\/\/patsbakery\.com"/);

  // Set to cancel at the end of the year: Cloudflare stops renewing at once. The domain keeps working.
  s.subs.set('sub_dom', domainSub({ cancel_at_period_end: true }));
  await s.hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_dom' } } });
  assert.equal(s.registered.get('patsbakery.com').auto_renew, false);
  assert.equal((await s.app('bakery')).bought.status, 'ending');
  // Changed their mind: renewing again.
  s.subs.set('sub_dom', domainSub());
  await s.hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_dom' } } });
  assert.equal(s.registered.get('patsbakery.com').auto_renew, true);
  assert.equal((await s.app('bakery')).bought.status, 'active');

  // It can't be changed or removed through the "domain you already own" form.
  r = await fetch(`${s.url}/apps/bakery/domain`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ domain: '', csrf: await s.csrfOf(pat) }), redirect: 'manual' });
  assert.equal(r.status, 400);
  assert.equal((await s.app('bakery')).domain.host, 'patsbakery.com');

  // Move it to another of Pat's apps. Sam's app is refused.
  const all = JSON.parse(await fs.readFile(path.join(s.cfg.dataDir, 'apps.json'), 'utf8'));
  all.apps.shop = { ...all.apps.blog, slug: 'shop', name: 'shop', url: 'https://shop.apps.example.com', createdBy: 'pat@outlook.com', coolifyUuid: 'uuid-shop' };
  await fs.writeFile(path.join(s.cfg.dataDir, 'apps.json'), JSON.stringify(all));
  const move = async (to) => fetch(`${s.url}/apps/bakery/domain/move`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ to, csrf: await s.csrfOf(pat) }), redirect: 'manual' });
  assert.equal((await move('blog')).status, 400);
  assert.equal((await s.app('bakery')).domain.host, 'patsbakery.com');
  html = await (await fetch(s.url, { headers: { cookie: pat } })).text();
  assert.match(html, /Move to another app/);
  assert.match(html, /<option value="shop">shop<\/option>/);
  assert.doesNotMatch(html, /<option value="blog">/);
  r = await move('shop');
  assert.equal(r.headers.get('location'), '/#app-shop');
  assert.equal((await s.app('shop')).domain.host, 'patsbakery.com');
  assert.equal((await s.app('shop')).bought.subscription, 'sub_dom');
  assert.equal((await s.app('bakery')).domain, undefined);
  assert.equal((await s.app('bakery')).bought, undefined);
  assert.match(await fs.readFile(path.join(s.traefik, 'af-shop.yml'), 'utf8'), /Host\(`patsbakery\.com`\)/);
  assert.doesNotMatch(await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8'), /patsbakery\.com/);

  // Stripe still names the old app: the change finds the domain where it now is.
  s.subs.set('sub_dom', domainSub({ cancel_at_period_end: true }));
  await s.hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_dom' } } });
  assert.equal((await s.app('shop')).bought.status, 'ending');
  assert.equal((await s.app('bakery')).bought, undefined);
  s.subs.set('sub_dom', domainSub());
  await s.hook({ type: 'customer.subscription.updated', data: { object: { id: 'sub_dom' } } });
  await move('bakery');
  assert.equal((await s.app('shop')).bought.status, 'active');
  const back = await fetch(`${s.url}/apps/shop/domain/move`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ to: 'bakery', csrf: await s.csrfOf(pat) }), redirect: 'manual' });
  assert.equal(back.headers.get('location'), '/#app-bakery');

  // The year runs out and the subscription ends: the app stops answering on it.
  s.subs.set('sub_dom', domainSub({ status: 'canceled' }));
  await s.hook({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_dom' } } });
  assert.equal((await s.app('bakery')).bought.status, 'ended');
  assert.equal((await s.app('bakery')).domain, undefined);
  assert.equal(s.registered.get('patsbakery.com').auto_renew, false);
  assert.doesNotMatch(await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8'), /patsbakery/);
});

test('domains are for the owner on the right plan; a taken name is refused before any payment', async (t) => {
  const s = await setup(t);
  const sam = s.session('sam@outlook.com');
  // Starter: told it's a Pro feature, and can't search or buy.
  assert.match(await (await fetch(s.url, { headers: { cookie: sam } })).text(), /On Pro, this app can live at its own domain/);
  let r = await fetch(`${s.url}/apps/blog/domain/search?q=x.com`, { headers: { cookie: sam } });
  assert.equal(r.status, 403);
  r = await fetch(`${s.url}/apps/blog/domain/buy`, { method: 'POST', headers: { cookie: sam, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'x.com', csrf: await s.csrfOf(sam), ack: '1' }), redirect: 'manual' });
  assert.equal(r.status, 403);
  // Someone else's app can't be given a domain at all.
  r = await fetch(`${s.url}/apps/bakery/domain/search?q=x.com`, { headers: { cookie: sam } });
  assert.equal(r.status, 404);

  const pat = s.session('pat@outlook.com');
  r = await fetch(`${s.url}/apps/bakery/domain/buy`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'taken.com', csrf: await s.csrfOf(pat), ack: '1' }), redirect: 'manual' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /taken\.com is already taken/);
  assert.equal(s.stripe.filter((x) => x.path === '/v1/checkout/sessions').length, 0);
});

test('if registration fails after payment, the subscription is cancelled and a refund is flagged', async (t) => {
  const s = await setup(t, { registerFails: true });
  s.subs.set('sub_dom', domainSub());
  await s.hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_dom' } } });
  await s.until(async () => (await s.app('bakery')).bought?.status === 'failed');
  assert.equal((await s.app('bakery')).domain, undefined);
  const d = (await s.app('bakery')).bought;
  assert.equal(d.refundDue, true);
  assert.equal(d.cancelled, true);
  assert.equal(s.subs.get('sub_dom').status, 'canceled');
  assert.equal(s.records.length, 0);
  assert.doesNotMatch(await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8').catch(() => ''), /patsbakery/);
  const pat = s.session('pat@outlook.com');
  assert.match(await (await fetch(s.url, { headers: { cookie: pat } })).text(), /couldn't register <b>patsbakery\.com<\/b>/);
  // The operator sees who to refund.
  assert.match(await (await fetch(`${s.url}/admin`, { headers: { cookie: s.session('rob@gmail.com') } })).text(), /Refund pat@outlook\.com in Stripe/);
});

test('test mode uses Cloudflare\'s test registrar and never points or routes anything', async (t) => {
  const s = await setup(t, { sandbox: true });
  s.subs.set('sub_dom', domainSub());
  await s.hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_dom' } } });
  await s.until(async () => (await s.app('bakery')).bought?.status === 'test');
  assert.equal((await s.app('bakery')).domain, undefined);
  assert.ok(s.cf.every((x) => !x.path.includes('/registrar/')), 'only the test registrar was called');
  assert.ok(s.cf.some((x) => x.path === '/accounts/acc1/registrar-sandbox/registrations'));
  assert.equal(s.records.length, 0);
});

test('a bought domain without a certificate has its route rewritten so the proxy asks again', async (t) => {
  const s = await setup(t);
  let asked = 0;
  s.s0.certCheck = async (host, ip) => { asked++; assert.deepEqual([host, ip], ['patsbakery.com', '203.0.113.7']); return false; };
  s.subs.set('sub_dom', domainSub());
  await s.hook({ type: 'customer.subscription.created', data: { object: { id: 'sub_dom' } } });
  await s.until(async () => (await s.app('bakery')).bought?.status === 'active');
  await s.srv.domains.sweep();
  await s.srv.domains.sweep(); // too soon to ask again
  assert.equal((await s.app('bakery')).domain.certTries, 1);
  assert.match(await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8'), /patsbakery\.com/);
  s.s0.certCheck = async () => true;
  s.s0.later = 16 * 60 * 1000;
  await s.srv.domains.sweep();
  assert.equal((await s.app('bakery')).domain.certOk, true);
  assert.equal((await s.app('bakery')).domain.certTries, 1);
  assert.equal(asked, 1);
});

test('a brought domain is chased for a certificate only once it points here', async (t) => {
  const s = await setup(t);
  const all = JSON.parse(await fs.readFile(path.join(s.cfg.dataDir, 'apps.json'), 'utf8'));
  all.apps.bakery.domain = { host: 'shop.patsown.com', live: true };
  await fs.writeFile(path.join(s.cfg.dataDir, 'apps.json'), JSON.stringify(all));
  s.s0.certCheck = async () => false;
  s.s0.address = '198.51.100.1';
  await s.srv.domains.sweep();
  assert.equal((await s.app('bakery')).domain.certTries, undefined);
  s.s0.address = '203.0.113.7';
  await s.srv.domains.sweep();
  assert.equal((await s.app('bakery')).domain.certTries, 1);
  assert.match(await fs.readFile(path.join(s.traefik, 'af-bakery.yml'), 'utf8'), /shop\.patsown\.com/);
});
