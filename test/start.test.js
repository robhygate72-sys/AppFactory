// Starting from an AI: connecting is the sign-up, and the AI hands over the upgrade links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { sign } from '../src/session.js';

const BACK = 'https://claude.ai/api/mcp/auth_callback';

async function setup(t, { users = {}, apps = {}, totalMb = 8192, portalFlow = true } = {}) {
  const { createApp } = await import('../src/server.js');
  const sent = [];
  const host = { totalMb };
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
    sent.push({ path: u.pathname, body });
    const json = (o) => ({ ok: true, json: async () => o });
    if (u.pathname === '/v1/checkout/sessions') return json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
    if (u.pathname === '/v1/subscriptions/sub_1') return json({ id: 'sub_1', items: { data: [{ id: 'si_1', price: { id: 'price_S' } }] } });
    if (u.pathname === '/v1/billing_portal/sessions') {
      if (body['flow_data[type]'] && !portalFlow) return { ok: false, json: async () => ({ error: { message: 'subscription update is disabled' } }) };
      return json({ url: `https://billing.stripe.test/${body['flow_data[type]'] ? 'change' : 'portal'}` });
    }
    if (u.pathname.startsWith('/v1/prices/')) { const pro = u.pathname.endsWith('price_P'); return json({ unit_amount: pro ? 3500 : 1500, nickname: pro ? 'Pro' : 'Starter', currency: 'gbp', recurring: { interval: 'month' } }); }
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-start-'));
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({ apps, users }));
  const cfg = loadConfig({ PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 's'.repeat(40), APPS_DOMAIN: 'apps.appfactory.build', DATA_DIR: dir, ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'rob@gmail.com', ORG_NAME: 'AppFactory.build', MARKETING_HOST: 'appfactory.build', PUBLIC_APPS: 'true', STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_S:2,pro=price_P:5' });
  const srv = createApp(cfg, { log: { info() {}, error() {} }, stripeFetch, host: async () => ({ totalMb: host.totalMb, availableMb: 3000, load: 0.1, cpus: 2, diskFreeGb: 60, diskTotalGb: 80 }) });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  await srv.billing.refresh();
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat New', sid: `sid-${email}` }, 3600))}`;

  // What an AI tool and the person do between them, up to the Allow page.
  async function ask(email) {
    const reg = await (await fetch(`${url}/oauth/register`, { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [BACK] }) })).json();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const q = { client_id: reg.client_id, redirect_uri: BACK, response_type: 'code', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'st' };
    const res = await fetch(`${url}/oauth/authorize?${new URLSearchParams(q)}`, { headers: { cookie: session(email) }, redirect: 'manual' });
    const html = await res.text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
    const answer = (extra) => fetch(`${url}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { cookie: session(email) }, body: new URLSearchParams({ ...q, csrf, ...extra }) });
    const finish = async (r) => {
      const code = new URL(r.headers.get('location')).searchParams.get('code');
      return (await (await fetch(`${url}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: BACK, code_verifier: verifier }) })).json()).access_token;
    };
    return { status: res.status, html, answer, finish };
  }
  const rpc = async (token, method, params) => {
    const r = await fetch(`${url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    return { status: r.status, ...(r.status === 200 ? await r.json() : {}) };
  };
  const tool = async (token, name, args = {}) => (await rpc(token, 'tools/call', { name, arguments: args })).result;
  return { srv, cfg, url, session, ask, rpc, tool, sent, host };
}
const agreed = async () => ({ version: (await import('../src/legal.js')).TERMS_VERSION, at: '2026-12-20T00:00:00Z' });
const YES = { decision: 'allow', agree: '1', start: '1' };

test('someone new connects their AI: one page agrees the Terms, starts the free plan and goes back to the chat', async (t) => {
  const s = await setup(t);
  const c = await s.ask('new@x.com');
  assert.equal(c.status, 200);
  assert.match(c.html, /Connect Claude\?/);
  assert.match(c.html, /starts your free plan:<\/b> 7 days, one app, no card/);
  assert.match(c.html, /name="agree"/);
  assert.match(c.html, /Agree and allow/);
  assert.equal(s.srv.billing.isMember('new@x.com'), false, 'looking at the page starts nothing');

  // Nothing starts without both ticks, with a forged form, or on Cancel.
  assert.equal((await c.answer({ decision: 'allow', agree: '1' })).status, 400);
  assert.equal((await c.answer({ ...YES, csrf: 'forged' })).status, 403);
  assert.match((await c.answer({ decision: 'deny' })).headers.get('location'), /^https:\/\/claude\.ai\/.*error=access_denied/);
  assert.equal(s.srv.billing.isMember('new@x.com'), false);
  assert.equal((await s.srv.registry.getUser('new@x.com'))?.terms, undefined);

  const r = await c.answer(YES);
  assert.match(r.headers.get('location'), /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=/, 'straight back to the chat');
  assert.equal(s.srv.billing.freeStatus('new@x.com').daysLeft, 7);
  assert.ok((await s.srv.registry.getUser('new@x.com')).terms.at);
  assert.equal(s.sent.some((x) => x.path === '/v1/checkout/sessions'), false);

  const token = await c.finish(r);
  const init = await s.rpc(token, 'initialize', {});
  assert.match(init.result.instructions, /^Starting: the person signed up by connecting you/);
  assert.match(init.result.instructions, /you are how people upgrade/);
  const who = JSON.parse((await s.tool(token, 'whoami')).content[0].text);
  assert.equal(who.free_plan.days_left, 7);
  assert.equal(who.max_apps, 1);

  // Connecting a second AI asks only for Allow.
  const again = await s.ask('new@x.com');
  assert.doesNotMatch(again.html, /name="agree"|starts your free plan/);
});

test('a full server starts no free plan from the Allow page', async (t) => {
  const s = await setup(t);
  const c = await s.ask('new@x.com');
  s.host.totalMb = 1537;
  const r = await c.answer(YES);
  assert.equal(r.status, 503);
  assert.match(await r.text(), /full right now/);
  assert.equal(s.srv.billing.isMember('new@x.com'), false);
});

test('an editor of someone else\'s app can connect without using up their free week', async (t) => {
  const s = await setup(t, { apps: { shop: { slug: 'shop', name: 'Shop', createdBy: 'rob@gmail.com', createdAt: '2026-12-01T00:00:00Z', url: 'https://shop.apps.appfactory.build', status: 'ready', steps: {}, access: { mode: 'owner', emails: [] }, editors: [{ email: 'ed@x.com' }] } } });
  await s.srv.registry.all(); await s.srv.registry.refresh?.();
  const c = await s.ask('ed@x.com');
  assert.doesNotMatch(c.html, /starts your free plan/);
  const token = await c.finish(await c.answer(YES));
  assert.equal(s.srv.billing.isMember('ed@x.com'), false);
  // Making one of their own is where the plans, the free one included, are offered.
  const made = await s.tool(token, 'create_app', { name: 'mine' });
  assert.equal(made.isError, true);
  assert.match(made.content[0].text, /Free for 7 days, no card: https:\/\/factory\.appfactory\.build\/billing\/start\?plan=trial/);
});

test('at a limit, and when the free plan ends, the AI is told to stop and given the priced links', async (t) => {
  const mine = { slug: 'one', name: 'One', createdBy: 'tia@x.com', createdAt: '2026-12-20T00:00:00Z', url: 'https://one.apps.appfactory.build', status: 'ready', steps: {}, access: { mode: 'owner', emails: [] } };
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
  const terms = await agreed();
  const s = await setup(t, { apps: { one: mine }, users: { 'tia@x.com': { terms, free: { startedAt: day(-5), endsAt: day(1.5) } } } });
  const c = await s.ask('tia@x.com');
  const token = await c.finish(await c.answer({ decision: 'allow' }));

  const full = await s.tool(token, 'create_app', { name: 'two' });
  assert.match(full.content[0].text, /Your plan allows 1 app/);
  assert.match(full.content[0].text, /Stop here and give the person the link/);
  assert.match(full.content[0].text, /Starter, £15 \/ month: https:\/\/factory\.appfactory\.build\/billing\/start\?plan=starter \| Pro, £35 \/ month: \S+plan=pro/);
  const other = await s.tool(token, 'get_app', { app: 'no-such-plan' });
  assert.doesNotMatch(other.content[0].text, /upgrade/, 'an ordinary mistake isn\'t a sales pitch');
  assert.equal(JSON.parse((await s.tool(token, 'get_app', { app: 'one' })).content[0].text).free_plan.days_left, 2);

  await s.srv.registry.putUser('tia@x.com', { terms, free: { startedAt: day(-8), endsAt: day(-1) } });
  await s.srv.billing.refresh();
  const ended = await s.tool(token, 'deploy', { app: 'one' });
  assert.match(ended.content[0].text, /free plan has ended.*stays online.*plan=starter/);
  const up = JSON.parse((await s.tool(token, 'upgrade_plan')).content[0].text);
  assert.equal(up.current_plan, 'free');
  assert.deepEqual(up.upgrades.map((x) => [x.plan, x.price]), [['Starter', '£15 / month'], ['Pro', '£35 / month']]);
  assert.equal(s.sent.some((x) => x.path === '/v1/checkout/sessions'), false, 'asking charges nothing');
});

test('a plan that was cancelled: the AI stays connected, sees no apps, and can only hand over the plans', async (t) => {
  const s = await setup(t, { users: { 'gone@x.com': { terms: await agreed(), subscription: { id: 'sub_9', status: 'canceled', plan: 'starter' } } } });
  const c = await s.ask('gone@x.com');
  assert.match(c.html, /You have no plan at the moment/);
  const token = await c.finish(await c.answer({ decision: 'allow' }));
  assert.equal(s.srv.billing.isMember('gone@x.com'), false, 'no second free plan');
  for (const name of ['list_apps', 'create_app', 'read_file', 'get_app']) {
    const r = await s.tool(token, name, { app: 'x', name: 'x' });
    assert.equal(r.isError, true, name);
    assert.match(r.content[0].text, /no plan at the moment.*plan=starter/, name);
  }
  assert.equal(JSON.parse((await s.tool(token, 'whoami')).content[0].text).plan, 'none');
  assert.equal(JSON.parse((await s.tool(token, 'upgrade_plan')).content[0].text).free_plan_offer, undefined);
});

test('Starter to Pro changes the subscription they have; it never starts a second one', async (t) => {
  const users = { 'sam@x.com': { terms: await agreed(), subscription: { id: 'sub_1', customer: 'cus_1', status: 'active', plan: 'starter', priceId: 'price_S' } } };
  for (const [portalFlow, to] of [[true, 'change'], [false, 'portal']]) {
    const s = await setup(t, { users, portalFlow });
    const r = await fetch(`${s.url}/billing/start?plan=pro`, { headers: { cookie: s.session('sam@x.com') }, redirect: 'manual' });
    assert.equal(r.headers.get('location'), `https://billing.stripe.test/${to}`);
    assert.equal(s.sent.some((x) => x.path === '/v1/checkout/sessions'), false);
    const flow = s.sent.find((x) => x.body?.['flow_data[type]']).body;
    assert.equal(flow['flow_data[subscription_update_confirm][items][0][price]'], 'price_P');
    assert.equal(flow['flow_data[subscription_update_confirm][items][0][id]'], 'si_1');
    const o = await s.srv.connector.callTool({ email: 'sam@x.com', name: 'Sam' }, 'upgrade_plan', {});
    assert.deepEqual(JSON.parse(o.content[0].text).upgrades.map((x) => x.plan), ['Pro']);
  }
});

