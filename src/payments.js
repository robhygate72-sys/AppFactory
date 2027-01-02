// Payments for the apps people build: their customers pay them, not App Factory.
// An admin switches it on at /admin: off, admins' own apps only, or everyone on a plan with it.
// It uses the same Stripe key as plans (src/billing.js), and sets up its own webhook in Stripe
// the first time. PAYMENTS_STRIPE_KEY gives it a key of its own instead, such as a test one while
// plans are charged for real; with a test key only admins' apps can ever use it.
//
// How it works (Stripe Connect):
//  1. An app's owner taps "Take payments" on the app's card. They get a Stripe account of
//     their own, linked to ours; Stripe checks who they are and takes their bank details.
//     Stripe charges them its fees and carries the risk of losses. One account serves all of
//     a person's apps.
//  2. The app asks App Factory for a payment page (POST /api/payments/checkout) with its own
//     AF_PAYMENTS_KEY. It never holds a Stripe key. The payment is a "direct charge": it is
//     made on the owner's account, and the money never passes through ours.
//  3. When Stripe says it is paid (or refunded), App Factory tells the app by POSTing the
//     payment's id to its /af/payments. That is only a nudge: the app then asks for the
//     payment (GET /api/payments/checkout/<id>), so a made-up nudge achieves nothing.
//  4. Stripe pays the owner's bank on the last day of each month.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { verifyStripeSignature } from './billing.js';

const API_VERSION = '2026-12-16.endive';
export const AUDIENCES = ['off', 'admins', 'all'];
const EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'charge.refunded'];
const RETRY_FOR_MS = 24 * 3600000; // after this an app that can't be told is given up on
const CALLS_PER_MINUTE = 120;
const MAX_TOTAL = 1000000; // in the currency's smallest unit: 10,000.00

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const norm = (e) => String(e || '').trim().toLowerCase();

// Each app's own key for the calls above. Derived, so nothing extra is stored.
export const appPaymentsKey = (cfg, slug) => `afp_${slug}_${crypto.createHmac('sha256', cfg.sessionSecret).update(`app-factory:app-payments:${slug}`).digest('hex')}`;
function slugOfKey(cfg, key) {
  const slug = /^afp_([a-z0-9-]+)_[0-9a-f]{64}$/.exec(key || '')?.[1];
  if (!slug) return null;
  return crypto.timingSafeEqual(Buffer.from(key), Buffer.from(appPaymentsKey(cfg, slug))) ? slug : null;
}

