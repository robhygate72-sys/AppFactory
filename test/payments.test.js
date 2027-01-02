// Payments in the apps people build: linked Stripe accounts, payment pages, and telling the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../src/config.js';
import { appPaymentsKey } from '../src/payments.js';
import { sign } from '../src/session.js';

const quiet = { info() {}, error() {} };
// Short messages when a whole page doesn't match.
const has = (page, re) => assert.ok(re.test(page), `${re} isn't on the page: ${/class="err">([^<]*)/.exec(page)?.[1] || ''}`);
const hasNot = (page, re) => assert.ok(!re.test(page), `${re} is on the page`);
const WH = 'whsec_pay';

// A whole App Factory with a pretend Stripe, a pretend Coolify and pretend apps behind it.
async function setup(t, { key = 'sk_live_pay', env = {} } = {}) {
  const { createApp } = await import('../src/server.js');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-pay-'));
  const cfg = loadConfig({
    PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 'z'.repeat(40), APPS_DOMAIN: 'apps.appfactory.build', ORG_NAME: 'AppFactory.build', PUBLIC_APPS: 'true', MARKETING_HOST: 'appfactory.build', ADMIN_EMAILS: 'rob@gmail.com', REQUIRE_TERMS: 'false',
    DATA_DIR: dir, STRIPE_SECRET_KEY: 'sk_live_plans', PLANS: 'starter=price_s:2,pro=price_p:5', PAYMENTS_STRIPE_KEY: key, ...(key ? { PAYMENTS_WEBHOOK_SECRET: WH } : {}), ...env,
  });
  const app = (slug, owner, more = {}) => ({ slug, name: slug, description: '', repo: slug, repoUrl: `https://github.com/o/${slug}`, url: `https://${slug}.apps.appfactory.build`, createdBy: owner, createdAt: '2026-12-01T00:00:00Z', coolifyUuid: `u-${slug}`, status: 'ready', access: { mode: 'public', emails: [] }, steps: { repo: true, gated: true, identity: true }, ...more });
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({
    apps: { shop: app('shop', 'p@x.com'), other: app('other', 'p@x.com'), rival: app('rival', 'q@x.com'), small: app('small', 's@x.com'), mine: app('mine', 'rob@gmail.com') },
    users: { 'p@x.com': { subscription: { id: 'sub_p', status: 'active', plan: 'pro' } }, 'q@x.com': { subscription: { id: 'sub_q', status: 'active', plan: 'pro' } }, 's@x.com': { subscription: { id: 'sub_s', status: 'active', plan: 'starter' } } },
  }));
  const st = { calls: [], card: 'restricted', monthly: true, sessions: {}, envs: {}, nudges: [], appStatus: 200 };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const paymentsFetch = async (url, opts) => {
    const u = new URL(url);
    const body = opts.body ? (opts.headers['content-type'] === 'application/json' ? JSON.parse(opts.body) : Object.fromEntries(new URLSearchParams(opts.body))) : null;
    st.calls.push({ method: opts.method, path: u.pathname, body, headers: opts.headers });
    assert.equal(opts.headers.authorization, `Bearer ${key || 'sk_live_plans'}`);
    if (u.pathname === '/v2/core/accounts' && opts.method === 'GET') return st.connect === false ? reply(400, { error: { message: 'Connect is not on' } }) : reply(200, { data: [] });
    if (u.pathname === '/v1/webhook_endpoints') return opts.method === 'GET' ? reply(200, { data: st.hooks || [] }) : reply(200, { id: 'we_new', secret: 'whsec_made' });
    if (u.pathname.startsWith('/v1/webhook_endpoints/')) return reply(200, {});
    if (u.pathname === '/v2/core/accounts') return reply(200, { id: `acct_${body.contact_email.split('@')[0]}` });
    if (u.pathname.startsWith('/v2/core/accounts/')) return reply(200, { configuration: { merchant: { capabilities: { card_payments: { status: st.card } } } } });
    if (u.pathname === '/v2/core/account_links') return reply(200, { url: `https://connect.stripe.test/${body.account}` });
    if (u.pathname === '/v1/balance_settings') return st.monthly ? reply(200, {}) : reply(400, { error: { message: 'not allowed' } });
    if (u.pathname === '/v1/checkout/sessions' && opts.method === 'POST') {
      const id = `cs_live_${Object.keys(st.sessions).length + 1}`;
      st.sessions[id] = { id, account: opts.headers['stripe-account'], livemode: !key.startsWith('sk_test'), payment_status: 'unpaid', amount_total: 998, currency: body['line_items[0][price_data][currency]'], client_reference_id: body.client_reference_id, metadata: { af_app: body['metadata[af_app]'] }, payment_intent: null };
      return reply(200, { id, url: `https://checkout.stripe.test/${id}` });
    }
    if (u.pathname === '/v1/checkout/sessions') return reply(200, { data: Object.values(st.sessions).filter((s) => s.pi === u.searchParams.get('payment_intent')) });
    const s = st.sessions[u.pathname.split('/').pop()];
    return s && s.account === opts.headers['stripe-account'] ? reply(200, s) : reply(404, { error: { message: 'No such session' } });
  };
  const paymentsAppFetch = async (url, opts) => { st.nudges.push({ url, body: JSON.parse(opts.body) }); if (st.appStatus === 0) throw new Error('ECONNREFUSED'); return { status: st.appStatus }; };
  const srv = createApp(cfg, {
    log: quiet, host: async () => ({ totalMb: 4096, availableMb: 3000, load: 0.1, cpus: 2, diskFreeGb: 60, diskTotalGb: 80 }), paymentsFetch, paymentsAppFetch,
    stripeFetch: async (u) => (/\/v1\/prices\//.test(u) ? { ok: true, json: async () => ({ unit_amount: /price_p/.test(u) ? 3500 : 1500, currency: 'gbp', recurring: { interval: 'month' } }) } : { ok: false, json: async () => ({}) }),
    coolify: { getApp: async () => ({ status: 'running' }), setEnv: async (uuid, k, v) => { (st.envs[uuid] ||= {})[k] = v; }, deploy: async () => ({}), restartApp: async () => ({}) },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const cookie = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: 'sid1' }, 3600))}`;
  const home = async (email) => (await fetch(url, { headers: { cookie: cookie(email) } })).text();
  for (let i = 0; i < 50 && /<title>Choose a plan/.test(await home('p@x.com')); i++) await new Promise((r) => setTimeout(r, 20)); // plans load just after the start
  const get = (email, p) => fetch(`${url}${p}`, { redirect: 'manual', headers: { cookie: cookie(email) } });
  const post = async (email, slug, form) => {
    const csrf = /name="csrf" value="([^"]+)"/.exec(await home(email))[1];
    return fetch(`${url}/apps/${slug}/payments`, { method: 'POST', redirect: 'manual', headers: { cookie: cookie(email), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, ...form }).toString() });
  };
  const admin = async (email, audience) => {
    const csrf = /name="csrf" value="([^"]+)"/.exec(await home(email))[1];
    return fetch(`${url}/admin/payments`, { method: 'POST', redirect: 'manual', headers: { cookie: cookie(email), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf, audience }).toString() });
  };
  // The sales page, as a visitor sees it, with its list of plans.
  const plansPage = async () => { const page = await new Promise((ok, no) => http.get({ host: '127.0.0.1', port: srv.address().port, path: '/', headers: { host: 'appfactory.build' } }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => ok(b)); }).on('error', no)); has(page, /Webhooks on public apps|Connectors and webhooks/); return page; };
  const api = (slug, method, p, body, auth = appPaymentsKey(cfg, slug)) => fetch(`${url}/api/payments${p}`, { method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const hook = (event, secret = WH) => {
    const body = JSON.stringify({ livemode: !key.startsWith('sk_test'), created: Math.floor(Date.now() / 1000), ...event });
    const ts = Math.floor(Date.now() / 1000);
    return fetch(`${url}/stripe/connect-webhook`, { method: 'POST', body, headers: { 'stripe-signature': `t=${ts},v1=${crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}` } });
  };
  const data = async () => JSON.parse(await fs.readFile(path.join(dir, 'apps.json'), 'utf8'));
  return { cfg, st, plansPage, dir, home, get, post, admin, api, hook, data };
}
const book = { items: [{ name: 'The New State', amount: 499, quantity: 2 }], currency: 'GBP', reference: 'order-1', success_path: '/thanks?x=1' };

test('payments: an owner on Pro links a Stripe account, and is put on monthly payouts once it is ready', async (t) => {
  const { cfg, st, home, get, post, api, data } = await setup(t);
  has(await home('p@x.com'), /Take payments<\/span><span class="val">off/);
  has(await home('s@x.com'), /Built-in payments are part of Pro/);
  assert.equal((await post('s@x.com', 'small', { do: 'start', country: 'gb' })).status, 403);
  // An admin manages every app, but can't put their own bank behind someone else's.
  assert.equal((await post('rob@gmail.com', 'shop', { do: 'start', country: 'gb' })).status, 403);
  assert.equal((await post('p@x.com', 'shop', { do: 'start' })).status, 400, 'a country is needed');
  assert.equal(st.calls.length, 0);

  let r = await post('p@x.com', 'shop', { do: 'start', country: 'gb' });
  assert.equal(r.headers.get('location'), 'https://connect.stripe.test/acct_p');
  const made = st.calls.find((c) => c.path === '/v2/core/accounts');
  assert.deepEqual(made.body.defaults.responsibilities, { fees_collector: 'stripe', losses_collector: 'stripe' });
  assert.equal(made.body.identity.country, 'gb');
  assert.equal(st.envs['u-shop'].AF_PAYMENTS_KEY, appPaymentsKey(cfg, 'shop'));
  assert.equal(st.envs['u-shop'].AF_PAYMENTS_URL, 'https://factory.appfactory.build/api/payments');
  has(await home('p@x.com'), /finish setting up/);
  assert.equal((await api('shop', 'POST', '/checkout', book)).status, 409, 'no sales until Stripe is happy');

  st.card = 'active';
  has(await (await get('p@x.com', '/payments/return?app=shop')).text(), /shop can take payments/);
  const pay = st.calls.filter((c) => c.path === '/v1/balance_settings');
  assert.equal(pay.length, 1);
  assert.equal(pay[0].headers['stripe-account'], 'acct_p');
  assert.equal(pay[0].body['payments[payouts][schedule][interval]'], 'monthly');
  assert.equal(pay[0].body['payments[payouts][schedule][monthly_payout_days][]'], '31');
  has(await home('p@x.com'), /last day of each month/);
  const saved = (await data()).users['p@x.com'];
  assert.equal(saved.payments.live.id, 'acct_p');
  assert.equal(saved.subscription.plan, 'pro', 'the plan is untouched');

  // A second app uses the same account, with nothing more to fill in.
  r = await post('p@x.com', 'other', { do: 'start' });
  assert.equal(r.status, 200);
  assert.equal(st.calls.filter((c) => c.path === '/v2/core/accounts').length, 1);
  // Nobody else is sent into their Stripe set-up.
  assert.equal((await get('q@x.com', '/payments/continue?app=shop')).headers.get('location'), '/');
});

test('payments: if Stripe refuses monthly payouts the owner can still sell, and the card says so', async (t) => {
  const { st, home, post } = await setup(t);
  st.card = 'active'; st.monthly = false;
  assert.equal((await post('p@x.com', 'shop', { do: 'start', country: 'gb' })).status, 200);
  const page = await home('p@x.com');
  has(page, /usual schedule/);
  hasNot(page, /last day of each month/);
});

test('payments: an app sells on its owner\'s account, and sees only its own payments', async (t) => {
  const { st, post, api } = await setup(t, { env: { PAYMENTS_FEE_PERCENT: '1' } });
  st.card = 'active';
  for (const [who, slug] of [['p@x.com', 'shop'], ['p@x.com', 'other'], ['q@x.com', 'rival']]) await post(who, slug, { do: 'start', country: 'gb' });

  let r = await api('shop', 'POST', '/checkout', book);
  assert.equal(r.status, 200);
  const { id, url } = await r.json();
  assert.equal(url, `https://checkout.stripe.test/${id}`);
  const sent = st.calls.find((c) => c.path === '/v1/checkout/sessions');
  assert.equal(sent.headers['stripe-account'], 'acct_p', 'a direct charge on the owner\'s account');
  assert.equal(sent.body.success_url, 'https://shop.apps.appfactory.build/thanks?x=1&payment={CHECKOUT_SESSION_ID}');
  assert.equal(sent.body['line_items[0][price_data][unit_amount]'], '499');
  assert.equal(sent.body['payment_intent_data[application_fee_amount]'], '9', '1% of 998, rounded down');

  r = await (await api('shop', 'GET', `/checkout/${id}`)).json();
  assert.equal(r.paid, false);
  Object.assign(st.sessions[id], { payment_status: 'paid', payment_intent: { latest_charge: { amount_refunded: 0 } }, customer_details: { email: 'b@b.com' } });
  r = await (await api('shop', 'GET', `/checkout/${id}`)).json();
  assert.deepEqual(r, { id, paid: true, refunded: false, refunded_amount: 0, amount: 998, currency: 'gbp', reference: 'order-1', customer_email: 'b@b.com', test: false });
  st.sessions[id].payment_intent.latest_charge.amount_refunded = 998;
  assert.equal((await (await api('shop', 'GET', `/checkout/${id}`)).json()).refunded, true);

  assert.equal((await api('other', 'GET', `/checkout/${id}`)).status, 404, 'same owner, another app');
  assert.equal((await api('rival', 'GET', `/checkout/${id}`)).status, 404, 'another owner');

  // Bad keys and bad requests.
  assert.equal((await api('shop', 'POST', '/checkout', book, 'nope')).status, 401);
  assert.equal((await api('shop', 'POST', '/checkout', book, `afp_shop_${'0'.repeat(64)}`)).status, 401);
  for (const bad of [
    { success_path: 'https://evil.test' }, { success_path: '//evil.test' }, { success_path: undefined }, { cancel_path: '/\\evil.test' },
    { items: [] }, { items: [{ name: 'x', amount: 4.99 }] }, { items: [{ name: 'x', amount: -1 }] }, { items: [{ name: 'x', amount: '499' }] }, { items: [{ name: 'x', amount: 499, quantity: 0 }] },
    { items: [{ name: 'x', amount: 2000000 }] }, { currency: 'pounds' }, { reference: 'a b' },
  ]) assert.equal((await api('shop', 'POST', '/checkout', { ...book, ...bad })).status, 400, JSON.stringify(bad));

  // Turned off: no new sales, but earlier ones can still be looked up.
  await post('p@x.com', 'shop', { do: 'stop' });
  assert.equal((await api('shop', 'POST', '/checkout', book)).status, 403);
  assert.equal((await api('shop', 'GET', `/checkout/${id}`)).status, 200);
});

