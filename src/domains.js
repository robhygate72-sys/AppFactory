// Domain names bought for apps, through Cloudflare Registrar.
//
// Off unless CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are set and paid plans are on.
// Who may buy follows the plan limits: an own web address (customDomains, Pro). The
// domain is registered into the Cloudflare account that runs App Factory (so App
// Factory's operator owns it), and the app's owner pays for it yearly through Stripe, on
// top of their plan.
//
// The purchase is kept on the app as app.bought. Once the name is registered and pointed
// at the server it also becomes the app's own web address (app.domain, with bought: true),
// so the gate, the plan checks and the proxy route treat it like a domain the owner
// brought.
//
// How a domain is bought:
//  1. The owner searches. Cloudflare says which names are free and what they cost (in US
//     dollars); the price shown is that plus the markup, in the plans' currency.
//  2. Choosing one opens Stripe Checkout for a yearly subscription of exactly that price.
//     Nothing is registered yet.
//  3. Once Stripe confirms payment (webhook, or the return from Checkout), the name is
//     registered with auto-renew on, pointed at the server (an A record), and made the
//     app's own web address, behind the same sign-in gate.
//  4. If registration fails after payment, the subscription is cancelled and the domain
//     is flagged on the Admin page as needing a refund.
// Cancelling the subscription turns auto-renew off: the domain keeps working until the
// year that was paid for runs out. When the subscription ends, the app stops answering on
// it and the name lapses at Cloudflare.
//
// A registration can't be refunded or undone, so every step can be repeated safely:
// Cloudflare treats the domain name as the key, and the state is kept on the app's record.
import dns from 'node:dns/promises';
import tls from 'node:tls';

// Does this server hold a trusted certificate for the name? null: couldn't tell.
export function checkCert(host, ip, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const socket = tls.connect({ host: ip, port: 443, servername: host, rejectUnauthorized: false });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs, () => done(null));
    socket.once('secureConnect', () => done(socket.authorized));
    socket.once('error', () => done(null));
  });
}

const LIVE = new Set(['active', 'trialing', 'past_due']);
const NAME_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){1,3}[a-z]{2,24}$/;

// "Example.COM " -> "example.com", or '' when it isn't a domain name App Factory will buy.
export function cleanDomain(input) {
  const name = String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
  return NAME_RE.test(name) ? name : '';
}

// What the customer pays a year, in the smallest unit of `currency`: Cloudflare's dollar
// price (the dearer of the first year and renewal, since the same amount is charged every
// year), converted, plus the markup, rounded up to a whole unit.
export function yearlyPrice(cfg, pricing) {
  const usd = Math.max(Number(pricing?.registration_cost) || 0, Number(pricing?.renewal_cost) || 0);
  if (!usd) return null;
  const whole = Math.ceil(usd * cfg.domainUsdRate * (1 + cfg.domainMarkupPercent / 100) - 1e-9);
  return { usd, amount: whole * 100 };
}

