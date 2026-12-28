// Paid plans through Stripe. Off unless STRIPE_SECRET_KEY and PLANS are set.
//
// How someone gets in:
//  1. They sign in with Google. Without a plan (and not on the invite list) they can
//     only see the plans and pay.
//  2. Choosing a plan opens Stripe Checkout with their Google email fixed, so the
//     subscription can only ever belong to the account that signed in.
//  3. Stripe's webhook (or the return from Checkout, whichever comes first) records the
//     plan on their record. From then on the website, the gate and the connector let
//     them in, with that plan's app limit. A cancelled or unpaid subscription takes the
//     plan away again.
// Webhooks are trusted only with a valid Stripe-Signature (HMAC-SHA256 with
// STRIPE_WEBHOOK_SECRET, at most 5 minutes old).
import crypto from 'node:crypto';

// "starter=price_123:3, pro=price_456:15" -> [{ id, priceId, maxApps }]
export function parsePlans(text) {
  const plans = [];
  for (const part of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^([a-z0-9-]{1,30})=(price_[A-Za-z0-9]+):(\d{1,4})$/i.exec(part);
    if (m) plans.push({ id: m[1].toLowerCase(), priceId: m[2], maxApps: Number(m[3]) });
  }
  return plans;
}

// Statuses that keep a plan: paid up, on trial, or a payment being retried.
const LIVE = new Set(['active', 'trialing', 'past_due']);

