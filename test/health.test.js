import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createCpu, createHealth, forPerson, judgeApp, judgeHost, limitToMb, readBuilds, readHost, readTicks } from '../src/health.js';
import { healthParts } from '../src/views.js';

const quiet = { info() {}, error() {} };
const mk = (slug, over = {}) => ({ slug, name: slug.toUpperCase(), status: 'ready', coolifyUuid: `u-${slug}`, ...over });

function setup({ apps, host = { memory: 40, cpu: 20, disk: 30 }, builds = {}, metrics, answer = () => 200, ...opts }) {
  let t = 1e12;
  const calls = { probes: [], deployments: 0, metrics: [], most: 0 };
  let open = 0;
  const h = createHealth({
    cfg: { appPort: 3000, appMemoryLimit: '512m', dataDir: os.tmpdir(), coolifyFactoryUuid: 'u-self' },
    registry: { all: async () => apps },
    coolify: {
      activeBuilds: async () => { calls.deployments++; if (builds instanceof Error) throw builds; return builds; },
      appMetrics: async (uuid) => { calls.metrics.push(uuid); return metrics(uuid); },
    },
    log: quiet, host: async () => host, now: () => t, retryMs: 1,
    fetchImpl: async (url) => {
      calls.probes.push(url);
      calls.most = Math.max(calls.most, ++open);
      await new Promise((r) => { setTimeout(r, 2); });
      open--;
      const s = answer(url);
      if (s instanceof Error) throw s;
      return { status: s };
    },
    ...opts,
  });
  return { h, calls, tick: (ms) => { t += ms; } };
}

test('the server is judged by its worst figure, and unreadable figures are not called healthy', () => {
  assert.equal(judgeHost({ memory: 50, cpu: 30, disk: 40 }).level, 'ok');
  assert.deepEqual([judgeHost({ memory: 85, cpu: 30, disk: 40 }).level, judgeHost({ memory: 85, cpu: 30, disk: 40 }).reasons], ['busy', ['memory']]);
  assert.equal(judgeHost({ memory: 85, cpu: 97, disk: 40 }).level, 'overloaded');
  assert.equal(judgeHost({ memory: null, cpu: null, disk: null }).level, 'unknown');
  assert.equal(judgeHost(null).level, 'unknown');
});

test('this machine gives real figures', { skip: process.platform !== 'linux' }, async () => {
  const h = await readHost(os.tmpdir());
  assert.ok(h.memory > 0 && h.memory <= 100, `memory ${h.memory}`);
  assert.ok(h.disk >= 0 && h.disk <= 100, `disk ${h.disk}`);
  const c = await createCpu({ firstMs: 60 }).use();
  assert.ok(c.pct >= 0 && c.pct <= 100, `cpu ${c.pct}`);
});

test('processor use is a true percentage over 5 minutes, and a short build is not a problem', async () => {
  assert.deepEqual(readTicks('cpu  10 0 10 70 10 0 0 0 5 5\ncpu0 1 2 3'), { total: 100, used: 20 });
  assert.equal(readTicks('nonsense'), null);
  let t = 1e12;
  const at = { total: 1000, used: 100 };
  const cpu = createCpu({ now: () => t, read: async () => ({ ...at }), firstMs: 1 });
  const pass = async (minutes, pct) => {
    for (let i = 0; i < minutes * 2; i++) { t += 30000; at.total += 1000; at.used += pct * 10; await cpu.note(); }
    return cpu.use();
  };
  const level = (c) => judgeHost({ memory: 10, disk: 10, cpu: c.pct, cpuSteady: c.steady }).level;
  await cpu.note();
  // Right after a restart, flat out: shown, but not called busy yet.
  let c = await pass(1, 100);
  assert.deepEqual([c, level(c)], [{ pct: 100, steady: false }, 'ok']);
  c = await pass(10, 10);
  assert.deepEqual([c, level(c)], [{ pct: 10, steady: true }, 'ok']);
  c = await pass(2, 100); // a two-minute build
  assert.deepEqual([c.pct, level(c)], [46, 'ok']);
  c = await pass(4, 100);
  assert.deepEqual([c.pct, level(c)], [100, 'overloaded']);
  // The server restarted, so its counters went back to zero.
  at.total = 10; at.used = 1; t += 30000;
  await cpu.note();
  c = await pass(1, 50);
  assert.deepEqual([c.pct, c.steady], [50, false]);
});