test('payments: the app is told when it is paid or refunded, and Stripe tries again if it can\'t be', async (t) => {
  const { st, post, api, hook } = await setup(t);
  st.card = 'active';
  await post('p@x.com', 'shop', { do: 'start', country: 'gb' });
  await post('q@x.com', 'rival', { do: 'start', country: 'gb' });
  const { id } = await (await api('shop', 'POST', '/checkout', book)).json();
  const paid = { type: 'checkout.session.completed', account: 'acct_p', data: { object: { id, payment_status: 'paid', metadata: { af_app: 'shop' } } } };

  assert.equal((await hook(paid, 'wrong')).status, 400);
  assert.equal(st.nudges.length, 0);
  assert.equal((await hook(paid)).status, 200);
  assert.deepEqual(st.nudges.pop(), { url: 'http://u-shop:3000/af/payments', body: { type: 'paid', id } });

  // Not paid yet (a bank transfer, say), another mode, or another owner's account: the app isn't told.
  await hook({ ...paid, data: { object: { ...paid.data.object, payment_status: 'unpaid' } } });
  await hook({ ...paid, livemode: false });
  await hook({ ...paid, account: 'acct_q' });
  assert.equal(st.nudges.length, 0);

  st.sessions[id].pi = 'pi_1';
  assert.equal((await hook({ type: 'charge.refunded', account: 'acct_p', data: { object: { id: 'ch_1', payment_intent: 'pi_1', metadata: { af_app: 'shop' } } } })).status, 200);
  assert.deepEqual(st.nudges.pop().body, { type: 'refunded', id });

  st.appStatus = 404;
  assert.equal((await hook(paid)).status, 200, 'an app that doesn\'t listen isn\'t asked for ever');
  for (const broken of [500, 0]) {
    st.appStatus = broken;
    assert.equal((await hook(paid)).status, 503, 'sent again later');
    assert.equal((await hook({ ...paid, created: Math.floor(Date.now() / 1000) - 2 * 86400 })).status, 200, 'but not for ever');
  }
});

