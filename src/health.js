// How the server and each app are doing, for admins and Pro customers (ported from the staff
// App Factory).
//
// It must never add to the load it reports: one shared sample serves every visitor, a new one is
// taken only while somebody is looking, and apps are asked a few at a time.
//
//   Server:     memory, processor and disk, read from inside App Factory's own container (Linux
//               shows a container the whole server's figures there). Needs nothing from Coolify.
//   Each app:   does its /health answer, and how quickly.
//   App memory: from Coolify's metrics API, which needs Coolify 4.8 or later with metrics on.
//               Older versions answer 404; then it is left out and asked again an hour later.
//               Each answer costs the server a command run over SSH, so it is one app at a time
//               and at most every 5 minutes per app.
//   Builds:     Coolify's list of running and waiting builds.
import fs from 'node:fs/promises';

export const LIMITS = {
  memory: { busy: 80, overloaded: 90 }, // % of the server's memory in use
  cpu: { busy: 80, overloaded: 95 }, // % of the processors in use, averaged over 5 minutes
  disk: { busy: 80, overloaded: 90 }, // % full
  appMemory: { busy: 80, overloaded: 95 }, // % of the app's own limit
  slowMs: 2000,
};

const LABEL = { memory: 'Memory', cpu: 'Processor', disk: 'Disk' };
const RANK = { unknown: 0, ok: 1, busy: 2, overloaded: 3 };
const level = (pct, lim) => (pct == null ? 'unknown' : pct >= lim.overloaded ? 'overloaded' : pct >= lim.busy ? 'busy' : 'ok');

/** The server's own figures, in percent. Any that can't be read are null. */
export async function readHost(dataDir) {
  const out = { memory: null, cpu: null, disk: null, memoryTotalMb: null };
  try {
    const info = await fs.readFile('/proc/meminfo', 'utf8');
    const kb = (k) => Number(info.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))?.[1]);
    const total = kb('MemTotal');
    const free = kb('MemAvailable');
    if (total > 0 && free >= 0) {
      out.memory = Math.round((1 - free / total) * 100);
      out.memoryTotalMb = Math.round(total / 1024);
    }
  } catch { /* not Linux */ }
  try {
    const d = await fs.statfs(dataDir);
    // The same sum as `df`: space kept back for root counts as not available.
    const used = d.blocks - d.bfree;
    if (used + d.bavail > 0) out.disk = Math.round((used / (used + d.bavail)) * 100);
  } catch { /* leave it out */ }
  return out;
}

/** The processors' running totals since the server started, from the text of /proc/stat. */
export function readTicks(text) {
  const n = (String(text).match(/^cpu\s+(.+)$/m)?.[1] || '').trim().split(/\s+/).map(Number);
  if (n.length < 5 || n.some((x) => !Number.isFinite(x))) return null;
  // user nice system idle iowait irq softirq steal. Waiting for the disk isn't processor use.
  const total = n.slice(0, 8).reduce((a, b) => a + b, 0);
  return { total, used: total - n[3] - n[4] };
}

/**
 * Processor use in percent, averaged over the last 5 minutes, so one short build doesn't look
 * like a problem. steady is false until there are 3 minutes to go on (just after a restart).
 */
export function createCpu({
  now = () => Date.now(),
  read = async () => readTicks(await fs.readFile('/proc/stat', 'utf8')),
  windowMs = 5 * 60000, steadyMs = 3 * 60000, firstMs = 1000,
} = {}) {
  let seen = []; // { at, total, used }, oldest first
  async function note() {
    const t = await read().catch(() => null);
    if (!t) return;
    const at = now();
    // Keep one reading from before the window, so the average always covers all of it.
    while (seen.length > 1 && seen[1].at <= at - windowMs) seen.shift();
    // Nothing recent to compare with, or the server restarted: start again.
    if (seen.length && (at - seen.at(-1).at > windowMs || t.total < seen.at(-1).total)) seen = [];
    seen.push({ at, ...t });
  }
  return {
    note,
    async use() {
      await note();
      if (seen.length === 1) {
        await new Promise((ok) => { setTimeout(ok, firstMs); });
        await note();
      }
      const a = seen[0];
      const b = seen.at(-1);
      if (!a || b.total <= a.total) return { pct: null, steady: false };
      return { pct: Math.round(((b.used - a.used) / (b.total - a.total)) * 100), steady: b.at - a.at >= steadyMs };
    },
  };
}

/** What the server's figures mean: { level, parts, reasons }. */
export function judgeHost(host) {
  const parts = ['memory', 'cpu', 'disk'].map((key) => ({ key, label: LABEL[key], pct: host?.[key] ?? null, level: level(host?.[key], LIMITS[key]) }));
  // The processor is only called busy once it has stayed that way.
  const cpu = parts[1];
  if (host?.cpuSteady === false && RANK[cpu.level] > RANK.ok) cpu.level = 'ok';
  const worst = parts.reduce((w, p) => (RANK[p.level] > RANK[w] ? p.level : w), 'unknown');
  return { level: worst, parts, reasons: parts.filter((p) => RANK[p.level] >= RANK.busy).map((p) => p.label.toLowerCase()) };
}

