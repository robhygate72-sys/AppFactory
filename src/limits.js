// What each plan may use: how many apps, how much memory, CPU, database and code space
// each app gets, how often it may be built, who it can be shared with, and whether the
// "Built with" line is shown.
//
// Three layers, later ones winning:
//  1. BUILTIN below (Starter and Pro), or GENERIC for any other plan name in PLANS;
//  2. PLAN_LIMITS, a JSON setting, e.g. {"starter":{"memoryMb":384}};
//  3. what an admin saves on /admin/limits (kept in DATA_DIR/limits.json).
// A value of null means "no limit". People let in by the settings (ALLOWED_EMAILS or
// ALLOWED_GOOGLE_DOMAINS) and admins are not on a plan: they keep MAX_APPS_PER_USER and
// APP_MEMORY_LIMIT, and nothing else here applies to them.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Every limit an admin can set. `kind` decides how the form field is read.
export const FIELDS = [
  { key: 'apps', label: 'Apps', kind: 'int', min: 0, max: 1000, unit: '', help: 'How many apps one customer may own.' },
  { key: 'memoryMb', label: 'Memory per app', kind: 'int', min: 64, max: 16384, unit: 'MB', help: 'The app is restarted by the server if it uses more. Applied on the next deploy.' },
  { key: 'cpus', label: 'CPU per app', kind: 'float', min: 0.1, max: 16, unit: 'cores', help: 'The most processor time the app can take. Applied on the next deploy.' },
  { key: 'storageMb', label: 'Database per app', kind: 'int', min: 1, max: 1000000, unit: 'MB', help: 'Over this, the app\'s database becomes read-only until it is back under.' },
  { key: 'repoMb', label: 'Code per app', kind: 'int', min: 1, max: 100000, unit: 'MB', help: 'Over this, the connector refuses further saves until files are removed.' },
  { key: 'buildsPerDay', label: 'Builds a day', kind: 'int', min: 1, max: 100000, unit: '', help: 'Builds and saves that App Factory starts for one customer in a day.' },
  { key: 'buildMinutes', label: 'Longest build', kind: 'int', min: 2, max: 120, unit: 'minutes', help: 'A build still running after this is stopped.' },
  { key: 'editorsPerApp', label: 'Editors per app', kind: 'int', min: 0, max: 1000, unit: '', help: 'People the owner can add to change an app.' },
  { key: 'viewersPerApp', label: 'Selected people per app', kind: 'int', min: 0, max: 100, unit: '', help: 'Addresses under "Who can open it: selected people".' },
  { key: 'priority', label: 'Build queue priority', kind: 'int', min: 0, max: 9, unit: '', help: 'Higher goes first when builds are waiting.' },
  { key: 'badge', label: '"Built with" line', kind: 'bool', help: 'Shows a small grey "Built with" line at the top of every page of the app.' },
  { key: 'publicApps', label: 'Public apps', kind: 'bool', help: 'May make an app open to anyone on the web.' },
];

export const BUILTIN = {
  starter: { apps: 2, memoryMb: 256, cpus: 0.5, storageMb: 250, repoMb: 50, buildsPerDay: 20, buildMinutes: 10, editorsPerApp: 1, viewersPerApp: 10, priority: 0, badge: true, publicApps: true },
  pro: { apps: 5, memoryMb: 512, cpus: 1, storageMb: 2000, repoMb: 200, buildsPerDay: 60, buildMinutes: 20, editorsPerApp: 5, viewersPerApp: 100, priority: 1, badge: false, publicApps: true },
};
// A plan in PLANS with any other name: Pro's allowances, and the app count from PLANS.
const GENERIC = { ...BUILTIN.pro, apps: null };
// Not on a plan (invited, or an admin): nothing here limits them.
const UNLIMITED = Object.fromEntries(FIELDS.map((f) => [f.key, f.kind === 'bool' ? f.key === 'publicApps' : null]));
UNLIMITED.priority = 5;

