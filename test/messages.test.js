// Messages between an app's owner and editors: on every plan, by email, and kept to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { csrfToken, sign } from '../src/session.js';
import { createDiscussions, openThread } from '../src/discussions.js';
import { TERMS_VERSION } from '../src/legal.js';

const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
const tmp = () => fs.mkdtemp(path.join(os.tmpdir(), 'af-msg-'));
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => setTimeout(r, 20)); return fn(); };

test('free, Starter and Pro customers can all message their editors; an ended free plan can only read', async (t) => {
  const { createApp } = await import('../src/server.js');
  const terms = { version: TERMS_VERSION, at: day(-9) };
  const sub = (plan) => ({ id: `sub_${plan}`, status: 'active', plan });
  const owners = {
    'free@x.com': { terms, free: { startedAt: day(-1), endsAt: day(6) } },
    'starter@x.com': { terms, subscription: sub('starter') },
    'pro@x.com': { terms, subscription: sub('pro') },
    'ended@x.com': { terms, free: { startedAt: day(-9), endsAt: day(-2) } },
  };
  const apps = {};
  for (const email of Object.keys(owners)) {
    const slug = `${email.split('@')[0]}-app`;
    apps[slug] = { slug, name: slug, createdBy: email, createdAt: day(-1), url: `https://${slug}.apps.appfactory.build`, status: 'ready', repo: slug, steps: { repo: true }, access: { mode: 'owner', emails: [] }, editors: [{ email: 'ed@x.com' }, { email: 'never-joined@x.com' }] };
  }
  const dir = await tmp();
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({ apps, users: { ...owners, 'ed@x.com': { terms }, 'stranger@x.com': { terms, subscription: sub('pro') } } }));
  const mails = [];
  const cfg = loadConfig({ PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 's'.repeat(40), APPS_DOMAIN: 'apps.appfactory.build', DATA_DIR: dir, ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'rob@gmail.com', ORG_NAME: 'AppFactory.build', MARKETING_HOST: 'appfactory.build', PUBLIC_APPS: 'true', STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_S:2,pro=price_P:5', RESEND_API_KEY: 're_test' });
  const srv = createApp(cfg, {
    log: { info() {}, error() {} },
    mailFetch: async (u, o) => { mails.push(JSON.parse(o.body)); return { ok: true, json: async () => ({}) }; },
    stripeFetch: async () => ({ ok: true, json: async () => ({ unit_amount: 1500, currency: 'gbp', recurring: { interval: 'month' }, nickname: 'Starter' }) }),
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  await srv.billing.refresh();
  const url = `http://127.0.0.1:${srv.address().port}`;
  const headers = (email) => ({ cookie: `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: email.split('@')[0], sid: `s-${email}` }, 3600))}` });
  const get = (email, p) => fetch(url + p, { headers: headers(email), redirect: 'manual' });
  const say = (email, slug, text) => fetch(`${url}/apps/${slug}/messages`, { method: 'POST', redirect: 'manual', headers: headers(email), body: new URLSearchParams({ csrf: csrfToken(cfg.sessionSecret, `s-${email}`), text }) });

  for (const plan of ['free', 'starter', 'pro']) {
    const slug = `${plan}-app`;
    mails.length = 0;
    assert.equal((await say(`${plan}@x.com`, slug, `Hello from ${plan}`)).status, 303, plan);
    assert.ok(await until(() => mails.length), `${plan}: the editor is emailed`);
    await say(`${plan}@x.com`, slug, 'And another');
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(mails.map((m) => m.to), [['ed@x.com']], 'once until they read it, and never someone who has not joined');
    assert.match(mails[0].text, new RegExp(`Hello from ${plan}`));
    assert.match(await (await get('ed@x.com', '/')).text(), new RegExp(`/apps/${slug}/messages"><span>Messages</span><span class="val"><span class="pill warn">2 new`));
    assert.match(await (await get('ed@x.com', `/apps/${slug}/messages`)).text(), new RegExp(`Hello from ${plan}`));
    assert.equal((await say('ed@x.com', slug, 'Hi back')).status, 303);
    assert.match(await (await get(`${plan}@x.com`, `/apps/${slug}/messages`)).text(), /Hi back/);
    const nosy = await get('stranger@x.com', `/apps/${slug}/messages`);
    assert.ok([403, 404].includes(nosy.status));
    assert.doesNotMatch(await nosy.text(), /Hi back|ed@x\.com/);
    assert.ok([403, 404].includes((await say('stranger@x.com', slug, 'let me in')).status));
  }

  await say('ed@x.com', 'ended-app', 'Are you staying?');
  const ended = await (await get('ended@x.com', '/apps/ended-app/messages')).text();
  assert.match(ended, /Are you staying\?/);
  assert.match(ended, /you can read messages but not send them/);
  assert.equal((await say('ended@x.com', 'ended-app', 'Yes')).status, 403);
  assert.match(await (await get('ended@x.com', '/')).text(), /\/apps\/ended-app\/messages/);
});

test('messages are kept in order, limited, and deleted with the app', async () => {
  const cfg = { dataDir: await tmp() };
  let clock = Date.parse('2027-01-02T00:00:00Z');
  const d = createDiscussions({ cfg, now: () => clock });
  const app = { slug: 'one' };
  const ann = { email: 'Ann@x.com', name: 'Ann' };
  await Promise.all(Array.from({ length: 60 }, (_, i) => d.post(app, ann, { text: `m${i}` })));
  const { messages } = await d.read(app, 'bo@x.com');
  assert.deepEqual(messages.map((m) => m.id), Array.from({ length: 60 }, (_, i) => i + 1), 'none lost when sent together');
  assert.match((await d.post(app, ann, { text: 'one more' })).error, /a lot of messages/);

  // A second process sees what the first wrote.
  assert.equal((await createDiscussions({ cfg }).counts(app, 'bo@x.com')).unread, 60);

  // Emailed once, then again after a day, or once they have read it and there is more.
  const last = messages.at(-1);
  assert.deepEqual(await d.toEmail(app, last, ['ann@x.com', 'bo@x.com']), ['bo@x.com']);
  assert.deepEqual(await d.toEmail(app, last, ['bo@x.com']), []);
  clock += 25 * 3600000;
  assert.deepEqual(await d.toEmail(app, last, ['bo@x.com']), ['bo@x.com']);
  await d.read(app, 'bo@x.com', { mark: true });
  const { message } = await d.post(app, ann, { text: 'new' });
  assert.deepEqual(await d.toEmail(app, message, ['bo@x.com']), ['bo@x.com']);

  // Turning a change down ends its thread; the next change on the branch starts clean.
  await d.post(app, ann, { text: 'old comment', branch: 'edit/bo' });
  await d.rejected(app, ann, 'edit/bo', 'Too slow');
  await d.post(app, ann, { text: 'new comment', branch: 'edit/bo' });
  const all = (await d.read(app, 'bo@x.com')).messages;
  assert.deepEqual(openThread(all, 'edit/bo').map((m) => m.text), ['new comment']);

  await d.remove('one');
  assert.deepEqual((await d.read(app, 'bo@x.com')).messages, []);
});
