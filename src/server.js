import http from 'node:http';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig, missingSettings, emailAllowed, emailInvited } from './config.js';
import { createBilling } from './billing.js';
import { sign, unsign, parseCookies, cookie, csrfToken, randomId } from './session.js';
import { createActivity } from './activity.js';
import { createGoogleAuth } from './auth.js';
import { createGitHub } from './github.js';
import { createCoolify } from './coolify.js';
import { createRegistry } from './registry.js';
import { createProvisioner, toSlug, validateSlug, isActive } from './provision.js';
import { messagesPage, secretsPage, helpPage, loginPage, homePage, adminPage, showPayments, usersPage, errorPage, nativeLoginPage, connectPage, guidancePage, setBrand, plansPage, planName, planPrice, landingPage, limitsPage, legalPage, acceptPage, healthParts } from './views.js';
import { createLimits, FIELDS } from './limits.js';
import { createTickets, KINDS as REQUEST_KINDS, STATUSES as REQUEST_STATUSES } from './tickets.js';
import { createBuildQueue } from './queue.js';
import { createBadge } from './badge.js';
import { createService } from './service.js';
import { createGate, safePath, parseOpenPaths, parseAccess, canOpen, openToAll, parseDomain } from './gate.js';
import { createEditors } from './editors.js';
import { createGithubOAuth } from './github-oauth.js';
import { createReview } from './review.js';
import { createDatabases } from './databases.js';
import { createOAuth } from './oauth.js';
import { createConnector, ENV_NAME, ENV_RESERVED } from './mcp.js';
import { scanSecretUse } from './secretscan.js';
import { createGuidance } from './guidance.js';
import { createAppFetch } from './appfetch.js';
import { createMailer } from './mailer.js';
import { createDiscussions } from './discussions.js';
import { createDomains } from './domains.js';
import { createPayments } from './payments.js';
import { createAndroid, MAX_APK_BYTES } from './android.js';
import { VERSION } from './version.js';
import { createHealth, forPerson, limitToMb } from './health.js';
import { isDoc, hasAccepted, TERMS_VERSION, securityTxt, legalDetails } from './legal.js';

const SESSION_COOKIE = 'af_session';
const STARTED_AT = new Date().toISOString();
const LOGIN_COOKIE = 'af_login';
const REF_COOKIE = 'af_ref';
const REF_RE = /^[a-z0-9-]{1,48}$/;
const SESSION_HOURS = 12;

async function readForm(req, limit = 32 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Form too large'), { status: 413 });
    chunks.push(c);
  }
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
}

async function readBody(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBytes(req, limit) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
}