// Reads one field from a form or a JSON setting. Returns undefined for "not given / bad".
function readField(f, raw) {
  if (f.kind === 'bool') {
    if (raw === true || raw === 'true' || raw === 'on' || raw === '1') return true;
    if (raw === false || raw === 'false' || raw === 'off' || raw === '0') return false;
    return undefined;
  }
  if (raw === null || raw === 'none') return null;
  if (raw === '' || raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  const v = f.kind === 'int' ? Math.round(n) : Math.round(n * 100) / 100;
  return v < f.min || v > f.max ? undefined : v;
}

export function cleanProfile(input) {
  const out = {};
  for (const f of FIELDS) {
    const v = readField(f, input?.[f.key]);
    if (v !== undefined) out[f.key] = v;
  }
  return out;
}

const mbOf = (text) => {
  const m = /^(\d+(?:\.\d+)?)\s*([mg])b?$/i.exec(String(text || '').trim());
  return m ? Math.round(Number(m[1]) * (m[2].toLowerCase() === 'g' ? 1024 : 1)) : null;
};

// The server's memory, load and free disk. /proc/meminfo inside a container reports the
// whole server, which is what is wanted here.
export async function readHost(dir) {
  const out = { totalMb: Math.round(os.totalmem() / 1048576), availableMb: Math.round(os.freemem() / 1048576), load: os.loadavg()[0], cpus: os.cpus().length, diskFreeGb: null, diskTotalGb: null };
  try {
    const info = await fs.readFile('/proc/meminfo', 'utf8');
    const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(info)?.[1] || 0);
    if (kb('MemTotal')) out.totalMb = Math.round(kb('MemTotal') / 1024);
    if (kb('MemAvailable')) out.availableMb = Math.round(kb('MemAvailable') / 1024);
  } catch { /* not Linux: the os module's numbers stand */ }
  try {
    const st = await fs.statfs(dir || '/');
    out.diskFreeGb = Math.round((st.bavail * st.bsize) / 1073741824 * 10) / 10;
    out.diskTotalGb = Math.round((st.blocks * st.bsize) / 1073741824 * 10) / 10;
  } catch { /* unknown */ }
  return out;
}