// A path on the app itself, never another site.
function returnUrl(base, p, what) {
  if (typeof p !== 'string' || !p.startsWith('/') || /[\\\s{}#]/.test(p) || p.length > 500) fail(400, `${what} must be a path of this app, such as "/thanks".`);
  const u = new URL(p, base);
  if (u.origin !== new URL(base).origin) fail(400, `${what} must be a path of this app, such as "/thanks".`);
  return u.href;
}

export function createPayments({ cfg, registry, limits, coolify, ops, fetchImpl = fetch, appFetch = fetch, onChange = () => {}, log = console, now = () => Date.now() }) {
  const key = cfg.paymentsStripeKey || cfg.stripeSecretKey || '';
  const mode = /^(sk|rk)_test_/.test(key) ? 'test' : 'live';

  // ---- the switch ----
  // Kept per mode, so a test webhook's secret is never used for live events:
  // { live: { audience, webhookId, webhookSecret, by, at } }
  const file = path.join(cfg.dataDir || '.', 'payments.json');
  let saved = {};
  const audience = () => {
    if (!key) return 'off';
    const a = saved[mode]?.audience || (cfg.paymentsStripeKey ? 'all' : 'off');
    return mode === 'test' && a === 'all' ? 'admins' : a;
  };
  const enabled = () => audience() !== 'off';
  const secret = () => cfg.paymentsWebhookSecret || saved[mode]?.webhookSecret || '';
  const tell = () => onChange({ forEveryone: audience() === 'all' });
  const ready = (async () => {
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')) || {}; } catch (e) { if (e.code !== 'ENOENT') log.error?.(`[payments] payments.json: ${e.message}`); }
    tell();
  })();
  async function save(patch) {
    saved = { ...saved, [mode]: { ...(saved[mode] || {}), ...patch } };
    await fs.mkdir(cfg.dataDir, { recursive: true });
    await fs.writeFile(`${file}.tmp`, JSON.stringify(saved, null, 2), { mode: 0o600 });
    await fs.rename(`${file}.tmp`, file);
    tell();
  }
  // Makes the address Stripe sends linked accounts' events to. Only Stripe's answer to this
  // call holds its secret, so one left from an earlier try is replaced.
  async function makeWebhook() {
    const url = `${cfg.publicUrl}/stripe/connect-webhook`;
    const old = ((await stripe('GET', '/v1/webhook_endpoints?limit=100')).data || []).filter((w) => w.url === url);
    const form = { url, connect: 'true', api_version: API_VERSION, description: 'App Factory: payments in apps' };
    EVENTS.forEach((e, i) => { form[`enabled_events[${i}]`] = e; });
    const made = await stripe('POST', '/v1/webhook_endpoints', { form });
    await save({ webhookId: made.id, webhookSecret: made.secret });
    for (const w of old) await stripe('DELETE', `/v1/webhook_endpoints/${encodeURIComponent(w.id)}`).catch((e) => log.error?.(`[payments] old webhook ${w.id}: ${e.message}`));
  }

  async function stripe(method, path, { form, json, account, idempotencyKey } = {}) {
    const res = await fetchImpl(`https://api.stripe.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        'stripe-version': API_VERSION,
        ...(account ? { 'stripe-account': account } : {}),
        ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
        ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : json ? { 'content-type': 'application/json' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : json ? JSON.stringify(json) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Stripe: ${body?.error?.message || res.status}`), { status: 502, stripeStatus: res.status });
    return body;
  }

  // ---- who may use it ----
  const isAdmin = (email) => (cfg.adminEmails || []).includes(norm(email));
  // null when this app may take payments, or the reason it can't.
  function refusal(app) {
    if (!enabled()) return 'Built-in payments are switched off';
    if (audience() === 'admins' && !isAdmin(app.createdBy)) return 'Built-in payments are still being tested';
    const l = limits.forApp(app);
    if (l.kind === 'none' || !l.appPayments) return 'Built-in payments are part of Pro';
    return null;
  }
  const isOn = (app) => !!app.payments?.[mode]?.on;

  // ---- the owner's linked Stripe account ----
  const accountOf = async (email) => (await registry.getUser(norm(email)))?.payments?.[mode] || null;
  async function saveAccount(email, patch) {
    const person = (await registry.getUser(norm(email))) || {};
    const entry = { ...(person.payments?.[mode] || {}), ...patch };
    await registry.putUser(norm(email), { ...person, payments: { ...(person.payments || {}), [mode]: entry } });
    return entry;
  }

  // Asks Stripe how the account stands. Once it can take payments, it is put on monthly payouts.
  async function refreshAccount(email) {
    const mine = await accountOf(email);
    if (!mine?.id) return null;
    const a = await stripe('GET', `/v2/core/accounts/${encodeURIComponent(mine.id)}?include[0]=configuration.merchant&include[1]=requirements`);
    const ready = a.configuration?.merchant?.capabilities?.card_payments?.status === 'active';
    const patch = { ready, checkedAt: new Date(now()).toISOString() };
    if (ready && mine.payouts !== 'monthly') {
      try {
        // The 31st means the last day in a shorter month.
        await stripe('POST', '/v1/balance_settings', { account: mine.id, form: { 'payments[payouts][schedule][interval]': 'monthly', 'payments[payouts][schedule][monthly_payout_days][]': '31' } });
        patch.payouts = 'monthly';
      } catch (e) {
        // They can still be paid; it just follows Stripe's usual timing until this works.
        patch.payouts = 'default';
        log.error?.(`[payments] ${email}: monthly payouts not set: ${e.message}`);
      }
    }
    return saveAccount(email, patch);
  }

  async function onboardingUrl(app, account) {
    const link = await stripe('POST', '/v2/core/account_links', {
      json: {
        account,
        use_case: {
          type: 'account_onboarding',
          account_onboarding: {
            configurations: ['merchant'],
            return_url: `${cfg.publicUrl}/payments/return?app=${encodeURIComponent(app.slug)}`,
            refresh_url: `${cfg.publicUrl}/payments/continue?app=${encodeURIComponent(app.slug)}`,
          },
        },
      },
    });
    return link.url;
  }

  // ---- the app's own calls ----
  const calls = new Map(); // slug -> { minute, n }
  async function callingApp(authorization) {
    const slug = slugOfKey(cfg, /^Bearer\s+(\S+)$/i.exec(authorization || '')?.[1]);
    const app = slug ? await registry.get(slug) : null;
    if (!app) fail(401, 'Send this app\'s AF_PAYMENTS_KEY as "Authorization: Bearer <key>".');
    const minute = Math.floor(now() / 60000);
    const c = calls.get(slug);
    const n = c?.minute === minute ? c.n + 1 : 1;
    calls.set(slug, { minute, n });
    if (n > CALLS_PER_MINUTE) fail(429, 'Too many calls. Try again in a minute.');
    const account = await accountOf(app.createdBy);
    if (!account?.id) fail(403, 'The app\'s owner hasn\'t linked a Stripe account yet.');
    return { app, account };
  }

  function view(s) {
    const charge = s.payment_intent?.latest_charge;
    const refunded = (typeof charge === 'object' && charge?.amount_refunded) || 0;
    return {
      id: s.id,
      paid: s.payment_status === 'paid',
      refunded: refunded > 0 && refunded >= (s.amount_total || 0),
      refunded_amount: refunded,
      amount: s.amount_total,
      currency: s.currency,
      reference: s.client_reference_id || null,
      customer_email: s.customer_details?.email || s.customer_email || null,
      test: !s.livemode,
    };
  }

  async function checkout(app, account, body) {
    // Only new sales stop when it is turned off: what was sold before can still be looked up.
    if (!isOn(app)) fail(403, 'Payments are not turned on for this app. Its owner turns them on from the app\'s card in App Factory.');
    const why = refusal(app);
    if (why) fail(403, `${why}.`);
    if (app.suspended) fail(403, 'This app is paused.');
    if (!account.ready && !(await refreshAccount(app.createdBy))?.ready) fail(409, 'The app\'s owner hasn\'t finished setting up their Stripe account, so it can\'t take payments yet.');
    const currency = String(body?.currency || 'gbp').toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) fail(400, 'currency must be a three-letter code, such as "gbp".');
    const items = body?.items;
    if (!Array.isArray(items) || !items.length || items.length > 20) fail(400, 'items must be a list of 1 to 20 things to pay for.');
    const reference = body.reference == null ? '' : String(body.reference);
    if (reference && !/^[A-Za-z0-9_-]{1,200}$/.test(reference)) fail(400, 'reference may hold letters, digits, "-" and "_", up to 200.');
    const email = body.customer_email == null ? '' : String(body.customer_email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'customer_email isn\'t an email address.');
    const base = app.domain?.live ? `https://${app.domain.host}` : app.url;
    const success = returnUrl(base, body.success_path, 'success_path');
    const form = {
      mode: 'payment',
      success_url: `${success}${success.includes('?') ? '&' : '?'}payment={CHECKOUT_SESSION_ID}`,
      cancel_url: returnUrl(base, body.cancel_path ?? '/', 'cancel_path'),
      'metadata[af_app]': app.slug,
      'payment_intent_data[metadata][af_app]': app.slug,
      ...(reference ? { client_reference_id: reference } : {}),
      ...(email ? { customer_email: email } : {}),
    };
    let total = 0;
    items.forEach((it, i) => {
      const name = String(it?.name || '').trim();
      const quantity = it?.quantity ?? 1;
      if (!name || name.length > 200) fail(400, 'Each item needs a name, up to 200 letters.');
      if (!Number.isInteger(it.amount) || it.amount < 1) fail(400, 'Each item\'s amount is a whole number in the currency\'s smallest unit: 499 means £4.99.');
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) fail(400, 'quantity is a whole number from 1 to 999.');
      total += it.amount * quantity;
      form[`line_items[${i}][price_data][currency]`] = currency;
      form[`line_items[${i}][price_data][product_data][name]`] = name;
      form[`line_items[${i}][price_data][unit_amount]`] = String(it.amount);
      form[`line_items[${i}][quantity]`] = String(quantity);
    });
    if (total > MAX_TOTAL) fail(400, `One payment can be up to ${MAX_TOTAL} in the currency's smallest unit.`);
    const fee = Math.floor((total * cfg.paymentsFeePercent) / 100);
    if (fee > 0) form['payment_intent_data[application_fee_amount]'] = String(fee);
    const s = await stripe('POST', '/v1/checkout/sessions', { account: account.id, form });
    return { id: s.id, url: s.url };
  }

  // Tells the app. Resolves to true once there is nothing more to do.
  async function nudge(app, body) {
    if (app.asleep) { ops.wake(app); return false; }
    try {
      const res = await appFetch(`http://${app.coolifyUuid}:${cfg.appPort}/af/payments`, {
        method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      return res.status < 500; // an app without /af/payments answers 404, and checks when the buyer returns
    } catch (e) {
      log.error?.(`[payments] ${app.slug} could not be told about ${body.id}: ${e.message}`);
      return false;
    }
  }

  const api = {
    ready, enabled, mode, audience,
    // For /admin.
    adminStatus: () => ({ configured: !!key, mode, ownKey: !!cfg.paymentsStripeKey, audience: audience(), webhook: !!secret(), by: saved[mode]?.by || null, at: saved[mode]?.at || null, feePercent: cfg.paymentsFeePercent }),
    // Switches it off, on for admins' own apps, or on for everyone whose plan has it. Turning it
    // on first asks Stripe whether Connect is ready, and sets up the webhook.
    async setAudience(to, by) {
      await ready;
      if (!AUDIENCES.includes(to)) fail(400, 'Choose off, your own apps, or everyone on Pro.');
      if (!key) fail(400, 'App Factory has no Stripe key.');
      if (to === 'all' && mode === 'test') fail(400, 'With a Stripe test key only admins\' apps can take payments.');
      if (to !== 'off') {
        try {
          await stripe('GET', '/v2/core/accounts?limit=1');
        } catch (e) {
          fail(502, `Stripe won't let App Factory link accounts yet. Turn on Connect at dashboard.stripe.com/connect, then try again. (${e.message})`);
        }
        if (!secret()) await makeWebhook();
      }
      await save({ audience: to, by, at: new Date(now()).toISOString() });
      log.info?.(`[payments] ${by} set built-in payments to ${to} (${mode})`);
    },
    refusal, isOn, accountOf, refreshAccount,

    // For the app's card: everything it shows, or null to leave the row out.
    async status(app) {
      await ready;
      if (!enabled() || (audience() === 'admins' && !isAdmin(app.createdBy))) return null;
      const a = await accountOf(app.createdBy);
      return { mode, on: isOn(app), refusal: refusal(app), linked: !!a?.id, ready: !!a?.ready, payouts: a?.payouts || null, feePercent: cfg.paymentsFeePercent };
    },

    // "Take payments": turns it on for this app, and gives where to send the owner next
    // (Stripe, until their account is ready), or null when there is nothing left to do.
    async start(app, user, country) {
      const why = refusal(app);
      if (why) fail(403, `${app.name}: ${why.replace(/^./, (c) => c.toLowerCase())}.`);
      if (norm(app.createdBy) !== norm(user.email)) fail(403, `${app.name}: only its owner can turn on payments, because the money goes to them.`);
      if (!app.coolifyUuid) fail(400, `${app.name} has to finish setting up first.`);
      let account = await accountOf(user.email);
      if (!account?.id) {
        const c = String(country || '').toLowerCase();
        if (!/^[a-z]{2}$/.test(c)) fail(400, `${app.name}: choose the country you or your business is based in.`);
        const made = await stripe('POST', '/v2/core/accounts', {
          // Tapping twice makes one account, not two.
          idempotencyKey: `af-account-${crypto.createHash('sha256').update(`${mode}:${norm(user.email)}:${c}`).digest('hex').slice(0, 32)}`,
          json: {
            contact_email: user.email,
            display_name: user.name || user.email,
            dashboard: 'full',
            identity: { country: c },
            configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
            defaults: { responsibilities: { fees_collector: 'stripe', losses_collector: 'stripe' } },
          },
        });
        account = await saveAccount(user.email, { id: made.id, country: c, ready: false, at: new Date(now()).toISOString() });
        log.info?.(`[payments] ${user.email} has a linked Stripe account (${mode})`);
      }
      // The app's key goes in its settings once; the restart picks it up.
      const first = !app.payments?.key;
      if (first) {
        await coolify.setEnv(app.coolifyUuid, 'AF_PAYMENTS_KEY', appPaymentsKey(cfg, app.slug));
        await coolify.setEnv(app.coolifyUuid, 'AF_PAYMENTS_URL', `${cfg.publicUrl}/api/payments`);
      }
      app.payments = { ...(app.payments || {}), key: true, [mode]: { on: true, at: new Date(now()).toISOString() } };
      await registry.put(app);
      if (first) ops.redeploy(app);
      if (!account.ready) account = await refreshAccount(user.email);
      return account.ready ? null : onboardingUrl(app, account.id);
    },

    async stop(app) {
      if (!app.payments?.[mode]) return;
      app.payments = { ...app.payments, [mode]: { ...app.payments[mode], on: false } };
      await registry.put(app);
    },

    // A fresh link to the part of Stripe's form they haven't finished.
    async continueUrl(app, user) {
      if (norm(app.createdBy) !== norm(user.email)) return null;
      const a = await accountOf(user.email);
      return a?.id ? onboardingUrl(app, a.id) : null;
    },

    // POST /api/payments/checkout and GET /api/payments/checkout/<id>, called by the app.
    async handle(method, path, authorization, readJson) {
      try {
        await ready;
        if (!key) fail(404, 'Not found');
        const { app, account } = await callingApp(authorization);
        if (method === 'POST' && path === '/checkout') return { status: 200, body: await checkout(app, account, await readJson()) };
        const id = /^\/checkout\/(cs_[A-Za-z0-9_]{1,200})$/.exec(path)?.[1];
        if (method === 'GET' && id) {
          let s;
          try {
            s = await stripe('GET', `/v1/checkout/sessions/${id}?expand[]=payment_intent.latest_charge`, { account: account.id });
          } catch (e) { if (e.stripeStatus === 404) fail(404, 'No such payment.'); throw e; }
          // The owner's other apps share the account: an app sees only its own payments.
          if (s.metadata?.af_app !== app.slug) fail(404, 'No such payment.');
          return { status: 200, body: view(s) };
        }
        return { status: 404, body: { error: 'Not found' } };
      } catch (e) {
        if (!e.status || e.status >= 500) log.error?.(`[payments] ${e.message}`);
        return { status: e.status || 500, body: { error: e.status ? e.message : 'Something went wrong' } };
      }
    },

    // POST /stripe/connect-webhook: events from the linked accounts. Returns the HTTP status;
    // anything but 200 makes Stripe send it again later.
    async webhook(rawBody, signature) {
      await ready;
      // Still listening when switched off, so refunds of earlier sales get through.
      if (!key || !secret()) return 404;
      if (!verifyStripeSignature(secret(), rawBody, signature, now())) return 400;
      let event;
      try { event = JSON.parse(rawBody); } catch { return 400; }
      const obj = event?.data?.object || {};
      const paid = (event.type === 'checkout.session.completed' && obj.payment_status === 'paid') || event.type === 'checkout.session.async_payment_succeeded';
      const refunded = event.type === 'charge.refunded';
      if ((!paid && !refunded) || !event.account || !!event.livemode !== (mode === 'live')) return 200;
      try {
        const app = obj.metadata?.af_app ? await registry.get(String(obj.metadata.af_app)) : null;
        // The account's own owner can put any label on a payment: it counts only for their own apps.
        if (!app || (await accountOf(app.createdBy))?.id !== event.account) return 200;
        let id = obj.id;
        if (refunded) {
          const found = await stripe('GET', `/v1/checkout/sessions?limit=1&payment_intent=${encodeURIComponent(obj.payment_intent)}`, { account: event.account });
          id = found.data?.[0]?.id;
          if (!id) return 200;
        }
        if (await nudge(app, { type: paid ? 'paid' : 'refunded', id })) return 200;
        // One broken app must not leave Stripe seeing this address as failing for ever.
        return now() - event.created * 1000 > RETRY_FOR_MS ? 200 : 503;
      } catch (e) {
        log.error?.(`[payments] webhook ${event.type}: ${e.message}`);
        return 500;
      }
    },

    // For the AI building the app (get_app): whether it can be used, and how.
    async describe(app) {
      const s = await api.status(app);
      if (!s) return undefined;
      if (!s.on) return { state: 'off', note: s.refusal ? `${s.refusal}.` : 'The owner can turn it on: App Factory, the app\'s card, "Take payments". Money goes to their own bank through Stripe, and the app needs no Stripe keys.' };
      return {
        state: s.refusal ? `stopped: ${s.refusal}` : s.ready ? 'ready' : 'waiting for the owner to finish setting up Stripe, from "Take payments" on the app\'s card',
        mode: s.mode === 'test' ? 'test: no real money. Pay with card 4242 4242 4242 4242, any future date and any CVC.' : 'live: real money',
        how: HOW,
      };
    },
  };
  return api;
}

export const HOW = [
  'The app has AF_PAYMENTS_URL and AF_PAYMENTS_KEY in its environment. Call these from the server only, with the header "Authorization: Bearer <AF_PAYMENTS_KEY>"; never send the key to the browser. The app needs no Stripe keys and no Stripe webhook.',
  'To sell: POST {AF_PAYMENTS_URL}/checkout with JSON {"items":[{"name":"The New State","amount":499,"quantity":1}],"currency":"gbp","reference":"<your order id>","customer_email":"optional","success_path":"/thanks","cancel_path":"/"}. amount is in the smallest unit (499 is £4.99). Take prices from your own records, never from the browser. It answers {"id","url"}: save the id with the order, then send the buyer to url.',
  'The buyer comes back to success_path with ?payment=<id>. GET {AF_PAYMENTS_URL}/checkout/<id> answers {"id","paid","refunded","refunded_amount","amount","currency","reference","customer_email","test"}. Hand over what they bought only when paid is true, refunded is false, and the id and reference match an order of yours.',
  'Also answer POST /af/payments, which App Factory calls with {"type":"paid" or "refunded","id"} in case the buyer never comes back. Anyone could send that, so trust nothing in it: look the id up as above, update that order, and answer 200. It can arrive twice. If the app isn\'t public this still works.',
  'Refunds are made by the owner in their own Stripe dashboard.',
];