export function createApp(cfg = loadConfig(), deps = {}) {
  setBrand(cfg);
  const github = deps.github || createGitHub(cfg);
  const coolify = deps.coolify || createCoolify(cfg);
  const registry = deps.registry || createRegistry(cfg.dataDir);
  const activity = deps.activity || createActivity(cfg.dataDir, { log: deps.log || console });
  // Paid plans: members on a live plan pass every sign-in check (website, gate, connector),
  // and with plans on anyone Google has verified may sign in to choose one.
  const billing = deps.billing || createBilling({ cfg, registry, log: deps.log || console, ...(deps.stripeFetch ? { fetchImpl: deps.stripeFetch } : {}) });
  cfg.isMember = (email) => billing.isMember(email);
  cfg.allowGuests = billing.enabled();
  billing.refresh().catch(() => {});
  // People an owner has added to an app may sign in too: to the apps shared with them,
  // without being able to make their own until they choose a plan.
  cfg.isShared = (email) => !!registry.isShared?.(email);
  registry.refresh?.().catch(() => {});
  const mailer = deps.mailer || createMailer({ cfg, log: deps.log || console, ...(deps.mailFetch ? { fetchImpl: deps.mailFetch } : {}) });
  // Requests from the "Get help" button and from customers' AIs (src/tickets.js).
  const tickets = deps.tickets || createTickets({ cfg, log: deps.log || console });
  // Messages between an app's owner and editors (src/discussions.js).
  const discussions = createDiscussions({ cfg });
  const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || '';
  // Who hears about a new request: SUPPORT_EMAIL, else the admins.
  const helpInbox = () => cfg.supportEmail || cfg.adminEmails[0] || '';
  async function tellAdmins(t, text, again = false) {
    const to = helpInbox();
    if (!to) return;
    try {
      await mailer.notify(to, `[${t.id}] ${again ? 'New message on' : REQUEST_KINDS[t.kind]}: ${t.subject}`, [
        `From ${t.email}${t.name ? ` (${t.name})` : ''}${t.plan ? `, ${t.plan} plan` : ''}${t.app ? `, about the app ${t.app}` : ''}.`,
        text,
        'Handle it from your AI: ask it to "list my App Factory requests" (list_requests on the App Factory connector).',
      ]);
    } catch (e) { (deps.log || console).error?.(`[help] ${e.message}`); }
  }
  async function tellCustomer(t, text, closed) {
    try {
      const signsIn = t.source === 'connector' || !!t.plan || emailAllowed(cfg, t.email) || billing.isMember(t.email);
      await mailer.notify(t.email, `Re: ${t.id} ${t.subject}`, [
        text,
        closed ? 'We have marked this request as done.' : '',
        signsIn ? `To reply, open App Factory (${cfg.publicUrl}) and tap Get help: your requests are listed there.` : cfg.supportEmail ? `To reply, write to ${cfg.supportEmail} and quote ${t.id}.` : '',
      ].filter(Boolean));
    } catch (e) { (deps.log || console).error?.(`[help] ${e.message}`); }
  }
  // The apps a person owns or edits, for "Which app?".
  const helpAppsOf = async (email) => (await registry.all()).filter((a) => a.createdBy === email || (a.editors || []).some((e) => e.email === email));
  const google = deps.google || createGoogleAuth(cfg);
  // What each plan may use, the build queue, and the "Built with" line (src/limits.js).
  const limits = deps.limits || createLimits({ cfg, billing, registry, log: deps.log || console, ...(deps.host ? { host: deps.host } : {}) });
  billing.onReferral = (ref) => limits.countRef(ref, 'signups');
  const queue = deps.queue || createBuildQueue({
    max: cfg.maxConcurrentBuilds,
    log: deps.log || console,
    // Hold a build back while the server is short of memory or disk.
    async canStart() {
      if (!billing.enabled()) return null;
      const c = await limits.capacity();
      if (c.diskLow) return `the server has only ${c.host.diskFreeGb} GB of disk free`;
      if (c.host.availableMb < cfg.buildMinFreeMb) return 'the server is busy';
      return null;
    },
  });
  let service;
  const gate = deps.gate || createGate({
    cfg, registry, log: deps.log || console,
    wantsBadge: (app) => billing.enabled() && !!limits.forApp(app).badge,
    hooks: {
      seen: (app) => limits.seen(app),
      over: (app) => billing.enabled() && limits.overRequests(app),
      wake: (app) => { service?.wake(app).catch(() => {}); },
      allowsDomain: (app) => !!limits.forApp(app).customDomains,
    },
  });
  const badge = createBadge({ cfg, registry, limits, log: deps.log || console, ...(deps.appAddress ? { address: (app) => { const u = new URL(deps.appAddress(app)); return { host: u.hostname, port: Number(u.port) }; } } : {}) });
  let review;
  const editors = createEditors({ cfg, github, registry, log: deps.log || console, onAccess: (app, login) => review?.ensureBranch(app, login) });
  const ghOAuth = deps.ghOAuth || createGithubOAuth(cfg);
  const GH_COOKIE = 'af_gh';
  const guidance = deps.guidance || createGuidance({ cfg, log: deps.log || console, ...(deps.guidanceClone ? { clone: deps.guidanceClone } : {}) });
  const provisioner = deps.provisioner || createProvisioner({ onReady: (app) => ops.applyPendingSetup(app), cfg, github, coolify, registry, gate, guidance, limits, queue, log: deps.log || console, ...deps.provisionerOptions });
  review = createReview({ cfg, github, coolify, registry, provisioner, log: deps.log || console });
  const databases = deps.databases || createDatabases({ cfg, coolify, ...(deps.databaseConnect ? { connect: deps.databaseConnect } : {}) });
  service = createService({ cfg, registry, billing, limits, coolify, databases, github, provisioner, gate, queue, mailer, review, log: deps.log || console });
  const oauth = deps.oauth || createOAuth({ cfg });
  // Own domain names, bought through Cloudflare and paid for yearly on top of the plan.
  const domains = deps.domains || createDomains({ cfg, registry, billing, gate, limits, log: deps.log || console, ...(deps.cloudflareFetch ? { fetchImpl: deps.cloudflareFetch } : {}), ...deps.domainOptions });
  billing.onDomain?.((sub) => domains.onSubscription(sub));
  // Android apps, built on a DigitalOcean droplet that exists only while builds run.
  const appFetch = createAppFetch({ cfg, ...(deps.appAddress ? { address: deps.appAddress } : {}), ...(deps.appFetchTimeoutMs ? { timeoutMs: deps.appFetchTimeoutMs } : {}) });
  const android = deps.android || createAndroid({ cfg, registry, limits, gate, github, appFetch, log: deps.log || console, ...(deps.oceanFetch ? { fetchImpl: deps.oceanFetch } : {}), ...deps.androidOptions });
  const secure = cfg.publicUrl.startsWith('https://');
  const secret = cfg.sessionSecret;

  // The signed-in person, re-checked against the invite list and plans on every request,
  // so someone removed (or whose plan ended) is out at once. With plans on, someone who
  // isn't let in is a guest: they can see the plans and pay, nothing else.
  function currentUser(req) {
    const s = unsign(secret, parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!s?.email) return null;
    const isAdmin = cfg.adminEmails.includes(s.email);
    const allowed = isAdmin || emailAllowed(cfg, s.email);
    if (!allowed && !billing.enabled()) return null;
    return { ...s, isAdmin, guest: !allowed, csrf: csrfToken(secret, s.sid) };
  }
  // How many apps this person may own: no limit for admins, MAX_APPS_PER_USER for invited
  // people, the plan's limit for paying members.
  // (The plan's own number comes from src/limits.js: built in for Starter and Pro,
  // changeable on /admin/limits.)
  // The free plan has ended: they can look and upgrade, but nothing can be changed.
  const payments = createPayments({
    cfg, registry, limits, coolify, log: deps.log || console,
    ops: { wake: (a) => ops.wake(a), redeploy: (a) => ops.redeploy(a) },
    onChange: ({ forEveryone }) => showPayments(forEveryone),
    ...(deps.paymentsFetch ? { fetchImpl: deps.paymentsFetch } : {}), ...(deps.paymentsAppFetch ? { appFetch: deps.paymentsAppFetch } : {}),
  });
  const isReadOnly = (email) => !cfg.adminEmails.includes(String(email || '').toLowerCase()) && !!limits.forEmail(email).readOnly;
  const READ_ONLY_MSG = 'Your free plan has ended, so changes are switched off. Your app stays online. Upgrade to change it again.';
  const maxApps = (user) => (user.isAdmin ? null : limits.forEmail(user.email).apps);
  // Plans as the pages show them: the price from Stripe, the allowances from the limits.
  const shownPlans = async () => (await billing.publicPlans()).map((p) => ({ ...p, limits: limits.ofPlan(p.id), maxApps: limits.ofPlan(p.id).apps ?? p.maxApps }));
  // The free month, as the pages show it: how long, what it allows, and what it becomes.
  const trialShown = async (email) => {
    if (!billing.trialOffered() || (email && !(await billing.trialAllowed(email)))) return null;
    const starter = (await shownPlans().catch(() => [])).find((p) => p.id === 'starter') || null;
    return { days: billing.trialDays(), limits: limits.ofPlan('trial'), then: starter };
  };
  // A share code that doesn't give the person's email away.
  const refCodeOf = (email) => `u-${crypto.createHmac('sha256', secret).update(`ref:${String(email).toLowerCase()}`).digest('hex').slice(0, 10)}`;
  const onPlan = (email) => billing.enabled() && limits.forEmail(email).kind === 'plan';

  function send(res, status, html, headers = {}) {
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      ...headers,
    });
    res.end(html);
  }
  const redirect = (res, to, headers = {}) => {
    res.writeHead(303, { location: to, ...headers });
    res.end();
  };
  const sendError = (res, user, title, message, status) => {
    const e = errorPage({ user, title, message, status });
    send(res, e.status, e.html);
  };

  // The health monitor, for admins and Pro customers.
  const health = deps.health || createHealth({ cfg, registry, coolify, queue, limitMb: (a) => limits.forApp(a).memoryMb ?? limitToMb(cfg.appMemoryLimit), log: deps.log || console, ...deps.healthOptions });
  const seesHealth = (user) => user.isAdmin || (billing.enabled() && billing.planOf(user.email)?.id === 'pro');

  // Everyone who has it sees the whole factory's totals; only admins see every name.
  const healthFor = async (user, visible) => forPerson(await health.view(), visible, await registry.all(), (a) => user.isAdmin || a.createdBy === user.email);

  async function liveStatuses(apps) {
    const out = {};
    await Promise.all(
      apps.filter((a) => a.coolifyUuid).map(async (a) => {
        try {
          out[a.slug] = await withTimeout(coolify.getApp(a.coolifyUuid), 3000);
        } catch {
          out[a.slug] = null;
        }
      }),
    );
    return out;
  }

  // Who sees an app in the list, its details and its owner's address (website and connector).
  // Among colleagues: everyone, unless its owner has limited who can open it. Where App
  // Factory sells plans the others are strangers, so only its owner, its editors, people it
  // was shared with by name, and admins. This is not who can open it: a public app still
  // opens for anyone with the link (canOpen, in src/gate.js).
  const canSee = (app, user) => user.isAdmin || editors.canEdit(app, user)
    || (openToAll(app) ? !billing.enabled() : canOpen(app, user.email));
  // Who decides what goes live (review on/off, approving a change): the owner or an admin,
  // but for an app with limited access the owner alone. An admin can open such an app to
  // debug it, without being able to publish to it.
  const canPublish = (app, user) => (openToAll(app) ? editors.canManage(app, user) : editors.isOwner(app, user));

  // What the owner sees after adding people: who was emailed, and who still needs telling.
  function inviteNotice(app, { sent, notSent }, what) {
    const list = (a) => a.join(', ');
    const where = what === 'edit' ? `${cfg.publicUrl} (they sign in with Google using that address)` : `https://${app.slug}.${cfg.appsDomain}`;
    const parts = [];
    if (sent.length) parts.push(`${app.name}: we've emailed ${list(sent)} with how to ${what === 'edit' ? 'sign in and change it with Claude' : 'open it'}.`);
    if (notSent.length) parts.push(`${sent.length ? '' : `${app.name}: `}${list(notSent)} ${notSent.length === 1 ? 'has' : 'have'} been added, but ${mailer.enabled() ? "we couldn't email them" : "emails aren't switched on yet"}. Send them this link: ${where}`);
    return parts.join(' ');
  }

  async function renderHome(res, user, { error, form, status = 200, notice, domainSearch = null } = {}) {
    const apps = (await registry.all()).filter((a) => canSee(a, user));
    const live = await liveStatuses(apps.filter((a) => a.status === 'ready'));
    const profile = (await registry.getUser(user.email)) || {};
    const waiting = profile.githubUser ? [] : await editors.waitingFor(user);
    const perms = isReadOnly(user.email) ? { canEdit: () => false, canManage: () => false } : { canEdit: (a) => editors.canEdit(a, user), canManage: (a) => editors.canManage(a, user) };
    // Changes waiting for review, for apps this person can work on.
    const reviews = {};
    await Promise.all(
      apps.filter((a) => a.review?.enabled && perms.canEdit(a)).map(async (a) => {
        try {
          reviews[a.slug] = await withTimeout(review.candidates(a), 8000);
        } catch (e) {
          reviews[a.slug] = { error: e.message };
        }
      }),
    );
    // Messages between the people who work on each app. Someone whose free plan has ended
    // can still read them, so this doesn't go by perms.
    const messages = {};
    await Promise.all(apps.filter((a) => a.steps?.repo && editors.canEdit(a, user)).map(async (a) => {
      try { messages[a.slug] = await ops.messages.counts(a, user); } catch (e) { (deps.log || console).error?.(`[messages] ${a.slug}: ${e.message}`); }
    }));
    const connectorInfo = { url: oauth.resource, connections: await oauth.connections(user.email) };
    const own = billing.enabled() && !emailInvited(cfg, user.email) ? billing.planOf(user.email) : null;
    const free = own?.id === 'trial' ? billing.freeStatus(user.email) : null;
    const plan = !user.isAdmin && !emailInvited(cfg, user.email) && (own || profile.subscription?.status) ? { ...(own || {}), status: profile.subscription?.status || null, max: maxApps(user), trialEnd: own?.id === 'trial' ? profile.subscription?.trialEnd || null : null, free } : null;
    const readOnly = isReadOnly(user.email);
    // Added to someone's app but no plan: show what a plan gives instead of "Create app".
    const upsell = maxApps(user) === 0 ? { plans: billing.enabled() ? await shownPlans().catch(() => []) : [], site: cfg.marketingHost ? `https://${cfg.marketingHost}` : '' } : null;
    await limits.ready;
    const allowance = onPlan(user.email) ? { ...limits.forEmail(user.email), buildsToday: limits.buildsToday(user.email) } : null;
    const domainInfo = domains.enabled() ? { mayBuy: (a) => domains.mayBuy(a, user), current: (a) => domains.current(a), search: domainSearch } : null;
    await android.ready;
    const androidInfo = android.enabled() ? { status: (a) => android.status(a), refusal: (a) => android.refusal(a) } : null;
    const paymentsInfo = {};
    if (payments.enabled()) for (const a of apps.filter((x) => editors.canManage(x, user))) paymentsInfo[a.slug] = await payments.status(a);
    const healthView = seesHealth(user) ? await healthFor(user, apps) : null;
    send(res, status, homePage({ messages, health: healthView, androidInfo, paymentsInfo, myTickets: tickets.list({ status: 'all', email: user.email, limit: 10 }), domainInfo, isOver: (a) => billing.enabled() && limits.overRequests(a), refCode: cfg.publicApps ? refCodeOf(user.email) : '', limitsOf: (a) => limits.forApp(a), allowance, upsell, user, cfg, apps, live, error, notice, form: { githubUser: profile.githubUser, ...form }, missing: missingSettings(cfg), profile, waiting, perms, reviews, storageReady: databases.configured(), connector: connectorInfo, plan, readOnly }));
  }

  // The actions behind the website's buttons, shared with the connector (src/mcp.js).
  // Each returns { error } with a message for the person, or the result.
  // Who an app's messages are for: its owner and its editors.
  const members = (app) => [app.createdBy, ...(app.editors || []).map((e) => e.email)].map((e) => String(e).toLowerCase());
  // Emails people about a message. In the background: a slow email never holds up the sender.
  function emailMessage(app, m, to) {
    (async () => {
      if (!mailer.enabled?.()) return;
      const url = `${cfg.publicUrl}/apps/${app.slug}/messages`;
      const quote = m.text.length > 300 ? `${m.text.slice(0, 300)}…` : m.text;
      const subject = m.event === 'rejected' ? `Your change to ${app.name} was turned down` : `${m.name} sent a message about ${app.name}`;
      const lines = m.event === 'rejected'
        ? [`${m.name} turned down your change to ${app.name}.${quote ? ' The reason:' : ''}`, ...(quote ? [quote] : []), 'Your work is kept, so it can be brought back.']
        : [`${m.name} wrote${m.branch ? ` about the change on ${m.branch}` : ''}:`, quote];
      for (const email of to) {
        // Only people who have joined: being added to an app isn't a way to be sent mail.
        if (!(await ops.termsOk(email))) continue;
        await mailer.notify(email, subject, [...lines, `Read and reply: ${url}`, `Or ask your AI: "Show me the messages on ${app.slug}".`]);
      }
    })().catch((e) => (deps.log || console).error?.(`[messages] ${app.slug}: ${e.message}`));
  }

  const ops = {
    // Messages between the people who work on an app. Callers have checked canEdit.
    messages: {
      async post(app, user, { text, branch, via }) {
        const b = String(branch || '').trim() || null;
        if (b) {
          if (!app.review?.enabled) return { error: `Review isn't on for ${app.name}, so there are no waiting changes to comment on. Send the message to the app's board instead.` };
          if (!/^[A-Za-z0-9._/-]{1,100}$/.test(b) || b.includes('..') || /^(rescued|rejected)\//.test(b) || !(await github.branchSha(cfg.githubOwner, app.repo, b))) return { error: `There is no waiting change called "${b.slice(0, 100)}".` };
        }
        const r = await discussions.post(app, user, { text, branch: b, via });
        if (r.error) return r;
        // Admins who have joined in hear the answers too.
        const joined = (await discussions.read(app, user.email)).messages.map((m) => m.by).filter((e) => cfg.adminEmails.includes(e));
        emailMessage(app, r.message, await discussions.toEmail(app, r.message, [...members(app), ...joined]));
        return r;
      },
      read: (app, user, opts) => discussions.read(app, user.email, opts),
      thread: (app, branch) => discussions.thread(app, branch),
      // An admin who isn't one of the app's people isn't told about its messages.
      async counts(app, user) {
        const c = await discussions.counts(app, user.email);
        return members(app).includes(user.email.toLowerCase()) ? c : { ...c, unread: 0 };
      },
      async rejected(app, user, branch, reason) {
        const m = await discussions.rejected(app, user, branch, reason);
        const to = [];
        for (const email of members(app)) {
          const person = await registry.getUser(email);
          const login = person?.verified && person.githubUser ? person.githubUser : email.split('@')[0].replace(/[^a-z0-9-]/gi, '-');
          if (email !== m.by && review.personalBranch(login) === branch) to.push(email);
        }
        emailMessage(app, m, to);
      },
      combined: (app, user, branch, into) => discussions.combined(app, user, branch, into),
      // `done` resolves to true once the change is live (see review.approve).
      approved(app, user, branch, done) {
        done.then((live) => live && discussions.published(app, user, branch))
          .catch((e) => (deps.log || console).error?.(`[review] ${app.slug}: ${e.message}`));
      },
    },
    // Requests: customers' AIs file them (send_feedback); admins' AIs handle them.
    requests: {
      kinds: REQUEST_KINDS,
      statuses: REQUEST_STATUSES,
      counts: () => tickets.counts(),
      async file(user, { kind, message, app }) {
        const mineApps = await helpAppsOf(user.email);
        const r = await tickets.add({ kind, email: user.email, name: user.name, app: mineApps.some((a) => a.slug === app) ? app : null, text: message, plan: billing.enabled() ? billing.planOf(user.email)?.id || null : null, source: 'connector', ip: `ai:${user.email}` });
        if (r.ticket) tellAdmins(r.ticket, r.ticket.messages[0].text);
        return r;
      },
      list: (q) => tickets.list(q),
      get: (id) => tickets.get(id),
      // The person and app behind a request, so the admin's AI can act on it.
      async context(t) {
        const person = await registry.getUser(t.email);
        const l = limits.forEmail(t.email);
        const out = { requester: { email: t.email, plan: l.plan || l.kind, apps_owned: (await registry.all()).filter((a) => a.createdBy === t.email).length, subscription_status: person?.subscription?.status || null } };
        const app = t.app ? await registry.get(t.app) : null;
        if (app) out.app = { app: app.slug, url: app.url, state: app.status, error: app.error || null, asleep: !!app.asleep, paused: app.suspended?.reason || null, database_read_only: !!app.quota?.storageOver, over_month_requests: billing.enabled() && limits.overRequests(app) };
        return out;
      },
      async reply(user, id, text, close) {
        const r = await tickets.reply(id, { text, by: user.email, close });
        if (r.ticket) await tellCustomer(r.ticket, r.ticket.messages.at(-1).text, close);
        return r;
      },
      note: (user, id, text) => tickets.reply(id, { text, by: user.email, note: true }),
      setStatus: (id, status) => tickets.setStatus(id, status),
    },
    // The connector works only for people who have agreed to the Terms (where they apply).
    // The plans that would give this person more than they have now, each with the link that
    // buys it: for their AI to hand over when a limit stops it. null: not on plans at all.
    async upgradeOptions(email) {
      const l = limits.forEmail(email);
      if (!billing.enabled() || l.kind === 'admin' || l.kind === 'invited') return null;
      const paid = l.kind === 'plan' && l.plan !== 'trial' ? l : null;
      const link = (id) => `${cfg.publicUrl}/billing/start?plan=${encodeURIComponent(id)}`;
      const plans = (await withTimeout(shownPlans(), 8000).catch(() => []))
        .filter((x) => x.id !== paid?.plan && (!paid || (x.limits.priority ?? 0) > (paid.priority ?? 0)))
        .map((x) => ({ plan: x.id, name: planName(x), price: planPrice(x), limits: x.limits, link: link(x.id) }));
      return {
        current: l.plan || null,
        free: billing.freeStatus(email),
        freeOffer: l.kind === 'none' && (await billing.trialAllowed(email)) ? { days: billing.trialDays(), link: link('trial') } : null,
        plans,
        all: `${cfg.publicUrl}/plans`,
      };
    },
    termsOk: async (email) => !cfg.requireTerms || hasAccepted(await registry.getUser(email)),
    // For get_factory_status: the setup checks an admin would read on /admin.
    async factoryChecks() {
      const gateReady = await gate.proxyFolderReady();
      const storage = await databases.status().catch((e) => ({ ok: false, error: e.message }));
      const dom = await domains.status().catch((e) => ({ on: true, error: e.message }));
      const droid = await android.overview().catch((e) => ({ on: true, error: e.message }));
      return {
        android_builds: !droid.on ? `off: ${droid.why}` : droid,
        missing_settings: missingSettings(cfg),
        sign_in_gate: gateReady === true ? 'connected' : String(gateReady),
        shared_storage: storage.ok ? 'connected' : (storage.error || storage.reason || 'not set up'),
        buying_domains: !dom.on ? `off: ${dom.why}` : dom.error ? `error: ${dom.error}` : { mode: dom.sandbox ? 'test (Cloudflare\'s test registrar)' : 'live', currency: dom.currency || null, server_ip: dom.ip || null, registered_in_cloudflare: dom.registered ?? null, apps: (dom.apps || []).map((a) => ({ app: a.slug, domain: a.name, status: a.status, certificate: a.certificate, ...(a.error ? { error: a.error } : {}), ...(a.refundDue ? { refund_due: a.by } : {}) })) },
      };
    },
    maxApps,
    create: tryCreate,
    redeploy(app) {
      if (!app.coolifyUuid) return { error: `${app.name} has to finish setting up first.` };
      if (provisioner.isRunning(app.slug)) return { error: `${app.name}: a build or check is already running. Try again when it has finished.` };
      if (app.suspended) return { error: `${app.name} is paused: ${app.suspended.reason}. It starts again when the owner has a plan.` };
      const over = limits.buildRefusal(app);
      if (over) return { error: `${app.name}: ${over}`, upgrade: true };
      provisioner.run(app, { rebuild: true }); // rebuilds, then re-checks before marking it live
      return {};
    },
    // A secret asked for from the app's card. The owner enters the value there; it goes
    // straight to Coolify and is never kept in the registry or the log.
    async requestSecret(app, user, name, reason) {
      const key = String(name || '').trim();
      if (!ENV_NAME.test(key)) return { error: 'A secret\'s name is upper-case letters, digits and underscores, starting with a letter.' };
      if (ENV_RESERVED(key)) return { error: `${key} is set by App Factory and can't be changed here.` };
      const list = (app.secretRequests || []).filter((r) => r.name !== key);
      list.push({ name: key, reason: String(reason || '').slice(0, 300), by: user.email, at: new Date().toISOString() });
      app.secretRequests = list.slice(-20);
      await registry.put(app);
      return { name: key };
    },
    // Save every secret in `entries` ({ NAME: value }) in one go, then restart the app once.
    // Nothing is saved unless every name and value is acceptable.
    async setSecrets(app, user, entries) {
      if (!app.coolifyUuid) return { error: `${app.name} has to finish setting up first.` };
      const list = Object.entries(entries || {}).map(([n, v]) => [String(n || '').trim(), v]);
      if (!list.length) return { error: 'Type a value for at least one secret.' };
      for (const [key, value] of list) {
        if (!ENV_NAME.test(key)) return { error: 'A secret\'s name is upper-case letters, digits and underscores, starting with a letter, e.g. STRIPE_API_KEY.' };
        if (ENV_RESERVED(key)) return { error: `${key} is set by App Factory and can't be changed here.` };
        if (typeof value !== 'string' || !value || value.length > 8000 || /[\x00\r\n]/.test(value)) return { error: `The value for ${key} must be one line of text, up to 8,000 characters.` };
      }
      for (const [key, value] of list) await coolify.setEnv(app.coolifyUuid, key, value);
      const keys = list.map(([k]) => k);
      if ((app.secretRequests || []).some((r) => keys.includes(r.name))) {
        app.secretRequests = app.secretRequests.filter((r) => !keys.includes(r.name));
        await registry.put(app);
      }
      (deps.log || console).info?.(`[secrets] ${user.email} set ${keys.join(', ')} on ${app.slug}`);
      const r = ops.redeploy(app);
      return { keys, key: keys[0], restarting: !r.error };
    },
    setSecret(app, user, name, value) {
      return ops.setSecrets(app, user, { [String(name || '').trim()]: value });
    },
    // Every secret on the app, with whether its code mentions it. A secret is only called
    // unused when the whole repo was checked; if that isn't possible it is "unknown".
    async secretsOverview(app) {
      if (!app.coolifyUuid) return { error: `${app.name} has to finish setting up first.` };
      const set = await coolify.listEnvNames(app.coolifyUuid);
      const names = set.filter((n) => !ENV_RESERVED(n));
      let scan = null;
      let scanError = '';
      if (names.length && app.repo) {
        try { scan = await scanSecretUse(github, cfg.githubOwner, app.repo, 'main', names); } catch (e) { scanError = e.message; }
      }
      const rows = set.map((name) => {
        if (ENV_RESERVED(name)) return { name, state: 'system' };
        if (scan?.used.has(name)) return { name, state: 'used' };
        return { name, state: scan?.complete ? 'unused' : 'unknown' };
      });
      const waiting = (app.secretRequests || []).filter((r) => !set.includes(r.name));
      return { rows, waiting, scanError };
    },
    // Take a secret off the app. Only one the code doesn't mention, checked again right now.
    async removeSecret(app, user, name) {
      if (!app.coolifyUuid) return { error: `${app.name} has to finish setting up first.` };
      const key = String(name || '').trim();
      if (!ENV_NAME.test(key)) return { error: 'That isn\'t a secret name.' };
      if (ENV_RESERVED(key)) return { error: `${key} is set by App Factory and can't be removed.` };
      const set = await coolify.listEnvNames(app.coolifyUuid);
      if (!set.includes(key)) {
        if (!(app.secretRequests || []).some((r) => r.name === key)) return { error: `${app.name} has no secret called ${key}.` };
      } else {
        let scan;
        try { scan = await scanSecretUse(github, cfg.githubOwner, app.repo, 'main', [key]); } catch { return { error: `Couldn't check the code to see whether ${key} is used, so it was kept.` }; }
        if (scan.used.has(key)) return { error: `${key} is used in ${app.name}'s code, so it was kept.` };
        if (!scan.complete) return { error: `Couldn't read all of ${app.name}'s code to be sure ${key} is unused, so it was kept.` };
        await coolify.deleteEnv(app.coolifyUuid, key);
      }
      if ((app.secretRequests || []).some((r) => r.name === key)) {
        app.secretRequests = app.secretRequests.filter((r) => r.name !== key);
        await registry.put(app);
      }
      (deps.log || console).info?.(`[secrets] ${user.email} removed ${key} from ${app.slug}`);
      const r = set.includes(key) ? ops.redeploy(app) : {};
      return { key, restarting: set.includes(key) && !r.error };
    },
    limits,
    // Android apps (src/android.js): for the app's owner or an admin, on a plan with them.
    android: {
      enabled: () => android.enabled(),
      build: (app, user, opts) => android.request(app, user, opts),
      status: (app) => android.status(app),
      refusal: (app) => android.refusal(app),
    },
    wake: (app) => { service.wake(app).catch(() => {}); },
    // Payments in the apps themselves (src/payments.js).
    payments: { describe: (app) => payments.describe(app) },
    async setAccess(app, user, mode, emailsText) {
      const parsed = parseAccess(String(mode || ''), emailsText, cfg);
      if (parsed.error) return { error: `${app.name}: ${parsed.error}` };
      const emails = parsed.emails.filter((e) => e !== app.createdBy);
      const l = limits.forApp(app);
      if (parsed.mode === 'public' && !l.publicApps) return { error: `${app.name}: this plan doesn't include public apps.`, upgrade: true };
      if (l.viewersPerApp != null && emails.length > l.viewersPerApp) return { error: `${app.name}: this plan lets you choose up to ${l.viewersPerApp} people for an app, and that is ${emails.length}.${l.plan === 'starter' ? ' Pro allows more.' : ''}`, upgrade: true };
      const before = app.access?.mode === 'selected' ? app.access.emails || [] : [];
      // "Selected people" with only the owner listed is the same as "Only me".
      app.access = { mode: parsed.mode === 'selected' && !emails.length ? 'owner' : parsed.mode, emails, by: user.email, at: new Date().toISOString() };
      await registry.put(app);
      const added = app.access.mode === 'selected' ? emails.filter((e) => !before.includes(e) && e !== user.email) : [];
      return { app, invited: added.length ? await mailer.invite('viewer', app, added, user) : null };
    },
    // Editors: people who change the app with their AI. Each newly added one is emailed.
    async addEditor(app, user, email) {
      const el = limits.forApp(app).editorsPerApp;
      if (el != null && (app.editors || []).length >= el) {
        return { error: `${app.name}: this plan allows ${el} editor${el === 1 ? '' : 's'} for an app.${limits.forApp(app).plan === 'starter' ? ' Pro allows more.' : ''}`, upgrade: true };
      }
      const err = await editors.add(app, email, user);
      if (err) return { error: `${app.name}: ${err}` };
      const to = String(email).trim().toLowerCase();
      return { app, invited: await mailer.invite('editor', app, [to], user) };
    },
    async removeEditor(app, user, email) {
      const err = await editors.remove(app, email);
      return err ? { error: `${app.name}: ${err}` } : { app };
    },
    // The app on a domain its owner brought (plans that include it). Empty: back to its own address.
    async setDomain(app, user, domain) {
      const parsed = parseDomain(domain, cfg);
      if (parsed.error) return { error: `${app.name}: ${parsed.error}` };
      if (parsed.host && !limits.forApp(app).customDomains) return { error: `${app.name}: an own web address is part of Pro.`, upgrade: true };
      if (app.domain?.bought && parsed.host !== app.domain.host) return { error: `${app.name}: ${app.domain.host} was bought here and is paid for yearly. To stop it, cancel it under Billing.` };
      const taken = parsed.host ? registry.forDomain?.(parsed.host) : null;
      if (taken && taken.slug !== app.slug) return { error: `${app.name}: ${parsed.host} is already used by another app.` };
      let note = null;
      if (!parsed.host) delete app.domain;
      else {
        // Does the domain point at this server yet? Saved either way; the note says what to do.
        const lookup = deps.resolveHost || ((h) => dns.resolve4(h));
        const target = new URL(app.url).host;
        try {
          const [theirs, ours] = await Promise.all([withTimeout(lookup(parsed.host), 5000), withTimeout(lookup(target), 5000)]);
          if (!theirs.some((ip) => ours.includes(ip))) note = `${parsed.host} doesn't point here yet. Add a CNAME record for it that points to ${target}. It starts working within an hour of that.`;
        } catch {
          note = `${parsed.host} couldn't be found yet. Add a CNAME record for it that points to ${target}. It starts working within an hour of that.`;
        }
        app.domain = { host: parsed.host, live: true, note, by: user.email, at: new Date().toISOString(), ...(app.domain?.bought ? { bought: true } : {}) };
      }
      await registry.put(app);
      if (app.steps?.gated) await gate.writeRoute(app);
      (deps.log || console).info?.(`[domain] ${user.email} set ${app.slug} to ${parsed.host || 'no domain'}`);
      return { app, host: parsed.host || null, note };
    },
    // Move an own web address (bought here or brought) from one app to another of the
    // same owner. A bought one keeps its yearly subscription.
    async moveDomain(app, user, toSlug) {
      const to = await registry.get(String(toSlug || ''));
      if (!to || !editors.canManage(to, user)) return { error: `${app.name}: no app of yours by the name "${String(toSlug || '').slice(0, 40)}".` };
      if (to.slug === app.slug) return { error: `${app.name}: choose a different app.` };
      const host = app.domain?.host;
      if (!host) return { error: `${app.name} has no web address of its own to move.` };
      if (app.bought?.status === 'registering') return { error: `${app.name}: ${app.bought.name} is still being set up. Try again in a few minutes.` };
      const same = (a) => String(a || '').trim().toLowerCase();
      if (same(to.createdBy) !== same(app.createdBy)) return { error: `${app.name}: a domain can only move between apps with the same owner.` };
      if (!limits.forApp(to).customDomains) return { error: `${app.name}: an own web address is part of Pro.`, upgrade: true };
      if (!to.coolifyUuid || !to.steps?.gated) return { error: `${to.name} has to finish setting up first.` };
      if (to.domain?.host) return { error: `${to.name} already answers on ${to.domain.host}. Move or remove that first.` };
      if (domains.current(to)) return { error: `${to.name} already has ${to.bought.name}.` };
      const bought = app.domain.bought ? app.bought : null;
      to.domain = { ...app.domain, live: true, by: user.email, at: new Date().toISOString() };
      // A CNAME still pointing at the old app's address reaches the same server.
      to.domain.note = null;
      delete app.domain;
      if (bought) {
        to.bought = bought;
        delete app.bought;
      }
      await registry.putAll(app, to);
      // The old route goes first, so two apps never claim the same host.
      if (app.steps?.gated) await gate.writeRoute(app);
      await gate.writeRoute(to);
      (deps.log || console).info?.(`[domain] ${user.email} moved ${host} from ${app.slug} to ${to.slug}`);
      return { app, to, host };
    },
    // Settings chosen when the app was made that need it to be set up first (review needs
    // its repo, storage its server). Applied once, when setup finishes.
    async applyPendingSetup(app) {
      await editors.grantPending(app).catch((e) => (deps.log || console).error?.(`[setup] ${app.slug} editors: ${e.message}`));
      const p = app.pendingSetup;
      if (!p) return;
      delete app.pendingSetup;
      await registry.put(app);
      const owner = { email: app.createdBy, name: p.byName || app.createdBy, isAdmin: false };
      const out = [];
      if (p.review) out.push(await ops.setReview(app, owner, true));
      if (p.storage) out.push(await ops.enableStorage(app, owner));
      for (const r of out) if (r?.error) (deps.log || console).error?.(`[setup] ${app.slug}: ${r.error}`);
    },
    async enableStorage(app, user) {
      if (!app.coolifyUuid) return { error: `${app.name}: the app has to finish setting up first.` };
      if (provisioner.isRunning(app.slug)) return { error: `${app.name}: a build or check is running. Try again when it has finished.` };
      try {
        const { name } = await databases.enable(app);
        app.database = { name, by: app.database?.by || user.email, at: app.database?.at || new Date().toISOString() };
        await registry.put(app);
      } catch (e) {
        return { error: `${app.name}: ${e.message}` };
      }
      provisioner.run(app, { rebuild: true }); // the app picks up DATABASE_URL when it restarts
      return { app };
    },
    async setReview(app, user, on) {
      try {
        if (on) await review.enable(app, user);
        else await review.disable(app);
      } catch (e) {
        return { error: `${app.name}: ${e.message}` };
      }
      return { app };
    },
  };
  const connector = createConnector({ cfg, registry, github, coolify, provisioner, review, editors, databases, guidance, appFetch, ops, canSee, canPublish, log: deps.log || console });

  async function createAppHandler(req, res, user, form) {
    const r = await tryCreate(user, form);
    if (r.error) return renderHome(res, user, { error: r.error, form, status: 400 });
    return redirect(res, '/');
  }

  // The website asks for a connected GitHub account first, because people there go on to
  // work through GitHub. Through the connector the AI works through App Factory, so no
  // GitHub account is needed.
  async function tryCreate(user, form, { requireGithub = true } = {}) {
    const slug = toSlug(String(form.name || ''));
    const profile = await registry.getUser(user.email);
    const githubUser = profile?.verified ? profile.githubUser : '';
    const description = String(form.description || '').trim().slice(0, 2000);
    const fail = (error) => ({ error });

    if (isReadOnly(user.email)) return fail(READ_ONLY_MSG);
    // Checked first, so someone without a plan hears that before anything else.
    const all = await registry.all();
    const limit = maxApps(user);
    if (limit !== null && all.filter((a) => a.createdBy === user.email).length >= limit) {
      return { upgrade: true, error: limit ? `Your plan allows ${limit} app${limit === 1 ? '' : 's'}, and you have that many. Remove one you no longer need${billing.enabled() ? ', or move to a bigger plan' : ''}.` : `Choose a plan to start making apps${cfg.marketingHost ? `: https://${cfg.marketingHost}` : ''}.` };
    }
    // Is there room on the server for one more app of this plan?
    if (onPlan(user.email)) {
      const full = await limits.roomRefusal(limits.forEmail(user.email).memoryMb);
      if (full) {
        (deps.log || console).error?.(`[capacity] ${user.email} could not make an app: ${full}`);
        return fail(`${full} right now, so new apps are paused for a short while. We're adding room; please try again later. Your existing apps aren't affected.`);
      }
    }
    const missing = missingSettings(cfg);
    if (missing.length) return fail(`App Factory isn't set up yet (missing ${missing.join(', ')}). Ask an admin.`);
    const gateReady = await gate.proxyFolderReady();
    if (gateReady !== true) return fail(`New apps are paused until the sign-in gate is connected (${gateReady}). Ask an admin.`);
    const bad = validateSlug(slug, cfg);
    if (bad) return fail(bad);
    if (requireGithub && !cfg.githubOptional && !githubUser && !user.isAdmin) return fail('Connect your GitHub account first (the button above), so you and your Claude can work on the app.');
    if (await registry.get(slug)) return fail(`There's already an app called ${slug}. Pick another name.`);
    try {
      if (await github.getRepo(cfg.githubOwner, slug)) return fail(`A GitHub repo called ${slug} already exists. Pick another name.`);
    } catch (e) {
      return fail(`Couldn't check GitHub: ${e.message}`);
    }

    const app = provisioner.newApp({ slug, name: String(form.name).trim().slice(0, 60), description, githubUser, user });
    // With paid plans, customers don't share apps by default: a new app opens for its owner
    // only, until they choose otherwise.
    if (billing.enabled() && !emailInvited(cfg, user.email)) app.access = { mode: 'owner', emails: [], by: user.email, at: new Date().toISOString() };
    await registry.put(app);
    provisioner.run(app); // runs in the background; the page refreshes until it's done
    return { app };
  }

  // need: 'edit' (owner, editors, admins), 'manage' (owner, admins) or 'admin'.
  async function ownedApp(res, user, slug, need = 'manage') {
    const app = await registry.get(slug);
    // An app the person can't see is treated as not there at all.
    if (!app || !canSee(app, user)) {
      sendError(res, user, 'Not found', 'No app by that name.', 404);
      return null;
    }
    const allowed = need === 'admin' ? user.isAdmin : need === 'edit' ? editors.canEdit(app, user) : editors.canManage(app, user);
    if (!allowed) {
      const who = need === 'admin' ? 'an admin' : need === 'edit' ? 'the app\'s owner or editors, or an admin' : 'the app\'s owner or an admin';
      sendError(res, user, 'Not allowed', `Only ${who} can do that.`, 403);
      return null;
    }
    return app;
  }

  // One row per person who has signed in to the website or connected an AI tool.
  async function peopleReport() {
    const [users, act, conns, apps] = await Promise.all([registry.allUsers(), activity.all(), oauth.allConnections(), registry.all()]);
    const emails = new Set([...Object.keys(users), ...Object.keys(act), ...Object.keys(conns)].map((e) => e.toLowerCase()));
    const ms = (iso) => Date.parse(iso || '') || 0;
    const t = Date.now();
    const out = [];
    for (const email of emails) {
      const profile = users[email] || {};
      const a = act[email] || { dashboard: {}, claude: {} };
      const d = a.dashboard || {};
      const c = a.claude || {};
      const isAdmin = cfg.adminEmails.includes(email);
      const l = limits.forEmail(email);
      const mine = apps.filter((x) => x.createdBy === email);
      const live = ms(d.lastLoginAt) && t - ms(d.lastLoginAt) < SESSION_HOURS * 3600000 && !(ms(d.signedOutAt) >= ms(d.lastLoginAt));
      const connections = conns[email] || [];
      out.push({
        email,
        name: a.name || profile.name || '',
        role: isAdmin ? 'Admin' : emailAllowed(cfg, email) ? 'Member' : 'Guest (no access yet)',
        invited: emailInvited(cfg, email),
        plan: isAdmin ? 'Admin (no limits)' : l.kind === 'plan' ? (l.plan === 'trial' ? (l.readOnly ? 'Free (ended, read-only)' : 'Free') : l.plan) : l.kind === 'invited' ? 'Invited' : 'No plan',
        freeEnds: billing.freeStatus(email)?.endsAt || null,
        subscription: profile.subscription?.status || null,
        trialEnd: profile.subscription?.trialEnd || null,
        terms: hasAccepted(profile) ? profile.terms?.at || true : null,
        github: profile.githubUser ? { user: profile.githubUser, verified: !!profile.verified } : null,
        apps: mine.map((x) => ({ slug: x.slug, status: x.status, suspended: !!x.suspended })),
        editorOf: apps.filter((x) => x.createdBy !== email && (x.editors || []).some((e) => e.email === email)).map((x) => x.slug),
        dashboard: { signedIn: !!live, lastLoginAt: d.lastLoginAt || null, lastSeenAt: d.lastSeenAt || null, signedOutAt: d.signedOutAt || null, logins: d.logins || 0, activeNow: !!ms(d.lastSeenAt) && t - ms(d.lastSeenAt) < 15 * 60000 },
        claude: { connections, lastSeenAt: c.lastSeenAt || null, client: c.client || null, activeNow: !!ms(c.lastSeenAt) && t - ms(c.lastSeenAt) < 15 * 60000 },
      });
    }
    const last = (p) => Math.max(ms(p.dashboard.lastSeenAt), ms(p.claude.lastSeenAt), ms(p.dashboard.lastLoginAt));
    return out.sort((x, y) => last(y) - last(x) || x.email.localeCompare(y.email));
  }

  async function adminChecks() {
    const checks = {};
    try {
      const v = await withTimeout(coolify.version(), 5000);
      checks.coolifyVersion = typeof v === 'string' ? v : v?.raw || JSON.stringify(v);
      const grab = async (fn) => { try { return await fn(); } catch (e) { return e.message; } };
      [checks.projects, checks.servers, checks.githubApps] = await Promise.all([
        grab(coolify.listProjects), grab(coolify.listServers), grab(coolify.listGithubApps),
      ]);
    } catch (e) {
      checks.coolifyError = `Can't reach Coolify: ${e.message}`;
    }
    checks.storage = await databases.status();
    if (checks.storage.ok) {
      checks.storage.backup = await databases.lastBackup();
      const owners = Object.fromEntries((await registry.all()).filter((a) => a.database).map((a) => [a.database.name, a.slug]));
      for (const d of checks.storage.databases) d.app = owners[d.name] || null;
    }
    try {
      checks.personalOwner = await editors.ownerIsUser();
      checks.members = await withTimeout(editors.syncMembers(), 15000);
      checks.basePermission = await withTimeout(github.orgBasePermission(cfg.githubOwner), 5000);
    } catch (e) {
      checks.membersError = e.message;
    }
    checks.domains = await domains.status().catch((e) => ({ on: true, error: e.message }));
    checks.android = await android.overview().catch((e) => ({ on: true, error: e.message }));
    if (cfg.requireTerms) {
      const users = Object.values(await registry.allUsers());
      checks.legal = { version: TERMS_VERSION, missing: legalDetails(cfg).missing, accepted: users.filter(hasAccepted).length, people: users.length };
    }
    checks.traefikDir = await gate.proxyFolderReady();
    checks.verifyAddress = gate.verifyAddress?.();
    checks.protection = [];
    for (const app of await registry.all()) {
      if (!app.coolifyUuid) continue;
      const row = { slug: app.slug, url: app.url, route: await gate.routeExists(app.slug) };
      if (app.open?.paths?.length) {
        row.open = { paths: app.open.paths, closed: app.open.closed || null };
        try {
          row.open.check = await withTimeout(provisioner.checkOpen(app), 8000);
        } catch (e) {
          row.open.check = { ok: false, reason: e.message };
        }
      }
      try {
        const info = await withTimeout(coolify.getApp(app.coolifyUuid), 4000);
        row.fqdn = String(info?.fqdn || '').trim();
      } catch (e) {
        row.error = e.message;
      }
      checks.protection.push(row);
    }
    try {
      const [o, r] = cfg.githubTemplate.split('/');
      const repo = await github.getRepo(o, r);
      checks.template = !repo ? `${cfg.githubTemplate} not found (or the token can't see it)` : repo.is_template ? true : `${cfg.githubTemplate} exists but isn't marked as a template (Settings → Template repository)`;
      if (checks.template !== true && github.diagnose) {
        const d = await github.diagnose(cfg.githubOwner);
        checks.template += ` — token belongs to ${d.login || '?'}${d.loginError ? ` (${d.loginError})` : ''}; repos it can see in ${cfg.githubOwner}: ${d.repos ? (d.repos.join(', ') || 'none') : d.reposError}`;
      }
    } catch (e) {
      checks.template = e.message;
    }
    return checks;
  }

  async function connectTool(req, res, user, url) {
    let q = Object.fromEntries(url.searchParams);
    if (req.method === 'POST') {
      q = await readForm(req);
      if (q.csrf !== user.csrf) return sendError(res, user, 'Expired form', 'That page was out of date. Go back, refresh and try again.', 403);
    }
    const request = await oauth.checkAuthorize(q);
    if (request.fatal) return sendError(res, user, 'Can\'t connect', request.fatal, 400);
    if (request.redirect) return redirect(res, request.redirect);
    activity.seen(user.email, user.name).catch(() => {});
    const person = (await registry.getUser(user.email)) || {};
    const askTerms = cfg.requireTerms && !hasAccepted(person);
    // Only a guest's free plan starts here: someone added to another person's app may be
    // connecting to work on that, and shouldn't have their week used up by it.
    const startsFree = !!user.guest && (await billing.trialAllowed(user.email));
    const show = (status, error) => send(res, status, connectPage({ user, cfg, request, q, error, askTerms, termsChanged: !!person.terms, freeDays: startsFree ? billing.trialDays() : 0, noPlan: !!user.guest && !startsFree }), { 'cache-control': 'no-store' });
    if (req.method === 'GET') return show(200);
    if (q.decision !== 'allow') return redirect(res, oauth.deny(request));
    if (askTerms && (q.agree !== '1' || q.start !== '1')) return show(400, 'Tick both boxes to carry on.');
    if (startsFree) {
      const full = await limits.roomRefusal(limits.ofPlan('trial').memoryMb);
      if (full) {
        (deps.log || console).error?.(`[capacity] ${user.email} could not start the free plan: ${full}`);
        return show(503, 'We\'re full right now, so new accounts are paused for a short while. Please try again soon.');
      }
    }
    if (askTerms) await acceptTerms(user.email);
    if (startsFree) {
      try {
        await billing.startFree(user.email);
      } catch (e) {
        if (!billing.isMember(user.email)) return show(e.status || 502, e.message); // else Allow was tapped twice
      }
    }
    return redirect(res, oauth.approve(request, user));
  }

  async function acceptTerms(email) {
    await registry.putUser(email, { ...((await registry.getUser(email)) || {}), terms: { version: TERMS_VERSION, at: new Date().toISOString(), startNow: true } });
    (deps.log || console).info?.(`[terms] ${email} agreed to version ${TERMS_VERSION}`);
  }

  async function handle(req, res) {
    const url = new URL(req.url, cfg.publicUrl);
    const p = url.pathname;

    // A page of an app whose plan shows the "Built with" line: the proxy sends those
    // here (see badge.js and the gate's second route). Fetched from the app, line added.
    // Android asks an app's own address for this file, to check that the Android app
    // belongs to it (the proxy sends only this path here; see the gate's asset route).
    if (p === '/.well-known/assetlinks.json' && req.method === 'GET') {
      const links = android.assetLinks(await badge.appFor(req.headers.host));
      res.writeHead(links ? 200 : 404, { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff' });
      return res.end(JSON.stringify(links || []));
    }

    const pageOf = await badge.appFor(req.headers.host);
    if (pageOf) return badge.proxy(req, res, pageOf);

    // The Android build server (android/worker.py) fetches builds and sends APKs back
    // here. It has no session: it proves itself with the token its droplet was made with.
    if (p.startsWith('/android/worker/')) {
      await android.ready;
      const answer = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
      const token = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''))?.[1];
      if (!android.enabled() || !android.worker.ok(token)) return answer(401, { error: 'This build server has been retired.' });
      try {
        if (p === '/android/worker/note' && req.method === 'POST') { await android.worker.note(await readBody(req, 8 * 1024)); return answer(200, {}); }
        if (p === '/android/worker/next' && req.method === 'GET') { const job = await android.worker.next(); return job ? answer(200, job) : answer(204); }
        const wj = p.match(/^\/android\/worker\/jobs\/(A-\d{4,9})\/(apk|done)$/);
        if (wj && req.method === 'POST') {
          const r = wj[2] === 'apk' ? await android.worker.apk(wj[1], await readBytes(req, MAX_APK_BYTES)) : await android.worker.done(wj[1], JSON.parse(await readBody(req, 64 * 1024)));
          return r.error ? answer(404, r) : answer(200, {});
        }
      } catch (e) {
        return answer(e.status || 400, { error: e.status ? e.message : 'Bad request' });
      }
      return answer(404, { error: 'Not found' });
    }

    // An app's Android app (APK). Whoever can open the app can download it: anyone for a
    // public app, otherwise people who are signed in and allowed to open it.
    const dl = p.match(/^\/android\/([a-z0-9-]+)\/[a-z0-9-]+\.apk$/);
    if (dl && req.method === 'GET') {
      const app = await registry.get(dl[1]);
      const who = currentUser(req);
      const isPublic = app?.access?.mode === 'public' && cfg.publicApps;
      if (app && !isPublic && !who) return redirect(res, `/auth/login?next=${encodeURIComponent(p)}`);
      const bytes = app && (isPublic || (who && !who.guest && (canSee(app, who) || canOpen(app, who.email)))) ? await android.apk(app) : null;
      if (!bytes) return sendError(res, who, 'Not found', 'There is no Android app here.', 404);
      res.writeHead(200, { 'content-type': 'application/vnd.android.package-archive', 'content-length': bytes.length, 'content-disposition': `attachment; filename="${app.slug}.apk"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(bytes);
    }

    // Which version is running: for checking a deploy from outside. No secrets in it.
    if (p === '/version' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(JSON.stringify({ version: VERSION, commit: VERSION.split('+')[1] || null, started: STARTED_AT }));
    }

    if (p === '/health') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end('ok');
    }

    // The site's icon (SITE_ICON), for the header and the browser tab. Only that one file.
    if (cfg.siteIcon && (p === '/icon.svg' || p === '/favicon.ico') && req.method === 'GET') {
      try {
        const file = p === '/icon.svg' ? cfg.siteIcon : cfg.siteIcon.replace(/-icon\.svg$/i, '-favicon.ico');
        const data = await fs.readFile(new URL(`../public/${file}`, import.meta.url));
        res.writeHead(200, { 'content-type': p === '/icon.svg' ? 'image/svg+xml' : 'image/x-icon', 'cache-control': 'public, max-age=86400', 'x-content-type-options': 'nosniff' });
        return res.end(data);
      } catch {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('No icon');
      }
    }

    // The Terms and policies, readable by anyone without signing in, on both addresses.
    if (cfg.requireTerms && req.method === 'GET' && isDoc(p.slice(1))) {
      return send(res, 200, legalPage({ cfg, slug: p.slice(1), user: currentUser(req) }), { 'cache-control': 'no-cache' });
    }
    if (cfg.requireTerms && req.method === 'GET' && p === '/.well-known/security.txt') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' });
      return res.end(securityTxt(cfg));
    }

    // The sales home page, on its own address (MARKETING_HOST, e.g. appfactory.build).
    // Everything else on that address goes to App Factory itself.
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    if (cfg.marketingHost && host === cfg.marketingHost && p !== '/icon.svg' && p !== '/favicon.ico' && p !== '/help') {
      if (req.method === 'GET' && p === '/') {
        let plans = [];
        try { plans = await withTimeout(shownPlans(), 8000); } catch { /* shown as "coming soon" */ }
        // Arrived from a share link or a "Built with" line: counted, and carried to sign-up.
        const ref = REF_RE.test(url.searchParams.get('ref') || '') ? url.searchParams.get('ref') : '';
        if (ref) limits.ready.then(() => limits.countRef(ref, 'visits'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'cache-control': ref ? 'private, no-store' : 'public, max-age=300' });
        return res.end(landingPage({ cfg, plans, ref, trial: await trialShown(null).catch(() => null) }));
      }
      res.writeHead(302, { location: `${cfg.publicUrl}${p}${url.search}` });
      return res.end();
    }

    // "Get help": anyone can send a request, signed in or not, from either address.
    if (p === '/help' && (req.method === 'GET' || req.method === 'POST')) {
      const who = currentUser(req);
      const helpApps = who ? await helpAppsOf(who.email) : [];
      const mine = () => (who ? tickets.list({ status: 'all', email: who.email, limit: 10 }) : []);
      const kindQ = url.searchParams.get('kind') || 'help';
      if (req.method === 'GET') return send(res, 200, helpPage({ cfg, user: who, apps: helpApps, tickets: mine(), kind: kindQ }));
      let form;
      try { form = await readForm(req); } catch { return send(res, 413, helpPage({ cfg, user: who, error: 'That message is too long.' })); }
      if (form.website) return send(res, 200, helpPage({ cfg, user: who, sent: { id: 'R-0000', email: form.email || '' } })); // a bot filled the hidden field
      if (who && form.csrf !== who.csrf) return send(res, 403, helpPage({ cfg, user: who, apps: helpApps, error: 'This page was open too long. Please send it again.', text: form.text }));
      const email = who ? who.email : form.email;
      const app = who && helpApps.some((a) => a.slug === form.app) ? form.app : null;
      const plan = billing.enabled() && email ? billing.planOf(email)?.id || null : null;
      const r = await tickets.add({ kind: form.kind, email, name: who?.name || form.name, app, text: form.text, page: form.page, plan, ip: ipOf(req), source: 'website' });
      if (r.error) return send(res, 400, helpPage({ cfg, user: who, apps: helpApps, tickets: mine(), kind: form.kind, error: r.error, text: form.text }));
      tellAdmins(r.ticket, r.ticket.messages[0].text);
      if (who && !who.guest) return redirect(res, `/?help=${encodeURIComponent(r.ticket.id)}`);
      return send(res, 200, helpPage({ cfg, user: who, sent: r.ticket }));
    }
    const hm = p.match(/^\/help\/(R-\d{1,6})$/);
    if (hm && req.method === 'POST') {
      const who = currentUser(req);
      if (!who) return redirect(res, '/auth/login?next=/help');
      const form = await readForm(req).catch(() => ({}));
      if (form.csrf !== who.csrf) return redirect(res, '/help');
      const r = await tickets.addFromCustomer(hm[1], who.email, form.text);
      if (r.error) return send(res, 400, helpPage({ cfg, user: who, apps: await helpAppsOf(who.email), tickets: tickets.list({ status: 'all', email: who.email, limit: 10 }), error: r.error }));
      tellAdmins(r.ticket, form.text, true);
      return redirect(res, who.guest ? '/help' : `/?help=${encodeURIComponent(r.ticket.id)}`);
    }

    // Stripe tells App Factory about payments and cancellations here (signed, no session).
    if (p === '/stripe/webhook' && req.method === 'POST') {
      if (!billing.enabled()) { res.writeHead(404); return res.end(); }
      let raw = '';
      try { raw = await readBody(req, 512 * 1024); } catch { res.writeHead(413); return res.end(); }
      const status = await billing.webhook(raw, req.headers['stripe-signature']);
      res.writeHead(status, { 'content-type': 'text/plain' });
      return res.end(status === 200 ? 'ok' : 'refused');
    }

    // Payments in the apps people build: Stripe's events from linked accounts (signed), and the
    // apps' own calls (each with its own key). No session on either.
    if (p === '/stripe/connect-webhook' && req.method === 'POST') {
      let raw = '';
      try { raw = await readBody(req, 512 * 1024); } catch { res.writeHead(413); return res.end(); }
      const status = await payments.webhook(raw, req.headers['stripe-signature']);
      res.writeHead(status, { 'content-type': 'text/plain' });
      return res.end(status === 200 ? 'ok' : 'refused');
    }
    if (p.startsWith('/api/payments/')) {
      const r = await payments.handle(req.method, p.slice('/api/payments'.length), req.headers.authorization, async () => {
        const text = await readBody(req, 32 * 1024);
        try { return JSON.parse(text); } catch { throw Object.assign(new Error('Send JSON.'), { status: 400 }); }
      });
      res.writeHead(r.status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return res.end(JSON.stringify(r.body));
    }

    // --- sign-in ---
    // Traefik asks this about every request to every app (the eWATER sign-in gate).
    if (p === '/_gate/verify') return gate.verify(req, res);

    if (p === '/auth/login' && req.method === 'GET') {
      const state = randomId();
      const nonce = randomId();
      const next = safePath(url.searchParams.get('next') || '/');
      const ref = url.searchParams.get('ref') || new URL(next, cfg.publicUrl).searchParams.get('ref') || '';
      return redirect(res, google.authUrl({ state, nonce }), {
        'set-cookie': [cookie(LOGIN_COOKIE, sign(secret, { state, nonce, next }, 600), { maxAge: 600, secure }), ...(REF_RE.test(ref) ? [cookie(REF_COOKIE, ref, { maxAge: 30 * 86400, secure })] : [])],
      });
    }
    if (p === '/auth/callback' && req.method === 'GET') {
      const pending = unsign(secret, parseCookies(req.headers.cookie)[LOGIN_COOKIE]);
      const clear = cookie(LOGIN_COOKIE, '', { maxAge: 0, secure });
      if (!pending || url.searchParams.get('state') !== pending.state) {
        return send(res, 400, loginPage({ cfg, error: 'Sign-in expired. Please try again.' }), { 'set-cookie': clear });
      }
      if (url.searchParams.get('error')) {
        return send(res, 400, loginPage({ cfg, error: 'Sign-in was cancelled.' }), { 'set-cookie': clear });
      }
      try {
        const profile = await google.exchange(url.searchParams.get('code'), pending.nonce);
        const session = sign(secret, { ...profile, sid: randomId() }, SESSION_HOURS * 3600);
        await activity.login(profile.email, profile.name).catch(() => {});
        return redirect(res, safePath(pending.next || '/'), { 'set-cookie': [clear, cookie(SESSION_COOKIE, session, { maxAge: SESSION_HOURS * 3600, secure })] });
      } catch (e) {
        return send(res, e.forbidden ? 403 : 400, loginPage({ cfg, error: e.message }), { 'set-cookie': clear });
      }
    }

    // --- the connector (an AI tool, not a browser): sign-in details, tokens, and /mcp ---
    const sendJson = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/oauth-authorization-server/mcp')) return sendJson(200, oauth.metadata());
    if (req.method === 'GET' && (p === '/.well-known/oauth-protected-resource' || p === '/.well-known/oauth-protected-resource/mcp')) return sendJson(200, oauth.resourceMetadata());
    if (p === '/oauth/register' && req.method === 'POST') {
      let body = null;
      try {
        body = JSON.parse(await readBody(req, 16 * 1024));
      } catch { /* answered below */ }
      const r = await oauth.register(body);
      return sendJson(r.status, r.body);
    }
    // A native Android app swaps its one-time code for a token (see gate.nativeExchange).
    if (p === '/native/token' && req.method === 'POST') {
      const f = await readForm(req);
      const r = await gate.nativeExchange(f.code, f.verifier);
      return r.error ? sendJson(400, { error: r.error }) : sendJson(200, r);
    }
    if (p === '/oauth/token' && req.method === 'POST') {
      const r = await oauth.token(await readForm(req));
      return sendJson(r.status, r.body);
    }
    if (p === '/mcp') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' });
        return res.end();
      }
      const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '')?.[1];
      const who = bearer ? await oauth.verify(bearer) : null;
      if (!who) {
        return sendJson(401, { error: 'invalid_token', error_description: 'Sign in to use the App Factory connector.' }, {
          'www-authenticate': `Bearer realm="App Factory", resource_metadata="${cfg.publicUrl}/.well-known/oauth-protected-resource/mcp"${bearer ? ', error="invalid_token"' : ''}`,
        });
      }
      activity.claudeSeen(who.email, who.client, who.name).catch(() => {});
      return connector.handle(req, res, { ...who, isAdmin: cfg.adminEmails.includes(who.email), readOnly: isReadOnly(who.email) });
    }

    // The link in a reminder email: stops the upgrade reminders. Signed, so it can only be this person's own.
    if (p === '/unsubscribe' && req.method === 'GET') {
      const t = unsign(secret, url.searchParams.get('t') || '');
      if (t?.k !== 'free' || !t.u) return sendError(res, null, 'That link didn\'t work', 'It may be out of date. Reply to the email and we\'ll stop the reminders.', 400);
      await billing.updateFree(t.u, { nudgesOff: true }).catch(() => {});
      return sendError(res, null, 'Reminders switched off', 'You won\'t get any more upgrade reminders. Your app stays online and you can upgrade whenever you like.', 200);
    }

    const user = currentUser(req);
    if (!user) {
      if (req.method === 'GET' && p === '/') return send(res, 200, loginPage({ cfg }));
      // An AI tool sent them here to connect: sign in first, then come back to the question.
      if (req.method === 'GET' && p === '/oauth/authorize') return redirect(res, `/auth/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      if (req.method === 'GET' && (p === '/gate/login' || p === '/native/login')) return redirect(res, `/auth/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      if (req.method === 'GET' && p === '/billing/start') return redirect(res, `/auth/login?next=${encodeURIComponent(url.pathname + url.search)}`);
      return redirect(res, '/');
    }

    // An AI tool asks to act as this person. For someone new this one page is the whole
    // sign-up: they agree to the Terms, the free plan starts, and they are sent back to
    // their AI. So it comes before the Terms page and the plans page below.
    if (p === '/oauth/authorize' && (req.method === 'GET' || req.method === 'POST')) return connectTool(req, res, user, url);

    // Everyone agrees to the Terms once (and again when they change) before anything else:
    // choosing a plan, the dashboard, connecting an AI tool. Someone only opening an app
    // shared with them (/gate/login) isn't asked: they are the app's visitors, not customers.
    if (cfg.requireTerms && p !== '/gate/login') {
      const person = (await registry.getUser(user.email)) || {};
      if (!hasAccepted(person)) {
        if (req.method === 'POST') {
          const f = await readForm(req);
          if (f.csrf !== user.csrf) return redirect(res, '/');
          if (p === '/auth/logout') activity.signOut(user.email).catch(() => {});
          if (p === '/auth/logout') return redirect(res, '/', { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure }) });
          if (p !== '/terms/accept') return redirect(res, '/');
          const next = safePath(String(f.next || '/'));
          if (f.agree !== '1' || f.start !== '1') return send(res, 400, acceptPage({ user, cfg, next, again: !!person.terms, error: 'Tick both boxes to carry on.' }));
          await acceptTerms(user.email);
          return redirect(res, next === '/terms/accept' ? '/' : next);
        }
        return send(res, 200, acceptPage({ user, cfg, next: safePath(url.pathname + url.search), again: !!person.terms }), { 'cache-control': 'no-store' });
      }
    }

    // Paid plans. Choosing one opens Stripe Checkout with this person's email fixed; the
    // return from Checkout is confirmed with Stripe before anything changes.
    if (billing.enabled() && req.method === 'GET' && p === '/billing/start') {
      try {
        const planId = String(url.searchParams.get('plan') || '').toLowerCase();
        // The free plan needs no card: it starts from a button on the plans page (a form), so a link on another site can't start someone's clock.
        if (planId === 'trial') return send(res, 200, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), chosen: 'trial', trial: await trialShown(user.email) }));
        // Already paying: change that subscription instead of starting a second one.
        const change = await billing.changeUrl(user, planId);
        if (change) return redirect(res, change);
        // Don't take money for apps the server has no room to run.
        const full = billing.plans().some((x) => x.id === planId) && !billing.isMember(user.email) ? await limits.roomRefusal(limits.ofPlan(planId).memoryMb) : null;
        if (full) {
          (deps.log || console).error?.(`[capacity] ${user.email} could not start the ${planId} plan: ${full}`);
          return send(res, 503, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), error: 'We\'re full right now, so new plans are paused for a short while. You haven\'t been charged. Please try again soon.' }));
        }
        const ref = [url.searchParams.get('ref'), parseCookies(req.headers.cookie)[REF_COOKIE]].find((x) => REF_RE.test(x || '')) || '';
        return redirect(res, await billing.checkoutUrl(user, planId, ref));
      } catch (e) {
        return send(res, e.status || 502, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), error: e.message, trial: await trialShown(user.email) }));
      }
    }
    if (billing.enabled() && req.method === 'GET' && p === '/billing/success') {
      try {
        const sub = await billing.confirm(user, url.searchParams.get('session_id'));
        if (!sub) return redirect(res, '/');
        return redirect(res, '/?welcome=1');
      } catch (e) {
        return send(res, 502, plansPage({ user, cfg, plans: [], error: `${e.message}. If you were charged, your plan appears here within a minute.` }));
      }
    }

    // A guest (signed in, but not invited and on no plan) can only choose a plan or sign out.
    activity.seen(user.email, user.name).catch(() => {});
    // Start the free plan (no card). Only someone with no plan can, so it is checked here, before anything else.
    if (req.method === 'POST' && p === '/billing/free' && billing.enabled()) {
      const f = await readForm(req);
      if (f.csrf !== user.csrf) return sendError(res, user, 'Expired form', 'That page was out of date. Go back, refresh and try again.', 403);
      try {
        const full = !billing.isMember(user.email) ? await limits.roomRefusal(limits.ofPlan('trial').memoryMb) : null;
        if (full) {
          (deps.log || console).error?.(`[capacity] ${user.email} could not start the free plan: ${full}`);
          return send(res, 503, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), error: 'We\'re full right now, so new plans are paused for a short while. Please try again soon.', trial: await trialShown(user.email) }));
        }
        await billing.startFree(user.email);
        return redirect(res, '/?welcome=free');
      } catch (e) {
        return send(res, e.status || 502, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), error: e.message, trial: await trialShown(user.email) }));
      }
    }
    if (user.guest) {
      if (req.method === 'POST' && p === '/auth/logout') {
        const f = await readForm(req);
        if (f.csrf !== user.csrf) return redirect(res, '/');
        activity.signOut(user.email).catch(() => {});
        return redirect(res, '/', { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure }) });
      }
      if (req.method === 'GET' && p === '/') {
        return send(res, 200, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), chosen: url.searchParams.get('plan'), trial: await trialShown(user.email) }));
      }
      return redirect(res, '/');
    }

    // Plans, for someone already signed in (the free plan's "Upgrade" goes here).
    if (billing.enabled() && req.method === 'GET' && p === '/plans') {
      return send(res, 200, plansPage({ user, cfg, plans: await shownPlans().catch(() => []), upgrade: true, trial: null }));
    }

    // Signed in to App Factory: send them on to the app they were trying to open.
    if (p === '/gate/login' && req.method === 'GET') {
      const to = await gate.loginRedirect(user, url.searchParams);
      if (!to) return sendError(res, user, 'Unknown app', 'That address isn\'t an App Factory app.', 404);
      res.writeHead(302, { location: to, 'cache-control': 'no-store' });
      return res.end();
    }

    // A native Android app asks to sign in as this person: ask them first (see nativeLoginPage).
    if (p === '/native/login' && req.method === 'GET') {
      const fields = Object.fromEntries(['app', 'redirect', 'challenge', 'state'].map((k) => [k, url.searchParams.get(k) || '']));
      const r = await gate.nativeCheck(user, url.searchParams);
      if (r.error) return sendError(res, user, 'Can\'t sign in', r.error, 400);
      return send(res, 200, nativeLoginPage({ user, app: r.app, fields }));
    }

    // Every POST needs the per-session CSRF token.
    let form = {};
    if (req.method === 'POST') {
      // A guardrail is a whole document, so those forms may be bigger.
      form = await readForm(req, p === '/admin/guardrails/save' ? 400 * 1024 : undefined);
      if (form.csrf !== user.csrf) return sendError(res, user, 'Expired form', 'That page was out of date. Go back, refresh and try again.', 403);
      // The free plan has ended: no editing of any kind. They can still remove their app, upgrade, get help and sign out.
      if (isReadOnly(user.email) && /^\/apps(\/|$)/.test(p) && !/^\/apps\/[a-z0-9-]+\/delete$/.test(p)) {
        return renderHome(res, user, { error: READ_ONLY_MSG, status: 403 });
      }
    }

    if (p === '/native/login' && req.method === 'POST') {
      const r = await gate.nativeStart(user, new URLSearchParams(form));
      if (r.error) return sendError(res, user, 'Can\'t sign in', r.error, 400);
      res.writeHead(302, { location: r.location, 'cache-control': 'no-store' });
      return res.end();
    }

    if (p === '/auth/logout' && req.method === 'POST') {
      activity.signOut(user.email).catch(() => {});
      return redirect(res, '/', { 'set-cookie': cookie(SESSION_COOKIE, '', { maxAge: 0, secure }) });
    }
    // Stripe's own page to change plan, update a card or cancel.
    if (p === '/billing/portal' && req.method === 'POST' && billing.enabled()) {
      try {
        const to = await billing.portalUrl(user);
        return to ? redirect(res, to) : renderHome(res, user, { error: 'You have no plan to manage yet.', status: 400 });
      } catch (e) {
        return renderHome(res, user, { error: e.message, status: 502 });
      }
    }
    if (p === '/' && req.method === 'GET') {
      if (/^R-\d{1,6}$/.test(url.searchParams.get('help') || '')) return renderHome(res, user, { notice: `Thanks, request ${url.searchParams.get('help')} is with us. Our AI reads it first, with a person behind it; the reply comes by email and under Get help → Your requests.` });
      if (url.searchParams.get('welcome') === 'free') return renderHome(res, user, { notice: `Your free plan has started: ${billing.trialDays()} days, no card needed. ${cfg.githubOptional ? 'Connect your AI below, then tell it what to build' : 'Connect GitHub below, then make your app'}. After ${billing.trialDays()} days your app stays online, but it can't be changed unless you upgrade.` });
      if (url.searchParams.get('welcome')) return renderHome(res, user, { notice: `Welcome to ${cfg.orgName} App Factory. Your plan is active. ${cfg.githubOptional ? 'If your AI sent you here, go back to that chat and tell it to carry on. If not, connect it below' : 'Connect GitHub below, then make your first app'}.` });
      return renderHome(res, user, { notice: url.searchParams.get('linked') ? `Your GitHub account is connected. GitHub has emailed you an invitation to join ${cfg.githubOwner}, and one for each app you've been added to: accept them to start.` : null });
    }
    // The health box and the pills on the cards ask for this while the page is open.
    if (p === '/health.json' && req.method === 'GET') {
      if (!seesHealth(user)) return sendJson(403, { error: 'The health monitor is part of the Pro plan.' });
      const apps = (await registry.all()).filter((a) => canSee(a, user));
      return sendJson(200, healthParts(await healthFor(user, apps)));
    }
    if (p === '/apps' && req.method === 'POST') return createAppHandler(req, res, user, form);

    if (p === '/connector/disconnect' && req.method === 'POST') {
      await oauth.disconnect(user.email);
      return renderHome(res, user, { notice: 'Your AI tools are disconnected from App Factory. Connect again whenever you like.' });
    }

    // Connect GitHub: the person signs in to GitHub to prove the account is theirs.
    if (p === '/github/connect' && req.method === 'GET') {
      if (!ghOAuth.configured()) return sendError(res, user, 'Not set up yet', 'GitHub sign-in isn\'t set up in App Factory yet. Ask an admin.', 503);
      const state = randomId();
      return redirect(res, ghOAuth.authorizeUrl(state), {
        'set-cookie': cookie(GH_COOKIE, sign(secret, { state, email: user.email }, 600), { maxAge: 600, secure }),
      });
    }
    if (p === '/github/callback' && req.method === 'GET') {
      const pending = unsign(secret, parseCookies(req.headers.cookie)[GH_COOKIE]);
      if (!pending || pending.email !== user.email || url.searchParams.get('state') !== pending.state) {
        return renderHome(res, user, { error: 'GitHub sign-in expired or didn\'t match. Please try Connect GitHub again.', status: 400 });
      }
      if (url.searchParams.get('error')) return renderHome(res, user, { error: 'GitHub sign-in was cancelled.', status: 400 });
      try {
        const who = await ghOAuth.identify(url.searchParams.get('code'));
        const err = await editors.linkVerified(user, who);
        if (err) return renderHome(res, user, { error: err, status: 400 });
      } catch (e) {
        return renderHome(res, user, { error: e.message, status: 502 });
      }
      return redirect(res, '/?linked=1', { 'set-cookie': cookie(GH_COOKIE, '', { maxAge: 0, secure }) });
    }

    // The app's message board, or one waiting change's comments (?change=<branch>).
    const ms = p.match(/^\/apps\/([a-z0-9-]+)\/messages$/);
    if (ms && (req.method === 'GET' || req.method === 'POST')) {
      const app = await ownedApp(res, user, ms[1], 'edit');
      if (!app) return;
      const branch = String((req.method === 'POST' ? form.change : url.searchParams.get('change')) || '').slice(0, 100) || null;
      let error = null;
      if (req.method === 'POST') {
        const r = await ops.messages.post(app, user, { text: form.text, branch });
        if (!r.error) return redirect(res, `/apps/${app.slug}/messages${branch ? `?change=${encodeURIComponent(branch)}` : ''}#end`);
        error = r.error;
      }
      const { messages } = await ops.messages.read(app, user, { branch, mark: true });
      return send(res, error ? 400 : 200, messagesPage({ user, app, branch, messages, error, text: error ? form.text : '', canPost: !isReadOnly(user.email) }));
    }

    const rv = p.match(/^\/apps\/([a-z0-9-]+)\/review\/(on|off|approve|update)$/);
    if (rv && req.method === 'POST') {
      const [, slug, action] = rv;
      const app = await ownedApp(res, user, slug, action === 'update' ? 'edit' : 'manage');
      if (!app) return;
      if (action !== 'update' && !canPublish(app, user)) {
        return sendError(res, user, 'Not allowed', `Access to ${app.name} is limited, so only its owner (${app.createdBy}) can decide what goes live.`, 403);
      }
      try {
        if (action === 'on') await review.enable(app, user);
        if (action === 'off') await review.disable(app);
        if (action === 'update') await review.update(app, String(form.branch || ''));
        if (action === 'approve') {
          const { done } = await review.approve(app, String(form.branch || ''), user);
          ops.messages.approved(app, user, String(form.branch || ''), done);
        }
      } catch (e) {
        if (action === 'approve' || action === 'update' || e.conflict) return renderHome(res, user, { error: `${app.name}: ${e.message}`, status: 400 });
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
      return redirect(res, `/#app-${app.slug}`);
    }

    // Buying a domain name: search (GET), then buy (POST), which goes to Stripe Checkout.
    // The name is registered only once Stripe confirms the payment.
    const bd = p.match(/^\/apps\/([a-z0-9-]+)\/domain\/(search|buy)$/);
    if (bd && domains.enabled() && req.method === (bd[2] === 'buy' ? 'POST' : 'GET')) {
      const app = await ownedApp(res, user, bd[1], 'manage');
      if (!app) return;
      if (!domains.mayBuy(app, user)) return renderHome(res, user, { error: `${app.name}: a domain name can be bought by the app's owner, on a plan that includes an own web address (Pro).`, status: 403 });
      try {
        if (bd[2] === 'buy') {
          if (form.ack !== '1') return renderHome(res, user, { error: `${app.name}: tick the box to agree to the Domain Name Terms first.`, status: 400, domainSearch: { slug: app.slug, q: String(form.name || ''), results: [] } });
          return redirect(res, await domains.checkoutUrl(user, app, form.name));
        }
        const q = String(url.searchParams.get('q') || '');
        return renderHome(res, user, { domainSearch: { slug: app.slug, q, results: await domains.search(q) } });
      } catch (e) {
        return renderHome(res, user, { error: `${app.name}: ${e.message}`, status: e.status || 502, domainSearch: { slug: app.slug, q: String(url.searchParams.get('q') || form.name || ''), results: [] } });
      }
    }
    if (p === '/domains/success' && req.method === 'GET' && domains.enabled()) {
      try {
        const done = await domains.confirm(user, url.searchParams.get('session_id'));
        if (!done) return redirect(res, '/');
        return renderHome(res, user, { notice: `Thank you. ${done.domain} is being registered and pointed at your app. It usually works within a few minutes; refresh this page to see.` });
      } catch (e) {
        return renderHome(res, user, { error: `${e.message}. If you were charged, your domain appears on the app within a few minutes.`, status: 502 });
      }
    }

    // Take payments in the app: link the owner's Stripe account, or stop.
    const pm = p.match(/^\/apps\/([a-z0-9-]+)\/payments$/);
    if (pm && req.method === 'POST' && payments.enabled()) {
      const app = await ownedApp(res, user, pm[1], 'manage');
      if (!app) return;
      try {
        if (form.do === 'stop') { await payments.stop(app); return redirect(res, `/#app-${app.slug}`); }
        if (form.do === 'start' && provisioner.isRunning(app.slug)) return renderHome(res, user, { error: `${app.name}: a build or check is running. Try again when it has finished.`, status: 400 });
        const to = await payments.start(app, user, form.country);
        if (to) return redirect(res, to);
        return renderHome(res, user, { notice: `${app.name} can take payments. Ask your AI to add what you want to sell.` });
      } catch (e) {
        return renderHome(res, user, { error: e.message, status: e.status || 502 });
      }
    }
    // Back from Stripe's form (return), or its link had run out (continue).
    const pr = p.match(/^\/payments\/(return|continue)$/);
    if (pr && req.method === 'GET' && payments.enabled()) {
      const app = await registry.get(String(url.searchParams.get('app') || ''));
      if (!app || app.createdBy !== user.email) return redirect(res, '/');
      try {
        if (pr[1] === 'continue') return redirect(res, (await payments.continueUrl(app, user)) || '/');
        const a = await payments.refreshAccount(user.email);
        return renderHome(res, user, { notice: a?.ready ? `${app.name} can take payments. Ask your AI to add what you want to sell.` : `Thank you. Stripe is checking your details, or needs something more. "Take payments" on ${app.name} shows where it stands.` });
      } catch (e) {
        return renderHome(res, user, { error: `${app.name}: ${e.message}`, status: 502 });
      }
    }

    // Shared storage: give the app its own database. Turning it on again repairs it.
    const st = p.match(/^\/apps\/([a-z0-9-]+)\/storage$/);
    if (st && req.method === 'POST') {
      const app = await ownedApp(res, user, st[1], 'manage');
      if (!app) return;
      const r = await ops.enableStorage(app, user);
      if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
      return redirect(res, `/#app-${app.slug}`);
    }

    // Build (or rebuild) the app's Android app.
    const an = p.match(/^\/apps\/([a-z0-9-]+)\/android$/);
    if (an && req.method === 'POST') {
      const app = await ownedApp(res, user, an[1], 'manage');
      if (!app) return;
      const r = await ops.android.build(app, user, { name: form.name, themeColor: form.color, source: form.source });
      if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
      return renderHome(res, user, { notice: `${app.name}: the Android app is being built (${r.job.build}). It takes about 5 to 10 minutes: a build server is started for it, then deleted. Refresh this page to see when it's ready.` });
    }

    // Who can open the app: everyone at eWATER, chosen people, or only the owner.
    const ac = p.match(/^\/apps\/([a-z0-9-]+)\/access$/);
    if (ac && req.method === 'POST') {
      const app = await ownedApp(res, user, ac[1], 'manage');
      if (!app) return;
      const r = await ops.setAccess(app, user, form.mode, form.emails);
      if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
      if (r.invited) return renderHome(res, user, { notice: inviteNotice(app, r.invited, 'open') });
      return redirect(res, `/#app-${app.slug}`);
    }

    // Open paths: parts of an app that skip eWATER sign-in (Claude connectors, webhooks).
    // Only an admin can open paths; the owner can also close them.
    const op = p.match(/^\/apps\/([a-z0-9-]+)\/open-paths$/);
    if (op && req.method === 'POST') {
      const app = await ownedApp(res, user, op[1], 'manage');
      if (!app) return;
      const parsed = parseOpenPaths(form.paths);
      if (parsed.error) return renderHome(res, user, { error: `${app.name}: ${parsed.error}`, status: 400 });
      if (parsed.paths.length && !user.isAdmin) return sendError(res, user, 'Not allowed', 'Only an admin can open paths. Owners can close them.', 403);
      if (parsed.paths.length && !limits.forApp(app).openPaths) return renderHome(res, user, { error: `${app.name}: its owner's plan doesn't include paths open without sign-in. Pro does.${cfg.publicApps ? ' A public app doesn\'t need them: webhooks already reach it.' : ''}`, status: 400 });
      if (provisioner.isRunning(app.slug)) return renderHome(res, user, { error: `${app.name}: a build or check is running. Try again when it has finished.`, status: 400 });
      if (parsed.paths.length) {
        // Stored closed; the paths open once the app has passed its check.
        app.open = { paths: parsed.paths, by: user.email, at: new Date().toISOString(), closed: 'Waiting for the check that the app guards these paths itself' };
      } else {
        app.open = null;
      }
      await registry.put(app);
      if (parsed.paths.length && app.coolifyUuid) provisioner.run(app);
      return redirect(res, `/#app-${app.slug}`);
    }

    // The app on a domain its owner brought (plans that include it).
    const dm = p.match(/^\/apps\/([a-z0-9-]+)\/domain$/);
    if (dm && req.method === 'POST') {
      const app = await ownedApp(res, user, dm[1], 'manage');
      if (!app) return;
      const r = await ops.setDomain(app, user, form.domain);
      if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
      return redirect(res, `/#app-${app.slug}`);
    }

    // Move the app's own web address to another of the owner's apps.
    const mv = p.match(/^\/apps\/([a-z0-9-]+)\/domain\/move$/);
    if (mv && req.method === 'POST') {
      const app = await ownedApp(res, user, mv[1], 'manage');
      if (!app) return;
      const r = await ops.moveDomain(app, user, form.to);
      if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
      return redirect(res, `/#app-${r.to.slug}`);
    }

    // All of an app's secrets on one page: edit any, add one, and remove the unused.
    const sp = p.match(/^\/apps\/([a-z0-9-]+)\/secrets$/);
    if (sp && req.method === 'GET') {
      const app = await ownedApp(res, user, sp[1], 'manage');
      if (!app) return;
      try {
        const o = await ops.secretsOverview(app);
        if (o.error) return sendError(res, user, 'Not ready', o.error, 409);
        return send(res, 200, secretsPage({ user, app, ...o }));
      } catch (e) {
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
    }
    const sr = p.match(/^\/apps\/([a-z0-9-]+)\/secrets\/remove$/);
    if (sr && req.method === 'POST') {
      const app = await ownedApp(res, user, sr[1], 'manage');
      if (!app) return;
      const back = async (extra) => { const o = await ops.secretsOverview(app).catch(() => ({ rows: [], waiting: [] })); return send(res, extra.error ? 400 : 200, secretsPage({ user, app, ...o, ...extra })); };
      try {
        const r = await ops.removeSecret(app, user, form.name);
        if (r.error) return back({ error: r.error });
        return back({ notice: `${r.key} was removed from ${app.name}.${r.restarting ? ' The app is restarting without it.' : ''}` });
      } catch (e) {
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
    }
    // A secret (API key, token, password) typed into the app's card or the secrets page:
    // straight to the app's settings. Any Save saves every box that has a value in it.
    if (sp && req.method === 'POST') {
      const app = await ownedApp(res, user, sp[1], 'manage');
      if (!app) return;
      const entries = {};
      if (form.name && form.value) entries[String(form.name).trim()] = form.value;
      for (const [k, v] of Object.entries(form)) if (k.startsWith('v_') && v) entries[k.slice(2)] = v;
      const fromPage = Object.keys(form).some((k) => k.startsWith('v_') || k === 'new_name');
      if (form.new_name && form.new_value) entries[String(form.new_name).trim()] = form.new_value;
      try {
        const r = await ops.setSecrets(app, user, entries);
        if (fromPage) {
          const o = await ops.secretsOverview(app).catch(() => ({ rows: [], waiting: [] }));
          if (r.error) return send(res, 400, secretsPage({ user, app, ...o, error: r.error }));
          return send(res, 200, secretsPage({ user, app, ...o, notice: `Saved ${r.keys.join(', ')} on ${app.name}. ${r.restarting ? 'The app is restarting with the new values.' : 'A build is running, so use Redeploy when it has finished to apply them.'}` }));
        }
        if (r.error) return renderHome(res, user, { error: `${app.name}: ${r.error}`, status: 400 });
        return renderHome(res, user, { notice: `${r.keys.join(", ")} ${r.keys.length > 1 ? "are" : "is"} saved on ${app.name}. ${r.restarting ? 'The app is restarting with it.' : 'A build is running, so use Redeploy when it has finished to apply it.'}` });
      } catch (e) {
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
    }

    const em = p.match(/^\/apps\/([a-z0-9-]+)\/editors\/(add|remove)$/);
    if (em && req.method === 'POST') {
      const app = await ownedApp(res, user, em[1], 'manage');
      if (!app) return;
      try {
        const r = em[2] === 'add' ? await ops.addEditor(app, user, form.email) : await ops.removeEditor(app, user, form.email);
        if (r.error) return renderHome(res, user, { error: r.error, status: 400 });
        if (r.invited) return renderHome(res, user, { notice: inviteNotice(app, r.invited, 'edit') });
      } catch (e) {
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
      return redirect(res, `/#app-${app.slug}`);
    }

    const m = p.match(/^\/apps\/([a-z0-9-]+)\/(retry|redeploy|delete)$/);
    if (m && req.method === 'POST') {
      const [, slug, action] = m;
      const app = await ownedApp(res, user, slug, action === 'delete' ? 'admin' : 'edit');
      if (!app) return;
      try {
        if (action === 'retry' || (action === 'redeploy' && app.coolifyUuid)) {
          if (app.suspended) return renderHome(res, user, { error: `${app.name} is paused: ${app.suspended.reason}. It starts again when the owner has a plan.`, status: 400 });
          const over = limits.buildRefusal(app);
          if (over) return renderHome(res, user, { error: `${app.name}: ${over}`, status: 400 });
        }
        if (action === 'retry') provisioner.run(app);
        if (action === 'redeploy' && app.coolifyUuid) {
          if (provisioner.isRunning(app.slug)) return redirect(res, '/');
          provisioner.run(app, { rebuild: true }); // rebuilds, then re-checks before marking it live
        }
        if (action === 'delete') {
          // The admin must have typed the app's name, so the wrong app can't be removed by a slip.
          if (String(form.confirm || '').trim() !== app.name) {
            return renderHome(res, user, { error: `${app.name} was not removed. To remove it, type its name exactly: ${app.name}`, status: 400 });
          }
          if (app.coolifyUuid) {
            try {
              await coolify.deleteApp(app.coolifyUuid);
            } catch (e) {
              if (e.status !== 404) throw e;
            }
          }
          await gate.removeRoute(slug);
          await domains.release(app);
          await android.remove(slug).catch(() => {});
          // The repo is deleted for good. If GitHub refuses, the app stays listed with the error,
          // and removing it again picks up from here.
          if (app.repo) await github.deleteRepo(cfg.githubOwner, app.repo);
          await discussions.remove(slug);
          await registry.remove(slug);
        }
      } catch (e) {
        return sendError(res, user, 'That didn\'t work', e.message, 502);
      }
      return redirect(res, '/');
    }

    // Guardrails and templates: what every AI building apps here is told to follow.
    if (p === '/admin/guidance' || p.startsWith('/admin/guardrails/') || p.startsWith('/admin/templates/')) {
      if (!user.isAdmin) return sendError(res, user, 'Not allowed', 'Admins only.', 403);
      const show = async (extra = {}, status = 200) => {
        const sources = await guidance.listSources();
        const files = {};
        for (const s of sources) files[s.id] = (await guidance.listFiles(s.id))?.files || [];
        const guardrails = [];
        for (const g of await guidance.listGuardrails()) guardrails.push({ ...g, text: (await guidance.readGuardrail(g.name)).text });
        return send(res, status, guidancePage({ user, cfg, guardrails, sources, files, ...extra }));
      };
      if (req.method === 'GET' && p === '/admin/guidance') return show({ notice: url.searchParams.get('saved') ? 'Saved.' : null });
      if (req.method !== 'POST') return sendError(res, user, 'Not found', 'There is nothing here.', 404);
      let r = {};
      if (p === '/admin/guardrails/save') r = await guidance.saveGuardrail(form.name, form.content);
      else if (p === '/admin/guardrails/delete') await guidance.removeGuardrail(String(form.name || ''));
      else if (p === '/admin/templates/add') r = await guidance.addSource({ name: form.name, url: form.url, username: form.username, token: form.token }, user.email);
      else if (p === '/admin/templates/sync') r = await guidance.sync(String(form.id || ''));
      else if (p === '/admin/templates/delete') await guidance.removeSource(String(form.id || ''));
      else return sendError(res, user, 'Not found', 'There is nothing here.', 404);
      // A repo that was added but couldn't be fetched is kept in the list with its error.
      if (r.error && !r.id) return show({ error: r.error, form: p === '/admin/guardrails/save' ? { name: form.name, content: form.content } : { tname: form.name, url: String(form.url || '').replace(/\/\/[^@/]*@/, '//'), username: form.username } }, 400);
      (deps.log || console).info?.(`[guidance] ${user.email} ${p.replace('/admin/', '')} ${form.name || form.id || ''}`);
      return redirect(res, '/admin/guidance?saved=1');
    }

    // Plans, limits and capacity: what each plan may use, and how the server is doing.
    if (p === '/admin/limits' || p.startsWith('/admin/limits/')) {
      if (!user.isAdmin) return sendError(res, user, 'Not allowed', 'Admins only.', 403);
      await limits.ready;
      const show = async (extra = {}, status = 200) => send(res, status, limitsPage({ user, cfg, fields: FIELDS, plans: limits.planIds().map((id) => limits.ofPlan(id)), overrides: limits.overrides(), report: await service.report(), ...extra }));
      if (req.method === 'GET' && p === '/admin/limits') return show({ notice: url.searchParams.get('saved') ? 'Saved. Running apps pick up new memory and CPU limits within a few minutes.' : url.searchParams.get('checked') ? 'The checks have run.' : null });
      if (req.method === 'POST' && p === '/admin/limits/save') {
        const r = await limits.save(form.plan, form);
        if (r.error) return show({ error: r.error }, 400);
        (deps.log || console).info?.(`[limits] ${user.email} changed the ${r.plan} plan's limits`);
        service.check().catch(() => {});
        return redirect(res, '/admin/limits?saved=1');
      }
      if (req.method === 'POST' && p === '/admin/limits/check') {
        await service.check();
        return redirect(res, '/admin/limits?checked=1');
      }
      return sendError(res, user, 'Not found', 'There is nothing here.', 404);
    }

    // Everyone who has signed in (website or AI tool), and where each of them stands.
    if (p === '/admin/users' && req.method === 'GET') {
      if (!user.isAdmin) return sendError(res, user, 'Not allowed', 'Admins only.', 403);
      return send(res, 200, usersPage({ user, cfg, people: await peopleReport(), billingOn: billing.enabled() }));
    }

    if (p === '/admin' && req.method === 'GET') {
      if (!user.isAdmin) return sendError(res, user, 'Not allowed', 'Admins only.', 403);
      return send(res, 200, adminPage({ user, cfg, missing: missingSettings(cfg), checks: await adminChecks(), payments: payments.adminStatus(), notice: url.searchParams.get('payments') ? 'Payments in apps: saved.' : null }));
    }
    // Payments in apps: off, admins' own apps, or everyone on a plan with them.
    if (p === '/admin/payments' && req.method === 'POST') {
      if (!user.isAdmin) return sendError(res, user, 'Not allowed', 'Admins only.', 403);
      try {
        await payments.setAudience(String(form.audience || ''), user.email);
      } catch (e) {
        return send(res, e.status || 502, adminPage({ user, cfg, missing: missingSettings(cfg), checks: await adminChecks(), payments: payments.adminStatus(), error: e.message }));
      }
      return redirect(res, '/admin?payments=saved#payments');
    }

    return sendError(res, user, 'Not found', 'There is nothing here.', 404);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      (deps.log || console).error?.(e);
      if (!res.headersSent) send(res, e.status || 500, errorPage({ title: 'Something went wrong', message: e.status ? e.message : 'Unexpected error. Try again.' }).html);
      else res.end();
    });
  });
  server.resume = async () => {
    // Rewrites the proxy's sign-in check with this container's current internal address.
    // Plans first, so each app's route is written for the plan its owner really has.
    await billing.refresh().catch(() => {});
    await limits.ready;
    health.start?.();
    await gate.healAll?.();
    (deps.log || console).info?.(`[gate] proxy asks ${gate.verifyAddress?.()}`);
    await provisioner.resume?.();
    // Bring the copies of the admins' template repos up to date, now and once a day.
    guidance.syncAll().catch((e) => (deps.log || console).error?.(`[guidance] ${e.message}`));
    setInterval(() => guidance.syncAll().catch(() => {}), 24 * 3600 * 1000).unref();
    setInterval(() => registry.refresh?.().catch(() => {}), 30 * 1000).unref();
    // The service checks: plans that ended, limits, database space, the "Built with" line.
    setTimeout(() => service.check().catch(() => {}), 60 * 1000).unref();
    setInterval(() => service.check().catch(() => {}), cfg.serviceCheckMinutes * 60 * 1000).unref();
    // Domain names still being registered (a restart, or a slow registry): keep at them.
    domains.sweep().catch((e) => (deps.log || console).error?.(`[domains] ${e.message}`));
    setInterval(() => domains.sweep().catch(() => {}), 2 * 60 * 1000).unref();
    // The Android build server: started when a build waits, deleted when none does.
    android.tick();
    setInterval(() => android.tick(), 20 * 1000).unref();
    // People who connected GitHub before App Factory added members: invite them now.
    editors.syncMembers().catch((e) => (deps.log || console).error?.(`[editors] ${e.message}`));
  };
  server.service = service;
  server.limits = limits;
  server.billing = billing;
  server.registry = registry;
  server.connector = connector;
  server.android = android;
  server.health = health;
  server.domains = domains;
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cfg = loadConfig();
  if (cfg.sessionSecret.length < 32) {
    console.error('SESSION_SECRET must be set to at least 32 random characters.');
    process.exit(1);
  }
  const missing = missingSettings(cfg);
  if (missing.length) console.warn(`App Factory is missing settings: ${missing.join(', ')}`);
  const server = createApp(cfg);
  server.listen(cfg.port, () => {
    console.log(`App Factory on :${cfg.port} (${cfg.publicUrl})`);
    server.resume();
  });
}
