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
export function createService({ cfg, registry, billing, limits, coolify, databases, github, provisioner, gate, queue, mailer, log = console, now = () => Date.now() }) {
  let last = { at: null, problems: [], actions: [] };
  let runs = 0;
  let busy = false;
  const mb = (bytes) => Math.round(bytes / 1048576);

  async function tell(app, subject, lines) {
    try { await mailer?.notify?.(app.createdBy, subject, lines); } catch (e) { log.error?.(`[service] email to ${app.createdBy}: ${e.message}`); }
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
          const usage = { ...(app.usage || {}) };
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
      };
    });
    // Customers who own more apps than their plan allows (after moving to a smaller one).
    const owned = {};
    for (const a of apps) owned[a.owner] = (owned[a.owner] || 0) + 1;
    const over = Object.entries(owned).map(([email, n]) => ({ email, n, allowed: limits.forEmail(email).apps })).filter((x) => x.allowed != null && x.n > x.allowed);
    return { capacity, queue: queue?.state() || null, apps, over, last, refs: limits.refs(), plans: limits.planIds().map((id) => limits.ofPlan(id)) };
  }

  return { check, report };
}