export function createLimits({ cfg, billing, registry, log = console, now = () => Date.now(), host = () => readHost(cfg.traefikDir || cfg.dataDir) }) {
  const file = path.join(cfg.dataDir, 'limits.json');
  const usageFile = path.join(cfg.dataDir, 'usage.json');
  let saved = {}; // plan id -> overrides from /admin/limits
  let usage = { builds: {}, refs: {} };
  let fromEnv = {};
  try {
    const j = JSON.parse(cfg.planLimits || '{}');
    for (const [id, v] of Object.entries(j || {})) fromEnv[String(id).toLowerCase()] = cleanProfile(v);
  } catch (e) {
    log.error?.(`[limits] PLAN_LIMITS is not valid JSON, so it is ignored: ${e.message}`);
    fromEnv = {};
  }
  const norm = (e) => String(e || '').trim().toLowerCase();

  async function readJson(f, fallback) {
    try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') log.error?.(`[limits] ${f}: ${e.message}`); return fallback; }
  }
  async function writeJson(f, data) {
    await fs.mkdir(cfg.dataDir, { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.rename(tmp, f);
  }
  const ready = (async () => {
    const s = await readJson(file, {});
    for (const [id, v] of Object.entries(s || {})) saved[id] = cleanProfile(v);
    const u = await readJson(usageFile, {});
    usage = { builds: u.builds || {}, refs: u.refs || {} };
  })();

  // The limits of one plan, by its name in PLANS.
  function ofPlan(id) {
    const plan = billing?.plans?.().find((p) => p.id === id) || null;
    const base = BUILTIN[id] || { ...GENERIC, apps: plan?.maxApps ?? 0 };
    return { plan: id, ...base, ...(fromEnv[id] || {}), ...(saved[id] || {}) };
  }

  // The limits that apply to one person's apps.
  function forEmail(email) {
    const e = norm(email);
    if ((cfg.adminEmails || []).includes(e)) return { plan: null, kind: 'admin', ...UNLIMITED };
    const paid = billing?.enabled?.() ? billing.planOf(e) : null;
    const invited = (cfg.allowedEmails || []).includes(e) || (cfg.allowedDomains || []).includes(e.split('@')[1]);
    if (invited || !billing?.enabled?.()) return { plan: null, kind: 'invited', ...UNLIMITED, apps: cfg.maxAppsPerUser, memoryMb: mbOf(cfg.appMemoryLimit) };
    if (paid) return { kind: 'plan', ...ofPlan(paid.id) };
    // No live plan: nothing new may be made.
    return { ...ofPlan('starter'), plan: null, kind: 'none', apps: 0, badge: false };
  }
  const forApp = (app) => forEmail(app.createdBy);

  // ---- builds a day ----
  const day = () => new Date(now()).toISOString().slice(0, 10);
  const buildsToday = (email) => usage.builds[norm(email)]?.[day()] || 0;
  let saving = Promise.resolve();
  function persistUsage() {
    // Keep a week of counts.
    const keep = new Date(now() - 8 * 86400000).toISOString().slice(0, 10);
    for (const [e, days] of Object.entries(usage.builds)) {
      for (const d of Object.keys(days)) if (d < keep) delete days[d];
      if (!Object.keys(days).length) delete usage.builds[e];
    }
    saving = saving.then(() => writeJson(usageFile, usage)).catch((e) => log.error?.(`[limits] ${e.message}`));
    return saving;
  }

  return {
    ready,
    FIELDS,
    ofPlan,
    forEmail,
    forApp,
    planIds: () => [...new Set([...(billing?.plans?.() || []).map((p) => p.id), ...Object.keys(saved)])],
    overrides: () => ({ ...saved }),

    // Admin: save one plan's limits. An empty field goes back to the built-in value.
    async save(id, form) {
      const plan = String(id || '').toLowerCase();
      if (!/^[a-z0-9-]{1,30}$/.test(plan)) return { error: 'Unknown plan.' };
      const next = {};
      for (const f of FIELDS) {
        const raw = form[f.key];
        if (f.kind === 'bool') next[f.key] = raw === 'on' || raw === 'true';
        else if (raw === undefined || String(raw).trim() === '') continue;
        else {
          const v = readField(f, String(raw).trim());
          if (v === undefined) return { error: `${f.label}: enter ${f.kind === 'int' ? 'a whole number' : 'a number'} from ${f.min} to ${f.max}${f.unit ? ` ${f.unit}` : ''}, or "none" for no limit.` };
          next[f.key] = v;
        }
      }
      saved[plan] = next;
      await writeJson(file, saved);
      return { plan };
    },

    // ---- builds a day, counted against the app's owner ----
    buildsToday,
    // Says why not, or null if this owner may start another build today.
    buildRefusal(app) {
      const l = forApp(app);
      if (l.buildsPerDay == null) return null;
      const n = buildsToday(app.createdBy);
      return n >= l.buildsPerDay ? `${app.createdBy}'s plan allows ${l.buildsPerDay} builds a day, and ${n} have run today. Builds open again at midnight UTC${l.plan === 'starter' ? ', or move to Pro for more' : ''}.` : null;
    },
    countBuild(app) {
      const e = norm(app.createdBy);
      (usage.builds[e] ||= {})[day()] = buildsToday(e) + 1;
      return persistUsage();
    },

    // ---- referrals: visits to the sales page that came from a share link ----
    countRef(ref, what = 'visits') {
      const r = (usage.refs[ref] ||= { visits: 0, signups: 0 });
      r[what] = (r[what] || 0) + 1;
      if (what === 'signups' || r.visits % 10 === 1) persistUsage();
    },
    refs: () => ({ ...usage.refs }),

    // ---- capacity: is there room on the server? ----
    // Memory is promised to apps by their limits. The server can promise
    // (total - CAPACITY_RESERVE_MB) x CAPACITY_OVERCOMMIT, because most apps use far less
    // than their limit most of the time.
    async capacity() {
      const h = await host();
      const totalMb = cfg.capacityMemoryMb || h.totalMb;
      const budgetMb = Math.max(0, Math.round((totalMb - cfg.capacityReserveMb) * cfg.capacityOvercommit));
      let committedMb = 0;
      let apps = 0;
      for (const a of await registry.all()) {
        if (a.suspended) continue;
        apps += 1;
        committedMb += a.limits?.memoryMb || forApp(a).memoryMb || mbOf(cfg.appMemoryLimit) || 512;
      }
      return { host: h, totalMb, budgetMb, committedMb, freeMb: budgetMb - committedMb, apps, diskLow: h.diskFreeGb != null && h.diskFreeGb < cfg.diskMinFreeGb };
    },
    // Says why not, or null if one more app with this much memory fits.
    async roomRefusal(memoryMb) {
      const c = await this.capacity();
      if (c.diskLow) return 'The server is short of disk space';
      if (c.committedMb + (memoryMb || 512) > c.budgetMb) return 'The server is full';
      return null;
    },
  };
}
