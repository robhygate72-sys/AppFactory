// The Terms and policies: public pages, and the agreement everyone gives before using App Factory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { sign } from '../src/session.js';
import { renderMarkdown, TERMS_VERSION, DOCS } from '../src/legal.js';

const quiet = { info() {}, error() {} };

test('the markdown the documents use renders, nested lists and tables included', () => {
  const html = renderMarkdown('# T\n\n1. One\n2. Two:\n   1. a;\n   2. b.\n\n| A | B |\n| --- | --- |\n| **x** | [y](https://y.example) |\n\n- *i* <script>\n');
  assert.match(html, /<h1>T<\/h1>/);
  assert.match(html, /<ol><li>One<\/li><li>Two:<ol><li>a;<\/li><li>b\.<\/li><\/ol><\/li><\/ol>/);
  assert.match(html, /<td><b>x<\/b><\/td><td><a href="https:\/\/y\.example">y<\/a><\/td>/);
  assert.match(html, /<li><i>i<\/i> &lt;script&gt;<\/li>/);
});

async function setup(t, env = {}) {
  const { createApp } = await import('../src/server.js');
  const sent = [];
  const stripeFetch = async (url, opts = {}) => {
    const u = new URL(url);
    sent.push({ path: u.pathname, body: opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null });
    const json = (o) => ({ ok: true, json: async () => o });
    if (u.pathname === '/v1/checkout/sessions') return json({ id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' });
    if (u.pathname.startsWith('/v1/prices/')) return json({ unit_amount: 1500, currency: 'gbp', recurring: { interval: 'month' }, product: { name: 'Starter' } });
    return { ok: false, json: async () => ({ error: { message: 'unexpected' } }) };
  };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-terms-'));
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({ apps: {}, users: { 'old@outlook.com': { terms: { version: '0.9', at: '2026-01-01T00:00:00Z' } } } }));
  const cfg = loadConfig({
    PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 't'.repeat(40), APPS_DOMAIN: 'apps.appfactory.build', DATA_DIR: dir,
    ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'rob@gmail.com', ORG_NAME: 'AppFactory.build', MARKETING_HOST: 'appfactory.build',
    PUBLIC_APPS: 'true', STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_A1:2,pro=price_B2:5', LEGAL_NAME: 'HyTech Ltd', ...env,
  });
  const srv = createApp(cfg, { log: quiet, stripeFetch });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: `sid-${email}` }, 3600))}`;
  const users = async () => JSON.parse(await fs.readFile(path.join(dir, 'apps.json'), 'utf8')).users;
  return { cfg, url, session, users, sent };
}

test('the Terms and policies are public pages, with HyTech\'s details filled in', async (t) => {
  const s = await setup(t);
  for (const [slug, title] of DOCS) {
    const r = await fetch(`${s.url}/${slug}`);
    assert.equal(r.status, 200, slug);
    assert.match(await r.text(), new RegExp(`<h1>${title}</h1>`), slug);
  }
  const terms = await (await fetch(`${s.url}/terms`)).text();
  assert.match(terms, /mean HyTech Ltd, company number 09976938, registered office 35 Ballards Lane, London, N3 1XW, United Kingdom/, 'HyTech\'s details by default');
  assert.doesNotMatch(terms, /to be confirmed/);
  assert.match(await (await fetch(`${s.url}/privacy`)).text(), /A DigitalOcean data centre/);
  assert.match(terms, /support@appfactory\.build/);
  assert.match(terms, /effective 12 December 2026/);
  assert.doesNotMatch(terms, /\{\{/);
  const txt = await (await fetch(`${s.url}/.well-known/security.txt`)).text();
  assert.match(txt, /^Contact: mailto:security@appfactory\.build$/m);
  assert.match(txt, /^Policy: https:\/\/appfactory\.build\/security$/m);
});

test('nobody chooses a plan or uses App Factory before agreeing; the agreement is recorded', async (t) => {
  const s = await setup(t);
  const pat = s.session('pat@outlook.com');

  // Signed in, not agreed: every page, the plans and checkout included, asks first.
  for (const p of ['/', '/billing/start?plan=pro', '/admin']) {
    const html = await (await fetch(`${s.url}${p}`, { headers: { cookie: pat } })).text();
    assert.match(html, /Before you start/, p);
  }
  assert.equal(s.sent.filter((x) => x.path === '/v1/checkout/sessions').length, 0, 'no checkout before agreeing');

  // Opening an app someone shared isn't gated: that person is a visitor, not a customer.
  const gl = await fetch(`${s.url}/gate/login?host=x.apps.appfactory.build`, { headers: { cookie: pat }, redirect: 'manual' });
  assert.doesNotMatch(await gl.text(), /Before you start/);

  const html = await (await fetch(`${s.url}/billing/start?plan=pro`, { headers: { cookie: pat } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)[1];
  const next = /name="next" value="([^"]+)"/.exec(html)[1].replace(/&amp;/g, '&');
  assert.equal(next, '/billing/start?plan=pro');
  const post = (body) => fetch(`${s.url}/terms/accept`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), redirect: 'manual' });

  // Both boxes are needed; a forged form changes nothing.
  let r = await post({ csrf, next, agree: '1' });
  assert.equal(r.status, 400);
  r = await post({ csrf: 'wrong', next, agree: '1', start: '1' });
  assert.equal(r.status, 303);
  assert.equal((await s.users())['pat@outlook.com'], undefined);

  // Agreed: recorded with the version, and on to where they were going (checkout).
  r = await post({ csrf, next, agree: '1', start: '1' });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/billing/start?plan=pro');
  const rec = (await s.users())['pat@outlook.com'].terms;
  assert.equal(rec.version, TERMS_VERSION);
  assert.ok(Date.parse(rec.at));
  r = await fetch(`${s.url}/billing/start?plan=pro`, { headers: { cookie: pat }, redirect: 'manual' });
  assert.equal(r.headers.get('location'), 'https://checkout.stripe.test/cs_1');
  assert.match(s.sent.find((x) => x.path === '/v1/checkout/sessions').body['custom_text[submit][message]'], /appfactory\.build\/terms/);

  // Someone who agreed to an older version is asked again.
  assert.match(await (await fetch(`${s.url}/`, { headers: { cookie: s.session('old@outlook.com') } })).text(), /Our terms have changed/);

  // The admin page says who has agreed and what is still to fill in.
  const admin = s.session('rob@gmail.com');
  const a = await (await fetch(`${s.url}/`, { headers: { cookie: admin } })).text();
  const ac = /name="csrf" value="([^"]+)"/.exec(a)[1];
  await fetch(`${s.url}/terms/accept`, { method: 'POST', headers: { cookie: admin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: ac, next: '/admin', agree: '1', start: '1' }), redirect: 'manual' });
  const page = await (await fetch(`${s.url}/admin`, { headers: { cookie: admin } })).text();
  assert.match(page, /2 of 3 people have agreed/);
  assert.match(page, /Not set yet: SERVER_REGION\./);
});

test('a staff-only App Factory has no terms step and no terms pages', async (t) => {
  const s = await setup(t, { PUBLIC_APPS: 'false', STRIPE_SECRET_KEY: '' });
  assert.equal(s.cfg.requireTerms, false);
  const r = await fetch(`${s.url}/terms`, { redirect: 'manual' });
  assert.notEqual(r.status, 200);
  assert.doesNotMatch(await (await fetch(`${s.url}/`, { headers: { cookie: s.session('rob@gmail.com') } })).text(), /Before you start/);
});