test('payments: with a test key only an admin\'s own apps can use it, and nothing is advertised', async (t) => {
  const { st, plansPage, home, post } = await setup(t, { key: 'sk_test_pay' });
  st.card = 'active';
  hasNot(await home('p@x.com'), /Take payments<\/span>/);
  assert.equal((await post('p@x.com', 'shop', { do: 'start', country: 'gb' })).status, 403);
  assert.equal((await post('rob@gmail.com', 'mine', { do: 'start', country: 'gb' })).status, 200);
  has(await home('rob@gmail.com'), /Test mode: no real money moves/);
  hasNot(await plansPage(), /Built-in payments/);
});

test('payments: an admin switches it on with the key plans use, first for their own apps', async (t) => {
  const { st, plansPage, dir, home, get, post, admin, api, hook } = await setup(t, { key: '' });
  st.card = 'active';
  // Off to begin with.
  hasNot(await home('rob@gmail.com'), /Take payments<\/span>/);
  has(await (await get('rob@gmail.com', '/admin')).text(), /Payments in apps[\s\S]*Off</);
  assert.equal((await hook({ type: 'x' })).status, 404);
  assert.equal(st.calls.length, 0);
  assert.equal((await admin('p@x.com', 'all')).status, 403, 'admins only');

  // Connect not turned on in Stripe: says so, and stays off.
  st.connect = false;
  let r = await admin('rob@gmail.com', 'admins');
  assert.equal(r.status, 502);
  has(await r.text(), /Turn on Connect/);
  hasNot(await home('rob@gmail.com'), /Take payments<\/span>/);

  st.connect = true;
  st.hooks = [{ id: 'we_old', url: 'https://factory.appfactory.build/stripe/connect-webhook' }, { id: 'we_plans', url: 'https://factory.appfactory.build/stripe/webhook' }];
  r = await admin('rob@gmail.com', 'admins');
  assert.equal(r.status, 303);
  const made = st.calls.find((c) => c.method === 'POST' && c.path === '/v1/webhook_endpoints');
  assert.equal(made.body.connect, 'true');
  assert.equal(made.body['enabled_events[2]'], 'charge.refunded');
  assert.deepEqual(st.calls.filter((c) => c.method === 'DELETE').map((c) => c.path), ['/v1/webhook_endpoints/we_old'], 'the webhook for plans is left alone');
  assert.equal((await fs.stat(path.join(dir, 'payments.json'))).mode & 0o777, 0o600);
  has(await home('rob@gmail.com'), /Take payments<\/span>/);
  hasNot(await home('p@x.com'), /Take payments<\/span>/);
  assert.equal((await post('p@x.com', 'shop', { do: 'start', country: 'gb' })).status, 403);
  hasNot(await plansPage(), /Built-in payments/);

  // Everyone on Pro. The webhook is made once.
  await admin('rob@gmail.com', 'all');
  assert.equal(st.calls.filter((c) => c.method === 'POST' && c.path === '/v1/webhook_endpoints').length, 1);
  has(await plansPage(), /Built-in payments/);
  assert.equal((await post('p@x.com', 'shop', { do: 'start', country: 'gb' })).status, 200);
  const { id } = await (await api('shop', 'POST', '/checkout', book)).json();
  const paid = { type: 'checkout.session.completed', account: 'acct_p', data: { object: { id, payment_status: 'paid', metadata: { af_app: 'shop' } } } };
  assert.equal((await hook(paid, 'whsec_made')).status, 200);
  assert.equal(st.nudges.length, 1);

  // Off again: no new sales, but earlier ones can still be looked up and refunds still arrive.
  await admin('rob@gmail.com', 'off');
  assert.equal((await api('shop', 'POST', '/checkout', book)).status, 403);
  assert.equal((await api('shop', 'GET', `/checkout/${id}`)).status, 200);
  assert.equal((await hook(paid, 'whsec_made')).status, 200);
  assert.equal(st.nudges.length, 2);
  hasNot(await plansPage(), /Built-in payments/);
});