export function createDomains({ cfg, registry, billing, gate, limits, fetchImpl = fetch, log = console, now = () => Date.now(), lookup = (host) => dns.lookup(host, { family: 4 }), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = [3000, 5000, 8000, 12000, 20000, 30000], certCheck = checkCert }) {
  const norm = (e) => String(e || '').trim().toLowerCase();
  const enabled = () => !!cfg.cloudflareApiToken && !!cfg.cloudflareAccountId && billing.enabled();
  const registrar = () => `/accounts/${cfg.cloudflareAccountId}/${cfg.cloudflareSandbox ? 'registrar-sandbox' : 'registrar'}`;

  async function cf(method, path, body, query) {
    const qs = query ? `?${new URLSearchParams(query)}` : '';
    const res = await fetchImpl(`${cfg.cloudflareApiUrl}${path}${qs}`, {
      method,
      headers: { authorization: `Bearer ${cfg.cloudflareApiToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(45000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) {
      const first = json?.errors?.[0];
      throw Object.assign(new Error(`Cloudflare: ${first?.message || res.status}`), { status: res.status, code: first?.code });
    }
    return { status: res.status, result: json.result };
  }

  // The currency people already pay their plan in, so both charges sit on one customer.
  async function currency() {
    const plans = await billing.publicPlans().catch(() => []);
    return String(plans.find((p) => p.currency)?.currency || 'USD').toLowerCase();
  }

  // May this person buy a domain for this app? Its owner, when the plan includes an own web
  // address. Admins may for their own apps too, so the operator can try it out.
  function mayBuy(app, user) {
    if (!enabled() || norm(app.createdBy) !== norm(user.email)) return false;
    return !!user.isAdmin || !!limits?.forApp(app)?.customDomains;
  }
  // A purchase still under way or paid for (not failed, not ended).
  const current = (app) => (app?.bought && !['failed', 'ended'].includes(app.bought.status) ? app.bought : null);

  const taken = async (name, exceptSlug) => (await registry.all()).some((a) => a.slug !== exceptSlug && (current(a)?.name === name || a.domain?.host === name));

  // Prices for up to 20 exact names. Each: { name, available, reason, amount, currency }.
  async function quote(names) {
    const cur = await currency();
    const { result } = await cf('POST', `${registrar()}/domain-check`, { domains: names.slice(0, 20) });
    const out = [];
    for (const d of result?.domains || []) {
      const price = yearlyPrice(cfg, d.pricing);
      let reason = '';
      if (!d.registrable) reason = d.reason === 'domain_unavailable' ? 'already taken' : 'not available here';
      else if (d.tier === 'premium' || !price) reason = 'a premium name, not available here';
      else if (price.usd > cfg.domainMaxUsd) reason = 'costs more than we offer';
      else if (await taken(d.name)) reason = 'already used by another app';
      out.push({ name: d.name, available: !reason, reason, amount: reason ? null : price.amount, currency: cur.toUpperCase() });
    }
    return out;
  }

  // What the owner typed: an exact name ("mybakery.com") or words ("my bakery").
  async function search(text) {
    const q = String(text || '').trim().slice(0, 80);
    if (!q) return [];
    const exact = cleanDomain(q);
    let names = exact ? [exact] : [];
    try {
      const { result } = await cf('GET', `${registrar()}/domain-search`, null, { q: exact ? exact.split('.')[0] : q, limit: '8' });
      for (const d of result?.domains || []) if (d?.name && !names.includes(d.name)) names.push(d.name);
    } catch (e) {
      if (!names.length) throw e;
    }
    names = names.map(cleanDomain).filter(Boolean).slice(0, 8);
    if (!names.length) return [];
    const quoted = await quote(names);
    // The name they asked for first, then the ones they can have.
    return quoted.sort((a, b) => (b.name === exact) - (a.name === exact) || b.available - a.available);
  }

  // Stripe Checkout for one domain on one app. Returns the page to send the owner to.
  async function checkoutUrl(user, app, nameInput) {
    const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
    const name = cleanDomain(nameInput);
    if (!name) fail("That isn't a domain name we can register.");
    if (!mayBuy(app, user)) fail("Domain names are for the app's owner, on a plan that includes an own web address (Pro).", 403);
    if (current(app)) fail(`${app.name} already has ${app.bought.name}.`);
    if (app.domain?.host) fail(`${app.name} already answers on ${app.domain.host}. Remove it under "Own web address" first.`);
    if (!app.coolifyUuid) fail(`${app.name} has to finish setting up first.`);
    const [q] = await quote([name]);
    if (!q?.available) fail(`${name} is ${q?.reason || 'not available'}.`);
    const person = (await registry.getUser(user.email)) || {};
    const meta = { kind: 'domain', domain: name, slug: app.slug, email: norm(user.email) };
    const form = {
      mode: 'subscription',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': q.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': String(q.amount),
      'line_items[0][price_data][recurring][interval]': 'year',
      'line_items[0][price_data][product_data][name]': `Domain name ${name}`,
      'line_items[0][price_data][product_data][description]': `${name} for your app ${app.name}, registered and renewed yearly by ${cfg.orgName}.`,
      client_reference_id: norm(user.email),
      success_url: `${cfg.publicUrl}/domains/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${cfg.publicUrl}/#app-${app.slug}`,
    };
    for (const [k, v] of Object.entries(meta)) {
      form[`metadata[${k}]`] = v;
      form[`subscription_data[metadata][${k}]`] = v;
    }
    if (cfg.requireTerms) {
      const site = cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl;
      form['custom_text[submit][message]'] = `${name} is registered in ${cfg.orgName}'s name for your app and renewed yearly until you cancel. It can't be refunded once registered. Domain Name Terms: ${site}/domain-terms`;
    }
    if (person.subscription?.customer) form.customer = person.subscription.customer;
    else form.customer_email = norm(user.email);
    const session = await billing.stripe('POST', '/checkout/sessions', form);
    log.info?.(`[domains] ${user.email} is buying ${name} for ${app.slug} (${q.amount / 100} ${q.currency}/year)`);
    return session.url;
  }

  // ---- After payment ----
  const running = new Map(); // slug -> promise

  const save = async (slug, patch) => {
    const app = await registry.get(slug);
    if (!app?.bought) return null;
    app.bought = { ...app.bought, ...patch };
    await registry.put(app);
    return app;
  };
  // The bought name becomes (or stops being) the app's own web address, and the proxy
  // route is rewritten to match.
  async function connect(slug) {
    const app = await registry.get(slug);
    if (!app?.bought) return;
    app.domain = { host: app.bought.name, live: !!limits?.forApp(app)?.customDomains || !limits, note: null, bought: true, by: app.bought.by, at: new Date(now()).toISOString() };
    await registry.put(app);
    if (app.steps?.gated) await gate.writeRoute(app);
  }
  async function disconnect(slug) {
    const app = await registry.get(slug);
    if (!app?.domain?.bought) return;
    delete app.domain;
    await registry.put(app);
    if (app.steps?.gated) await gate.writeRoute(app);
  }

  async function serverIp() {
    if (cfg.serverIp) return cfg.serverIp;
    const { address } = await lookup(new URL(cfg.publicUrl).hostname);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address || '')) throw new Error('could not work out the server\'s IP address (set SERVER_IP)');
    return address;
  }

  async function register(name) {
    let r;
    try {
      r = (await cf('POST', `${registrar()}/registrations`, { domain_name: name, auto_renew: true })).result;
    } catch (e) {
      // Already ours (a repeat of a step that got through): carry on. Anything else is a failure.
      const mine = await cf('GET', `${registrar()}/registrations/${name}`).then((x) => x.result, () => null);
      if (mine?.domain_name === name && ['active', 'registration_pending'].includes(mine.status)) return mine.status === 'active' ? 'done' : 'pending';
      throw e;
    }
    for (const wait of pollMs) {
      if (r?.completed) break;
      await sleep(wait);
      r = (await cf('GET', `${registrar()}/registrations/${name}/registration-status`)).result;
    }
    if (!r?.completed) return 'pending';
    if (r.state !== 'succeeded') throw Object.assign(new Error(r.error?.message || `registration ${r.state}`), { final: true });
    return 'done';
  }

  // Point the name at the server with an A record. Not proxied, so the server's own proxy
  // can get its HTTPS certificate.
  async function point(name) {
    const ip = await serverIp();
    let zone = null;
    for (let i = 0; i < 4 && !zone; i++) {
      zone = (await cf('GET', '/zones', null, { name, 'account.id': cfg.cloudflareAccountId })).result?.[0] || null;
      if (!zone && i < 3) await sleep(pollMs[0] || 0);
    }
    if (!zone) {
      try {
        zone = (await cf('POST', '/zones', { name, account: { id: cfg.cloudflareAccountId }, type: 'full' })).result;
      } catch (e) {
        zone = (await cf('GET', '/zones', null, { name, 'account.id': cfg.cloudflareAccountId })).result?.[0];
        if (!zone) throw e;
      }
    }
    const want = [{ type: 'A', name, content: ip }];
    for (const rec of want) {
      const have = (await cf('GET', `/zones/${zone.id}/dns_records`, null, { name: rec.name })).result || [];
      const same = have.find((h) => h.type === rec.type && h.content === rec.content && !h.proxied);
      for (const h of have) if (h !== same && ['A', 'AAAA', 'CNAME'].includes(h.type)) await cf('DELETE', `/zones/${zone.id}/dns_records/${h.id}`);
      if (!same) await cf('POST', `/zones/${zone.id}/dns_records`, { ...rec, proxied: false, ttl: 1, comment: 'App Factory' });
    }
  }

  async function fulfil(slug) {
    if (running.has(slug)) return running.get(slug);
    const job = (async () => {
      const app = await registry.get(slug);
      const d = app?.bought;
      if (!d || d.status !== 'registering') return;
      try {
        const state = await register(d.name);
        if (state === 'pending') return log.info?.(`[domains] ${d.name}: still registering`);
        if (cfg.cloudflareSandbox) {
          await save(slug, { status: 'test', registeredAt: new Date(now()).toISOString(), error: null });
          return log.info?.(`[domains] ${d.name}: registered in Cloudflare's test registrar (nothing real was bought)`);
        }
        await point(d.name);
        await save(slug, { status: 'active', registeredAt: new Date(now()).toISOString(), error: null });
        await connect(slug);
        log.info?.(`[domains] ${d.name} is live for ${slug}`);
      } catch (e) {
        log.error?.(`[domains] ${d.name} for ${slug}: ${e.message}`);
        // Registered but not yet pointed: keep trying. Not registered: stop and refund.
        const registered = await cf('GET', `${registrar()}/registrations/${d.name}`).then((x) => ['active', 'registration_pending'].includes(x.result?.status), () => false);
        if (registered && !e.final) return void (await save(slug, { error: e.message }));
        // A hiccup (a timeout, Cloudflare busy) rather than a refusal: try again shortly,
        // a few times, before giving up. The domain name is the key, so repeats are safe.
        const attempts = (d.attempts || 0) + 1;
        if (!e.final && !(e.status >= 400 && e.status < 500) && attempts < 5) return void (await save(slug, { error: e.message, attempts }));
        let cancelled = false;
        try { await billing.stripe('DELETE', `/subscriptions/${encodeURIComponent(d.subscription)}`); cancelled = true; } catch (x) { log.error?.(`[domains] could not cancel ${d.subscription}: ${x.message}`); }
        await save(slug, { status: 'failed', error: e.message, refundDue: true, cancelled });
      }
    })().finally(() => running.delete(slug));
    running.set(slug, job);
    return job;
  }

  // The proxy asks for a new name's certificate as soon as its route is written, often
  // before the name can be seen everywhere, and doesn't ask again by itself. Taking the
  // name off the route and putting it back makes it ask. This covers every own web
  // address, bought or brought. Every 15 minutes at first, then once a day for as long
  // as it takes, because Let's Encrypt limits failed attempts.
  const saveDomain = async (slug, host, patch) => {
    const app = await registry.get(slug);
    if (app?.domain?.host !== host) return null;
    app.domain = { ...app.domain, ...patch };
    await registry.put(app);
    return app;
  };
  async function ensureCert(slug) {
    const d = (await registry.get(slug))?.domain;
    if (!d?.host || d.certOk || !d.live) return;
    const tries = d.certTries || 0;
    if (now() - (d.certTriedAt || 0) < (tries < 8 ? 15 * 60 * 1000 : 24 * 3600 * 1000)) return;
    const ip = await serverIp();
    // A name that doesn't point here can't get a certificate: asking would waste a try.
    if ((await lookup(d.host).then((x) => x.address, () => null)) !== ip) return;
    const ok = await certCheck(d.host, ip);
    if (ok) return void (await saveDomain(slug, d.host, { certOk: true }));
    if (ok !== false) return;
    const app = await saveDomain(slug, d.host, { certTries: tries + 1, certTriedAt: now() });
    if (!app) return;
    log.info?.(`[domains] ${d.host}: no certificate yet, asking again`);
    await gate.writeRoute({ ...app, domain: undefined });
    await sleep(10000);
    // Read again: the domain may have been moved or removed meanwhile.
    const fresh = await registry.get(slug);
    if (fresh) await gate.writeRoute(fresh);
  }

  async function setRenew(name, on) {
    try {
      await cf('PATCH', `${registrar()}/registrations/${name}`, { auto_renew: on });
      return true;
    } catch (e) {
      log.error?.(`[domains] could not turn auto-renew ${on ? 'on' : 'off'} for ${name}: ${e.message}`);
      return false;
    }
  }

  // A Stripe subscription for a domain changed (paid, cancelled, payment failed).
  async function onSubscription(sub) {
    const meta = sub?.metadata || {};
    const name = cleanDomain(meta.domain);
    if (!name || !sub.id) return;
    // The domain may have been moved since it was bought, so the app that holds this
    // subscription comes before the one named at checkout.
    const app = (await registry.all()).find((a) => a.bought?.subscription === sub.id) || (await registry.get(String(meta.slug || '')));
    if (!app || norm(app.createdBy) !== norm(meta.email)) return log.error?.(`[domains] ${sub.id} paid for ${name}, but app ${meta.slug} isn't there. Refund it in Stripe.`);
    const d = app.bought;
    const live = LIVE.has(sub.status);
    if (d?.subscription === sub.id) {
      if (d.status === 'registering' && live) return fulfil(app.slug);
      // Ended (the paid year ran out, or a payment failed for good): the app stops
      // answering on the name, and Cloudflare stops renewing it.
      if (!live && ['active', 'ending'].includes(d.status)) {
        await setRenew(d.name, false);
        await save(app.slug, { status: 'ended', endedAt: new Date(now()).toISOString() });
        return disconnect(app.slug);
      }
      // Set to end: stop Cloudflare renewing it. Changed their mind: renew again.
      const ending = !!sub.cancel_at_period_end || !!sub.cancel_at;
      if (d.status === 'active' && ending && (await setRenew(d.name, false))) await save(app.slug, { status: 'ending' });
      else if (d.status === 'ending' && !ending && (await setRenew(d.name, true))) await save(app.slug, { status: 'active' });
      return;
    }
    if (!live) return;
    if (current(app)) return log.error?.(`[domains] ${sub.id} paid for ${name}, but ${app.slug} already has ${d.name}. Refund it in Stripe.`);
    if (app.domain?.host) return log.error?.(`[domains] ${sub.id} paid for ${name}, but ${app.slug} already answers on ${app.domain.host}. Refund it in Stripe.`);
    if (await taken(name, app.slug)) return log.error?.(`[domains] ${sub.id} paid for ${name}, which another app has. Refund it in Stripe.`);
    const item = sub.items?.data?.[0]?.price || {};
    app.bought = { name, status: 'registering', subscription: sub.id, customer: typeof sub.customer === 'string' ? sub.customer : sub.customer?.id, by: norm(meta.email), at: new Date(now()).toISOString(), amount: item.unit_amount ?? null, currency: String(item.currency || '').toUpperCase() };
    await registry.put(app);
    // In the background: Stripe must be answered quickly, and registering can take a while.
    fulfil(app.slug).catch((e) => log.error?.(`[domains] ${e.message}`));
  }

  return {
    enabled,
    mayBuy,
    current,
    search,
    quote,
    checkoutUrl,
    onSubscription,
    fulfil,
    // Back from Checkout: confirm with Stripe, rather than trusting the address bar.
    async confirm(user, sessionId) {
      if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ''))) return null;
      const s = await billing.stripe('GET', `/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`);
      if (norm(s.client_reference_id) !== norm(user.email) || s.status !== 'complete' || s.subscription?.metadata?.kind !== 'domain') return null;
      await onSubscription(s.subscription);
      const held = (await registry.all()).find((a) => a.bought?.subscription === s.subscription.id);
      return { slug: held?.slug || s.subscription.metadata.slug, domain: s.subscription.metadata.domain };
    },
    // The app is being removed: stop paying for its domain. The name stays registered
    // until the year runs out.
    async release(app) {
      const d = current(app);
      if (!d || !['active', 'ending', 'registering'].includes(d.status)) return;
      await setRenew(d.name, false);
      try { await billing.stripe('DELETE', `/subscriptions/${encodeURIComponent(d.subscription)}`); } catch (e) { log.error?.(`[domains] could not cancel ${d.subscription}: ${e.message}`); }
    },
    // Finish anything a restart or a slow registry interrupted, and chase certificates.
    async sweep() {
      for (const app of await registry.all()) {
        const failed = (e) => log.error?.(`[domains] ${app.slug}: ${e.message}`);
        if (enabled() && app.bought?.status === 'registering') await fulfil(app.slug).catch(failed);
        else if (app.domain?.host && app.steps?.gated) await ensureCert(app.slug).catch(failed);
      }
    },
    // For the Admin page.
    async status() {
      if (!enabled()) return { on: false, why: !billing.enabled() ? 'paid plans are off' : 'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are not set' };
      const out = { on: true, sandbox: cfg.cloudflareSandbox, markup: cfg.domainMarkupPercent, rate: cfg.domainUsdRate };
      try { out.ip = await serverIp(); } catch (e) { out.error = e.message; }
      try { out.registered = ((await cf('GET', `${registrar()}/registrations`)).result || []).length; } catch (e) { out.error = e.message; }
      try { out.currency = (await currency()).toUpperCase(); } catch { /* shown without */ }
      out.apps = (await registry.all()).filter((a) => a.bought).map((a) => ({ slug: a.slug, ...a.bought, certificate: a.domain?.certOk ? 'ok' : 'not seen yet' }));
      return out;
    },
  };
}