export function verifyStripeSignature(secret, payload, header, now = Date.now(), toleranceSec = 300) {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(String(header).split(',').map((kv) => kv.split('=').map((s) => s.trim())).filter((x) => x.length === 2 && !x[0].startsWith('v1')));
  const sigs = String(header).split(',').map((s) => s.trim()).filter((s) => s.startsWith('v1=')).map((s) => s.slice(3));
  const t = Number(parts.t);
  if (!t || Math.abs(now / 1000 - t) > toleranceSec || !sigs.length) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

export function createBilling({ cfg, registry, fetchImpl = fetch, log = console, now = () => Date.now() }) {
  const plans = parsePlans(cfg.plans);
  const enabled = () => !!cfg.stripeSecretKey && plans.length > 0;
  // The free plan: no card, FREE_DAYS long, with its own (tight) limits ("trial" in
  // src/limits.js). When it ends the person stays a member, so they can sign in, see their
  // one app (still online) and upgrade, but nothing can be changed (readOnly). Someone who
  // has ever had a paid plan doesn't go back to it. (Older free months were a Stripe trial of
  // Starter: while Stripe says "trialing" they are on the same plan, and then on Starter.)
  const TRIAL = { id: 'trial', priceId: null, maxApps: 1 };
  const trialOffered = () => !!cfg.freeDays;
  const planFor = (id) => (id === 'trial' ? TRIAL : plans.find((p) => p.id === id) || null);
  const memberPlan = (sub) => (sub.status === 'trialing' && sub.plan === 'starter' ? 'trial' : sub.plan);
  const planForPrice = (priceId) => plans.find((p) => p.priceId === priceId) || null;
  const norm = (e) => String(e || '').trim().toLowerCase();

  // Who has a live plan, kept in memory so the sign-in checks stay synchronous. Refreshed
  // from the shared record every 30 seconds and after every change made here.
  let members = new Map(); // email -> plan id
  let freeEnds = new Map(); // email -> when their free plan ends (ms), for people on it
  let loadedAt = 0;
  async function refresh() {
    const next = new Map();
    const ends = new Map();
    for (const [email, person] of Object.entries(await registry.allUsers())) {
      const sub = person?.subscription;
      if (sub && LIVE.has(sub.status) && planFor(sub.plan)) next.set(norm(email), memberPlan(sub));
      else if (person?.free?.startedAt && !sub) {
        next.set(norm(email), 'trial');
        ends.set(norm(email), Date.parse(person.free.endsAt) || Date.parse(person.free.startedAt) + cfg.freeDays * 86400000);
      }
    }
    members = next;
    freeEnds = ends;
    loadedAt = now();
  }
  const fresh = () => (now() - loadedAt > 30000 ? refresh().catch((e) => log.error?.(`[billing] ${e.message}`)) : null);

  async function stripe(method, path, form) {
    const res = await fetchImpl(`https://api.stripe.com/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${cfg.stripeSecretKey}`, ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe: ${json?.error?.message || res.status}`);
    return json;
  }

  // Records a subscription against the email it was bought for.
  async function record(email, sub) {
    email = norm(email);
    if (!email || !sub?.id) return null;
    const priceId = sub.items?.data?.[0]?.price?.id;
    const plan = planForPrice(priceId);
    const person = (await registry.getUser(email)) || {};
    // A newer event about an older subscription never overwrites the current one.
    if (person.subscription?.id && person.subscription.id !== sub.id && LIVE.has(person.subscription.status) && !LIVE.has(sub.status)) return person.subscription;
    const entry = {
      id: sub.id,
      customer: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id,
      status: sub.status,
      plan: plan?.id || null,
      priceId: priceId || null,
      periodEnd: sub.current_period_end || sub.items?.data?.[0]?.current_period_end || null,
      trialEnd: sub.trial_end || null,
      at: new Date(now()).toISOString(),
    };
    // Who sent them: the share link or "Built with" line they arrived from, kept once.
    const ref = /^[a-z0-9-]{1,48}$/.test(sub.metadata?.ref || '') ? sub.metadata.ref : null;
    const firstTime = ref && !person.referredBy && !person.subscription;
    // A free month is had once per account: once a trial has started, it is marked used.
    const trialUsed = person.trialUsed || (sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null);
    await registry.putUser(email, { ...person, subscription: entry, ...(trialUsed ? { trialUsed } : {}), ...(ref && !person.referredBy ? { referredBy: ref } : {}) });
    if (firstTime) { try { api.onReferral?.(ref); } catch { /* a count only */ } }
    await refresh();
    log.info?.(`[billing] ${email}: ${entry.plan || 'unknown plan'} is ${entry.status}`);
    return entry;
  }

  // Prices to show on the home page, from Stripe (so the page never states a price
  // Stripe wouldn't charge). Cached for 10 minutes.
  let priceCache = { at: 0, list: [] };
  async function publicPlans() {
    if (!enabled()) return [];
    if (now() - priceCache.at < 600000 && priceCache.list.length) return priceCache.list;
    const list = [];
    for (const p of plans) {
      try {
        const price = await stripe('GET', `/prices/${encodeURIComponent(p.priceId)}?expand[]=product`);
        list.push({
          id: p.id,
          maxApps: p.maxApps,
          // One product with a price per plan: the price's own name (Starter, Pro) wins.
          name: price.nickname || price.product?.name || p.id,
          description: price.product?.description || '',
          amount: price.unit_amount,
          currency: String(price.currency || '').toUpperCase(),
          interval: price.recurring?.interval || null,
        });
      } catch (e) {
        log.error?.(`[billing] price ${p.priceId}: ${e.message}`);
        list.push({ id: p.id, maxApps: p.maxApps, name: p.id, description: '', amount: null, currency: '', interval: null });
      }
    }
    priceCache = { at: now(), list };
    return list;
  }

  // Subscriptions that pay for a domain name (src/domains.js) are told apart by their
  // metadata, and never touch the person's plan.
  let domainHandler = null;
  const forDomain = (sub, session) => sub?.metadata?.kind === 'domain' || session?.metadata?.kind === 'domain';

  const api = {
    enabled,
    stripe,
    onDomain(fn) { domainHandler = fn; },
    plans: () => plans,
    publicPlans,
    trialOffered,
    trialDays: () => cfg.freeDays,
    // May this person start the free plan? Once per account, and never after having a plan.
    async trialAllowed(email) {
      if (!trialOffered()) return false;
      const person = (await registry.getUser(email)) || {};
      return !person.free && !person.trialUsed && !person.subscription;
    },
    // Starts the free plan: no card, so nothing to confirm with Stripe.
    async startFree(email) {
      email = norm(email);
      if (!(await api.trialAllowed(email))) throw Object.assign(new Error('The free plan is for new accounts only, and this one has already had a plan. Choose a plan below.'), { status: 400 });
      const person = (await registry.getUser(email)) || {};
      const at = now();
      await registry.putUser(email, { ...person, free: { startedAt: new Date(at).toISOString(), endsAt: new Date(at + cfg.freeDays * 86400000).toISOString() } });
      await refresh();
      log.info?.(`[billing] ${email} started the free plan (${cfg.freeDays} days)`);
      return api.freeStatus(email);
    },
    // Synchronous: where this person stands on the free plan, or null if they aren't on it.
    freeStatus(email) {
      fresh();
      const e = norm(email);
      if (members.get(e) !== 'trial' || !freeEnds.has(e)) return null;
      const endsAt = freeEnds.get(e);
      return { endsAt: new Date(endsAt).toISOString(), ended: now() >= endsAt, daysLeft: Math.max(0, Math.ceil((endsAt - now()) / 86400000)) };
    },
    // The free plan has ended: they can sign in and look, but nothing can be changed.
    isReadOnly(email) {
      return !!api.freeStatus(email)?.ended;
    },
    // Reminder bookkeeping on someone's free-plan record (read, change, write back).
    async updateFree(email, patch) {
      const person = await registry.getUser(email);
      if (!person?.free) return null;
      person.free = { ...person.free, ...patch };
      await registry.putUser(email, person);
      return person.free;
    },
    // Everyone on the free plan, from the shared record (for the reminder emails).
    async freeAccounts() {
      const out = [];
      for (const [email, person] of Object.entries(await registry.allUsers())) {
        if (!person?.free?.startedAt || person.subscription) continue;
        out.push({ email: norm(email), name: person.name || '', ...person.free, endsAt: person.free.endsAt || new Date(Date.parse(person.free.startedAt) + cfg.freeDays * 86400000).toISOString() });
      }
      return out;
    },
    refresh,
    // Synchronous: is this email on a live plan? (Used by every sign-in check.)
    isMember(email) {
      fresh();
      return members.has(norm(email));
    },
    planOf(email) {
      fresh();
      return planFor(members.get(norm(email)));
    },

    // Stripe Checkout for this signed-in person and plan. Returns the page to send them to.
    async checkoutUrl(user, planId, ref = '') {
      const plan = planFor(planId);
      if (!plan || !plan.priceId) throw Object.assign(new Error('Choose one of the plans.'), { status: 400 });
      const person = (await registry.getUser(user.email)) || {};
      const form = {
        mode: 'subscription',
        'line_items[0][price]': plan.priceId,
        'line_items[0][quantity]': '1',
        client_reference_id: user.email,
        'metadata[email]': user.email,
        'subscription_data[metadata][email]': user.email,
        ...(ref ? { 'metadata[ref]': ref, 'subscription_data[metadata][ref]': ref } : {}),
        allow_promotion_codes: 'true',
        success_url: `${cfg.publicUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${cfg.publicUrl}/`,
      };
      if (cfg.requireTerms) {
        const site = cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl;
        form['custom_text[submit][message]'] = `By subscribing you agree to the Terms of Service (${site}/terms) and the Acceptable Use Policy (${site}/acceptable-use). Your plan renews monthly until you cancel.`;
      }
      if (person.subscription?.customer) form.customer = person.subscription.customer;
      else form.customer_email = user.email;
      const session = await stripe('POST', '/checkout/sessions', form);
      return session.url;
    },

    // Back from Checkout: confirm with Stripe, rather than trusting the address bar.
    async confirm(user, sessionId) {
      if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ''))) return null;
      const s = await stripe('GET', `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`);
      if (norm(s.client_reference_id) !== norm(user.email) || s.status !== 'complete' || !s.subscription) return null;
      if (forDomain(s.subscription, s)) return null;
      return record(user.email, s.subscription);
    },

    // Someone already paying who picks a plan changes the subscription they have. A second
    // Checkout would leave them paying for both. Returns null if they aren't paying.
    async changeUrl(user, planId) {
      const sub = (await registry.getUser(user.email))?.subscription;
      if (!sub?.customer || !LIVE.has(sub.status)) return null;
      const plan = planFor(planId);
      if (!plan?.priceId) throw Object.assign(new Error('Choose one of the plans.'), { status: 400 });
      if (plan.priceId !== sub.priceId) {
        try {
          const item = (await stripe('GET', `/subscriptions/${encodeURIComponent(sub.id)}`)).items?.data?.[0]?.id;
          const s = await stripe('POST', '/billing_portal/sessions', {
            customer: sub.customer,
            return_url: `${cfg.publicUrl}/`,
            'flow_data[type]': 'subscription_update_confirm',
            'flow_data[subscription_update_confirm][subscription]': sub.id,
            'flow_data[subscription_update_confirm][items][0][id]': item,
            'flow_data[subscription_update_confirm][items][0][price]': plan.priceId,
            'flow_data[subscription_update_confirm][items][0][quantity]': '1',
          });
          return s.url;
        } catch (e) {
          // Needs "customers can switch plans" on in Stripe's portal settings.
          log.error?.(`[billing] ${user.email} could not be sent straight to the ${planId} change: ${e.message}`);
        }
      }
      return api.portalUrl(user);
    },

    // Stripe's own page for changing plan, updating a card or cancelling.
    async portalUrl(user) {
      const customer = (await registry.getUser(user.email))?.subscription?.customer;
      if (!customer) return null;
      const s = await stripe('POST', '/billing_portal/sessions', { customer, return_url: `${cfg.publicUrl}/` });
      return s.url;
    },

    // POST /stripe/webhook. Returns the HTTP status to answer with.
    async webhook(rawBody, signature) {
      if (!verifyStripeSignature(cfg.stripeWebhookSecret, rawBody, signature, now())) return 400;
      let event;
      try { event = JSON.parse(rawBody); } catch { return 400; }
      const obj = event?.data?.object || {};
      try {
        if (event.type === 'checkout.session.completed' && obj.mode === 'subscription' && obj.subscription) {
          const sub = await stripe('GET', `/subscriptions/${encodeURIComponent(obj.subscription)}`);
          if (forDomain(sub, obj)) await domainHandler?.(sub);
          else await record(obj.client_reference_id || obj.metadata?.email, sub);
        } else if (event.type?.startsWith('customer.subscription.')) {
          // Re-read it from Stripe, so an old event delivered late can't undo a newer change.
          const sub = await stripe('GET', `/subscriptions/${encodeURIComponent(obj.id)}`);
          if (forDomain(sub, obj)) await domainHandler?.(sub);
          else await record(sub.metadata?.email, sub);
        }
      } catch (e) {
        log.error?.(`[billing] webhook ${event.type}: ${e.message}`);
        return 500; // Stripe retries
      }
      return 200;
    },
  };
  return api;
}