test('an app is judged by its answer, its speed and its memory', () => {
  const a = mk('a');
  assert.equal(judgeApp(a, { ok: true, ms: 20 }, null, 512).state, 'ok');
  assert.equal(judgeApp(a, { ok: true, ms: 2500 }, null, 512).state, 'slow');
  assert.equal(judgeApp(a, { ok: false, reason: 'no answer' }, null, 512).state, 'down');
  assert.equal(judgeApp(a, { ok: true, ms: 20 }, { mb: 430 }, 512).state, 'busy');
  assert.equal(judgeApp(a, { ok: true, ms: 20 }, { mb: 500 }, 512).state, 'overloaded');
  assert.equal(judgeApp(a, null, null, 512).state, 'unknown');
  assert.equal(judgeApp({ ...a, status: 'building' }, { ok: false }, null, 512).state, 'updating');
  assert.deepEqual(['512m', '1g', '', '0', 'x'].map(limitToMb), [512, 1024, null, null, null]);
});

test('the queue reads a list or an object, running first, and ignores finished builds', () => {
  const d = (uuid, status, at) => ({ status, created_at: at, deployment_url: `/project/p/environment/e/application/${uuid}/deployment/x` });
  const rows = { 3: d('u-a', 'queued', '2026-12-28T05:01:00Z'), 5: d('u-b', 'in_progress', '2026-12-28T05:02:00Z'), 6: d('u-self', 'queued', '2026-12-28T05:03:00Z'), 7: d('u-a', 'finished', '') };
  const q = readBuilds(rows, [mk('a'), mk('b')], 'u-self');
  assert.deepEqual(q.map((b) => [b.slug, b.running, b.factory]), [['b', true, false], ['a', false, false], [null, false, true]]);
  assert.deepEqual(readBuilds(null, [], ''), []);
});

test('many viewers share one sample, and apps are asked a few at a time', async () => {
  const apps = Array.from({ length: 12 }, (_, i) => mk(`app${i}`));
  const { h, calls, tick } = setup({ apps, metrics: () => { throw Object.assign(new Error('no'), { status: 404 }); } });
  await Promise.all(Array.from({ length: 20 }, () => h.view()));
  await h.settled();
  await Promise.all(Array.from({ length: 20 }, () => h.view()));
  await h.settled();
  assert.equal(calls.deployments, 1);
  assert.equal(calls.probes.length, 12);
  assert.ok(calls.most <= 4, `at once: ${calls.most}`);
  // No metrics API: asked once, then left alone for an hour.
  tick(20 * 60000); await h.view(); await h.settled(); await h.view(); await h.settled();
  assert.equal(calls.metrics.length, 1);
});

test('one missed answer is asked again before an app is called down', async () => {
  let n = 0;
  const { h } = setup({ apps: [mk('blip'), mk('dead')], metrics: () => ({}), answer: (u) => (u.includes('dead') ? new Error('refused') : ++n === 1 ? new Error('blip') : 200) });
  await h.view(); await h.settled();
  const v = await h.view();
  assert.equal(v.app(mk('blip')).state, 'ok');
  assert.equal(v.app(mk('dead')).state, 'down');
  assert.match(healthParts(forPerson(v, [mk('blip'), mk('dead')])).box, /some apps need attention.*1 of 2 apps healthy/s);
});

test('app memory comes from Coolify when it can, but never while the server is overloaded or building', async () => {
  const metrics = () => ({ cpu: [], memory: [[1, '100.00'], [2, '460.50']] });
  const good = setup({ apps: [mk('a')], metrics });
  await good.h.view(); await good.h.settled(); await good.h.view(); await good.h.settled();
  const s = (await good.h.view()).app(mk('a'));
  assert.equal(s.state, 'busy');
  assert.match(s.detail, /461 MB of 512 MB/);
  for (const extra of [{ host: { memory: 95, cpu: 10, disk: 10 } }, { builds: [{ status: 'in_progress' }] }]) {
    const bad = setup({ apps: [mk('a')], metrics, ...extra });
    await bad.h.view(); await bad.h.settled(); await bad.h.view(); await bad.h.settled();
    assert.equal(bad.calls.metrics.length, 0);
  }
});

