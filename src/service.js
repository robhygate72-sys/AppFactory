// The service checks: what keeps a shared server fair as customers come and go.
// They run every SERVICE_CHECK_MINUTES, only where paid plans are on, and each app is
// judged by its owner's plan (src/limits.js):
//
//  - Plan ended: after SUSPEND_AFTER_DAYS the owner's apps are paused (stopped, nothing
//    deleted) and visitors see a "paused" page. A new plan starts them again.
//  - "Built with" line: the route that adds it is written or removed to match the plan.
//  - Memory and CPU: an app whose limits no longer match its plan is redeployed with the
//    new ones, one app per check, through the build queue.
//  - Database space: over the plan's allowance the database becomes read-only; back
//    under 90% of it, writable again. The owner is emailed both times.
//  - Code size: read from GitHub about once an hour; the connector refuses saves over it.
//
// Nothing here deletes anything. If the plans can't be read, the checks stop rather than
// guess, so a fault in Stripe or on disk can never pause paying customers' apps.
export function createService({ cfg, registry, billing, limits, coolify, databases, github, provisioner, gate, queue, mailer, log = console, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), wakeTimeoutMs = 90 * 1000 }) {
  let last = { at: null, problems: [], actions: [] };
  let runs = 0;
  let busy = false;
  const mb = (bytes) => Math.round(bytes / 1048576);

  async function tell(app, subject, lines) {
    try { await mailer?.notify?.(app.createdBy, subject, lines); } catch (e) { log.error?.(`[service] email to ${app.createdBy}: ${e.message}`); }
  }

  // Starts an app that is asleep: the container comes back from the image it already has
  // (no build), and the app counts as awake once it answers /health. If that doesn't
  // work within a few minutes it is redeployed in full.
  const waking = new Set();
  async function wake(app) {
    if (!app.asleep || waking.has(app.slug) || provisioner.isRunning(app.slug)) return;
    waking.add(app.slug);
    try {
      let ok = false;
      try {
        await coolify.restartApp(app.coolifyUuid);
        const began = now();
        while (now() - began < wakeTimeoutMs) {
          await sleep(3000);
          if ((await provisioner.checkInternal(app)).ok) { ok = true; break; }
        }
      } catch (e) {
        log.error?.(`[service] waking ${app.slug}: ${e.message}`);
      }
      const fresh = (await registry.get(app.slug)) || app;
      delete fresh.asleep;
      await registry.put(fresh);
      if (ok) log.info?.(`[service] ${app.slug} woke up`);
      else {
        log.info?.(`[service] ${app.slug} didn't wake, so it is being redeployed`);
        provisioner.run(fresh, { rebuild: true });
      }
    } finally {
      waking.delete(app.slug);
    }
  }

  async function check() {
    if (busy || !billing.enabled()) return last;
    busy = true;
    const problems = [];
    const actions = [];
    const did = (text) => { actions.push(text); log.info?.(`[service] ${text}`); };
    try {
      await limits.ready;
      await billing.refresh(); // throws if the plans can't be read: nothing below runs
      runs += 1;
      const hourly = runs % Math.max(1, Math.round(60 / cfg.serviceCheckMinutes)) === 1;
      let sizes = null;
      if (databases.configured()) {
        const st = await databases.status();
        if (st.ok) sizes = new Map(st.databases.map((d) => [d.name, d.bytes]));
        else problems.push(`Database sizes couldn't be read: ${st.error}`);
      }
      let redeployed = false;
      for (const app of await registry.all()) {
        if (!app.coolifyUuid) continue;
        try {
          const l = limits.forApp(app);
          let changed = false;

          // 1. A plan that has ended pauses the app; a plan that is back starts it again.
          if (l.kind === 'none') {
            const sub = (await registry.getUser(app.createdBy))?.subscription;
            const days = sub?.at ? (now() - Date.parse(sub.at)) / 86400000 : 0;
            if (!app.suspended && cfg.suspendAfterDays > 0 && sub?.id && days >= cfg.suspendAfterDays && !provisioner.isRunning(app.slug)) {
              await coolify.stopApp(app.coolifyUuid);
              app.suspended = { at: new Date(now()).toISOString(), reason: `${app.createdBy}'s plan ended` };
              await registry.put(app);
              did(`${app.slug} paused: ${app.suspended.reason} ${Math.floor(days)} days ago`);
              await tell(app, `${app.name} is paused`, [`Your ${cfg.orgName} plan ended, so ${app.name} (${app.url}) has been paused. Nothing has been deleted: its code, settings and data are kept.`, `Choose a plan at ${cfg.publicUrl} and it starts again within a few minutes.`]);
            }
            continue;
          }
          if (app.suspended) {
            delete app.suspended;
            await registry.put(app);
            provisioner.run(app, { rebuild: true, resume: true });
            did(`${app.slug} started again: ${app.createdBy} has a plan`);
            continue;
          }

          // 1b. The app's own domain and its open paths need a plan that includes them.
          if (app.domain?.host && !!app.domain.live !== !!l.customDomains) {
            app.domain.live = !!l.customDomains;
            changed = true;
            if (app.steps?.gated) await gate.writeRoute(app);
            did(`${app.slug}: ${app.domain.host} ${l.customDomains ? 'connected' : 'disconnected (the plan no longer includes an own web address)'}`);
          }
          if (app.open?.paths?.length && !app.open.closed && !l.openPaths) {
            app.open.closed = 'The owner\'s plan no longer includes connectors and webhooks';
            changed = true;
            did(`${app.slug}: open paths closed, the ${l.plan} plan doesn't include them`);
          }

          // 1c. Sleep when idle: stop an app nobody has opened for a while. The next visit
          // wakes it (see wake above). Apps with connectors or webhooks stay up.
          if (l.sleepAfterMinutes && !app.asleep && app.status === 'ready' && !app.open?.paths?.length && !provisioner.isRunning(app.slug) && limits.idleMinutes(app.slug) >= l.sleepAfterMinutes) {
            await coolify.stopApp(app.coolifyUuid);
            app.asleep = { at: new Date(now()).toISOString() };
            changed = true;
            did(`${app.slug} is asleep: nobody had opened it for ${l.sleepAfterMinutes} minutes`);
          } else if (app.asleep && !l.sleepAfterMinutes) {
            wake(app); // moved to a plan that never sleeps
          }

          // 1d. Requests this month: warn the owner at 80%, and when it runs out.
          if (l.requestsPerMonth != null) {
            const n = limits.requestsThisMonth(app.slug);
            const mark = n >= l.requestsPerMonth ? 'full' : n >= l.requestsPerMonth * 0.8 ? 'near' : '';
            const key = `${new Date(now()).toISOString().slice(0, 7)}:${mark}`;
            if (mark && app.quota?.requestsTold !== key) {
              app.quota = { ...(app.quota || {}), requestsTold: key };
              changed = true;
              did(`${app.slug}: ${n} of ${l.requestsPerMonth} requests this month`);
              await tell(app, mark === 'full' ? `${app.name} has reached its monthly limit` : `${app.name} is close to its monthly limit`, [mark === 'full'
                ? `${app.name} (${app.url}) has had ${n.toLocaleString('en-GB')} requests this month, all that your plan includes, so visitors now see a "limit reached" page until the 1st.`
                : `${app.name} (${app.url}) has had ${n.toLocaleString('en-GB')} of the ${l.requestsPerMonth.toLocaleString('en-GB')} requests your plan includes this month.`, `A bigger plan raises the limit straight away: ${cfg.publicUrl}`]);
            }
          }

          // 2. The "Built with" line follows the plan.
          if (app.steps?.gated && (await gate.badgeRouteExists(app.slug)) !== !!l.badge) {
            await gate.writeRoute(app);
            did(`${app.slug}: "Built with" line ${l.badge ? 'on' : 'off'}`);
          }

          // 3. Memory and CPU follow the plan (one redeploy per check, to go gently).
          if (!redeployed && app.status === 'ready' && provisioner.limitsDrift?.(app) && !provisioner.isRunning(app.slug)) {
            redeployed = true;
            provisioner.run(app);
            did(`${app.slug}: applying ${l.memoryMb} MB and ${l.cpus || 'unlimited'} CPU from the ${l.plan} plan`);
          }

          // 4. Database space.
          let usage = { ...(app.usage || {}) };
          if (app.database && sizes?.has(app.database.name)) {
            const bytes = sizes.get(app.database.name);
            usage.dbBytes = bytes;
            const allowed = l.storageMb == null ? Infinity : l.storageMb * 1048576;
            if (bytes > allowed && !app.quota?.storageOver) {
              await databases.setReadOnly(app.database.name, true);
              app.quota = { ...(app.quota || {}), storageOver: new Date(now()).toISOString() };
              changed = true;
              did(`${app.slug}: database is ${mb(bytes)} MB, over the ${l.storageMb} MB of the ${l.plan} plan, so it is now read-only`);
              await tell(app, `${app.name}: database is full`, [`${app.name}'s database holds ${mb(bytes)} MB, more than the ${l.storageMb} MB your plan includes. It can still be read, but nothing new can be saved.`, `Remove data you no longer need (it reopens by itself once it is under ${Math.round(l.storageMb * 0.9)} MB), or move to a bigger plan at ${cfg.publicUrl}.`]);
            } else if (app.quota?.storageOver && bytes < allowed * 0.9) {
              await databases.setReadOnly(app.database.name, false);
              delete app.quota.storageOver;
              changed = true;
              did(`${app.slug}: database is back under its allowance, so it can be written to again`);
              await tell(app, `${app.name}: database is open again`, [`${app.name}'s database is back within your plan's ${l.storageMb == null ? '' : `${l.storageMb} MB `}allowance, so the app can save again.`]);
            }
          }

          // 5. Code size, about once an hour.
          if (hourly && app.steps?.repo) {
            const repo = await github.getRepo(cfg.githubOwner, app.repo);
            if (repo && Number.isFinite(repo.size)) usage.repoKb = repo.size;
          }
          if (usage.dbBytes !== app.usage?.dbBytes || usage.repoKb !== app.usage?.repoKb) {
            app.usage = { ...usage, at: new Date(now()).toISOString() };
            changed = true;
          }
          if (changed) await registry.put(app);
        } catch (e) {
          problems.push(`${app.slug}: ${e.message}`);
        }
      }
    } catch (e) {
      problems.push(`The checks stopped: ${e.message}`);
    } finally {
      busy = false;
    }
    await limits.flush?.().catch(() => {});
    for (const p of problems) log.error?.(`[service] ${p}`);
    last = { at: new Date(now()).toISOString(), problems, actions };
    return last;
  }

  // For the Admin page: the server, the queue, and every app against its plan.
  async function report() {
    await limits.ready;
    const capacity = await limits.capacity();
    const apps = (await registry.all()).filter((a) => a.coolifyUuid).map((a) => {
      const l = limits.forApp(a);
      return {
        slug: a.slug, owner: a.createdBy, plan: l.plan || (l.kind === 'none' ? 'no plan' : l.kind), status: a.status,
        memoryMb: a.limits?.memoryMb || l.memoryMb || null, cpus: a.limits?.cpus || l.cpus || null,
        dbMb: a.usage?.dbBytes != null ? mb(a.usage.dbBytes) : null, dbAllowedMb: l.storageMb,
        repoMb: a.usage?.repoKb != null ? Math.round(a.usage.repoKb / 102.4) / 10 : null, repoAllowedMb: l.repoMb,
        buildsToday: limits.buildsToday(a.createdBy), buildsAllowed: l.buildsPerDay,
        badge: !!l.badge, suspended: a.suspended || null, readOnly: a.quota?.storageOver || null,
        requests: limits.requestsThisMonth(a.slug), requestsAllowed: l.requestsPerMonth, over: limits.overRequests(a), asleep: !!a.asleep, domain: a.domain?.live ? a.domain.host : null,
      };
    });
    // Customers who own more apps than their plan allows (after moving to a smaller one).
    const owned = {};
    for (const a of apps) owned[a.owner] = (owned[a.owner] || 0) + 1;
    const over = Object.entries(owned).map(([email, n]) => ({ email, n, allowed: limits.forEmail(email).apps })).filter((x) => x.allowed != null && x.n > x.allowed);
    return { capacity, queue: queue?.state() || null, apps, over, last, refs: limits.refs(), plans: limits.planIds().map((id) => limits.ofPlan(id)) };
  }

  return { check, report, wake };
}