const BUSY_APP = new Set(['queued', 'provisioning', 'building', 'checking']);

/** What one app's figures mean: { state, label, tone, detail }. */
export function judgeApp(app, probe, memory, limitMb) {
  // Stopped on purpose: not a fault, and not counted as one.
  if (app.suspended) return { state: 'unknown', label: 'Paused', tone: 'warn', detail: '' };
  if (app.asleep) return { state: 'unknown', label: 'Asleep', tone: '', detail: '' };
  if (BUSY_APP.has(app.status)) return { state: 'updating', label: 'Updating', tone: 'warn', detail: '' };
  if (app.status !== 'ready' || !probe) return { state: 'unknown', label: '', tone: '', detail: '' };
  const pct = memory && limitMb ? Math.round((memory.mb / limitMb) * 100) : null;
  const mem = memory ? `memory ${Math.round(memory.mb)} MB${limitMb ? ` of ${limitMb} MB` : ''}` : '';
  const detail = [probe.ok ? `answers in ${probe.ms} ms` : probe.reason, mem].filter(Boolean).join(' · ');
  if (!probe.ok) return { state: 'down', label: 'Not answering', tone: 'bad', detail };
  const m = level(pct, LIMITS.appMemory);
  if (m === 'overloaded') return { state: 'overloaded', label: 'Almost out of memory', tone: 'bad', detail };
  if (probe.ms >= LIMITS.slowMs) return { state: 'slow', label: 'Slow', tone: 'warn', detail };
  if (m === 'busy') return { state: 'busy', label: 'High memory', tone: 'warn', detail };
  return { state: 'ok', label: 'Healthy', tone: 'ok', detail };
}

/** "512m" or "1g" as MB; null when there is no limit. */
export function limitToMb(text) {
  const m = String(text || '').trim().toLowerCase().match(/^(\d+(?:\.\d+)?)([kmg]?)b?$/);
  if (!m || !Number(m[1])) return null;
  return Math.round(Number(m[1]) * { '': 1 / 1048576, k: 1 / 1024, m: 1, g: 1024 }[m[2]]);
}

/** Coolify's running and waiting builds, oldest first within each. */
export function readBuilds(raw, apps, factoryUuid) {
  const rows = Object.values(raw && typeof raw === 'object' ? raw : {}).filter((d) => d && ['in_progress', 'queued'].includes(d.status));
  const byUuid = new Map(apps.filter((a) => a.coolifyUuid).map((a) => [a.coolifyUuid, a]));
  return rows
    .map((d) => {
      const uuid = String(d.deployment_url || '').match(/\/application\/([^/]+)/)?.[1] || d.application_uuid || '';
      const app = byUuid.get(uuid) || (uuid ? null : apps.find((a) => a.slug === d.application_name)) || null;
      return { slug: app?.slug || null, factory: !!factoryUuid && uuid === factoryUuid, running: d.status === 'in_progress', at: d.created_at || null };
    })
    .sort((a, b) => Number(b.running) - Number(a.running) || String(a.at).localeCompare(String(b.at)));
}

