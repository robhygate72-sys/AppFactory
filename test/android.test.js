// Android apps: built on a DigitalOcean droplet that exists only while builds run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { loadConfig } from '../src/config.js';
import { packageIdOf, cleanAppName, androidString, renderProject, plainIcon, opensslKeygen } from '../src/android.js';
import { sign } from '../src/session.js';
import { TERMS_VERSION } from '../src/legal.js';

const quiet = { info() {}, error() {} };
// A request with its own Host header, as the proxy would send it (fetch can't set one).
const asHost = (url, host, p) => new Promise((resolve, reject) => {
  http.get(`${url}${p}`, { headers: { host } }, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(b) })); }).on('error', reject);
});

test('the Android project is rendered from checked values only', () => {
  assert.equal(packageIdOf('build.appfactory', 'my-shop'), 'build.appfactory.my_shop');
  assert.equal(packageIdOf('build.appfactory', '9-lives'), 'build.appfactory.app_9_lives', 'every part starts with a letter');
  assert.equal(cleanAppName('  Pat\'s\n Bakery  '), 'Pat\'s Bakery');
  assert.equal(cleanAppName('', 'bakery'), 'bakery');
  assert.equal(cleanAppName('x'.repeat(50)).length, 30);
  assert.equal(androidString('Pat\'s "Best" <b> & Co'), 'Pat\\\'s \\"Best\\" &lt;b&gt; &amp; Co');
  assert.equal(androidString('@string/x'), '\\@string/x');

  const f = renderProject({ packageId: 'build.appfactory.bakery', host: 'bakery.apps.example.com', name: 'Pat\'s Bakery', themeColor: '#aa3300', versionCode: 4 });
  assert.match(f['app/build.gradle'], /applicationId 'build\.appfactory\.bakery'/);
  assert.match(f['app/build.gradle'], /versionCode 4\n/);
  assert.match(f['app/build.gradle'], /storePassword System\.getenv\('KS_PASS'\)/, 'the key\'s password is never written into a file');
  assert.match(f['app/src/main/AndroidManifest.xml'], /DEFAULT_URL" android:value="https:\/\/bakery\.apps\.example\.com\/"/);
  assert.match(f['app/src/main/AndroidManifest.xml'], /android:host="bakery\.apps\.example\.com"/);
  assert.match(f['app/src/main/res/values/strings.xml'], /<string name="app_name">Pat\\'s Bakery<\/string>/);
  assert.match(f['app/src/main/res/values/strings.xml'], /\\"site\\":\\"https:\/\/bakery\.apps\.example\.com\\"/);
  assert.match(f['app/src/main/res/values/colors.xml'], /#AA3300/);
  // Anything that could become Gradle code or XML is refused, not tidied.
  const ok = { packageId: 'a.b', host: 'a.example.com', name: 'x', themeColor: '#000000', versionCode: 1 };
  for (const bad of [{ packageId: "a.b'\nexec('x')" }, { host: 'a.com" /><x a="' }, { themeColor: 'red' }, { versionCode: '1; x' }, { versionCode: 0 }]) assert.throws(() => renderProject({ ...ok, ...bad }), JSON.stringify(bad));

  // The plain icon is a real PNG of the right size.
  const icon = plainIcon('#0E1A2B');
  assert.deepEqual([...icon.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(icon.readUInt32BE(16), 192);
  assert.equal(icon.readUInt32BE(8 + 4 + 4 + 13), zlib.crc32(icon.subarray(12, 29)) >>> 0, 'the header\'s checksum is right');
});

test('a signing key is a PKCS12 keystore with a SHA-256 fingerprint', async () => {
  const k = await opensslKeygen('bakery');
  assert.match(k.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  assert.equal(k.password.length, 48);
  assert.ok(Buffer.from(k.p12, 'base64').length > 1500);
});

async function setup(t, { env = {}, createFails = false, repoFiles = null } = {}) {
  const { createApp } = await import('../src/server.js');
  // A stand-in for Stripe: only the plans' prices are asked for.
  const stripeFetch = async (url) => (new URL(url).pathname.startsWith('/v1/prices/') ? { ok: true, json: async () => ({ unit_amount: 3500, currency: 'gbp', recurring: { interval: 'month' }, product: { name: 'Pro' } }) } : { ok: false, json: async () => ({ error: { message: 'unexpected' } }) });
  // A stand-in for DigitalOcean.
  const ocean = [];
  const droplets = new Map();
  let nextId = 100;
  const oceanFetch = async (url, opts = {}) => {
    const u = new URL(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    const p = u.pathname.replace('/v2', '');
    ocean.push({ method: opts.method, path: p + u.search, body, auth: opts.headers?.authorization });
    if (p === '/droplets' && opts.method === 'POST') {
      if (createFails) return { ok: false, status: 422, json: async () => ({ id: 'unprocessable_entity', message: 'You have reached your droplet limit' }) };
      const d = { id: nextId++, ...body };
      droplets.set(d.id, d);
      return { ok: true, status: 202, json: async () => ({ droplet: { id: d.id } }) };
    }
    if (p === '/droplets' && opts.method === 'DELETE') {
      for (const [id, d] of droplets) if (d.tags.includes(u.searchParams.get('tag_name'))) droplets.delete(id);
      return { ok: true, status: 204, json: async () => { throw new Error('no body'); } };
    }
    return { ok: false, status: 404, json: async () => ({ message: 'unexpected' }) };
  };
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-android-'));
  const traefik = path.join(dir, 'traefik');
  await fs.mkdir(traefik);
  const cfg = loadConfig({
    PUBLIC_URL: 'https://factory.apps.example.com', SESSION_SECRET: 'a'.repeat(40), APPS_DOMAIN: 'apps.example.com', DATA_DIR: dir, TRAEFIK_DYNAMIC_DIR: traefik,
    ADMIN_EMAILS: 'rob@gmail.com', ALLOWED_EMAILS: 'rob@gmail.com', PUBLIC_APPS: 'true',
    STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_test', PLANS: 'starter=price_A1:2,pro=price_B2:5',
    DIGITALOCEAN_TOKEN: 'do_token', ANDROID_IDLE_MINUTES: '5', GITHUB_OWNER: 'AppFactoryApps', ...env,
  });
  const sub = (id, plan) => ({ id, customer: `cus_${id}`, status: 'active', plan, priceId: plan === 'pro' ? 'price_B2' : 'price_A1' });
  const mk = (slug, owner, mode = 'owner') => ({ slug, name: slug === 'bakery' ? 'Pat\'s Bakery' : slug, url: `https://${slug}.apps.example.com`, createdBy: owner, createdAt: '2026-12-01T00:00:00.000Z', status: 'ready', coolifyUuid: `uuid-${slug}`, steps: { repo: true, gated: true }, access: { mode, emails: [] }, repo: slug, repoUrl: 'https://github.com/x/y' });
  await fs.writeFile(path.join(dir, 'apps.json'), JSON.stringify({
    apps: { bakery: mk('bakery', 'pat@outlook.com'), blog: mk('blog', 'sam@outlook.com'), game: mk('game', 'pat@outlook.com', 'public') },
    users: { 'pat@outlook.com': { subscription: sub('sub_pat', 'pro'), terms: { version: TERMS_VERSION } }, 'sam@outlook.com': { subscription: sub('sub_sam', 'starter'), terms: { version: TERMS_VERSION } }, 'rob@gmail.com': { terms: { version: TERMS_VERSION } } },
  }));
  let clock = Date.parse('2026-12-20T10:00:00Z');
  let keys = 0;
  const keygen = async () => ({ p12: Buffer.from(`keystore-${++keys}`).toString('base64'), password: `pw-${keys}`, fingerprint: `AB:CD:${String(keys).padStart(2, '0')}` });
  // The app serves no icon of its own unless a test says so.
  const icons = new Map();
  const srv = createApp(cfg, {
    log: quiet, stripeFetch, oceanFetch,
    ...(repoFiles ? { github: {
      getRepo: async () => null,
      listTree: async () => ({ files: Object.entries(repoFiles).map(([p, c]) => ({ path: p, size: Buffer.byteLength(c), sha: 'x' })), truncated: false }),
      readFile: async (o, n, b, f) => (repoFiles[f] != null ? { bytes: Buffer.from(repoFiles[f]), size: 1, sha: 'x' } : null),
    } } : {}),
    coolify: { getApp: async () => ({ status: 'running:healthy' }) },
    androidOptions: { keygen, now: () => clock, workerSource: 'print("worker")', appFetch: async (app, user, p) => (icons.has(`${app.slug}${p}`) ? { status: 200, kind: 'image', type: 'image/png', bytes: icons.get(`${app.slug}${p}`) } : { status: 404, kind: 'other' }) },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.closeAllConnections?.(); srv.close(); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  const session = (email) => `af_session=${encodeURIComponent(sign(cfg.sessionSecret, { email, name: 'Pat Payer', sid: `sid-${email}` }, 3600))}`;
  const page = async (cookie) => (await fetch(url, { headers: { cookie } })).text();
  const csrfOf = async (cookie) => /name="csrf" value="([^"]+)"/.exec(await page(cookie))[1];
  const app = async (slug) => JSON.parse(await fs.readFile(path.join(dir, 'apps.json'), 'utf8')).apps[slug];
  const until = async (fn) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };
  await until(async () => /<b>Pro<\/b> plan/.test(await page(session('pat@outlook.com'))));
  const build = async (cookie, slug, fields = {}) => fetch(`${url}/apps/${slug}/android`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrf: await csrfOf(cookie), ...fields }) });
  const worker = (method, p, { token, body, type } = {}) => fetch(`${url}/android/worker/${p}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(type ? { 'content-type': type } : {}) }, body });
  const tokenOf = () => /WORKER_TOKEN='([0-9a-f]{64})'/.exec([...droplets.values()].at(-1).user_data)[1];
  const fakeApk = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), crypto.randomBytes(2000)]);
  return { cfg, srv, url, dir, traefik, session, page, csrfOf, app, until, build, worker, tokenOf, ocean, droplets, icons, fakeApk, tick: () => srv.android.tick(), advance: (minutes) => { clock += minutes * 60000; } };
}

test('a Pro owner builds an Android app: a droplet is made, builds it, sends the APK back and is deleted', async (t) => {
  const s = await setup(t);
  const pat = s.session('pat@outlook.com');
  assert.match(await s.page(pat), /Android app<\/span><span class="val">none yet/);
  assert.match(await s.page(pat), /<b>Android app<\/b> \(APK\) of each app|Build the Android app/);

  // Asking needs the form's token, and nothing is made by a forged form.
  let r = await fetch(`${s.url}/apps/bakery/android`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: 'csrf=wrong' });
  assert.equal(r.status, 403);
  assert.equal(s.droplets.size, 0);

  r = await s.build(pat, 'bakery', { color: '#aa3300' });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /the Android app is being built \(A-0001\)/);
  await s.until(() => s.droplets.size === 1);
  const d = [...s.droplets.values()][0];
  assert.equal(s.ocean.find((c) => c.method === 'POST').auth, 'Bearer do_token');
  assert.equal(d.size, 's-2vcpu-4gb');
  assert.equal(d.region, 'ams3');
  assert.equal(d.image, 'ubuntu-24-04-x64');
  assert.deepEqual(d.tags, ['appfactory-android']);
  assert.match(d.user_data, /^#!\/bin\/bash/);
  assert.match(d.user_data, /FACTORY_URL='https:\/\/factory\.apps\.example\.com'/);
  assert.match(d.user_data, /print\("worker"\)/, 'the worker is sent with the droplet');
  assert.doesNotMatch(d.user_data, /do_token|pw-1/, 'no DigitalOcean token and no key password on the droplet');
  assert.match(await s.page(pat), /Build A-0001 is waiting for the build server to start/);
  // A second request for the same app waits for the first.
  assert.match(await (await s.build(pat, 'bakery')).text(), /an Android build is already running/);

  // The app's address now answers assetlinks.json, with no sign-in, through its own route.
  const a = await s.app('bakery');
  assert.equal(a.android.packageId, 'build.appfactory.bakery');
  assert.equal(a.android.themeColor, '#AA3300');
  assert.equal(a.android.name, 'Pat\'s Bakery');
  const route = await fs.readFile(path.join(s.traefik, 'af--a-bakery.yml'), 'utf8');
  assert.match(route, /Host\(`bakery\.apps\.example\.com`\).* && Path\(`\/\.well-known\/assetlinks\.json`\)/);
  assert.doesNotMatch(route, /af-gate/, 'Android can\'t sign in');
  r = await asHost(s.url, 'bakery.apps.example.com', '/.well-known/assetlinks.json');
  assert.deepEqual(r.json, [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'build.appfactory.bakery', sha256_cert_fingerprints: ['AB:CD:01'] } }]);
  assert.equal((await asHost(s.url, 'blog.apps.example.com', '/.well-known/assetlinks.json')).status, 404);

  // Only the droplet's own token gets anything.
  assert.equal((await s.worker('GET', 'next')).status, 401);
  assert.equal((await s.worker('GET', 'next', { token: 'f'.repeat(64) })).status, 401);
  const token = s.tokenOf();
  assert.equal((await s.worker('POST', 'note', { token, body: 'fetching the Android SDK', type: 'text/plain' })).status, 200);
  assert.match(await s.page(pat), /waiting for the build server to start \(fetching the Android SDK\)/);

  // The worker takes the build: the project, the key and the icon.
  r = await s.worker('GET', 'next', { token });
  assert.equal(r.status, 200);
  const job = await r.json();
  assert.equal(job.id, 'A-0001');
  assert.equal(job.password, 'pw-1');
  assert.equal(Buffer.from(job.binary['keystore.p12'], 'base64').toString(), 'keystore-1');
  assert.equal(Buffer.from(job.binary['app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'], 'base64').readUInt32BE(0), 0x89504e47);
  assert.match(job.files['app/build.gradle'], /applicationId 'build\.appfactory\.bakery'[\s\S]*versionCode 1\n/);
  assert.match(job.files['app/src/main/res/values/strings.xml'], /Pat\\'s Bakery/);
  assert.equal((await s.worker('GET', 'next', { token })).status, 204, 'one build at a time');
  assert.match(await s.page(pat), /Build A-0001 is running/);

  // Something that isn't an APK is refused; the real one is kept.
  assert.equal((await s.worker('POST', 'jobs/A-0001/apk', { token, body: Buffer.from('<html>'.repeat(300)), type: 'application/octet-stream' })).status, 404);
  assert.equal((await s.worker('POST', 'jobs/A-0001/apk', { token, body: s.fakeApk, type: 'application/vnd.android.package-archive' })).status, 200);
  assert.equal((await s.worker('POST', 'jobs/A-0001/done', { token, body: JSON.stringify({ ok: true, log: 'BUILD SUCCESSFUL' }), type: 'application/json' })).status, 200);
  assert.equal((await s.app('bakery')).android.latest.versionCode, 1);
  const html = await s.page(pat);
  assert.match(html, /Android app<\/span><span class="val">version 1/);
  assert.match(html, /href="https:\/\/factory\.apps\.example\.com\/android\/bakery\/bakery\.apk">Download the APK/);

  // Download: the owner, signed in. Not a stranger, and not someone signed out.
  r = await fetch(`${s.url}/android/bakery/bakery.apk`, { headers: { cookie: pat } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.match(r.headers.get('content-disposition'), /filename="bakery\.apk"/);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(s.fakeApk));
  assert.equal((await fetch(`${s.url}/android/bakery/bakery.apk`, { headers: { cookie: s.session('sam@outlook.com') } })).status, 404);
  r = await fetch(`${s.url}/android/bakery/bakery.apk`, { redirect: 'manual' });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /^\/auth\/login\?next=/);

  // Nothing waiting: the droplet stays 5 minutes in case of another build, then goes.
  await s.tick();
  assert.equal(s.droplets.size, 1);
  s.advance(4);
  await s.tick();
  assert.equal(s.droplets.size, 1);
  s.advance(2);
  await s.tick();
  assert.equal(s.droplets.size, 0, 'deleted, so nothing is paid for');
  assert.equal(s.ocean.at(-1).path, '/droplets?tag_name=appfactory-android');
  assert.equal((await s.worker('GET', 'next', { token })).status, 401, 'its token no longer works');

  // Building again: a new droplet, version 2, the same key, and the app's own icon if it has one.
  const own = plainIcon('#ffffff', 64);
  s.icons.set('bakery/icon-512.png', own);
  await s.build(pat, 'bakery', { name: 'Bakery' });
  await s.until(() => s.droplets.size === 1);
  const again = await (await s.worker('GET', 'next', { token: s.tokenOf() })).json();
  assert.notEqual(s.tokenOf(), token);
  assert.match(again.files['app/build.gradle'], /versionCode 2\n/);
  assert.match(again.files['app/src/main/res/values/strings.xml'], /<string name="app_name">Bakery</);
  assert.match(again.files['app/src/main/res/values/colors.xml'], /#AA3300/, 'the colour chosen last time is kept');
  assert.equal(again.password, 'pw-1');
  assert.ok(Buffer.from(again.binary['app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'], 'base64').equals(own));

  // A failed build keeps the old APK on offer and shows the end of the log.
  await s.worker('POST', 'jobs/A-0002/done', { token: s.tokenOf(), body: JSON.stringify({ ok: false, log: 'FAILURE: Build failed with an exception.' }), type: 'application/json' });
  const after = await s.page(pat);
  assert.match(after, /Build A-0002 failed/);
  assert.match(after, /FAILURE: Build failed with an exception\./);
  assert.match(after, /Android app<\/span><span class="val">version 1/);
  assert.equal((await fetch(`${s.url}/android/bakery/bakery.apk`, { headers: { cookie: pat } })).status, 200);
});

test('Android apps are for Pro: Starter sees what Pro gives, and a public app\'s APK needs no sign-in', async (t) => {
  const s = await setup(t);
  const sam = s.session('sam@outlook.com');
  assert.match(await s.page(sam), /Android app<\/span><span class="val">Pro</);
  const r = await s.build(sam, 'blog');
  assert.equal(r.status, 400);
  assert.match(await r.text(), /Android apps are part of Pro/);
  assert.equal(s.droplets.size, 0);
  // Someone else's app: not theirs to build.
  assert.equal((await s.build(sam, 'bakery')).status, 404);

  // A public app's APK is for anyone.
  const pat = s.session('pat@outlook.com');
  await s.build(pat, 'game');
  await s.until(() => s.droplets.size === 1);
  const token = s.tokenOf();
  const job = await (await s.worker('GET', 'next', { token })).json();
  await s.worker('POST', `jobs/${job.id}/apk`, { token, body: s.fakeApk, type: 'application/octet-stream' });
  await s.worker('POST', `jobs/${job.id}/done`, { token, body: JSON.stringify({ ok: true }), type: 'application/json' });
  assert.equal((await fetch(`${s.url}/android/game/game.apk`)).status, 200);

  // Pro's builds a day are counted against the owner.
  for (let i = 0; i < 4; i++) {
    await s.build(pat, 'game');
    const j = await (await s.worker('GET', 'next', { token })).json();
    await s.worker('POST', `jobs/${j.id}/done`, { token, body: JSON.stringify({ ok: false, log: 'x' }), type: 'application/json' });
  }
  assert.match(await (await s.build(pat, 'game')).text(), /allows 5 Android builds a day, and 5 have run today/);
});

test('if the build server can\'t be made or never gets ready, the build fails with the reason and nothing is left running', async (t) => {
  const s = await setup(t, { createFails: true });
  const pat = s.session('pat@outlook.com');
  await s.build(pat, 'bakery');
  await s.until(async () => /Build A-0001 failed/.test(await s.page(pat)));
  assert.match(await s.page(pat), /The build server couldn&#39;t be started: DigitalOcean answered 422: You have reached your droplet limit|The build server couldn't be started: DigitalOcean answered 422/);
  assert.equal(s.ocean.at(-1).method, 'DELETE', 'anything half-made is deleted');
  assert.equal(s.srv.android._state().droplet, null);

  // A droplet that starts but never asks for work: the build fails after 25 minutes, and
  // the droplet goes once it has been idle.
  const s2 = await setup(t);
  await s2.build(pat, 'bakery');
  await s2.until(() => s2.droplets.size === 1);
  await s2.worker('POST', 'note', { token: s2.tokenOf(), body: 'failed: Docker could not be installed', type: 'text/plain' });
  assert.match(await s2.page(pat), /Docker could not be installed/);
  s2.advance(1);
  await s2.tick();
  s2.advance(6);
  await s2.tick();
  assert.equal(s2.droplets.size, 0);
});

test('with no DigitalOcean token there are no Android apps, and the connector says so', async (t) => {
  const s = await setup(t, { env: { DIGITALOCEAN_TOKEN: '' } });
  const pat = s.session('pat@outlook.com');
  assert.doesNotMatch(await s.page(pat), /Android app/);
  assert.match(await (await s.build(pat, 'bakery')).text(), /Android apps aren&#39;t switched on here yet|Android apps aren't switched on here yet/);
  assert.equal((await s.worker('GET', 'next', { token: 'x' })).status, 401);
  const call = (name, args) => s.srv.connector.callTool({ email: 'pat@outlook.com', name: 'Pat' }, name, args);
  assert.match((await call('get_android_app', { app: 'bakery' })).content[0].text, /not available/);
  assert.equal((await call('build_android_app', { app: 'bakery' })).isError, true);
});

test('the connector builds an Android app and reports where to download it', async (t) => {
  const s = await setup(t);
  const call = async (name, args) => { const r = await s.srv.connector.callTool({ email: 'pat@outlook.com', name: 'Pat' }, name, args); return r.isError ? { error: r.content[0].text } : JSON.parse(r.content[0].text); };
  assert.match((await call('build_android_app', { app: 'bakery', theme_color: 'red' })).error, /colour must look like/);
  const b = await call('build_android_app', { app: 'bakery', name: 'Bakery', theme_color: '#112233' });
  assert.equal(b.build, 'A-0001');
  assert.equal(b.state, 'queued');
  assert.match(b.icon, /plain tile/);
  await s.until(() => s.droplets.size === 1);
  let g = await call('get_android_app', { app: 'bakery' });
  assert.equal(g.newest_build.state, 'queued');
  assert.equal(g.newest_apk, null);
  const token = s.tokenOf();
  await s.worker('GET', 'next', { token });
  await s.worker('POST', 'jobs/A-0001/apk', { token, body: s.fakeApk, type: 'application/octet-stream' });
  await s.worker('POST', 'jobs/A-0001/done', { token, body: JSON.stringify({ ok: true }), type: 'application/json' });
  g = await call('get_android_app', { app: 'bakery' });
  assert.equal(g.newest_build.state, 'done');
  assert.equal(g.package_name, 'build.appfactory.bakery');
  assert.equal(g.newest_apk.download, 'https://factory.apps.example.com/android/bakery/bakery.apk');
  // Starter's AI is told it is part of Pro.
  const sam = await s.srv.connector.callTool({ email: 'sam@outlook.com', name: 'Sam' }, 'build_android_app', { app: 'blog' });
  assert.match(sam.content[0].text, /part of Pro/);
});


const PROJECT = {
  'APP.md': 'not part of the Android build',
  'android/settings.gradle.kts': 'rootProject.name = "x"',
  'android/app/build.gradle.kts': 'plugins {}',
  'android/app/src/main/java/A.kt': 'class A',
  'android/gradlew': '#!/bin/sh',
  'android/build/junk.txt': 'compiled output',
  'android/local.properties': 'sdk.dir=/x',
  'android/app/release.jks': 'a key from the repo',
};

test('a Pro owner builds a native app from the android/ folder of its repo, in a build of its own', async (t) => {
  const s = await setup(t, { repoFiles: PROJECT });
  const pat = s.session('pat@outlook.com');
  assert.match(await s.page(pat), /Native: the android\/ folder of the repo/);
  assert.equal((await s.build(pat, 'bakery', { source: 'evil' })).status, 400);
  // A Starter owner can't, natively or not.
  const sam = s.session('sam@outlook.com');
  const no = await s.build(sam, 'blog', { source: 'native' });
  assert.equal(no.status, 400);
  assert.match(await no.text(), /Android apps are part of Pro/);
  assert.equal(s.droplets.size, 0);

  const r = await s.build(pat, 'bakery', { source: 'native', name: 'Bakery' });
  assert.match(await r.text(), /the Android app is being built \(A-0001\)/);
  await s.until(() => s.droplets.size === 1);
  const d = [...s.droplets.values()][0];
  assert.match(d.user_data, /iptables -I DOCKER-USER -d 169\.254\.169\.254 -j DROP/, 'builds can\'t read the droplet\'s metadata (and its token)');
  const job = await (await s.worker('GET', 'next', { token: s.tokenOf() })).json();
  assert.deepEqual(Object.keys(job.files).sort(), ['app/build.gradle.kts', 'app/src/main/java/A.kt', 'settings.gradle.kts'], 'only the project: no wrapper, output, local settings or keys');
  assert.deepEqual(Object.keys(job.binary), ['keystore.p12']);
  assert.deepEqual(job.args, ['-PversionCode=1', '-PappId=build.appfactory.bakery', '-PappName=Bakery', '-PappHost=bakery.apps.example.com', '-PappSlug=bakery', '-PfactoryUrl=https://factory.apps.example.com']);
  assert.equal(job.isolated, true, 'a Gradle cache of its own');
  assert.equal(job.task, 'assembleRelease');
  await assert.rejects(fs.access(path.join(s.traefik, 'af--a-bakery.yml')), 'a native app is no wrapper: no assetlinks route');
  assert.equal((await s.app('bakery')).android.source, 'native');
});

test('a native build says what is missing instead of starting a build server', async (t) => {
  const s = await setup(t, { repoFiles: { 'APP.md': 'x' } });
  const r = await s.build(s.session('pat@outlook.com'), 'bakery', { source: 'native' });
  assert.equal(r.status, 400);
  const body = await r.text();
  assert.match(body, /no Android project in the app/);
  assert.equal(s.droplets.size, 0);
});

test('a native app signs in: the person agrees, the app swaps a one-time code and its PKCE verifier for a token, and the gate names the person', async (t) => {
  const s = await setup(t, { repoFiles: PROJECT });
  const pat = s.session('pat@outlook.com');
  await s.build(pat, 'bakery', { source: 'native' });
  const pkg = 'build.appfactory.bakery';
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = (o = {}) => new URLSearchParams({ app: 'bakery', redirect: `${pkg}://auth`, challenge, state: 'abc', ...o });
  const ask = (o, cookie = pat) => fetch(`${s.url}/native/login?${q(o)}`, { headers: { cookie }, redirect: 'manual' });

  assert.equal((await ask({}, '')).status, 303, 'signed out: sign in first');
  assert.equal((await ask({ redirect: 'evil.app://auth' })).status, 400, 'only the app\'s own address gets the code');
  assert.equal((await ask({ challenge: 'short' })).status, 400);
  assert.equal((await ask({ app: 'blog' }, s.session('sam@outlook.com'))).status, 400, 'not a native app');
  assert.equal((await ask({}, s.session('sam@outlook.com'))).status, 400, 'someone who can\'t open the app gets nothing');

  // The person is asked first: no code until they agree.
  let r = await ask();
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Sign in to Pat&#39;s Bakery\?|Sign in to Pat's Bakery\?/);
  assert.match(html, /pat@outlook\.com/);
  const form = Object.fromEntries([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [m[1], m[2].replace(/&amp;/g, '&')]));
  assert.equal(form.challenge, challenge);
  const post = (body) => fetch(`${s.url}/native/login`, { method: 'POST', headers: { cookie: pat, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), redirect: 'manual' });
  assert.equal((await post({ ...form, csrf: 'forged' })).status, 403, 'a forged form gets nothing');
  r = await post(form);
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(`${loc.protocol}//${loc.host}`, `${pkg}://auth`);
  assert.equal(loc.searchParams.get('state'), 'abc');
  const code = loc.searchParams.get('code');

  const swap = (c, v) => fetch(`${s.url}/native/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: c, verifier: v }) });
  assert.equal((await swap(code, crypto.randomBytes(48).toString('base64url'))).status, 400, 'a code without its verifier is useless');
  const ok = await swap(code, verifier);
  assert.equal(ok.status, 200);
  const tok = await ok.json();
  assert.equal(tok.email, 'pat@outlook.com');
  assert.equal(tok.host, 'bakery.apps.example.com');
  assert.equal((await swap(code, verifier)).status, 400, 'a code works once');

  // The gate: the token opens its own app, naming the person (signed, like a cookie sign-in).
  const verify = (host, headers) => fetch(`${s.url}/_gate/verify`, { headers: { 'x-forwarded-host': host, 'x-forwarded-uri': '/x', 'x-forwarded-method': 'GET', ...headers }, redirect: 'manual' });
  let v = await verify('bakery.apps.example.com', { authorization: `Bearer ${tok.token}` });
  assert.equal(v.status, 200);
  assert.equal(v.headers.get('x-auth-email'), 'pat@outlook.com');
  assert.ok(v.headers.get('x-auth-signature'));
  // Not another app, and no sign-in page for a program: a plain 401.
  v = await verify('blog.apps.example.com', { authorization: `Bearer ${tok.token}` });
  assert.equal(v.status, 401);
  // Another kind of bearer (a public app's own API key) is the app's business: it passes, unnamed.
  v = await verify('game.apps.example.com', { authorization: 'Bearer my-own-api-key' });
  assert.equal(v.status, 200);
  assert.equal(v.headers.get('x-auth-email'), '');
});
