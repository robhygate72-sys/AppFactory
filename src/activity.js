import fs from 'node:fs/promises';
import path from 'node:path';

// Who has signed in, and when: the website (dashboard) and AI tools (Claude, ChatGPT)
// through the connector. Kept in its own small file so it never fights the people records.
// "Seen" times are rounded to the minute and written at most every few seconds.
const SEEN_EVERY_MS = 60 * 1000;
const norm = (e) => String(e || '').trim().toLowerCase();

export function createActivity(dataDir, { now = () => Date.now(), log = console } = {}) {
  const file = path.join(dataDir, 'activity.json');
  let cache = null;
  let loading = null;
  let dirty = false;
  let timer = null;
  const lastTouch = new Map(); // "email|kind" -> ms, so a busy page doesn't write every time

  async function load() {
    if (cache) return cache;
    loading ??= fs.readFile(file, 'utf8').then(
      (s) => JSON.parse(s),
      (e) => {
        if (e.code !== 'ENOENT') log.error?.(`[activity] ${e.message}`);
        return {};
      },
    ).then((d) => (cache = d && typeof d === 'object' ? d : {}));
    return loading;
  }
  async function flush() {
    timer = null;
    if (!dirty) return;
    dirty = false;
    try {
      await fs.mkdir(dataDir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(cache, null, 2), { mode: 0o600 });
      await fs.rename(tmp, file);
    } catch (e) {
      log.error?.(`[activity] ${e.message}`);
    }
  }
  function changed(now_ = false) {
    dirty = true;
    if (now_) return flush();
    timer ??= setTimeout(flush, 3000).unref?.() || timer;
  }
  const iso = () => new Date(now()).toISOString();
  const entry = (data, email) => (data[email] ??= { dashboard: {}, claude: {} });

  return {
    // Signed in to the website.
    async login(email, name) {
      const e = norm(email);
      if (!e) return;
      const d = entry(await load(), e);
      if (name) d.name = String(name).slice(0, 120);
      d.dashboard = { ...d.dashboard, lastLoginAt: iso(), lastSeenAt: iso(), logins: (d.dashboard.logins || 0) + 1, signedOutAt: null };
      lastTouch.set(`${e}|dash`, now());
      await changed(true);
    },
    // A page was opened with a live session.
    async seen(email, name) {
      const e = norm(email);
      if (!e || now() - (lastTouch.get(`${e}|dash`) || 0) < SEEN_EVERY_MS) return;
      lastTouch.set(`${e}|dash`, now());
      const d = entry(await load(), e);
      if (name && !d.name) d.name = String(name).slice(0, 120);
      d.dashboard = { ...d.dashboard, lastSeenAt: iso() };
      changed();
    },
    async signOut(email) {
      const e = norm(email);
      if (!e) return;
      const d = entry(await load(), e);
      d.dashboard = { ...d.dashboard, signedOutAt: iso() };
      await changed(true);
    },
    // An AI tool called the connector.
    async claudeSeen(email, client, name) {
      const e = norm(email);
      if (!e || now() - (lastTouch.get(`${e}|ai`) || 0) < SEEN_EVERY_MS) return;
      lastTouch.set(`${e}|ai`, now());
      const d = entry(await load(), e);
      if (name && !d.name) d.name = String(name).slice(0, 120);
      d.claude = { ...d.claude, lastSeenAt: iso(), client: String(client || 'An AI tool').slice(0, 80) };
      changed();
    },
    async all() {
      return JSON.parse(JSON.stringify(await load()));
    },
    flush,
  };
}