export function createHealth({
  cfg, registry, coolify, queue = null, log = console,
  cpu = createCpu(),
  host = async () => { const [h, c] = await Promise.all([readHost(cfg.dataDir), cpu.use()]); return { ...h, cpu: c.pct, cpuSteady: c.steady }; },
  fetchImpl = fetch,
  address = (app) => `http://${app.coolifyUuid}:${cfg.appPort}`,
  now = () => Date.now(),
  limitMb = () => limitToMb(cfg.appMemoryLimit), // each app's own plan limit
  hostMs = 15000, appsMs = 60000, memoryMs = 5 * 60000, retryMs = 2000, probeTimeoutMs = 5000, atOnce = 4, firstWaitMs = 1500,
}) {
  let server = null; // { at, host, builds }
  const probes = new Map(); // slug -> { ok, ms, reason }
  const memory = new Map(); // slug -> { mb, at }
  let appsAt = 0;
  let memoryOffUntil = 0;
  const inFlight = {};
  const once = (key, fn) => (inFlight[key] ||= fn().catch((e) => log.error?.(`[health] ${key}: ${e.message}`)).finally(() => { inFlight[key] = null; }));

  const limited = async (promise, ms) => {
    let t;
    try {
      return await Promise.race([promise, new Promise((_, no) => { t = setTimeout(() => no(new Error('timed out')), ms); })]);
    } finally { clearTimeout(t); }
  };

  async function sampleServer() {
    const apps = await registry.all();
    const [h, builds] = await Promise.all([
      host().catch(() => null),
      limited(coolify.activeBuilds(), 5000).then((r) => readBuilds(r, apps, cfg.coolifyFactoryUuid)).catch(() => null),
    ]);
    // Builds still waiting their turn here haven't reached Coolify yet.
    const held = (queue?.state().waiting || []).map((w) => ({ slug: w.slug, factory: false, running: false, at: w.since }));
    server = { at: now(), host: h, builds: builds && [...builds, ...held] };
  }

  async function ask(app) {
    const began = performance.now();
    try {
      const res = await fetchImpl(`${address(app)}/health`, { redirect: 'manual', signal: AbortSignal.timeout(probeTimeoutMs) });
      await res.body?.cancel?.().catch(() => {});
      const ms = Math.round(performance.now() - began);
      return res.status === 200 ? { ok: true, ms } : { ok: false, ms, reason: `its health check answered ${res.status}` };
    } catch (e) {
      const slow = e?.name === 'TimeoutError' || e?.name === 'AbortError';
      return { ok: false, reason: slow ? `no answer within ${probeTimeoutMs / 1000} seconds` : 'no answer' };
    }
  }

  async function sampleApps() {
    const all = await registry.all();
    const ready = all.filter((a) => a.status === 'ready' && a.coolifyUuid && !a.asleep && !a.suspended);
    const names = new Set(all.map((a) => a.slug));
    for (const m of [probes, memory]) for (const slug of m.keys()) if (!names.has(slug)) m.delete(slug);
    const queue = [...ready];
    await Promise.all(Array.from({ length: Math.min(atOnce, queue.length) }, async () => {
      for (let app = queue.shift(); app; app = queue.shift()) {
        let r = await ask(app);
        // One missed answer isn't news: ask again before saying an app is down.
        if (!r.ok) {
          await new Promise((ok) => { setTimeout(ok, retryMs); });
          r = await ask(app);
        }
        probes.set(app.slug, r);
      }
    }));
    appsAt = now();
  }

  // One app per call, the one whose figure is oldest.
  async function sampleMemory() {
    const due = (await registry.all())
      .filter((a) => a.status === 'ready' && a.coolifyUuid && !a.asleep && !a.suspended && now() - (memory.get(a.slug)?.at || 0) > memoryMs)
      .sort((a, b) => (memory.get(a.slug)?.at || 0) - (memory.get(b.slug)?.at || 0))[0];
    if (!due) return;
    try {
      const r = await limited(coolify.appMetrics(due.coolifyUuid, 5), 10000);
      const last = Array.isArray(r?.memory) ? r.memory.at(-1) : null;
      const mb = Number(Array.isArray(last) ? last[1] : NaN);
      memory.set(due.slug, { at: now(), mb: Number.isFinite(mb) ? mb : null });
    } catch (e) {
      memory.set(due.slug, { at: now(), mb: null });
      // This Coolify has no metrics API (or the key may not use it): stop asking for an hour.
      if (e.status === 404 || e.status === 403) memoryOffUntil = now() + 3600000;
    }
  }

  return {
    /** The latest figures. Starts a new sample when they are old; never waits for a slow one. */
    async view() {
      const jobs = [];
      if (!server || now() - server.at > hostMs) jobs.push(once('server', sampleServer));
      if (now() - appsAt > appsMs) jobs.push(once('apps', sampleApps));
      // Leave the server alone while it is struggling or building.
      const calm = server && judgeHost(server.host).level !== 'overloaded' && !server.builds?.some((b) => b.running);
      if (calm && now() > memoryOffUntil) once('memory', sampleMemory);
      if (!server && jobs.length) await limited(jobs[0], firstWaitMs).catch(() => {});
      return {
        at: server?.at || null,
        server: judgeHost(server?.host),
        builds: server?.builds ?? null,
        app: (a) => {
          const m = memory.get(a.slug);
          return judgeApp(a, probes.get(a.slug), m?.mb != null ? m : null, limitMb(a));
        },
      };
    },
    /** Note the processor's counters twice a minute (one small file read), so there is always an average. */
    start() {
      cpu.note();
      setInterval(() => cpu.note(), 30000).unref();
    },
    /** For tests: wait for whatever is being sampled. */
    settled: () => Promise.all(Object.values(inFlight).filter(Boolean)),
  };
}

/**
 * What one person sees. The totals cover every app in the factory (`all`). `apps` are the cards
 * on their page, and `named` says whose names they may read in the build queue: the rest are
 * "Another app", so nobody else's app is given away.
 */
export function forPerson(view, apps, all = apps, named = () => true) {
  const byState = {};
  for (const a of all) {
    const s = view.app(a);
    const key = a.suspended ? 'paused' : a.asleep ? 'asleep' : s.state;
    byState[key] = (byState[key] || 0) + 1;
  }
  const n = (...keys) => keys.reduce((sum, k) => sum + (byState[k] || 0), 0);
  const names = new Map(all.filter(named).map((a) => [a.slug, a.name]));
  return {
    at: view.at,
    server: view.server,
    apps: Object.fromEntries(apps.map((a) => [a.slug, view.app(a)])),
    counts: {
      total: all.length,
      checked: n('ok', 'slow', 'busy', 'overloaded', 'down'),
      healthy: n('ok'),
      strained: n('slow', 'busy', 'overloaded'),
      down: n('down'),
      updating: n('updating'),
      asleep: n('asleep'),
      paused: n('paused'),
    },
    builds: view.builds && view.builds.map((b) => ({
      name: b.factory ? 'App Factory itself' : names.get(b.slug) || 'Another app',
      running: b.running,
      at: b.at,
    })),
  };
}
