// Android apps (APKs) for App Factory apps.
//
// Off unless DIGITALOCEAN_TOKEN is set. Who may build follows the plan limits
// (androidBuildsPerDay: 0 on the free plan and Starter, so it is part of Pro).
//
// What is built: a small Android app that opens the web app full screen (a "Trusted Web
// Activity": Chrome without its address bar, so sign-in with Google works as it does in
// a browser). The web app stays where it is, so changing it never needs a new APK. A new
// APK is only needed to change the app's name, icon or colour.
//
// Where it is built: never on the server that runs the apps. When a build is asked for,
// App Factory creates a fresh DigitalOcean droplet (the "build server"), which installs
// Docker, fetches an Android SDK image and runs android/worker.py. The worker asks App
// Factory for the next build, builds it with Gradle, and sends the APK back. When no
// build has been waiting for ANDROID_IDLE_MINUTES the droplet is deleted, so it costs
// money only while builds run. There is never more than one.
//
// What keeps this safe:
//   - The build server only ever builds App Factory's own project (the files rendered
//     below). No customer code runs there: a customer chooses a name and a colour.
//   - Each droplet has its own random token; only it can fetch builds and send APKs.
//   - Each app has its own signing key, made here and kept in DATA_DIR/android/keys.
//     Losing a key means that app's users must uninstall before installing a newer APK,
//     so DATA_DIR must be backed up.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);

export const MAX_APK_BYTES = 40 * 1024 * 1024;
const NATIVE_MAX_FILES = 400;
const NATIVE_MAX_BYTES = 8 * 1048576;
const NATIVE_MAX_FILE = 2 * 1048576;
const NATIVE_BUILD_MINUTES = 30; // a native app compiles more than a wrapper
const BUILD_MINUTES = 20; // a build still running after this has failed
const START_MINUTES = 25; // a build still waiting for the build server after this has failed
const MAX_LIFE_MINUTES = 120; // a build server older than this is deleted whatever it is doing
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const HOST_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const PACKAGE_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