test('payments: a sleeping app is woken and told later; the AI building an app is told how to sell', async () => {
  const { createPayments } = await import('../src/payments.js');
  const shop = { slug: 'shop', name: 'Shop', createdBy: 'p@x.com', coolifyUuid: 'u1', asleep: { at: 'x' }, payments: { key: true, live: { on: true } } };
  const users = { 'p@x.com': { payments: { live: { id: 'acct_p', ready: true, payouts: 'monthly' } } } };
  const did = [];
  const p = createPayments({
    cfg: { paymentsStripeKey: 'sk_live_x', paymentsWebhookSecret: WH, paymentsFeePercent: 0, sessionSecret: 's', appPort: 3000, adminEmails: [] }, log: quiet, limits: { forApp: () => ({ kind: 'plan', appPayments: true }) },
    registry: { get: async () => shop, getUser: async (e) => users[e] }, ops: { wake: () => did.push('wake') }, appFetch: async () => { did.push('told'); return { status: 200 }; },
  });
  const body = JSON.stringify({ type: 'checkout.session.completed', livemode: true, created: Math.floor(Date.now() / 1000), account: 'acct_p', data: { object: { id: 'cs_1', payment_status: 'paid', metadata: { af_app: 'shop' } } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = `t=${ts},v1=${crypto.createHmac('sha256', WH).update(`${ts}.${body}`).digest('hex')}`;
  assert.equal(await p.webhook(body, sig), 503);
  delete shop.asleep;
  assert.equal(await p.webhook(body, sig), 200);
  assert.deepEqual(did, ['wake', 'told']);
  const d = await p.describe(shop);
  assert.equal(d.state, 'ready');
  assert.match(d.how.join(' '), /AF_PAYMENTS_URL/);
  assert.match((await p.describe({ ...shop, payments: undefined })).note, /owner can turn it on/);
});
