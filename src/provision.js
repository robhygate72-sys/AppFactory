// Turns "tap_placement" into a live app: GitHub repo from the template,
// collaborator access, an APP.md brief for Claude, and a Coolify app on
// https://tap-placement.<APPS_DOMAIN> that redeploys on every push to main.
// Apps never get a public address of their own: the only way in is App Factory's
// eWATER Google sign-in gate (see gate.js). An app is only marked ready once its
// build has finished, it answers /health, and its public address demands sign-in.
// Each step is recorded, so a failed run can be retried from where it stopped.
import { isPublicApp, appIdentitySecret } from './gate.js';

export function toSlug(input) {
  return String(input || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_.]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function validateSlug(slug, cfg) {
  if (slug.length < 3) return 'The name needs at least 3 letters or numbers.';
  if (slug.length > 40) return 'Keep the name to 40 characters or fewer.';
  if (!/^[a-z]/.test(slug)) return 'The name must start with a letter.';
  if (cfg.reservedNames.has(slug)) return `"${slug}" is reserved. Pick another name.`;
  // sslip.io and nip.io addresses carry the server's IP in the name (app.164.90.200.203.sslip.io),
  // and they read a number before it as part of the IP: test-2.164.90.200.203 resolves to
  // 2.164.90.200, someone else's server. So no name may end in "-<number>" there.
  if (/^\d+[.-]\d+[.-]\d+[.-]\d+\./.test(cfg.appsDomain || '') && /-\d+$/.test(slug)) {
    const base = slug.replace(/-(\d+)$/, '$1');
    return `On this server's web address a name can't end in a hyphen and a number ("${slug.match(/-\d+$/)[0]}"), because the address would point at a different server. Try "${base}" instead.`;
  }
  return null;
}

export const GITHUB_USER_RE = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

export function appUrl(cfg, slug) {
  return `https://${slug}.${cfg.appsDomain}`;
}

function appBrief(app, cfg) {
  const org = cfg.orgName || 'eWATER';
  const account = cfg.allowedEmails?.length ? 'their Google account' : `their ${org} Google account`;
  const everyone = cfg.allowedEmails?.length ? 'everyone who can sign in to App Factory' : `every member of ${org} staff`;
  const publicNote = cfg.publicApps
    ? `\nThe owner can also make the app **public**: then anyone on the web can open it with no sign-in, and \`X-Auth-Email\` is empty unless the visitor chose to sign in at \`/_af/login\`. Write the app so it still works, and still protects anything private, when \`X-Auth-Email\` is empty.\n`
    : '';
  // Payments and customer accounts only make sense where strangers can open the app.
  const publicHooks = cfg.publicApps
    ? `**If the app is public, none of this applies: webhooks already work, on every plan.** Any machine can call any path of a public app. The rest of this section is about apps behind sign-in.\n\n`
    : '';
  const selling = cfg.publicApps
    ? `## Taking payments in a public app

Call \`get_app\` first. If it shows \`payments\`, App Factory has payments built in: follow the \`how\` it gives instead of the Stripe steps here, and the app needs no Stripe keys. Otherwise:

- Use Stripe Checkout, so card details never touch this app. Keep \`STRIPE_SECRET_KEY\` and \`STRIPE_WEBHOOK_SECRET\` in Secrets (\`request_secret\`), never in the repo or the chat.
- Point the Stripe webhook at a path of your own, such as \`${app.url}/stripe/webhook\`. Anyone can call it, so check \`Stripe-Signature\` against the raw body before believing it, and answer 400 when it is wrong.
- Stripe can send an event twice, or late. Record each event's id and make a repeat do nothing.
- On plans where idle apps sleep, an event that arrives while the app is asleep gets a 503 and wakes it, and Stripe sends it again later. So also look the Checkout session up with Stripe when the buyer comes back, and give them what they bought then. Use the webhook as the back-up, and for refunds.
- Keep orders in Shared storage (\`DATABASE_URL\`).
- Buyers don't need an App Factory account, and shouldn't be asked to make one. Recognise them by the email they paid with: send a one-time sign-in link, and keep them signed in with a signed, HttpOnly cookie. This is the one exception to "don't build a login page".
- Keep files people pay for in private storage outside this app (Cloudflare R2, for example), and give buyers links that expire.

`
    : '';
  return `# ${app.name}

This file was written by ${org} App Factory when the app was created. Whichever AI is building this app (Claude, ChatGPT from OpenAI, or another): read it with CLAUDE.md before you start.

| | |
|---|---|
| Live URL | ${app.url} |
| Requested by | ${app.createdBy} |
| Created | ${app.createdAt.slice(0, 10)} |

## What it is for

${app.description || '_Not described yet. Ask the person what the app should do, then write the answer here._'}

## Working on this app from an AI chat

The person may work with you through the **App Factory connector**, an MCP server at \`${cfg.publicUrl}/mcp\`, from Claude or ChatGPT. It signs them in with Google, so there is no API key. Through it you read and write this repo (\`read_file\`, \`write_files\`), follow the build (\`get_build_status\`), read the app's logs (\`get_app_logs\`) and see what it serves (\`fetch_app_path\`). The app's name there is \`${app.slug}\`.

If you are in a chat without those tools, tell the person to add the connector: in Claude, Settings → Connectors → Add custom connector; in ChatGPT, Settings → Apps & Connectors → turn on Developer mode → Create. They paste \`${cfg.publicUrl}/mcp\`, sign in with Google and tap Allow.

## Sign-in (already done for you)

Everyone who opens ${app.url} has already signed in with ${account}; App Factory's gate does that in front of the app, and it can't be turned off from this repo.
By default ${everyone} can open the app. Its owner can limit that in App Factory, to themselves or to chosen people; the gate then turns everyone else away before they reach this code.
${publicNote}Don't build a login page. To know who is using the app, read the \`X-Auth-Email\` request header (and \`X-Auth-Name\`, URL-encoded), and accept them only when \`X-Auth-Signature\` checks out against the \`AF_IDENTITY_SECRET\` setting: HMAC-SHA256 of host, email, name (as sent) and \`X-Auth-Time\`, one per line, with the time within 5 minutes. The template's \`identity()\` in \`server.js\` does this; use it, so another app on the server can't pretend to be one of your visitors. \`/_af/logout\` signs them out of this app.

A GET request must never change data. Browsers, link previews and the owner's AI (through App Factory's connector, which can open any path of the app with GET to check it) all make GET requests freely. Use POST, PUT or DELETE for anything that saves, sends or deletes.

## Data that has to last, or be shared

The app's own disk is wiped on every deploy, and anything kept in the browser is seen by one person only. For data that several people see or edit, the owner turns on **Shared storage** on the app's card in App Factory. The app then has its own Postgres database, backed up every night, and its address is in the \`DATABASE_URL\` environment variable.

- If \`DATABASE_URL\` is not set, storage is off: say so, and ask the person to turn it on. Don't fall back to files or to another database.
- Create the tables the app needs when it starts (\`CREATE TABLE IF NOT EXISTS\`), and change them with care: the data is real.
- Record who changed what from \`X-Auth-Email\`, and don't let one person's save silently overwrite another's.
- Never print \`DATABASE_URL\` or put it in the repo.

## Callers that can't sign in (Claude connectors, webhooks)

${publicHooks}Claude's servers, and other machines, can't do a Google sign-in, so an MCP connector or webhook behind the gate won't work as it is. An App Factory admin can open named paths of this app, usually \`/mcp\` and \`/.well-known\`; the app's card in App Factory lists the ones that are open. Nothing in this repo can open a path.

- Requests to an open path arrive with no sign-in and with \`X-Auth-Email\` empty. Your code must check their credentials itself (for an MCP connector, an OAuth bearer token) and answer 401 with a \`WWW-Authenticate\` header when they are missing or wrong.
- App Factory checks this on every deploy it runs: an open path (other than \`/.well-known\`) that answers a request with no credentials with a success is closed again.
- Keep pages a person opens in a browser, such as an OAuth \`/authorize\` screen, on paths that are not open. They then stay behind sign-in and get \`X-Auth-Email\`.

${selling}## Limits, and the "Built with" line

The app runs with the memory, processor time, database space and builds a day that its owner's plan gives it (through the App Factory connector, \`get_app\` lists them as \`plan_limits\`). Keep it light: a small server, no large files in the repo, no data kept in memory that belongs in the database. An app that uses more memory than its plan allows is restarted.

On some plans App Factory adds one small grey line, "Built with ...", at the very top of every page. It is added outside this code, on the way to the browser, so nothing here can remove it. Don't hide it or cover it: leave the top of the page in normal flow.

## How it ships

Every push to \`main\` is built from the \`Dockerfile\` and deployed to ${app.url} within a couple of minutes.
The app must listen on port ${cfg.appPort} and answer \`GET /health\` with status 200, or the deploy is marked unhealthy.
`;
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// Plain-English reason for a failed request to the app's own address.
function describeFetchError(e) {
  const code = e?.cause?.code || e?.code || '';
  if (/CERT|SSL|TLS|SELF_SIGNED|ALTNAME/i.test(code)) return 'the HTTPS certificate is not issued yet';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'its web address does not resolve (check DNS)';
  if (code === 'ECONNREFUSED') return 'the server refused the connection';
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'it did not answer within 10 seconds';
  return e?.message || 'unknown error';
}

// Check 1: the app itself answers /health, reached directly on Coolify's
// internal network (the public address needs sign-in, so it can't be used here).
export function makeInternalCheck(cfg) {
  return async (app) => {
    const url = `http://${app.coolifyUuid}:${cfg.appPort}/health`;
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      if (res.status === 200) return { ok: true };
      return { ok: false, reason: `the app's /health answered ${res.status} instead of 200` };
    } catch (e) {
      const code = e?.cause?.code || '';
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { ok: false, reason: 'the app container isn\'t running yet' };
      if (code === 'ECONNREFUSED') return { ok: false, reason: `nothing is listening on port ${cfg.appPort} inside the app yet` };
      return { ok: false, reason: describeFetchError(e) };
    }
  };
}

// Check 2: the public address is protected. A visitor with no sign-in must be
// sent to App Factory's login, never shown the app. A public app (PUBLIC_APPS) shows
// itself to everyone, so for it the check asks the gate's own /_af/login instead: only
// App Factory's route answers that, so a redirect to sign-in proves the route is ours.
export function makeGateCheck(cfg) {
  const loginPrefix = `${cfg.publicUrl.replace(/\/$/, '')}/gate/login`;
  return async (app) => {
    try {
      const probe = isPublicApp(app, cfg) ? '/_af/login' : '/';
      const res = await fetch(`${app.url}${probe}`, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      const loc = res.headers.get('location') || '';
      if ((res.status === 302 || res.status === 303 || res.status === 307) && loc.startsWith(loginPrefix)) return { ok: true };
      if (res.status >= 200 && res.status < 300) return { ok: false, unprotected: true, reason: 'the public address showed the app WITHOUT asking for sign-in' };
      if (res.status === 404) return { ok: false, reason: 'the proxy has not picked up the app\'s protected route yet' };
      return { ok: false, reason: `the public address answered ${res.status}${loc ? ' → ' + loc : ''} instead of sending visitors to sign-in` };
    } catch (e) {
      return { ok: false, reason: describeFetchError(e) };
    }
  };
}

// Check 3: paths an admin has opened (no eWATER sign-in) are guarded by the app itself.
// Asked directly on Coolify's internal network, with no credentials: the app must not
// answer with a success. /.well-known is exempt, because it holds public metadata.
export function makeOpenCheck(cfg) {
  return async (app) => {
    const results = [];
    for (const p of app.open?.paths || []) {
      try {
        const res = await fetch(`http://${app.coolifyUuid}:${cfg.appPort}${p}`, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
        await res.body?.cancel().catch(() => {});
        const isPublic = p === '/.well-known' || p.startsWith('/.well-known/');
        results.push({ path: p, status: res.status, ok: isPublic || res.status < 200 || res.status >= 300 });
      } catch (e) {
        results.push({ path: p, ok: false, error: describeFetchError(e) });
      }
    }
    const exposed = results.find((r) => r.status && !r.ok);
    if (exposed) return { ok: false, exposed: true, results, reason: `${exposed.path} answered ${exposed.status} to a request with no credentials` };
    const down = results.find((r) => r.error);
    if (down) return { ok: false, results, reason: `couldn't check ${down.path}: ${down.error}` };
    return { ok: true, results };
  };
}

const ACTIVE = new Set(['queued', 'provisioning', 'building', 'checking']);
export const isActive = (app) => ACTIVE.has(app.status);

export function createProvisioner({
  cfg,
  github,
  coolify,
  registry,
  gate,
  guidance = null,
  limits = null,
  queue = null,
  log = console,
  onReady = null,
  checkInternal = makeInternalCheck(cfg),
  checkGate = makeGateCheck(cfg),
  checkOpen = makeOpenCheck(cfg),
  sleep = sleepMs,
  pollMs = 5000,
  buildTimeoutMs = 20 * 60 * 1000,
  healthTimeoutMs = 10 * 60 * 1000,
  now = () => Date.now(),
}) {
  const running = new Set();

  // The memory and CPU the app's plan gives it, as Coolify takes them. Null for people who
  // aren't on a plan: their apps keep APP_MEMORY_LIMIT, as before.
  function containerLimits(app) {
    const l = limits?.forApp(app);
    if (!l || l.kind !== 'plan' || !l.memoryMb) return null;
    return { limits_memory: `${l.memoryMb}m`, limits_memory_swap: `${l.memoryMb}m`, ...(l.cpus ? { limits_cpus: String(l.cpus) } : {}) };
  }
  const limitsRecord = (app, want) => ({ sig: JSON.stringify(want), memoryMb: limits.forApp(app).memoryMb, cpus: limits.forApp(app).cpus || null, at: new Date(now()).toISOString() });
  // How long this app's build may run.
  const buildLimitMs = (app) => {
    const l = limits?.forApp(app);
    return l?.kind === 'plan' && l.buildMinutes ? l.buildMinutes * 60000 : buildTimeoutMs;
  };

  // Wait for a free build slot. Returns the function that gives the slot back.
  async function buildSlot(app, save) {
    if (!queue) return () => {};
    let mine = true;
    const release = await queue.acquire({
      slug: app.slug,
      priority: limits?.forApp(app).priority ?? 0,
      onWait({ ahead, held }) {
        if (!mine) return;
        app.status = 'queued';
        app.checkNote = held ? `Waiting to build: ${held}` : ahead ? `Waiting to build: ${ahead} ahead in the queue` : null;
        save().catch(() => {});
      },
    });
    mine = false;
    return release;
  }

  // Wait for the newest Coolify deployment to finish. Starts one if none appears, or if asked to.
  async function waitForBuild(app, save, { forceStart }) {
    // The deployment for this build: the one we were told about, or else the newest one
    // created since this build started (so an older failed build isn't mistaken for it).
    const current = async () => {
      const r = await coolify.listDeployments(app.coolifyUuid);
      const list = Array.isArray(r) ? r : r?.deployments || [];
      if (app.deploymentUuid) return list.find((x) => x.deployment_uuid === app.deploymentUuid) || null;
      const since = app.buildStartedAt ? Date.parse(app.buildStartedAt) - 120000 : 0;
      return list.find((x) => !x.created_at || Date.parse(x.created_at) >= since) || null;
    };
    const start = async () => {
      const r = await coolify.redeploy(app.coolifyUuid);
      await limits?.countBuild(app);
      app.deploymentUuid = r?.deployment_uuid || null;
      app.buildStartedAt = new Date(now()).toISOString();
      await save();
    };

    if (forceStart) await start();
    const began = now();
    const limitMs = buildLimitMs(app);
    let startedOurselves = forceStart;
    for (;;) {
      const mine = await current();
      const status = String(mine?.status || '');
      if (mine && !app.deploymentUuid && mine.deployment_uuid) {
        app.deploymentUuid = mine.deployment_uuid;
        await save();
      }
      if (status === 'finished') return;
      if (status === 'failed' || status.startsWith('cancelled')) {
        app.needsRebuild = true;
        throw new Error(`The build ${status === 'failed' ? 'failed' : 'was cancelled'}. Open this app in Coolify → Deployments to see the log, fix the code (or ask Claude to), push, then tap Retry.`);
      }
      // No deployment showed up within a minute of creating the app: start one.
      if (!mine && !startedOurselves && now() - began > 60000) {
        await start();
        startedOurselves = true;
      }
      if (now() - began > limitMs) {
        // Stop it, so a stuck build doesn't hold the server's memory (or the queue).
        if (app.deploymentUuid) await coolify.cancelDeployment?.(app.deploymentUuid).catch(() => {});
        app.needsRebuild = true;
        throw new Error(`The build was still running after ${Math.round(limitMs / 60000)} minutes${limits?.forApp(app).kind === 'plan' ? ', the longest this plan allows,' : ''} and was stopped. Check the build log, then tap Retry.`);
      }
      await sleep(pollMs);
    }
  }

  // Wait until the app answers /health inside, and its public address demands sign-in.
  async function waitForChecks(app, save) {
    const began = now();
    let lastReason = '';
    let exitedSince = null;
    for (;;) {
      const inner = await checkInternal(app);
      const outer = inner.ok ? await checkGate(app) : null;
      let open = null;
      if (inner.ok && outer.ok) {
        // Open paths stay open only while the app itself turns away callers with no credentials.
        open = app.open?.paths?.length ? await checkOpen(app) : { ok: true };
        if (open.ok) {
          if (app.open?.closed) {
            app.open.closed = null;
            await save();
          }
          return;
        }
        if (open.exposed) {
          app.open.closed = open.reason;
          await save();
          throw new Error(`${open.reason}, so App Factory has closed this app's open paths; they need sign-in again. Make the app answer 401 there unless the caller sends valid credentials, push, then tap Retry.`);
        }
      }
      lastReason = !inner.ok ? inner.reason : !outer.ok ? outer.reason : open.reason;
      app.checkNote = `Waiting: ${lastReason}`;
      await save();

      // If the container has stopped for over a minute, it crashed: fail fast.
      try {
        const info = await coolify.getApp(app.coolifyUuid);
        const s = String(info?.status || '');
        if (s.startsWith('exited') || s.startsWith('restarting')) {
          exitedSince ??= now();
          if (now() - exitedSince > 60000) {
            throw new Error(`The build finished but the app keeps stopping (${s}). Open it in Coolify → Logs to see why, fix it, push, then tap Retry.`);
          }
        } else exitedSince = null;
      } catch (e) {
        if (e.message.startsWith('The build finished')) throw e;
      }

      if (now() - began > healthTimeoutMs) {
        const where = inner.ok ? `${app.url} isn't safely reachable` : `the app's /health isn't answering`;
        throw new Error(`The build finished, but after ${Math.round(healthTimeoutMs / 60000)} minutes ${where}: ${lastReason}. Tap Retry to check again.`);
      }
      await sleep(pollMs);
    }
  }

  // Make sure the only way in is the sign-in gate: no Coolify address, plus our route file.
  async function secure(app, save) {
    // Never take away an app's old address until its protected route can actually work.
    const ready = await gate.proxyFolderReady();
    if (ready !== true) throw new Error(`App Factory can't put the sign-in gate in front of this app yet: ${ready}. See the Admin page.`);
    let rebuild = false;
    if (!app.steps.privateContainer) {
      // Apps made before the gate existed: give the container a fixed name and turn off previews.
      await coolify.updateApp(app.coolifyUuid, { is_consistent_container_name_enabled: true, is_preview_deployments_enabled: false });
      app.steps.privateContainer = true;
      rebuild = true;
    }
    await gate.writeRoute(app);
    const info = await coolify.getApp(app.coolifyUuid);
    // The plan's memory and CPU, set again whenever the plan (or its limits) has changed.
    const want = containerLimits(app);
    if (want && app.limits?.sig !== JSON.stringify(want)) {
      const same = String(info?.limits_memory || '') === want.limits_memory && (!want.limits_cpus || String(info?.limits_cpus || '') === want.limits_cpus);
      if (!same) {
        await coolify.updateApp(app.coolifyUuid, want);
        rebuild = true;
      }
      app.limits = limitsRecord(app, want);
    }
    if (String(info?.fqdn || '').trim()) {
      log.info?.(`[gate] ${app.slug} had a public Coolify address (${info.fqdn}); removing it`);
      await coolify.clearDomains(app.coolifyUuid);
      rebuild = true;
    }
    app.steps.gated = true;
    // Apps made before identity signing: give them their secret (restarts them once).
    if (!app.steps.identity) {
      await coolify.setEnv(app.coolifyUuid, 'AF_IDENTITY_SECRET', appIdentitySecret(cfg, app.slug));
      app.steps.identity = true;
      rebuild = true;
    }
    await save();
    return rebuild;
  }

  async function run(app, { rebuild = false, resume: resuming = false } = {}) {
    if (running.has(app.slug)) return app;
    // A paused app (its owner's plan ended) stays stopped until the plan is back.
    if (app.suspended && !resuming) return app;
    running.add(app.slug);
    const owner = cfg.githubOwner;
    const save = () => registry.put(app);
    app.steps = { repo: false, brief: false, collaborator: false, coolify: false, privateContainer: false, gated: false, built: false, healthy: false, ...app.steps };
    try {
      app.error = null;
      app.checkNote = null;
      if (!app.steps.coolify) {
        app.status = 'provisioning';
        await save();
      }

      if (!app.steps.repo) {
        const existing = await github.getRepo(owner, app.repo);
        if (existing) {
          // Only adopt a repo we made on an earlier, interrupted attempt.
          if (!String(existing.description || '').includes('[app-factory]')) {
            throw new Error(`A repo called ${owner}/${app.repo} already exists. Pick another name.`);
          }
        } else {
          await github.createFromTemplate({
            owner,
            name: app.repo,
            description: `${app.name} — ${app.url} [app-factory]`,
          });
        }
        await github.waitForBranch(owner, app.repo, 'main');
        app.steps.repo = true;
        await save();
      }

      if (!app.steps.brief) {
        await github.putFile(owner, app.repo, 'APP.md', appBrief(app, cfg), 'Add APP.md brief from App Factory');
        // eWATER's rules for every app, as they stand today (none if the admins have set none).
        const rules = guidance ? await guidance.combined() : '';
        if (rules) await github.putFile(owner, app.repo, 'GUARDRAILS.md', rules, `Add ${cfg.orgName || 'eWATER'} guardrails from App Factory`);
        app.steps.brief = true;
        await save();
      }

      if (app.githubUser && !app.steps.collaborator) {
        await github.addCollaborator(owner, app.repo, app.githubUser);
        app.steps.collaborator = true;
        await save();
      }

      let forceStart = rebuild || !!app.needsRebuild;
      if (!app.coolifyUuid) {
        // Created without building, so its identity secret is in place for the first build.
        const created = await coolify.createApp({
          name: app.slug,
          description: `${app.name} (by ${app.createdBy}, App Factory)`,
          repoFullName: `${owner}/${app.repo}`,
          deployNow: false,
          limits: containerLimits(app),
        });
        if (containerLimits(app)) app.limits = limitsRecord(app, containerLimits(app));
        app.coolifyUuid = created.uuid;
        app.deploymentUuid = null;
        app.steps.coolify = true;
        app.steps.privateContainer = true; // created with a fixed name and no public address
        await save();
        await coolify.setEnv(app.coolifyUuid, 'AF_IDENTITY_SECRET', appIdentitySecret(cfg, app.slug));
        app.steps.identity = true;
        forceStart = true;
        await save();
      }

      // Every run re-checks the protection, so a public address added later is removed again.
      app.status = app.steps.built ? 'checking' : 'building';
      await save();
      if (await secure(app, save)) forceStart = true;

      if (forceStart || !app.steps.built) {
        // One build at a time (MAX_CONCURRENT_BUILDS): the rest wait their turn.
        const release = await buildSlot(app, save);
        try {
          app.status = 'building';
          app.checkNote = null;
          app.steps.built = false;
          app.steps.healthy = false;
          await save();
          await waitForBuild(app, save, { forceStart });
          app.needsRebuild = false;
          app.steps.built = true;
          await save();
        } finally {
          release();
        }
      }

      app.status = 'checking';
      app.steps.healthy = false;
      await save();
      await waitForChecks(app, save);
      app.steps.healthy = true;
      app.checkNote = null;
      app.status = 'ready';
      delete app.asleep; // it has just been started
      app.readyAt = new Date(now()).toISOString();
      await save();
      log.info?.(`[provision] ${app.slug} ready`);
      // After this run has finished, so what it starts (a rebuild for storage) can run.
      if (onReady) setTimeout(() => Promise.resolve(onReady(app)).catch((e) => log.error?.(`[provision] ${app.slug} after setup: ${e.message}`)), 0);
    } catch (e) {
      app.status = 'failed';
      app.error = e.message;
      await save();
      log.error?.(`[provision] ${app.slug} failed: ${e.message}`);
    } finally {
      running.delete(app.slug);
    }
    return app;
  }

  // Pick up apps that were mid-setup when App Factory restarted.
  async function resume() {
    for (const app of await registry.all()) {
      // APPS_DOMAIN changed (e.g. moving to a real domain): give the app its new address
      // and rewrite its protected route.
      const want = appUrl(cfg, app.slug);
      if (app.url !== want) {
        log.info?.(`[provision] ${app.slug}: address ${app.url} -> ${want}`);
        app.url = want;
        app.steps = { ...app.steps, gated: false, healthy: false };
        if (app.status === 'ready') app.status = 'checking';
        await registry.put(app);
      }
      // Also protect and re-check apps made before the sign-in gate existed.
      if (isActive(app) || (app.coolifyUuid && (!app.steps?.gated || !app.steps?.identity))) run(app);
    }
  }

  function newApp({ slug, name, description, githubUser, user }) {
    return {
      slug,
      name: name || slug,
      description: description || '',
      repo: slug,
      repoUrl: `https://github.com/${cfg.githubOwner}/${slug}`,
      url: appUrl(cfg, slug),
      githubUser: githubUser || '',
      createdBy: user.email,
      createdAt: new Date().toISOString(),
      coolifyUuid: null,
      status: 'queued',
      error: null,
      steps: { repo: false, brief: false, collaborator: false, coolify: false, privateContainer: false, gated: false, built: false, healthy: false },
    };
  }

  // Do the app's memory and CPU in Coolify still match its owner's plan?
  const limitsDrift = (app) => {
    const want = containerLimits(app);
    return !!want && app.limits?.sig !== JSON.stringify(want);
  };

  return { run, resume, newApp, isRunning: (slug) => running.has(slug), checkOpen, limitsDrift, checkInternal };
}