test('customers never see each other\'s apps or addresses, however open the app is; the link still works', async (t) => {
  const app = (slug, mode, extra = {}) => ({ slug, name: `App ${slug}`, createdBy: 'owner@x.com', createdAt: '2026-12-01T00:00:00Z', url: `https://${slug}.apps.appfactory.build`, status: 'ready', steps: {}, access: { mode, emails: [] }, ...extra });
  const terms = await agreed();
  const free = { startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 6 * 86400000).toISOString() };
  const s = await setup(t, {
    apps: { pub: app('pub', 'public'), everyone: app('everyone', 'all'), only: app('only', 'owner'), named: app('named', 'selected', { access: { mode: 'selected', emails: ['cust@x.com'] } }), edits: app('edits', 'public', { editors: [{ email: 'cust@x.com' }] }) },
    users: { 'cust@x.com': { terms, free }, 'owner@x.com': { terms, free }, 'other@x.com': { terms, free }, 'rob@gmail.com': { terms } },
  });
  const list = async (email, isAdmin = false) => JSON.parse((await s.srv.connector.callTool({ email, name: 'X', isAdmin }, 'list_apps', {})).content[0].text).apps.map((a) => a.app).sort();
  assert.deepEqual(await list('other@x.com'), []);
  assert.deepEqual(await list('cust@x.com'), ['edits', 'named']);
  assert.deepEqual(await list('owner@x.com'), ['edits', 'everyone', 'named', 'only', 'pub']);
  assert.deepEqual(await list('rob@gmail.com', true), ['edits', 'everyone', 'named', 'only', 'pub']);
  // Asking for one by name says no more than for an app that doesn't exist.
  const one = await s.srv.connector.callTool({ email: 'other@x.com', name: 'X' }, 'get_app', { app: 'pub' });
  assert.equal(one.isError, true);
  assert.doesNotMatch(one.content[0].text, /owner@x\.com/);
  // The dashboard follows the same rule.
  const page = async (email) => (await fetch(s.url, { headers: { cookie: s.session(email) } })).text();
  assert.doesNotMatch(await page('other@x.com'), /owner@x\.com|id="app-/);
  assert.match(await page('cust@x.com'), /id="app-named"/);
  assert.doesNotMatch(await page('cust@x.com'), /id="app-(pub|everyone|only)"/);
  assert.match(await page('owner@x.com'), /id="app-pub"/);
  // Opening one is unchanged: a signed-in customer is still sent on to an app open to all.
  const go = await fetch(`${s.url}/gate/login?host=everyone.apps.appfactory.build`, { headers: { cookie: s.session('other@x.com') }, redirect: 'manual' });
  assert.match(go.headers.get('location'), /^https:\/\/everyone\.apps\.appfactory\.build/);
});