// "my-shop" -> "build.appfactory.my_shop". Every part of an Android package name starts
// with a letter.
export function packageIdOf(prefix, slug) {
  const part = String(slug).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${prefix}.${/^[a-z]/.test(part) ? part : `app_${part}`}`;
}

// The name under the icon: one line, no control characters, at most 30 characters.
export function cleanAppName(input, fallback = 'App') {
  // eslint-disable-next-line no-control-regex
  const name = String(input || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30).trim();
  return name || fallback;
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Text inside an Android <string>: quotes and backslashes are escaped the Android way,
// then the whole thing the XML way.
export const androidString = (s) => xml(String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/^([@?])/, '\\$1'));

// The files of the Android project for one app. Everything put into them is checked
// first, so nothing a customer types can become Gradle code or XML.
export function renderProject({ packageId, host, name, themeColor, versionCode }) {
  if (!PACKAGE_RE.test(packageId)) throw new Error('bad package name');
  if (!HOST_RE.test(host)) throw new Error('bad host');
  if (!COLOR_RE.test(themeColor)) throw new Error('bad colour');
  if (!Number.isInteger(versionCode) || versionCode < 1) throw new Error('bad version');
  const statements = JSON.stringify([{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'web', site: `https://${host}` } }]);
  return {
    'settings.gradle': `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = 'appfactory-android'
include ':app'
`,
    'build.gradle': `plugins {
    id 'com.android.application' version '8.7.3' apply false
}
`,
    'gradle.properties': `org.gradle.jvmargs=-Xmx1536m -Dfile.encoding=UTF-8
android.useAndroidX=true
android.nonTransitiveRClass=true
`,
    'app/build.gradle': `plugins {
    id 'com.android.application'
}

android {
    namespace 'build.appfactory.shell'
    compileSdk 35

    defaultConfig {
        applicationId '${packageId}'
        minSdk 23
        targetSdk 35
        versionCode ${versionCode}
        versionName '1.${versionCode}'
    }
    signingConfigs {
        release {
            storeFile rootProject.file('keystore.p12')
            storeType 'pkcs12'
            storePassword System.getenv('KS_PASS')
            keyAlias 'app'
            keyPassword System.getenv('KS_PASS')
        }
    }
    buildTypes {
        release {
            minifyEnabled false
            signingConfig signingConfigs.release
        }
    }
    lint {
        checkReleaseBuilds false
        abortOnError false
    }
}

dependencies {
    implementation 'com.google.androidbrowserhelper:androidbrowserhelper:2.5.0'
}
`,
    'app/src/main/AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:supportsRtl="true">
        <meta-data android:name="asset_statements" android:resource="@string/asset_statements" />
        <activity
            android:name="com.google.androidbrowserhelper.trusted.LauncherActivity"
            android:alwaysRetainTaskState="true"
            android:exported="true"
            android:label="@string/app_name"
            android:theme="@android:style/Theme.Translucent.NoTitleBar">
            <meta-data android:name="android.support.customtabs.trusted.DEFAULT_URL" android:value="https://${host}/" />
            <meta-data android:name="android.support.customtabs.trusted.STATUS_BAR_COLOR" android:resource="@color/theme" />
            <meta-data android:name="android.support.customtabs.trusted.NAVIGATION_BAR_COLOR" android:resource="@color/theme" />
            <meta-data android:name="android.support.customtabs.trusted.FALLBACK_STRATEGY" android:value="customtabs" />
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
            <intent-filter android:autoVerify="true">
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="https" android:host="${host}" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
    'app/src/main/res/values/strings.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${androidString(name)}</string>
    <string name="asset_statements">${androidString(statements)}</string>
</resources>
`,
    'app/src/main/res/values/colors.xml': `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="theme">${themeColor.toUpperCase()}</color>
</resources>
`,
  };
}

// ---- a plain icon, for an app that has none of its own ----
function png(width, height, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits a channel
  head[9] = 6; // red, green, blue, alpha
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// The app's colour with a white rounded tile in the middle.
export function plainIcon(themeColor, size = 192) {
  const c = [1, 3, 5].map((i) => parseInt(themeColor.slice(i, i + 2), 16));
  const px = Buffer.alloc(size * size * 4);
  const lo = size * 0.3;
  const hi = size * 0.7;
  const r = size * 0.08;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = Math.max(lo + r - x, 0, x - (hi - r));
      const dy = Math.max(lo + r - y, 0, y - (hi - r));
      const inTile = x >= lo && x <= hi && y >= lo && y <= hi && dx * dx + dy * dy <= r * r;
      const o = (y * size + x) * 4;
      px[o] = inTile ? 255 : c[0];
      px[o + 1] = inTile ? 255 : c[1];
      px[o + 2] = inTile ? 255 : c[2];
      px[o + 3] = 255;
    }
  }
  return png(size, size, px);
}

// ---- the signing key ----
// A PKCS12 keystore with one self-signed certificate, made with openssl. Returns the
// keystore, its password, and the certificate's SHA-256 fingerprint ("AA:BB:...").
export async function opensslKeygen(slug) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'af-key-'));
  try {
    const password = crypto.randomBytes(24).toString('hex');
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    const p12 = path.join(dir, 'keystore.p12');
    await run('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '10950', '-subj', `/CN=${slug}/O=App Factory`]);
    await run('openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert, '-name', 'app', '-out', p12, '-passout', `pass:${password}`]);
    const fingerprint = new crypto.X509Certificate(await fs.readFile(cert)).fingerprint256;
    return { p12: (await fs.readFile(p12)).toString('base64'), password, fingerprint };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const isPng = (b) => Buffer.isBuffer(b) && b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const sameToken = (a, b) => {
  const x = crypto.createHash('sha256').update(String(a || '')).digest();
  const y = crypto.createHash('sha256').update(String(b || '')).digest();
  return !!a && !!b && crypto.timingSafeEqual(x, y);
};
const tail = (text, n = 6000) => {
  const s = String(text || '');
  return s.length > n ? `…${s.slice(-n)}` : s;
};

export function createAndroid({ cfg, registry, limits, gate = null, github = null, appFetch = null, fetchImpl = fetch, keygen = opensslKeygen, log = console, now = () => Date.now(), workerSource = null }) {
  const dir = path.join(cfg.dataDir, 'android');
  const stateFile = path.join(dir, 'state.json');
  const keyFile = (slug) => path.join(dir, 'keys', `${slug}.json`);
  const iconFile = (slug) => path.join(dir, 'icons', `${slug}.png`);
  const apkFile = (slug, n) => path.join(dir, 'apk', `${slug}-${n}.apk`);
  const norm = (e) => String(e || '').trim().toLowerCase();
  const enabled = () => !!cfg.digitalOceanToken;
  const iso = () => new Date(now()).toISOString();
  const day = () => iso().slice(0, 10);
  const isActive = (j) => j.status === 'queued' || j.status === 'building';

  // { seq, jobs: [newest last], droplet: { id, token, createdAt, seenAt, idleSince, note } | null, builds: { email: { day: n } } }
  let state = { seq: 0, jobs: [], droplet: null, builds: {} };
  let swept = false;
  const ready = (async () => {
    try {
      const s = JSON.parse(await fs.readFile(stateFile, 'utf8'));
      state = { seq: s.seq || 0, jobs: Array.isArray(s.jobs) ? s.jobs : [], droplet: s.droplet || null, builds: s.builds || {} };
    } catch (e) {
      if (e.code !== 'ENOENT') log.error?.(`[android] ${stateFile}: ${e.message}`);
    }
  })();
  let saving = Promise.resolve();
  function save() {
    // Keep the active builds, and the last 3 finished ones of each app.
    const kept = new Map();
    state.jobs = state.jobs.slice().reverse().filter((j) => {
      if (isActive(j)) return true;
      const n = (kept.get(j.slug) || 0) + 1;
      kept.set(j.slug, n);
      return n <= 3;
    }).reverse();
    const keepDay = new Date(now() - 8 * 86400000).toISOString().slice(0, 10);
    for (const [e, days] of Object.entries(state.builds)) {
      for (const d of Object.keys(days)) if (d < keepDay) delete days[d];
      if (!Object.keys(days).length) delete state.builds[e];
    }
    const snapshot = JSON.stringify(state, null, 2);
    saving = saving.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await fs.writeFile(tmp, snapshot, { mode: 0o600 });
      await fs.rename(tmp, stateFile);
    }).catch((e) => log.error?.(`[android] ${e.message}`));
    return saving;
  }

  // ---- DigitalOcean ----
  async function ocean(method, pathname, body) {
    const res = await fetchImpl(`${cfg.digitalOceanApiUrl}${pathname}`, {
      method,
      headers: { authorization: `Bearer ${cfg.digitalOceanToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 204) return null;
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    if (!res.ok) throw new Error(`DigitalOcean answered ${res.status}${json?.message ? `: ${json.message}` : ''}`);
    return json;
  }

  async function workerCode() {
    if (workerSource) return workerSource;
    return fs.readFile(fileURLToPath(new URL('../android/worker.py', import.meta.url)), 'utf8');
  }

  // What the new droplet runs on its first start: install Docker, then the worker.
  async function userData(token) {
    const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
    return `#!/bin/bash
# Written by App Factory: an Android build server. It is deleted when no build is waiting.
export FACTORY_URL=${q(cfg.publicUrl)}
export WORKER_TOKEN=${q(token)}
export SDK_IMAGE=${q(cfg.androidSdkImage)}
export GRADLE_VERSION=${q(cfg.androidGradleVersion)}
export DEBIAN_FRONTEND=noninteractive
note() { curl -fsS -m 20 -X POST -H "authorization: Bearer $WORKER_TOKEN" -H 'content-type: text/plain' --data-binary "$1" "$FACTORY_URL/android/worker/note" >/dev/null 2>&1 || true; }
note 'started'
for i in 1 2 3 4 5; do
  apt-get -o DPkg::Lock::Timeout=180 update -q && apt-get -o DPkg::Lock::Timeout=180 install -y -q docker.io && break
  sleep 15
done
if ! command -v docker >/dev/null; then note 'failed: Docker could not be installed'; exit 1; fi
systemctl start docker || true
# Builds run code from customers' repos. Keep them away from the cloud's metadata service,
# which holds this script (and so the worker's token).
iptables -I DOCKER-USER -d 169.254.169.254 -j DROP || iptables -I FORWARD -d 169.254.169.254 -j DROP
note 'Docker installed'
mkdir -p /opt/af
cat > /opt/af/worker.py <<'AF_WORKER_EOF'
${await workerCode()}
AF_WORKER_EOF
python3 /opt/af/worker.py >> /var/log/af-worker.log 2>&1
note "failed: the worker stopped: $(tail -c 1500 /var/log/af-worker.log)"
`;
  }

  async function createDroplet() {
    const token = crypto.randomBytes(32).toString('hex');
    // Kept before the call, so a droplet made by a call that then fails here is still
    // found (by its tag) and deleted.
    state.droplet = { id: null, token, createdAt: iso(), seenAt: null, idleSince: null, note: 'being created' };
    await save();
    try {
      const r = await ocean('POST', '/droplets', {
        name: `appfactory-android-${Date.now().toString(36)}`,
        region: cfg.androidRegion,
        size: cfg.androidSize,
        image: cfg.androidDropletImage,
        user_data: await userData(token),
        tags: [cfg.androidTag],
        monitoring: false,
        backups: false,
      });
      state.droplet.id = r?.droplet?.id ?? null;
      state.droplet.note = 'starting';
      log.info?.(`[android] build server ${state.droplet.id} created (${cfg.androidSize}, ${cfg.androidRegion})`);
      await save();
    } catch (e) {
      log.error?.(`[android] could not create the build server: ${e.message}`);
      await destroyDroplet().catch(() => {});
      failActive(`The build server couldn't be started: ${e.message}`);
      await save();
    }
  }

  // Deletes every droplet with App Factory's tag: the one on record and any stray.
  async function destroyDroplet() {
    await ocean('DELETE', `/droplets?tag_name=${encodeURIComponent(cfg.androidTag)}`);
    if (state.droplet) log.info?.(`[android] build server ${state.droplet.id ?? ''} deleted`);
    state.droplet = null;
    await save();
  }

  function finish(job, ok, { error = null, logText = '' } = {}) {
    job.status = ok ? 'done' : 'failed';
    job.finishedAt = iso();
    if (error) job.error = error;
    if (logText) job.log = tail(logText);
  }
  function failActive(reason) {
    for (const j of state.jobs) if (isActive(j)) finish(j, false, { error: reason });
  }

  // The life of the build server. Called every few seconds while App Factory runs.
  let ticking = false;
  async function tick() {
    if (!enabled() || ticking) return;
    ticking = true;
    try {
      await ready;
      const t = now();
      let changed = false;
      for (const j of state.jobs) {
        const limit = j.source === 'native' ? NATIVE_BUILD_MINUTES : BUILD_MINUTES;
        if (j.status === 'building' && t - Date.parse(j.startedAt) > limit * 60000) { finish(j, false, { error: `The build took longer than ${limit} minutes and was stopped.` }); changed = true; }
        if (j.status === 'queued' && t - Date.parse(j.at) > START_MINUTES * 60000) { finish(j, false, { error: `The build server didn't start within ${START_MINUTES} minutes${state.droplet?.note ? ` (last heard: ${state.droplet.note})` : ''}.` }); changed = true; }
      }
      if (changed) await save();
      const active = state.jobs.filter(isActive);
      if (!state.droplet) {
        // After a restart: delete any build server a previous run left behind.
        if (!swept) {
          swept = true;
          if (!active.length) await ocean('DELETE', `/droplets?tag_name=${encodeURIComponent(cfg.androidTag)}`).catch((e) => log.error?.(`[android] ${e.message}`));
        }
        if (active.length) await createDroplet();
        return;
      }
      swept = true;
      const d = state.droplet;
      if (t - Date.parse(d.createdAt) > MAX_LIFE_MINUTES * 60000) {
        failActive('The build server was running for too long and was replaced. Start the build again.');
        return await destroyDroplet();
      }
      if (active.length) {
        if (d.idleSince) { d.idleSince = null; await save(); }
        return;
      }
      if (!d.idleSince) { d.idleSince = iso(); return await save(); }
      if (t - Date.parse(d.idleSince) >= cfg.androidIdleMinutes * 60000) await destroyDroplet();
    } catch (e) {
      log.error?.(`[android] ${e.message}`);
    } finally {
      ticking = false;
    }
  }

  // ---- a native app: the Gradle project in the app's repo, in its android/ folder ----
  // (a Kotlin + Jetpack Compose project made from eWATER's Android template). The app's own
  // code is built on the build server; the factory signs it with the app's key, so the
  // project can't choose its own application id, version or signing: they are passed in.
  const SKIP_NATIVE = /(^|\/)(build|\.gradle|\.idea|\.git|\.kotlin)\/|(^|\/)local\.properties$|(^|\/)gradlew(\.bat)?$|(^|\/)gradle\/wrapper\/|\.(iml|jks|keystore|p12)$/;
  async function nativeProject(app) {
    if (!github || !cfg.githubOwner || !app.repo) throw new Error('This App Factory can\'t read the app\'s repo.');
    const tree = await github.listTree(cfg.githubOwner, app.repo, 'main');
    if (tree.truncated) throw new Error('The app\'s repo is too big to read.');
    const picked = tree.files.filter((f) => f.path.startsWith('android/') && !SKIP_NATIVE.test(f.path));
    if (!picked.some((f) => /^android\/settings\.gradle(\.kts)?$/.test(f.path))) throw new Error('There is no Android project in the app\'s repo: it needs an android/ folder with a settings.gradle.kts (start from eWATER\'s Android template).');
    if (picked.length > NATIVE_MAX_FILES) throw new Error(`The android/ folder has ${picked.length} files; the limit is ${NATIVE_MAX_FILES}.`);
    if (picked.reduce((n, f) => n + f.size, 0) > NATIVE_MAX_BYTES || picked.some((f) => f.size > NATIVE_MAX_FILE)) throw new Error(`The android/ folder is too big (limit ${NATIVE_MAX_BYTES / 1048576} MB in all, ${NATIVE_MAX_FILE / 1048576} MB a file).`);
    const files = {};
    const binary = {};
    const queue = [...picked];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        const got = await github.readFile(cfg.githubOwner, app.repo, 'main', f.path);
        if (!got) throw new Error(`${f.path} changed while it was being read. Try again.`);
        const rel = f.path.slice('android/'.length);
        if (got.bytes.subarray(0, 4096).includes(0)) binary[rel] = got.bytes.toString('base64');
        else files[rel] = got.bytes.toString('utf8');
      }
    }));
    return { files, binary };
  }

  // ---- keys and icons ----
  async function keyOf(slug, make = false) {
    try {
      return JSON.parse(await fs.readFile(keyFile(slug), 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      if (!make) return null;
    }
    const k = { ...(await keygen(slug)), createdAt: iso() };
    await fs.mkdir(path.dirname(keyFile(slug)), { recursive: true });
    await fs.writeFile(keyFile(slug), JSON.stringify(k), { mode: 0o600, flag: 'wx' });
    return k;
  }

  // The app's own icon if it serves one (a square PNG), else a plain one in its colour.
  const ICON_PATHS = ['/icon-512.png', '/icon-192.png', '/apple-touch-icon.png'];
  async function iconFor(app, themeColor) {
    if (appFetch && app.coolifyUuid) {
      for (const p of ICON_PATHS) {
        try {
          const r = await appFetch(app, { email: app.createdBy, name: '' }, p);
          if (r?.kind === 'image' && r.type === 'image/png' && r.status === 200 && isPng(r.bytes) && r.bytes.length <= 1024 * 1024) return { bytes: r.bytes, from: p };
        } catch { /* try the next */ }
      }
    }
    return { bytes: plainIcon(themeColor), from: null };
  }

  const hostOf = (app) => (app.domain?.live && app.domain.host ? app.domain.host : new URL(app.url).host);
  const buildsToday = (email) => state.builds[norm(email)]?.[day()] || 0;
  const jobsOf = (slug) => state.jobs.filter((j) => j.slug === slug);
  const downloadUrl = (app) => `${cfg.publicUrl}/android/${app.slug}/${app.slug}.apk`;
  const shown = (j) => (j ? { build: j.id, source: j.source || 'web', state: j.status, version: j.versionCode, asked_by: j.by, asked: j.at, started: j.startedAt || null, finished: j.finishedAt || null, ...(j.error ? { error: j.error } : {}), ...(j.status === 'failed' && j.log ? { log: j.log } : {}) } : null);

  return {
    ready,
    enabled,
    tick,
    buildsToday,
    downloadUrl,
    // Says why not, or null if this app's owner's plan lets it be built today.
    refusal(app) {
      const l = limits.forApp(app);
      if (l.readOnly) return 'the free plan has ended, so nothing can be built. Upgrade to build again';
      if (l.androidBuildsPerDay === 0) return 'Android apps are part of Pro';
      if (l.androidBuildsPerDay != null && buildsToday(app.createdBy) >= l.androidBuildsPerDay) return `${app.createdBy}'s plan allows ${l.androidBuildsPerDay} Android builds a day, and ${buildsToday(app.createdBy)} have run today. Builds open again at midnight UTC`;
      return null;
    },

    // Ask for an Android app to be built. -> { error } or { job }
    async request(app, user, { name, themeColor, source } = {}) {
      await ready;
      if (!enabled()) return { error: 'Android apps aren\'t switched on here yet.' };
      if (source && source !== 'web' && source !== 'native') return { error: 'source must be "web" (the web app in an Android wrapper) or "native" (the android/ folder of the app\'s repo).' };
      const native = (source || app.android?.source || 'web') === 'native';
      if (native && !app.steps?.repo) return { error: `${app.name} has no repo yet, so there is no Android project to build.` };
      if (!native && (!app.coolifyUuid || app.status !== 'ready')) return { error: `${app.name} has to be live first: the Android app opens the web app.` };
      if (app.suspended) return { error: `${app.name} is paused, so it can't be built.` };
      const why = this.refusal(app);
      if (why) return { error: `${app.name}: ${why}.`, upgrade: true };
      if (jobsOf(app.slug).some(isActive)) return { error: `${app.name}: an Android build is already running. It takes a few minutes.` };
      const colour = String(themeColor || app.android?.themeColor || '#0E1A2B').trim();
      if (!COLOR_RE.test(colour)) return { error: 'The colour must look like #0E1A2B (a # and six letters or digits).' };
      const host = hostOf(app);
      const packageId = app.android?.packageId || packageIdOf(cfg.androidPackagePrefix, app.slug);
      if (!HOST_RE.test(host) || !PACKAGE_RE.test(packageId)) return { error: `${app.name}'s web address can't be made into an Android app.` };
      const label = cleanAppName(name || app.android?.name || app.name, app.slug);
      let key;
      try { key = await keyOf(app.slug, true); } catch (e) { log.error?.(`[android] key for ${app.slug}: ${e.message}`); return { error: 'The app\'s signing key couldn\'t be made. Try again; if it happens again, tell us with Get help.' }; }
      if (native) {
        try { await nativeProject(app); } catch (e) { return { error: `${app.name}: ${e.message}` }; }
      }
      const icon = native ? { bytes: null, from: null } : await iconFor(app, colour);
      if (!native) {
        await fs.mkdir(path.dirname(iconFile(app.slug)), { recursive: true });
        await fs.writeFile(iconFile(app.slug), icon.bytes);
      }

      const versionCode = (app.android?.versionCode || 0) + 1;
      app.android = { ...(app.android || {}), source: native ? 'native' : 'web', packageId, name: label, themeColor: colour.toUpperCase(), host, fingerprint: key.fingerprint, versionCode, icon: icon.from };
      await registry.put(app);
      // The app's address now answers /.well-known/assetlinks.json, which is what lets
      // Android show it full screen with no address bar.
      if (!native && gate && app.steps?.gated) await gate.writeRoute(app).catch((e) => log.error?.(`[android] route for ${app.slug}: ${e.message}`));

      const job = { id: `A-${String(++state.seq).padStart(4, '0')}`, slug: app.slug, by: user.email, status: 'queued', at: iso(), versionCode, packageId, host, name: label, themeColor: colour.toUpperCase(), source: native ? 'native' : 'web' };
      state.jobs.push(job);
      const e = norm(app.createdBy);
      (state.builds[e] ||= {})[day()] = buildsToday(e) + 1;
      await save();
      log.info?.(`[android] ${user.email} asked for ${app.slug} (${job.id}, version ${versionCode})`);
      tick();
      return { job: shown(job), icon: icon.from };
    },

    // What the app's card and the connector show.
    status(app) {
      const mine = jobsOf(app.slug);
      const last = mine.at(-1) || null;
      const a = app.android || null;
      const waitingFor = last?.status === 'queued' ? (state.droplet?.seenAt ? 'its turn' : `the build server to start (${state.droplet?.note || 'being created'})`) : null;
      return {
        latest: a?.latest ? { ...a.latest, url: downloadUrl(app) } : null,
        packageId: a?.packageId || null,
        source: a?.source || 'web',
        name: a?.name || null,
        themeColor: a?.themeColor || null,
        job: shown(last),
        active: !!last && isActive(last),
        waitingFor,
      };
    },

    // The answer to https://<the app>/.well-known/assetlinks.json
    assetLinks(app) {
      const a = app?.android;
      if (!a?.fingerprint || !a.packageId) return null;
      return [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: a.packageId, sha256_cert_fingerprints: [a.fingerprint] } }];
    },

    // The newest APK of an app, or null.
    async apk(app) {
      const n = app?.android?.latest?.versionCode;
      if (!n) return null;
      try { return await fs.readFile(apkFile(app.slug, n)); } catch { return null; }
    },

    // The app is being removed: its APKs and icon go. Its signing key is kept, in case
    // the app is made again under the same name and people still have the old one.
    async remove(slug) {
      await ready;
      state.jobs = state.jobs.filter((j) => j.slug !== slug);
      await save();
      await fs.rm(iconFile(slug), { force: true });
      try { for (const f of await fs.readdir(path.join(dir, 'apk'))) if (f.startsWith(`${slug}-`) && /^\d+\.apk$/.test(f.slice(slug.length + 1))) await fs.rm(path.join(dir, 'apk', f), { force: true }); } catch { /* none */ }
    },

    // ---- the build server's side (android/worker.py), by its token ----
    worker: {
      ok(token) {
        return !!state.droplet && sameToken(token, state.droplet.token);
      },
      async note(text) {
        state.droplet.note = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
        log.info?.(`[android] build server: ${state.droplet.note.slice(0, 300)}`);
        if (/^failed:/.test(state.droplet.note)) failActive(`The build server couldn't get ready: ${state.droplet.note.slice(8).trim()}`);
        await save();
      },
      // The next build, with everything needed to build it, or null.
      async next() {
        const d = state.droplet;
        d.seenAt = iso();
        if (d.note !== 'ready') d.note = 'ready';
        if (state.jobs.some((j) => j.status === 'building')) return null; // one at a time
        const job = state.jobs.find((j) => j.status === 'queued');
        if (!job) return null;
        const key = await keyOf(job.slug);
        let icon;
        try { icon = await fs.readFile(iconFile(job.slug)); } catch { icon = plainIcon(job.themeColor); }
        if (!key) { finish(job, false, { error: 'The app\'s signing key is missing.' }); await save(); return null; }
        let project = null;
        if (job.source === 'native') {
          try { project = await nativeProject(await registry.get(job.slug) || {}); } catch (e) { finish(job, false, { error: e.message }); await save(); return null; }
        }
        job.status = 'building';
        job.startedAt = iso();
        await save();
        if (project) {
          return {
            id: job.id,
            password: key.password,
            files: project.files,
            binary: { ...project.binary, 'keystore.p12': key.p12 },
            // The project reads these (see eWATER's Android template); it doesn't choose them.
            args: [`-PversionCode=${job.versionCode}`, `-PappId=${job.packageId}`, `-PappName=${job.name}`, `-PappHost=${job.host}`, `-PappSlug=${job.slug}`, `-PfactoryUrl=${cfg.publicUrl.replace(/\/$/, '')}`],
            task: 'assembleRelease',
            output: 'app/build/outputs/apk/release/app-release.apk',
            minutes: NATIVE_BUILD_MINUTES - 3,
            // Its own Gradle cache: a customer's build must not be able to change what the next build uses.
            isolated: true,
          };
        }
        return {
          id: job.id,
          password: key.password,
          files: renderProject({ packageId: job.packageId, host: job.host, name: job.name, themeColor: job.themeColor, versionCode: job.versionCode }),
          binary: { 'keystore.p12': key.p12, 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png': icon.toString('base64') },
          task: 'assembleRelease',
          output: 'app/build/outputs/apk/release/app-release.apk',
          minutes: BUILD_MINUTES - 3,
        };
      },
      // The finished APK. An APK is a zip file: anything else is refused.
      async apk(id, bytes) {
        const job = state.jobs.find((j) => j.id === id && j.status === 'building');
        if (!job) return { error: 'No such build.' };
        if (!Buffer.isBuffer(bytes) || bytes.length < 1000 || bytes.length > MAX_APK_BYTES || bytes.readUInt32LE(0) !== 0x04034b50) return { error: 'That is not an APK.' };
        await fs.mkdir(path.join(dir, 'apk'), { recursive: true });
        await fs.writeFile(apkFile(job.slug, job.versionCode), bytes);
        job.size = bytes.length;
        job.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
        await save();
        return {};
      },
      async done(id, { ok, log: text } = {}) {
        const job = state.jobs.find((j) => j.id === id && j.status === 'building');
        if (!job) return { error: 'No such build.' };
        const good = !!ok && !!job.size;
        finish(job, good, { error: good ? null : ok ? 'The build finished but no APK arrived.' : 'The build failed. The end of its log says why.', logText: good ? '' : text });
        await save();
        if (good) {
          const app = await registry.get(job.slug);
          if (app) {
            const before = app.android?.latest?.versionCode;
            app.android = { ...(app.android || {}), latest: { versionCode: job.versionCode, at: job.finishedAt, size: job.size, sha256: job.sha256 } };
            await registry.put(app);
            if (before && before !== job.versionCode) await fs.rm(apkFile(job.slug, before), { force: true });
          }
        }
        log.info?.(`[android] ${job.id} ${job.slug}: ${job.status}`);
        return {};
      },
    },

    // For the Admin page and get_factory_status.
    async overview() {
      await ready;
      if (!enabled()) return { on: false, why: 'DIGITALOCEAN_TOKEN is not set' };
      const d = state.droplet;
      return {
        on: true,
        server: d ? { id: d.id, created: d.createdAt, heard_from: d.seenAt, note: d.note, idle_since: d.idleSince } : null,
        size: cfg.androidSize,
        region: cfg.androidRegion,
        deleted_after_idle_minutes: cfg.androidIdleMinutes,
        builds: state.jobs.slice(-10).reverse().map((j) => ({ ...shown(j), app: j.slug })),
      };
    },
    // Tests look at this.
    _state: () => state,
  };
}