test('a person never learns the name of an app hidden from them, and names are escaped', async () => {
  const apps = [mk('open', { name: '<b>Open</b>' }), mk('hidden', { name: 'Secret plan' })];
  const builds = apps.map((a) => ({ status: 'queued', application_name: a.slug, deployment_url: `/application/${a.coolifyUuid}/deployment/x` }));
  const { h } = setup({ apps, builds, metrics: () => ({}) });
  await h.view(); await h.settled();
  const seen = forPerson(await h.view(), [apps[0]]);
  const text = JSON.stringify(healthParts(seen));
  assert.ok(!/Secret plan|"hidden"/.test(text), text);
  assert.match(text, /Another app/);
  assert.match(text, /&lt;b&gt;Open/);
  assert.match(text, /1 of 1 apps healthy/);
});

test('if Coolify does not answer, the box still works and says the queue is unknown', async () => {
  const { h } = setup({ apps: [mk('a')], builds: new Error('down'), metrics: () => ({}) });
  await h.view(); await h.settled();
  const parts = healthParts(forPerson(await h.view(), [mk('a')]));
  assert.match(parts.box, /Factory is healthy/);
  assert.match(parts.box, /can't be read just now/);
});

test('the health monitor is for admins and Pro, and shows each person only their own apps', async (t) => {
  const { createApp } = await import('../src/server.js');
  const { loadConfig } = await import('../src/config.js');
  const { sign } = await import('../src/session.js');
  const fs = (await import('node:fs/promises')).default;
  const path = (await import('node:path')).default;

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-health-'));
  const app = (slug, createdBy) => ({ slug, name: slug, url: `https://${slug}.appfactory.build`, createdBy, createdAt: new Date().toISOString(), status: 'ready', repo: slug, coolifyUuid: `u-${slug}`, steps: {}, editors: [], access: { mode: 'owner', emails: [] } });
  const sub = (plan) => ({ subscription: { id: `sub_${plan}`, status: 'active', plan } });
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({ apps: { mine: app('mine', 'pro@x.com'), theirs: app('theirs', 'starter@x.com') }, users: { 'pro@x.com': sub('pro'), 'starter@x.com': sub('starter') } }));
  const cfg = loadConfig({ PUBLIC_URL: 'https://factory.appfactory.build', SESSION_SECRET: 'h'.repeat(40), APPS_DOMAIN: 'appfactory.build', DATA_DIR: dir, ALLOWED_EMAILS: 'boss@x.com', ADMIN_EMAILS: 'boss@x.com', STRIPE_SECRET_KEY: 'sk_test', PLANS: 'starter=price_A1:2,pro=price_B2:5', PUBLIC_APPS: 'true', REQUIRE_TERMS: 'false' });
  const view = { server: judgeHost({ memory: 40, cpu: 20, disk: 30 }), builds: [{ slug: 'theirs', running: true }], app: () => ({ state: 'ok', label: 'Healthy', tone: 'ok', detail: '' }) };
  const srv = createApp(cfg, { log: quiet, health: { view: async () => view }, stripeFetch: async () => ({ ok: true, json: async () => ({}) }) });
  await srv.billing.refresh();
  await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const get = (email, p) => fetch(`${url}${p}`, { redirect: 'manual', headers: { cookie: `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'A B', sid: email }, 3600))}` } });

  const pro = await (await get('pro@x.com', '/health.json')).json();
  assert.match(pro.box, /Factory is healthy/);
  assert.match(pro.box, /Another app/);
  assert.doesNotMatch(pro.box, /theirs/);
  assert.match(pro.box, /<b>2<\/b> apps in the factory · <b>2<\/b> healthy/, 'the totals cover everyone\'s apps');
  assert.deepEqual(Object.keys(pro.apps), ['mine']);
  assert.match(await (await get('pro@x.com', '/')).text(), /id="health"/);

  assert.equal((await get('starter@x.com', '/health.json')).status, 403);
  assert.doesNotMatch(await (await get('starter@x.com', '/')).text(), /id="health"/);

  const boss = await (await get('boss@x.com', '/health.json')).json();
  assert.deepEqual(Object.keys(boss.apps).sort(), ['mine', 'theirs']);
  assert.match(boss.box, /<li><b>theirs<\/b>/, 'admins see every name in the queue');
});
