import { VERSION } from './version.js';
import { whoMaySignIn, accountPhrase } from './config.js';
import { DOCS, renderDoc, TERMS_VERSION } from './legal.js';

// The organisation's name on every page, and how sign-in is described. Set once at start-up
// from ORG_NAME and the sign-in settings (see setBrand), so a public App Factory reads as its own.
let BRAND = 'eWATER';
let ACCOUNT = 'your eWATER Google account';
let PUBLIC_APPS = false;
let ICON = '';
let HEADER_BRAND = 'eWATER';
// Links to the Terms and policies in every footer, where App Factory asks people to agree to them.
let LEGAL = false;
// Android apps are on offer (DIGITALOCEAN_TOKEN is set): the plans mention them.
let ANDROID = false;
let PAYMENTS = false; // built-in payments, once they are on for everyone
export function showPayments(on) { PAYMENTS = !!on; }
// The "Get help" button on every page needs the settings (for the connector's address).
let HELP_CFG = null;
export function setBrand(cfg) {
  HELP_CFG = cfg;
  BRAND = cfg.orgName || 'eWATER';
  // "AppFactory.build App Factory" says the name twice: a name that already is App Factory
  // is left out of the header.
  HEADER_BRAND = /app\s*factory/i.test(BRAND) ? '' : BRAND;
  ICON = cfg.siteIcon ? '/icon.svg' : '';
  ACCOUNT = accountPhrase(cfg);
  PUBLIC_APPS = !!cfg.publicApps;
  LEGAL = !!cfg.requireTerms;
  ANDROID = !!cfg.digitalOceanToken;
}

const legalLinks = () => (LEGAL ? DOCS.map(([slug, title]) => `<a href="/${slug}">${esc(title)}</a>`).join(' · ') : '');

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const css = `
:root{--ink:#0f2433;--muted:#5b6b78;--line:#dde5ea;--bg:#f4f8fa;--card:#fff;--brand:#0077b6;--brand-ink:#fff;--ok:#1a7f4b;--warn:#a15c00;--bad:#b42318}
*{box-sizing:border-box}[hidden]{display:none!important}a{color:var(--brand)}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:var(--bg)}
header{background:var(--ink);color:#fff;padding:14px 20px;display:flex;align-items:center;gap:12px}
header .logo{font-weight:700;letter-spacing:.2px}header .logo span{color:#7cc7ec}header .sp{flex:1}
header a{color:#cfe6f3;text-decoration:none;font-size:14px}header img{width:28px;height:28px;border-radius:50%}
main{max-width:920px;margin:0 auto;padding:24px 16px 60px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 10px}p.lead{color:var(--muted);margin:0 0 20px}
.hb{padding:14px 18px;margin-bottom:20px;border-left:5px solid var(--line)}.hb.ok{border-left-color:var(--ok)}.hb.busy{border-left-color:#e08a00}.hb.overloaded{border-left-color:var(--bad)}
.hb-top{display:flex;gap:4px 12px;align-items:baseline;flex-wrap:wrap}.hb-top b{font-size:17px}
.gauges{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin:12px 0}.gauge span{display:flex;justify-content:space-between;font-size:13px}.gauge i{display:block;height:8px;border-radius:99px;background:#e6edf1;overflow:hidden;margin-top:4px}.gauge i u{display:block;height:100%;border-radius:99px;background:var(--muted)}
.gauge.ok u{background:var(--ok)}.gauge.busy u{background:#e08a00}.gauge.overloaded u{background:var(--bad)}
.queue{border-top:1px solid var(--line);padding-top:10px;font-size:14px}.queue ol{margin:4px 0 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;margin-bottom:14px}
label{display:block;font-weight:600;margin:12px 0 4px}label small{font-weight:400;color:var(--muted)}
input,textarea{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff}
textarea{min-height:80px}.row{display:flex;gap:12px;flex-wrap:wrap}.row>*{flex:1;min-width:220px}
button,.btn{display:inline-block;background:var(--brand);color:var(--brand-ink);border:0;border-radius:8px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.btn.ghost,button.ghost{background:#fff;color:var(--brand);border:1px solid var(--brand)}button.danger{background:#fff;color:var(--bad);border:1px solid var(--bad)}button:disabled{opacity:.45;cursor:not-allowed}
.preview{color:var(--muted);font-size:14px;margin-top:6px}.preview b{color:var(--ink)}
.card.app{padding:0;margin:0 0 8px}.app>summary{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;padding:12px 16px;color:var(--ink);font-size:15px;list-style:none}.app>summary::-webkit-details-marker{display:none}
.app>summary::before{content:'';flex:0 0 auto;border:solid var(--muted);border-width:0 2px 2px 0;padding:3px;transform:rotate(-45deg);transition:transform .15s;margin-right:4px}.app[open]>summary::before{transform:rotate(45deg)}
.app>summary .sp{flex:1}.app[open]>summary{border-bottom:1px solid var(--line)}
.app-body{padding:14px 16px 16px}.app-body>div{min-width:0}
.apps-bar{display:flex;align-items:flex-end;gap:12px 20px;flex-wrap:wrap;margin:28px 0 12px;border-bottom:1px solid var(--line)}.apps-bar .sp{flex:1}
.tab{background:none;color:var(--muted);border:0;border-bottom:3px solid transparent;border-radius:0;padding:6px 2px;font-size:18px;font-weight:700;margin-bottom:-1px}.tab.on{color:var(--ink);border-bottom-color:var(--brand)}.tab .n{font-size:13px;font-weight:600;color:var(--muted)}
.apps-bar input{width:240px;max-width:100%;padding:7px 12px;margin-bottom:6px}.panel-title{margin:16px 0 8px;font-size:14px;color:var(--muted)}.note,.err,.meta,code{overflow-wrap:anywhere}.app h3{margin:0;font-size:17px}.meta{color:var(--muted);font-size:13px}
.app .links{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.app .links a{font-size:14px}
.pill{display:inline-block;border-radius:99px;padding:2px 10px;font-size:12px;font-weight:600;background:#eef3f6;color:var(--muted)}
.pill.ok{background:#e3f4ea;color:var(--ok)}.pill.warn{background:#fdf1e0;color:var(--warn)}.pill.bad{background:#fde8e6;color:var(--bad)}
.err{background:#fde8e6;color:var(--bad);border-radius:8px;padding:10px 12px;margin:10px 0;font-size:14px}
.note{background:#e8f4fb;border-radius:8px;padding:10px 12px;font-size:14px}
details{margin-top:10px}summary{cursor:pointer;color:var(--brand);font-size:14px}ol{padding-left:20px}code{background:#eef3f6;padding:1px 5px;border-radius:4px;font-size:13px}
table{border-collapse:collapse;width:100%;font-size:14px}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
.center{max-width:420px;margin:12vh auto;text-align:center}
footer{max-width:920px;margin:0 auto;padding:0 16px 24px;color:var(--muted);font-size:12px}
.editor{display:flex;justify-content:space-between;gap:10px;align-items:center;border-top:1px solid var(--line);padding:8px 0;font-size:14px}
.editor-actions{display:flex;gap:10px;align-items:center;white-space:nowrap}button.small{padding:4px 10px;font-size:13px}h4{font-size:14px}
.hello{display:flex;align-items:center;gap:8px 14px;flex-wrap:wrap;margin:0 0 16px}.hello h1{margin:0}.hello .sp{flex:1}
.myplan{display:flex;align-items:center;gap:8px;margin:0;font-size:14px;color:var(--muted)}.myplan b{color:var(--ink)}
.setup h3,.new h3{margin:0 0 2px;font-size:17px}.steps{margin:10px 0 0;padding:0;list-style:none;counter-reset:s}.steps li{counter-increment:s;display:flex;gap:10px;align-items:baseline;padding:7px 0}
.steps li::before{content:counter(s);flex:0 0 24px;height:24px;border-radius:50%;background:var(--ink);color:#fff;font-size:13px;font-weight:700;display:flex;align-items:center;justify-content:center}
.copy{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.copy code{font-size:14px;padding:6px 8px;user-select:all}
.slim{padding:0}.slim>summary{padding:12px 16px;color:var(--ink);font-size:15px;display:flex;gap:8px;align-items:center;list-style:none}.slim>summary::-webkit-details-marker{display:none}.slim>summary .sp{flex:1}.slim>div{padding:0 16px 16px}.slim{margin-top:0}
.tick{color:var(--ok);font-weight:700}
.new{padding:0;margin-top:0}.new>summary{list-style:none;padding:14px 16px;font-size:16px;font-weight:700;color:var(--brand);display:flex;gap:8px;align-items:center}.new>summary::-webkit-details-marker{display:none}.new>summary::before{content:'+';display:inline-flex;width:26px;height:26px;border-radius:50%;background:var(--brand);color:#fff;align-items:center;justify-content:center;font-size:20px;line-height:1}.new[open]>summary{color:var(--ink)}.new form{padding:0 16px 16px}.new label:first-of-type{margin-top:0}
.app>summary{flex-wrap:nowrap}.app>summary .t{min-width:0;flex:1}.app>summary .t .meta{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;align-items:center}.acts form{margin:0}
.sets{border:1px solid var(--line);border-radius:10px;margin-top:14px;overflow:hidden}.sets>details{margin:0;border-top:1px solid var(--line)}.sets>details:first-child{border-top:0}
.sets>details>summary{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;color:var(--ink);font-size:15px;list-style:none}.sets>details>summary::-webkit-details-marker{display:none}
.sets>.set-link{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 14px;color:var(--ink);font-size:15px;text-decoration:none;border-top:1px solid var(--line)}.sets>.set-link:first-child{border-top:0}
.sets .val{color:var(--muted);text-align:right;display:flex;gap:8px;align-items:center}.sets .val::after{content:'';border:solid var(--muted);border-width:0 2px 2px 0;padding:3px;transform:rotate(-45deg);transition:transform .15s}.sets>details[open]>summary .val::after{transform:rotate(45deg)}
.sets>details[open]>summary{font-weight:600;background:#f7fafc}.sets>details[open]{padding-bottom:14px}.sets>details>:not(summary){margin-left:14px;margin-right:14px}.sets .danger-row>summary{color:var(--bad)}
.more{margin-top:12px;font-size:13px;color:var(--muted);display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center}.more form{margin:0}.more button{background:none;border:0;padding:0;color:var(--brand);font-size:13px;font-weight:400;text-decoration:underline}
.offer{display:flex;gap:10px;align-items:center;border-top:1px solid var(--line);padding:10px 0}.offer:first-of-type{border-top:0}.offer .sp{flex:1}
.share{display:inline-block;margin:0;position:relative}.share>summary{list-style:none}.share>summary::-webkit-details-marker{display:none}
.share-panel{margin-top:8px;padding:12px;border:1px solid var(--line);border-radius:10px;background:#fff;max-width:440px}.share-panel .links{display:flex;gap:8px;flex-wrap:wrap;margin-top:6px}.share-panel input{font-size:13px;padding:7px 10px}
.bar{height:8px;border-radius:99px;background:#eef3f6;overflow:hidden;min-width:80px}.bar>i{display:block;height:100%;background:var(--brand)}.bar.hot>i{background:var(--bad)}
@media (max-width:600px){.app-body{grid-template-columns:1fr}.app-body>div:last-child{order:-1;text-align:left;display:flex;gap:8px;flex-wrap:wrap;align-items:center}.app-body>div:last-child form{margin-top:0!important}.apps-bar input{width:100%}.editor{flex-direction:column;align-items:flex-start}.editor-actions{gap:14px}}
`;

export function layout({ title, user, body, refresh, help = null, noHelp = false }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · App Factory</title>${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}${ICON ? `<link rel="icon" href="${ICON}" type="image/svg+xml"><link rel="alternate icon" href="/favicon.ico">` : ''}<style>${css}</style></head><body>
<header>${ICON ? `<img src="${ICON}" alt="" style="width:32px;height:32px;border-radius:8px">` : ''}<div class="logo">${HEADER_BRAND ? `${esc(HEADER_BRAND)} ` : ''}<span>App Factory</span></div><div class="sp"></div>
${user ? `${user.isAdmin ? '<a href="/admin">Admin</a>' : ''}<a href="/">Apps</a>${user.picture ? `<img src="${esc(user.picture)}" alt="">` : ''}<form method="post" action="/auth/logout" style="margin:0"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="ghost" style="padding:4px 10px;font-size:13px">Sign out</button></form>` : ''}
</header><main>${body}</main>
<footer>${LEGAL ? `<div style="margin-bottom:6px">${legalLinks()}</div>` : ''}App Factory ${esc(VERSION)}</footer>${noHelp || !HELP_CFG ? '' : helpWidget({ cfg: HELP_CFG, user, ...(help || {}) })}</body></html>`;
}

// One of the Terms or policies, as a page anyone can read without signing in.
export function legalPage({ cfg, slug, user = null }) {
  const title = DOCS.find(([s2]) => s2 === slug)?.[1] || 'Terms';
  return layout({
    title,
    user,
    body: `<style>.legal{max-width:760px}.legal h1{margin-bottom:12px}.legal h3{margin:22px 0 6px;font-size:16px}.legal li{margin:4px 0}.legal ol ol{list-style:lower-alpha}.legal .tbl{overflow-x:auto}.legal table{margin:8px 0}.legal p,.legal li{line-height:1.6}</style>
<p class="meta" style="margin:0 0 10px">${DOCS.map(([s2, t]) => (s2 === slug ? `<b>${esc(t)}</b>` : `<a href="/${s2}">${esc(t)}</a>`)).join(' · ')}</p>
<article class="card legal">${renderDoc(slug, cfg)}</article>`,
  });
}

const docLink = (slug, text) => `<a href="/${slug}" target="_blank" rel="noopener">${esc(text)}</a>`;
// The two things everyone agrees to, on the Terms page and on the page that connects an AI.
function termsTicks() {
  const link = docLink;
  return `<label style="font-weight:400;display:flex;gap:10px;align-items:flex-start"><input type="checkbox" name="agree" value="1" required style="width:auto;margin-top:4px"><span>I am 18 or over, and I agree to the ${link('terms', 'Terms of Service')}, the ${link('acceptable-use', 'Acceptable Use Policy')} and the ${link('privacy', 'Privacy Policy')}, including the ${link('data-processing', 'Data Processing Addendum')}.</span></label>
<label style="font-weight:400;display:flex;gap:10px;align-items:flex-start"><input type="checkbox" name="start" value="1" required style="width:auto;margin-top:4px"><span>I ask ${esc(BRAND)} to start my service straight away. If I'm buying as a consumer and cancel within 14 days, I'll pay for the service I've had up to then.</span></label>`;
}

// Asked once of everyone before they use App Factory (and again when the Terms change).
export function acceptPage({ user, cfg, next = '/', error, again = false }) {
  const link = docLink;
  return layout({
    title: 'Before you start',
    user,
    body: `<div class="card" style="max-width:640px"><h1>${again ? 'Our terms have changed' : 'Before you start'}</h1>
<p class="lead">${again ? 'Please read and agree to the updated terms to carry on.' : `Welcome to ${esc(BRAND)}. Please read and agree to how it works.`}</p>
<p><b>In short:</b></p>
<ul>
<li>You are responsible for your apps and everything in them, including code your AI writes.</li>
<li>No illegal, harmful or deceptive apps: no scams, phishing, malware, hate, harassment, sexual content, or anything that puts children at risk. The full list is in the ${link('acceptable-use', 'Acceptable Use Policy')}.</li>
<li>We can remove an app or close an account that breaks the rules, without notice for serious cases, and report crimes to the police.</li>
<li>If your apps collect personal data, you are responsible for it under data protection law; we look after it for you as set out in the ${link('data-processing', 'Data Processing Addendum')}.</li>
</ul>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<form method="post" action="/terms/accept" style="margin-top:14px"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><input type="hidden" name="next" value="${esc(next)}">
${termsTicks()}
<div style="margin-top:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button>Agree and continue</button><span class="meta">Version ${esc(TERMS_VERSION)}</span></div></form>
<form method="post" action="/auth/logout" style="margin-top:14px"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="ghost small">Sign out instead</button></form></div>`,
  });
}

// Shown on an app's own address to someone who is signed in but not on its access list.
export function noAccessPage({ app, email, factoryUrl }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>No access · ${esc(app.name)}</title><style>${css}</style></head><body><main>
<div class="center card"><h1>You don't have access to ${esc(app.name)}</h1>
<p class="lead">Its owner has limited who can open this app. You're signed in as <b>${esc(email)}</b>.</p>
<p>Ask <b>${esc(app.createdBy)}</b> to add you.</p>
<p style="margin-top:16px"><a class="btn ghost" href="${esc(factoryUrl)}/">Back to App Factory</a></p>
<p class="meta"><a href="/_af/logout">Sign in as someone else</a></p></div></main></body></html>`;
}

// Shown on an app's own address while it is paused because its owner's plan has ended.
export function pausedPage({ app, factoryUrl }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Paused · ${esc(app.name)}</title><style>${css}</style></head><body><main>
<div class="center card"><h1>${esc(app.name)} is paused</h1>
<p class="lead">This app isn't running at the moment. Nothing has been lost.</p>
<p>If it's yours, choose a plan and it starts again within a few minutes.</p>
<p style="margin-top:16px"><a class="btn" href="${esc(factoryUrl)}/">Go to App Factory</a></p></div></main></body></html>`;
}

// Shown while an app that was asleep starts again. The page asks again by itself.
export function wakingPage({ app }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="4">
<title>Starting · ${esc(app.name)}</title><style>${css}</style></head><body><main>
<div class="center card"><h1>Waking ${esc(app.name)}…</h1>
<p class="lead">Nobody had opened it for a while, so it went to sleep. It will be here in under a minute; this page reloads by itself.</p></div></main></body></html>`;
}

// Shown when an app has used its plan's requests for the month.
export function limitPage({ app, factoryUrl }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Limit reached · ${esc(app.name)}</title><style>${css}</style></head><body><main>
<div class="center card"><h1>${esc(app.name)} has been very popular</h1>
<p class="lead">It has reached the number of visits its plan allows this month. It will be back on the 1st.</p>
<p>If it's yours, a bigger plan opens it again straight away.</p>
<p style="margin-top:16px"><a class="btn" href="${esc(factoryUrl)}/">Go to App Factory</a></p></div></main></body></html>`;
}

export function loginPage({ cfg, error }) {
  return layout({
    title: 'Sign in',
    body: `<div class="center card"><h1>App Factory</h1>
<p class="lead">Spin up an ${esc(BRAND)} app on its own web address, and build it by talking to your AI: Claude, or ChatGPT from OpenAI.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<a class="btn" href="/auth/login">Sign in with Google</a>
<p class="meta" style="margin-top:14px">For ${esc(whoMaySignIn(cfg))}${cfg.allowedEmails.length ? '' : ' accounts'}.</p></div>`,
  });
}

// The health box at the top of the page, and each app's health pill. The page draws them once
// and then swaps in fresh ones from /health.json, so both come from here.
const HEADLINE = {
  ok: 'Factory is healthy',
  busy: 'Factory is busy',
  overloaded: 'Factory is overloaded',
  unknown: 'Checking the factory…',
};
function buildAge(at) {
  const m = Math.floor((Date.now() - Date.parse(at)) / 60000);
  return !(m >= 0) ? '' : m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ago`;
}
function healthBox(h) {
  const { checked, healthy } = h.counts;
  const trouble = h.server.level === 'ok' && healthy < checked;
  const title = trouble ? 'Server is healthy, but some apps need attention' : HEADLINE[h.server.level];
  const c = h.counts;
  const totals = [[c.total, c.total === 1 ? 'app in the factory' : 'apps in the factory'], [c.healthy, 'healthy'], [c.strained, 'slow or high memory'], [c.down, 'not answering'], [c.updating, 'updating'], [c.asleep, 'asleep'], [c.paused, 'paused']]
    .filter(([n], i) => i < 2 || n).map(([n, label]) => `<b>${esc(n)}</b> ${label}`).join(' · ');
  const gauge = (p) => `<div class="gauge ${p.level}"><span>${esc(p.label)}<b>${p.pct == null ? '–' : `${p.pct}%`}</b></span><i><u style="width:${Math.min(p.pct ?? 0, 100)}%"></u></i></div>`;
  const running = h.builds?.filter((b) => b.running) || [];
  const waiting = h.builds?.filter((b) => !b.running) || [];
  const row = (b) => `<li><b>${esc(b.name)}</b> <span class="meta">${b.running ? 'building' : 'waiting'}${b.at && buildAge(b.at) ? ` · ${b.running ? 'started' : 'asked for'} ${buildAge(b.at)}` : ''}</span></li>`;
  const queue = !h.builds
    ? '<b>Build queue</b> <span class="meta">can\'t be read just now</span>'
    : !h.builds.length
      ? '<b>Build queue</b> <span class="meta">empty</span>'
      : `<b>Build queue</b> <span class="meta">${running.length} building, ${waiting.length} waiting</span><ol>${[...running, ...waiting].map(row).join('')}</ol>`;
  return `<div class="card hb ${trouble ? 'busy' : h.server.level}"><div class="hb-top"><b>${title}</b>${checked ? `<span class="meta">${healthy} of ${checked} apps healthy</span>` : ''}</div>
<div class="gauges">${h.server.parts.map(gauge).join('')}</div>
<div class="meta" style="margin-bottom:10px">${totals}</div>
<div class="queue">${queue}</div></div>`;
}
const healthPill = (s) => (s?.label ? `<span class="pill ${s.tone}" title="${esc(s.detail)}">${esc(s.label)}</span>` : '');
const healthDetail = (s) => (s?.detail ? `Health: ${esc(s.label.toLowerCase())} (${esc(s.detail)})` : '');
/** The pieces the open page swaps in. */
export function healthParts(h) {
  return { box: healthBox(h), apps: Object.fromEntries(Object.entries(h.apps).filter(([, s]) => s.label).map(([slug, s]) => [slug, { pill: healthPill(s), detail: healthDetail(s) }])) };
}

function statusPill(app, live) {
  if (app.suspended) return '<span class="pill bad">Paused</span>';
  if (app.asleep && app.status === 'ready') return '<span class="pill">Asleep</span>';
  if (app.status === 'queued' && app.coolifyUuid) return '<span class="pill warn">Queued…</span>';
  if (app.status === 'failed') return `<span class="pill bad">${app.steps?.coolify ? 'Not live' : 'Setup failed'}</span>`;
  if (app.status === 'building') return '<span class="pill warn">Building…</span>';
  if (app.status === 'checking') return '<span class="pill warn">Checking…</span>';
  if (app.status !== 'ready') return '<span class="pill warn">Setting up…</span>';
  const s = String(live?.status || '');
  if (!s) return '<span class="pill">Deployed</span>';
  if (s.startsWith('running')) return `<span class="pill ok">${s.includes('unhealthy') ? 'Running (unhealthy)' : 'Live'}</span>`;
  if (s.includes('exited') || s.includes('degraded')) return `<span class="pill bad">${esc(s)}</span>`;
  return `<span class="pill warn">${esc(s)}</span>`;
}

// What to say while an app is being made. The page reloads every few seconds during
// setup, so the building line changes as people watch. Nothing here names the tools
// underneath: the person only needs to know their app is on its way.
const BUILDING_LINES = [
  (n) => `Pouring the foundations for ${n}. Every app starts as an idea, and yours is becoming real right now.`,
  (n) => `Fitting the pipes and tightening the joints. ${n} is taking shape.`,
  (n) => `Priming the pump for ${n}. Good things are about to flow.`,
  (n) => `Fitting a lock on the front door, so only the right people can walk in to ${n}.`,
  (n) => `Somewhere a server is working hard so you don't have to. ${n} is nearly built.`,
  (n) => `Giving ${n} its own address on the web. Soon you can send people the link.`,
  (n) => `Pressure-testing the joints. ${n} only goes live once nothing leaks.`,
  (n) => `Not long now. Start thinking about the first thing you'll ask your AI to add to ${n}.`,
];

// One line saying where setup has got to, while it's still going.
export function progress(app, now = Date.now()) {
  const name = app.name || 'your app';
  const building = BUILDING_LINES.at(Math.floor(now / 8000) % BUILDING_LINES.length)(name);
  const msg = {
    queued: app.checkNote ? `${name} is in the build queue. ${app.checkNote}.` : `${name} is next in line. Rolling up our sleeves…`,
    provisioning: `Breaking ground: giving ${name} a home, a web address and a place to keep its code…`,
    building: `${building} The first build takes a few minutes.`,
    checking: `Built! Turning on the tap to check ${name} flows…${app.checkNote ? ' ' + app.checkNote + '.' : ''}`,
  }[app.status];
  return msg ? `<div class="note" style="margin-top:8px">${esc(msg)}</div>` : '';
}

// "Build with Claude": a link that opens a new Claude Code session with this app's repo
// already picked and the first message already written, so nobody has to explain the
// app from scratch. The message is only a draft in Claude's box: the person reads it,
// changes it if they like, and sends it themselves.
export function claudePrompt(app, { cfg, branch }) {
  const where = app.review?.enabled
    ? `When a change is ready, push it to ${branch ? `my branch ${branch}` : 'my own branch (edit/<my GitHub username>)'}, not to main. The app's owner approves it in App Factory before it goes live.`
    : 'When a change is ready and working, push it to main. It goes live about two minutes later.';
  return [
    `I'm building the ${BRAND} app "${app.name}". It runs at ${app.url}.`,
    app.description ? `What it should do: ${app.description}` : 'It has no description yet, so ask me what it should do.',
    `Before changing anything, read APP.md and CLAUDE.md in this repo, and GUARDRAILS.md if it is there (${BRAND}\'s rules for every app). They explain how App Factory apps work: who can open them, sign-in, storing data, and what must not be changed.`,
    'Then tell me in a few plain sentences what you plan to build first, and build it.',
    where,
    `For this app's build status, logs and settings, use the App Factory connector if you have it.\n${connectorBrief(cfg)}`,
    `If anything is unclear, ask me before you guess. App Factory: ${cfg.publicUrl}`,
  ].join('\n\n');
}
export function claudeLink(app, { cfg, branch }) {
  // Claude wants %20 for spaces, not +, so the query is built by hand.
  const enc = (v) => encodeURIComponent(v).replace(/['()!*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `https://claude.ai/code?prompt=${enc(claudePrompt(app, { cfg, branch }))}&repositories=${encodeURIComponent(`${cfg.githubOwner}/${app.repo}`).replace(/%2F/g, '/')}`;
}

// The App Factory connector, described for an AI: its address, how the person adds it, and
// how to work with it. Goes into every first message App Factory writes for an AI.
export function connectorBrief(cfg) {
  const url = `${cfg.publicUrl}/mcp`;
  return [
    `App Factory connector (MCP server): ${url}`,
    `It signs me in with Google (OAuth), so there is no API key. If you don't have its tools (list_apps, read_file, write_files, get_build_status, get_app_logs), stop and tell me to add it as a custom connector with that address: in Claude, open ${claudeAddLink(cfg)}; in ChatGPT, turn on Developer mode in Settings → Security and login, then Plugins → + → create an MCP app and choose OAuth. Then I sign in with Google and tap Allow.`,
  ].join('\n');
}

// "Build it with OpenAI": opens ChatGPT with a first message that tells it to use the App
// Factory connector (an MCP connector the person adds to ChatGPT once). ChatGPT works on
// the app through App Factory, so no GitHub account is needed.
export function connectorPrompt(app, { cfg }) {
  return [
    `Use the ${BRAND} App Factory connector to work on my app "${app.name}" (its short name is ${app.slug}). It runs at ${app.url}.`,
    app.description ? `What it should do: ${app.description}` : 'It has no description yet, so ask me what it should do.',
    'Start with list_guidance and read every guardrail, then get_app, then read APP.md and CLAUDE.md with read_file. They explain how App Factory apps work and what must not be changed.',
    'Then tell me in a few plain sentences what you plan to build first, and build it with write_files. Check the build with get_build_status.',
    connectorBrief(cfg),
  ].join('\n\n');
}
export const openaiLink = (app, { cfg }) => `https://chatgpt.com/?q=${encodeURIComponent(connectorPrompt(app, { cfg }))}`;

// A Share button: on a phone it opens the phone's own share sheet; elsewhere (or with
// scripts off) it opens a small panel with the link, Copy, and the usual places to post.
export function shareBox({ url, title, text, note = '', label = 'Share', ghost = true }) {
  const u = encodeURIComponent(url);
  const full = encodeURIComponent(`${text} ${url}`);
  const a = (href, name) => `<a class="btn ghost small" style="padding:5px 10px;font-size:13px" href="${esc(href)}" target="_blank" rel="noopener">${name}</a>`;
  return `<details class="share" data-url="${esc(url)}" data-title="${esc(title)}" data-text="${esc(text)}"><summary class="btn${ghost ? ' ghost' : ''}">${esc(label)}</summary>
<div class="share-panel"><input readonly value="${esc(url)}" aria-label="Link to share" onclick="this.select()">
<div class="links"><button type="button" class="small" data-copy>Copy link</button>
${a(`https://wa.me/?text=${full}`, 'WhatsApp')}${a(`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${u}`, 'X')}${a(`https://www.linkedin.com/sharing/share-offsite/?url=${u}`, 'LinkedIn')}${a(`https://www.facebook.com/sharer/sharer.php?u=${u}`, 'Facebook')}${a(`mailto:?subject=${encodeURIComponent(title)}&body=${full}`, 'Email')}</div>
${note ? `<p class="meta" style="margin:8px 0 0">${note}</p>` : ''}</div></details>`;
}
// One script for every Share button on the page.
export const shareScript = `<script>
(function(){document.addEventListener('click',function(e){var t=e.target;
var c=t.closest&&t.closest('[data-copy]');if(c){var d=c.closest('.share'),u=d.getAttribute('data-url');
var done=function(){c.textContent='Copied';setTimeout(function(){c.textContent='Copy link'},1600)};
if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(u).then(done,function(){d.querySelector('input').select()})}else{d.querySelector('input').select();try{document.execCommand('copy');done()}catch(x){}}return}
var s=t.closest&&t.closest('.share>summary');if(s&&navigator.share){var d2=s.parentNode;e.preventDefault();
navigator.share({title:d2.getAttribute('data-title'),text:d2.getAttribute('data-text'),url:d2.getAttribute('data-url')}).catch(function(x){if(x&&x.name!=='AbortError')d2.open=true})}})})();
</script>`;
const siteOf = (cfg) => (cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl);
function appShare(app, { cfg, refCode }) {
  const site = `${siteOf(cfg)}/${refCode ? `?ref=${encodeURIComponent(refCode)}` : ''}`;
  const isPublic = accessModeOf(app) === 'public' && PUBLIC_APPS;
  const note = isPublic
    ? 'Anyone with the link can open it.'
    : `Only people you've added can open this link (they sign in with Google).${PUBLIC_APPS ? ' To let anyone open it, choose <b>Anyone on the web</b> under <b>Who can open it</b>.' : ''}`;
  return shareBox({ url: app.url, title: app.name, text: `Take a look at ${app.name}. I made it with ${BRAND} by describing it to my AI. Make your own: ${site}`, note });
}
const size = (mbs) => (mbs == null ? 'no limit' : mbs >= 1000 ? `${Math.round(mbs / 100) / 10} GB` : `${mbs} MB`);

const editorStatus = (e, cfg) =>
  ({
    invited: '<span class="pill ok">Can edit</span>',
    // Where anyone can be added, editors work through their AI chat: no GitHub needed.
    'needs-github': cfg?.inviteAnyone ? '<span class="pill ok">Can edit</span>' : '<span class="pill warn">Waiting</span> <span class="meta">for them to connect GitHub</span>',
    'waiting-for-repo': '<span class="pill warn">Waiting</span> <span class="meta">for the repo</span>',
    error: `<span class="pill bad">Problem</span> <span class="meta">${esc(e.error)}</span>`,
  })[e.status] || `<span class="pill">${esc(e.status)}</span>`;

function inviteMail(app, e, cfg) {
  const body = `Hi,\n\nI've added you as an editor of "${app.name}" in ${BRAND} App Factory, so you and your Claude can change it.\n\n` +
    `1. Open ${cfg.publicUrl} and sign in with ${ACCOUNT}.\n` +
    `2. Tap "Connect GitHub" and sign in to GitHub. No account? GitHub lets you make a free one there; use the same email.\n` +
    `3. Accept the invite GitHub emails you.\n` +
    `4. Open Claude Code (https://claude.ai/code) and pick the repo ${cfg.githubOwner}/${app.repo}.\n\nThe app is at ${app.url}`;
  return `mailto:${encodeURIComponent(e.email)}?subject=${encodeURIComponent(`You can now edit ${app.name}`)}&body=${encodeURIComponent(body)}`;
}

function editorsSection(app, { user, cfg }) {
  const n = (app.editors || []).length;
  const list = (app.editors || [])
    .map((e) => `<div class="editor"><div><b>${esc(e.email)}</b> ${editorStatus(e, cfg)}</div>
<div class="editor-actions">${cfg.resendApiKey ? '' : `<a href="${esc(inviteMail(app, e, cfg))}">Email them</a>`}
<form method="post" action="/apps/${esc(app.slug)}/editors/remove" style="margin:0" onsubmit="return confirm('Remove ${esc(e.email)}? They lose access straight away.')"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><input type="hidden" name="email" value="${esc(e.email)}"><button class="danger small">Remove</button></form></div></div>`)
    .join('');
  return `<details>${sum('Editors', n || 'none')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">Editors can change this app with their Claude.${cfg.inviteAnyone ? ' We email them how to start.' : ''}</p>
${list}
<form method="post" action="/apps/${esc(app.slug)}/editors/add" class="copy" style="margin-top:8px">
<input type="hidden" name="csrf" value="${esc(user.csrf)}">
<input name="email" type="email" required aria-label="Email address" placeholder="${cfg.inviteAnyone ? 'name@example.com' : `colleague@${esc(cfg.allowedDomains[0] || 'example.com')}`}" style="flex:1;min-width:180px">
<button>Add</button></form></details>`;
}

// One settings row inside an app's card: what it is on the left, how it's set on the right.
const sum = (label, value) => `<summary><span>${label}</span><span class="val">${value}</span></summary>`;

const short = (sha) => esc(String(sha || '').slice(0, 7));
const when = (iso) => esc(String(iso || '').slice(0, 16).replace('T', ' '));

function reviewSection(app, { user, cfg, canManage, review, profile, messages }) {
  const r = app.review || {};
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  if (!r.enabled) {
    if (!canManage) return '';
    return `<details>${sum('Review before live', 'off')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">Off: every change goes live at once. On: nothing goes live until you approve it here.</p>
<form method="post" action="/apps/${esc(app.slug)}/review/on">${csrf}<button class="ghost">Turn on review</button></form></details>`;
  }
  const mine = profile?.verified && profile.githubUser ? `edit/${esc(String(profile.githubUser).toLowerCase())}` : '';
  const list = Array.isArray(review) ? review : [];
  const items = list
    .map((c) => `<div class="editor"><div><b>${esc(c.branch)}</b>${c.by ? ` <span class="meta">· ${esc(c.by)}</span>` : ''}<br>
<span class="meta">${c.ahead} change${c.ahead === 1 ? '' : 's'}, ${c.files} file${c.files === 1 ? '' : 's'}${c.commits.length ? ': ' + c.commits.map((x) => esc(x.message)).join(' · ') : ''}</span>
${c.direct ? '<br><span class="pill warn">Pushed straight to main</span> <span class="meta">not live yet: with review on, main waits for approval like any other branch</span>' : ''}
${c.behind > 0 ? '<br><span class="pill warn">Out of date</span> <span class="meta">missing changes that are already live</span>' : ''}</div>
<div class="editor-actions"><a href="${esc(c.url)}" target="_blank" rel="noopener">See changes</a>
<a href="/apps/${esc(app.slug)}/messages?change=${encodeURIComponent(c.branch)}">${messages?.on(c.branch) ? `Comments (${messages.on(c.branch)})` : 'Comment'}</a>
${c.behind > 0
  ? `<form method="post" action="/apps/${esc(app.slug)}/review/update" style="margin:0">${csrf}<input type="hidden" name="branch" value="${esc(c.branch)}"><button class="ghost small">Bring up to date</button></form>`
  : canManage
    ? `<form method="post" action="/apps/${esc(app.slug)}/review/approve" style="margin:0" onsubmit="return confirm('Put ${esc(c.branch)} live? App Factory builds and checks it first, and puts the current version back if it fails.')">${csrf}<input type="hidden" name="branch" value="${esc(c.branch)}"><button class="small">Approve &amp; go live</button></form>`
    : '<span class="meta">Waiting for the owner</span>'}</div></div>`)
    .join('');
  return `<details open>${sum('Review before live', list.length ? `${list.length} waiting` : 'on')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">Live version <code>${short(r.liveSha)}</code>, approved by ${esc(r.approvedBy || '')} ${when(r.liveAt)}. Pushes don't go live by themselves, including pushes to <code>main</code>${canManage ? '; you approve each change here' : '; the owner approves each change'}.</p>
${mine ? `<div class="note">Your branch is <code>${mine}</code>. In Claude Code, tell Claude: <i>"Work on branch ${mine}. First merge main into it. Only push to this branch."</i></div>` : ''}
${r.pending ? `<div class="note" style="margin-top:8px">Going live: <b>${esc(r.pending.branch)}</b> (<code>${short(r.pending.sha)}</code>), approved by ${esc(r.pending.by)}. Building and checking…</div>` : ''}
<h4 style="margin:12px 0 4px">Waiting for review</h4>
${review?.error ? `<div class="err">Couldn't read the branches: ${esc(review.error)}</div>` : items || '<p class="meta">Nothing waiting.</p>'}
${canManage ? `<form method="post" action="/apps/${esc(app.slug)}/review/off" style="margin-top:10px" onsubmit="return confirm('Turn review off? From then on, every push to main goes live straight away.')">${csrf}<button class="ghost small">Turn off review</button></form>` : ''}
</details>`;
}

// The row on an app's card that opens its message board.
function messagesRow(app, messages) {
  if (!messages) return '';
  return `<a class="set-link" href="/apps/${esc(app.slug)}/messages"><span>Messages</span><span class="val">${messages.unread ? `<span class="pill warn">${messages.unread} new</span>` : messages.total || 'none yet'}</span></a>`;
}

// An app's message board, or the comments on one waiting change.
export function messagesPage({ user, app, branch = null, messages, error = null, text = '', canPost = true }) {
  const board = `/apps/${esc(app.slug)}/messages`;
  const about = (m) => (m.branch && !branch ? `<a href="${board}?change=${encodeURIComponent(m.branch)}">${esc(m.branch)}</a>` : '');
  const what = { rejected: 'turned down', published: 'put live', combined: 'combined' };
  const items = messages.map((m) => (m.event
    ? `<div class="msg event"><div class="meta"><b>${esc(m.name)}</b> ${what[m.event] || ''} ${about(m) || 'this change'}${m.into ? ` into ${esc(m.into)}` : ''} · ${when(m.at)}</div>${m.text ? `<p>${esc(m.text)}</p>` : ''}</div>`
    : `<div class="msg${m.by === user.email.toLowerCase() ? ' mine' : ''}"><div class="meta"><b>${esc(m.name)}</b>${m.via ? ` via ${esc(m.via)}` : ''}${about(m) ? ` on ${about(m)}` : ''} · ${when(m.at)}</div><p>${esc(m.text)}</p></div>`)).join('');
  return layout({
    title: `${branch ? 'Comments' : 'Messages'}: ${app.name}`,
    user,
    body: `<style>.msg{border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0 0 10px;background:#fff}.msg.mine{background:#f2f8fb}.msg.event{border-style:dashed}.msg p{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}</style>
<div class="card"><p class="meta" style="margin:0 0 6px"><a href="/#app-${esc(app.slug)}">${esc(app.name)}</a>${branch ? ` · <a href="${board}">All messages</a>` : ''}</p>
<h1 style="overflow-wrap:anywhere">${branch ? `Comments on ${esc(branch)}` : 'Messages'}</h1>
<p class="meta">For the people who work on ${esc(app.name)}: its owner and editors. App Factory's admins can read them too. Times are UTC.</p>
${items || `<p class="meta">${branch ? 'No comments yet.' : 'No messages yet.'}</p>`}
${error ? `<div class="err">${esc(error)}</div>` : ''}
${canPost ? `<form id="end" method="post" action="${board}"><input type="hidden" name="csrf" value="${esc(user.csrf)}">${branch ? `<input type="hidden" name="change" value="${esc(branch)}">` : ''}
<textarea name="text" rows="3" maxlength="2000" required aria-label="Your message" placeholder="${branch ? 'Say what you think of this change' : 'Write to everyone who works on this app'}">${esc(text)}</textarea>
<button style="margin-top:8px">Send</button></form>` : '<p class="meta" id="end">Your free plan has ended, so you can read messages but not send them. <a href="/plans">Upgrade</a></p>'}</div>`,
  });
}

const accessModeOf = (app) => (['selected', 'owner', 'public'].includes(app.access?.mode) ? app.access.mode : 'all');
const openToAllOf = (app) => ['all', 'public'].includes(accessModeOf(app));
const mayOpen = (app, user) => user.isAdmin || openToAllOf(app) || app.createdBy === user.email || (accessModeOf(app) === 'selected' && (app.access.emails || []).includes(user.email));

// Who can open the app: everyone who signs in, chosen people, only the owner, or (where
// PUBLIC_APPS is on) anyone on the web with no sign-in.
function accessSection(app, { user, cfg, canManage }) {
  const mode = accessModeOf(app);
  const emails = mode === 'selected' ? app.access.emails || [] : [];
  const mine = app.createdBy === user.email;
  const everyone = cfg.allowedEmails.length ? 'everyone who signs in' : `all ${BRAND}`;
  const label = { all: everyone, selected: `${emails.length} selected ${emails.length === 1 ? 'person' : 'people'}`, owner: mine ? 'only me' : 'only the owner', public: cfg.publicApps ? 'anyone on the web, no sign-in' : `${everyone} (public apps are off here)` }[mode];
  if (!canManage) {
    return mode === 'all' ? '' : `<p class="meta" style="margin-top:8px">Who can open it: <b>${esc(label)}</b>${mode === 'selected' ? ' and the owner' : ''}.</p>`;
  }
  const radio = (value, title, hint, warn) => `<label style="font-weight:400;margin:6px 0"><input type="radio" name="mode" value="${value}"${mode === value ? ' checked' : ''} style="width:auto;margin-right:6px"${warn ? ` onclick="return this.checked&&${mode === value ? 'true' : `confirm('${warn}')`}"` : ''}><b>${title}</b> <small>${hint}</small></label>`;
  const publicRadio = cfg.publicApps
    ? radio('public', 'Anyone on the web', 'no sign-in', `Make ${esc(app.slug)} open to anyone on the internet, with no sign-in?`)
    : '';
  return `<details>${sum('Who can open it', esc(label))}
<form method="post" action="/apps/${esc(app.slug)}/access" style="margin-top:10px"><input type="hidden" name="csrf" value="${esc(user.csrf)}">
${radio('owner', mine ? 'Only me' : 'Only the owner', esc(app.createdBy))}
${radio('selected', 'Selected people', `${mine ? 'me' : 'the owner'} and the email addresses below`)}
<textarea name="emails" aria-label="Email addresses" placeholder="${cfg.inviteAnyone ? 'name@example.com, another@example.com' : `colleague@${esc(cfg.allowedDomains[0] || 'example.com')}, another@${esc(cfg.allowedDomains[0] || 'example.com')}`}" style="min-height:60px;margin:2px 0 6px">${esc(emails.join(', '))}</textarea>
${radio('all', cfg.allowedEmails.length ? 'Everyone who signs in' : `All ${esc(BRAND)}`, `anyone who signs in with ${esc(ACCOUNT.replace(/^your /, 'their '))}`)}
${publicRadio}
<button class="small" style="margin-top:8px">Save</button>
<p class="meta" style="margin:6px 0 0">Applies straight away.${cfg.inviteAnyone ? ' People you add are emailed the link.' : ''} Editors can open the app only if they're included here.</p></form></details>`;
}

// Secrets: API keys, tokens and passwords. The value is typed here, goes straight to the
// app's settings, and is never shown again (not here, not to an AI).
function secretsSection(app, { user }) {
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const asked = app.secretRequests || [];
  const field = 'type="password" name="value" required autocomplete="new-password" autocapitalize="off" spellcheck="false" aria-label="Secret value" placeholder="Paste the value" style="flex:1;min-width:160px"';
  const requests = asked.map((r) => `<div class="editor"><div><b>${esc(r.name)}</b> <span class="pill warn">Waiting for you</span><br><span class="meta">${esc(r.reason || '')}${r.by ? ` · asked by ${esc(r.by)}` : ''}</span></div>
<form method="post" action="/apps/${esc(app.slug)}/secrets" class="copy" style="margin:6px 0 0">${csrf}<input type="hidden" name="name" value="${esc(r.name)}"><input ${field}><button class="small">Save</button></form></div>`).join('');
  return `<details${asked.length ? ' open' : ''}>${sum('Secrets', asked.length ? `${asked.length} waiting` : '')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">API keys, tokens and passwords for this app. The value goes straight to the app's settings and the app restarts with it. It can't be read back here, and your AI never sees it.</p>
${requests}
<form method="post" action="/apps/${esc(app.slug)}/secrets" class="copy" style="margin-top:8px">${csrf}
<input name="name" required pattern="[A-Z][A-Z0-9_]{0,63}" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Secret name" placeholder="NAME_OF_SECRET" style="flex:1;min-width:140px">
<input ${field}><button>Save secret</button></form>
<p class="meta" style="margin:10px 0 0"><a href="/apps/${esc(app.slug)}/secrets">See, edit and remove all of this app's secrets</a></p></details>`;
}

// Every secret on one app. One form: any Save button saves every box that has a value.
// A secret can be removed only when the app's code doesn't mention it.
export function secretsPage({ user, app, rows = [], waiting = [], error, notice, scanError = '' }) {
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const slug = esc(app.slug);
  const pillOf = { used: '<span class="pill ok">Used in code</span>', unused: '<span class="pill warn">Not used in code</span>', unknown: '<span class="pill">Couldn\'t check</span>', system: '<span class="pill">Set by App Factory</span>' };
  const box = (name, ph) => `<input type="password" name="v_${esc(name)}" autocomplete="new-password" autocapitalize="off" spellcheck="false" aria-label="New value for ${esc(name)}" placeholder="${esc(ph)}" style="flex:1;min-width:160px">`;
  const rowHtml = rows.map((r) => `<div class="editor"><div><b>${esc(r.name)}</b> ${pillOf[r.state] || ''}</div>
${r.state === 'system' ? '<span class="meta">Managed by App Factory.</span>' : `<div class="copy" style="margin:6px 0 0">${box(r.name, 'Leave blank to keep the current value')}<button class="small">Save</button>${r.state === 'unused' ? `<button class="small ghost" type="submit" form="rm-${esc(r.name)}" onclick="return confirm('Remove ${esc(r.name)} from ${esc(app.name)}? The app restarts without it.')">Remove</button>` : ''}</div>`}</div>`).join('');
  const waitHtml = waiting.map((r) => `<div class="editor"><div><b>${esc(r.name)}</b> <span class="pill warn">Waiting for you</span><br><span class="meta">${esc(r.reason || '')}${r.by ? ` · asked by ${esc(r.by)}` : ''}</span></div>
<div class="copy" style="margin:6px 0 0">${box(r.name, 'Paste the value')}<button class="small">Save</button><button class="small ghost" type="submit" form="rm-${esc(r.name)}">Dismiss</button></div></div>`).join('');
  const removers = [...rows.filter((r) => r.state === 'unused'), ...waiting].map((r) => `<form id="rm-${esc(r.name)}" method="post" action="/apps/${slug}/secrets/remove" style="display:none">${csrf}<input type="hidden" name="name" value="${esc(r.name)}"></form>`).join('');
  return layout({ title: `${app.name} secrets`, user, body: `<p class="meta"><a href="/#app-${slug}">← ${esc(app.name)}</a></p>
<h1>Secrets for ${esc(app.name)}</h1>
<p class="lead">Values can't be read back. Type a new value to change one, then press any Save: every box with a value is saved together and the app restarts once. Blank boxes are left alone.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}${notice ? `<div class="note">${esc(notice)}</div>` : ''}${scanError ? `<div class="err">Couldn't read the app's code to check which secrets are used: ${esc(scanError)}. Remove is off until that works.</div>` : ''}
<form method="post" action="/apps/${slug}/secrets">${csrf}
${rowHtml || (waitHtml ? '' : '<p class="meta">This app has no secrets yet.</p>')}${waitHtml}
<div class="editor"><div><b>Add a secret</b></div><div class="copy" style="margin:6px 0 0"><input name="new_name" pattern="[A-Z][A-Z0-9_]{0,63}" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Secret name" placeholder="NAME_OF_SECRET" style="flex:1;min-width:140px"><input type="password" name="new_value" autocomplete="new-password" aria-label="Secret value" placeholder="Paste the value" style="flex:1;min-width:160px"></div></div>
<button style="margin-top:12px">Save all secrets</button></form>${removers}` });
}

// Removing an app: the admin has to type its name, so the wrong one can't go by a slip.
function removeSection(app, { user }) {
  return `<details class="danger-row">${sum('Remove app', '')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">Takes <b>${esc(app.name)}</b> offline and <b>deletes its code for good</b>. This can't be undone.${app.database ? ' Its database is kept.' : ''} Type its name to confirm: <b>${esc(app.name)}</b></p>
<form method="post" action="/apps/${esc(app.slug)}/delete" class="copy"><input type="hidden" name="csrf" value="${esc(user.csrf)}">
<input name="confirm" required autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Type the app's name to confirm" placeholder="${esc(app.name)}" data-name="${esc(app.name)}" oninput="this.form.querySelector('button').disabled=this.value.trim()!==this.dataset.name" style="flex:1;min-width:160px">
<button class="danger" disabled>Remove</button></form></details>`;
}

// Shared storage: the app's own database, for data that several people see and edit.
function storageSection(app, { user, canManage, storageReady }) {
  const d = app.database;
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const action = `/apps/${esc(app.slug)}/storage`;
  if (d) {
    return `<details>${sum('Shared storage', 'on')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">This app has its own database (<code>${esc(d.name)}</code>), kept across deploys and backed up nightly. Tell Claude: <i>"Keep the data in the database in DATABASE_URL."</i></p>
${canManage ? `<form method="post" action="${action}" onsubmit="return confirm('Give ${esc(app.slug)} a new database password and restart it? The data is kept.')">${csrf}<button class="ghost small">Repair connection</button></form>
<p class="meta" style="margin:6px 0 0">Only if the app can't connect: makes a new password and restarts it.</p>` : ''}</details>`;
  }
  if (!canManage) return '';
  return `<details>${sum('Shared storage', 'off')}
<p class="meta" style="margin-top:10px;margin-bottom:8px">Gives the app its own database, so everyone sees the same data and it's backed up nightly. Without it, saved data is lost on each deploy.</p>
${storageReady
  ? `<form method="post" action="${action}" onsubmit="return confirm('Give ${esc(app.slug)} a database? The app restarts.')">${csrf}<button class="ghost">Turn on shared storage</button></form>`
  : '<p class="meta" style="margin:0">Not available yet: an admin has to connect a database server to App Factory first.</p>'}</details>`;
}

// The app as an Android app (an APK), on plans that include it.
function androidSection(app, { user, cfg, planLimits, androidInfo }) {
  if (!androidInfo) return '';
  const s = androidInfo.status(app);
  const onPlan = !planLimits || planLimits.androidBuildsPerDay !== 0;
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const state = s.active ? 'building' : s.latest ? `version ${esc(s.latest.versionCode)}${s.source === 'native' ? ' (native)' : ''}` : onPlan ? 'none yet' : 'Pro';
  if (!onPlan && !s.latest) {
    return `<details>${sum('Android app', state)}
<p class="meta" style="margin-top:10px;margin-bottom:0">Pro can turn this app into an Android app: an APK people install, with its own icon, that opens the app full screen. <a href="/plans">See Pro</a></p></details>`;
  }
  const why = androidInfo.refusal(app);
  const get = s.latest ? `<p style="margin:10px 0 6px"><a class="btn ghost" href="${esc(s.latest.url)}">Download the APK</a></p>
<p class="meta" style="margin:0 0 8px">Version ${esc(s.latest.versionCode)}, built ${when(s.latest.at)}, ${esc(mb(s.latest.size))}. To install it, open this link on an Android phone: <code>${esc(s.latest.url)}</code> ${accessModeOf(app) === 'public' ? '(anyone can)' : '(people who can open the app, signed in)'}. The first time, Android asks to allow installs from the browser.</p>` : '';
  const progressNote = s.active ? `<div class="note" style="margin-top:10px">Build ${esc(s.job.build)} is ${s.job.state === 'queued' ? `waiting for ${esc(s.waitingFor || 'its turn')}` : 'running'}. It takes about 5 to 10 minutes. Refresh this page to check.</div>` : '';
  const failed = !s.active && s.job?.state === 'failed' ? `<div class="err" style="margin-top:10px">Build ${esc(s.job.build)} failed: ${esc(s.job.error || 'see the log')}${s.job.log ? `<details><summary>End of the log</summary><pre style="white-space:pre-wrap;font-size:12px;max-height:240px;overflow:auto">${esc(s.job.log.slice(-3000))}</pre></details>` : ''}</div>` : '';
  const form = s.active ? '' : why
    ? `<p class="meta" style="margin:8px 0 0">${esc(why.replace(/^./, (c) => c.toUpperCase()))}.</p>`
    : `<form method="post" action="/apps/${esc(app.slug)}/android" style="margin-top:10px">${csrf}
<label class="meta">Name under the icon <input name="name" maxlength="30" value="${esc(s.name || app.name)}"></label>
<label class="meta">Colour <input name="color" type="color" value="${esc((s.themeColor || '#0E1A2B').toLowerCase())}"></label>
<label class="meta">Kind <select name="source"><option value="web"${s.source === 'native' ? '' : ' selected'}>Opens the web app</option><option value="native"${s.source === 'native' ? ' selected' : ''}>Native: the android/ folder of the repo</option></select></label>
<button class="ghost">${s.latest ? 'Build it again' : 'Build the Android app'}</button></form>
<p class="meta" style="margin:6px 0 0">${s.latest ? 'Only needed to change the name, icon or colour: the Android app always shows the live web app.' : 'Makes an APK people install: its own icon, and the app full screen.'} For its own icon, ask your AI to add a square <code>icon-512.png</code> to the app first.</p>`;
  return `<details${s.active ? ' open' : ''}>${sum('Android app', state)}${progressNote}${failed}${get}${form}</details>`;
}

// Countries offered for a linked Stripe account.
const COUNTRIES = { gb: 'United Kingdom', ie: 'Ireland', pt: 'Portugal', es: 'Spain', fr: 'France', de: 'Germany', it: 'Italy', nl: 'Netherlands', be: 'Belgium', at: 'Austria', ch: 'Switzerland', dk: 'Denmark', se: 'Sweden', no: 'Norway', fi: 'Finland', pl: 'Poland', us: 'United States', ca: 'Canada', au: 'Australia', nz: 'New Zealand', sg: 'Singapore' };

// Selling things in the app, paid to its owner's bank (src/payments.js).
function paymentsSection(app, { user, info }) {
  if (!info) return '';
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const mine = app.createdBy === user.email;
  const btn = (act, label, extra = '', cls = '') => `<form method="post" action="/apps/${esc(app.slug)}/payments" style="margin-top:10px">${csrf}<input type="hidden" name="do" value="${act}">${extra}<button${cls ? ` class="${cls}"` : ''}>${label}</button></form>`;
  const test = info.mode === 'test' ? '<div class="note" style="margin-top:10px">Test mode: no real money moves. Only App Factory admins see this.</div>' : '';
  const p = (t) => `<p class="meta" style="margin-top:10px;margin-bottom:0">${t}</p>`;
  const fees = `Stripe takes its card fee from each sale${info.feePercent ? `, and ${esc(BRAND)} takes ${esc(info.feePercent)}%` : ` and ${esc(BRAND)} takes nothing`}.`;
  if (info.refusal) return `<details>${sum('Take payments', 'Pro')}${test}${p(`Sell things in your app, with the money paid to your own bank account. ${esc(info.refusal)}. <a href="/plans">See Pro</a>`)}</details>`;
  if (!info.on) {
    const country = info.linked ? '' : `<label class="meta">Where you or your business is based <select name="country">${Object.entries(COUNTRIES).map(([c, n]) => `<option value="${c}">${esc(n)}</option>`).join('')}</select></label>`;
    return `<details>${sum('Take payments', 'off')}${test}${p(`Sell things in your app. Buyers pay you, not ${esc(BRAND)}: the money goes to your own Stripe account, then to your bank at the end of each month. ${fees} You are the seller, so tax and refunds are yours to handle.`)}
${mine ? btn('start', info.linked ? 'Turn on for this app' : 'Set up payments', country) : p(`Only ${esc(app.createdBy)} can turn this on, because the money goes to them.`)}</details>`;
  }
  const off = btn('stop', 'Turn off for this app', '', 'ghost small');
  if (!info.ready) return `<details open>${sum('Take payments', 'finish setting up')}${test}${p('Stripe still needs to check who you are and where to send the money. Until then this app can\'t take payments.')}${mine ? btn('continue', 'Continue with Stripe') : ''}${off}</details>`;
  return `<details>${sum('Take payments', info.mode === 'test' ? 'on (test)' : 'on')}${test}${p(`This app can take payments. Ask your AI to add what you want to sell. ${fees} ${info.payouts === 'monthly' ? 'Stripe pays your bank on the last day of each month.' : 'Stripe pays your bank on its usual schedule, which you can change in your Stripe dashboard.'}`)}
<p style="margin-top:10px;margin-bottom:0"><a class="btn ghost" href="https://dashboard.stripe.com/${info.mode === 'test' ? 'test/' : ''}payments" target="_blank" rel="noopener">Sales and refunds in Stripe</a></p>${off}</details>`;
}

// Paths of the app that skip sign-in, for callers that can't sign in.
function openSection(app, { user, canManage }) {
  const o = app.open?.paths?.length ? app.open : null;
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const action = `/apps/${esc(app.slug)}/open-paths`;
  const listed = o ? o.paths.map((p) => `<code>${esc(p)}</code>`).join(' ') : '';
  const state = !o ? '' : o.closed
    ? `<div class="err">Closed, so these still need ${esc(BRAND)} sign-in: ${listed}<br>${esc(o.closed)}.</div>`
    : `<div class="note">Open to anyone on the internet, with no ${esc(BRAND)} sign-in: ${listed}<br>The app checks each caller's credentials on these paths itself. Opened by ${esc(o.by)} ${when(o.at)}.</div>`;
  // Nothing open and nothing this person can do about it: leave the row out.
  if (!o && !user.isAdmin) return '';
  const why = `<p class="meta" style="margin-top:10px;margin-bottom:8px">For machines that can\'t sign in (connectors, webhooks), usually <code>/mcp</code> and <code>/.well-known</code>. The app must check callers on these paths itself; App Factory tests that before opening them.</p>`;
  const form = user.isAdmin
    ? `<form method="post" action="${action}" class="row" style="margin-top:8px;align-items:center">${csrf}
<input name="paths" value="${esc(o ? o.paths.join(', ') : '')}" placeholder="/mcp, /.well-known" autocomplete="off" style="flex:3">
<button style="flex:0 0 auto;min-width:0"${o ? '' : ` onclick="return confirm('Open these paths of ${esc(app.slug)} to the internet with no ${esc(BRAND)} sign-in?')"`}>${o ? 'Save' : 'Open paths'}</button></form>
<p class="meta" style="margin:6px 0 0">Commas between paths. Save it empty to close them all.</p>`
    : o && canManage
      ? `<form method="post" action="${action}" style="margin-top:8px" onsubmit="return confirm('Close these paths? Connectors that use them stop working until an admin opens them again.')">${csrf}<input type="hidden" name="paths" value=""><button class="ghost small">Close them</button></form>`
      : o ? '' : '<p class="meta" style="margin:0">None are open. Ask an App Factory admin to open the paths your connector uses.</p>';
  return `<details>${sum('Paths open without sign-in', o ? (o.closed ? 'closed' : o.paths.length) : 'none')}${why}${state}${form}</details>`;
}

// The app's own web address (a Pro feature). Either the owner buys a domain here, which
// App Factory registers, points at the app and renews yearly on top of the plan; or they
// bring one they already own, by pointing it at the app's App Factory address.
// Move this app's own web address to another of the owner's apps that hasn't one.
function moveDomainForm(app, { user, targets }) {
  if (!app.domain?.host || app.bought?.status === 'registering') return '';
  const same = (e) => String(e || '').toLowerCase();
  const list = targets.filter((a) => a.slug !== app.slug && same(a.createdBy) === same(app.createdBy) && a.coolifyUuid && a.steps?.gated && !a.domain?.host);
  if (!list.length) return '';
  return `<h4 style="margin:14px 0 4px">Move to another app</h4>
<form method="post" action="/apps/${esc(app.slug)}/domain/move" class="row" style="align-items:center" onsubmit="return confirm('Move ${esc(app.domain.host)} to ' + this.to.options[this.to.selectedIndex].text + '? It stops opening this app.')"><input type="hidden" name="csrf" value="${esc(user.csrf)}">
<select name="to" required aria-label="App to move ${esc(app.domain.host)} to" style="flex:3"><option value="">Choose an app</option>${list.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join('')}</select><button style="flex:0 0 auto;min-width:0">Move</button></form>`;
}

function domainSection(app, { user, lim, domainInfo, targets = [] }) {
  const d = app.domain?.host || '';
  const allowed = !lim || lim.customDomains;
  const target = new URL(app.url).host;
  if (!allowed) return `<details>${sum('Own web address', 'Pro')}<p class="meta" style="margin:8px 0">On Pro, this app can live at its own domain, such as yourname.com: buy one here, or use one you already own.</p></details>`;
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const price = (x) => `${money(x)} a year`;

  // Bought here: what's happening to it, and no form (it's changed through Billing).
  const b = domainInfo?.current(app) || null;
  if (b) {
    const state = {
      registering: `<span class="pill warn">Setting up</span> <b>${esc(b.name)}</b> is being registered and pointed at this app. It usually takes a few minutes.${b.error ? ` <span class="meta">Still trying: ${esc(b.error)}</span>` : ''}`,
      active: `This app is also at <a href="https://${esc(b.name)}" target="_blank" rel="noopener"><b>${esc(b.name)}</b></a>. The first visit can take a minute while its secure connection is set up.`,
      ending: `<b>${esc(b.name)}</b> works until the year you've paid for runs out, then stops. It won't renew.`,
      test: `<span class="pill warn">Test</span> <b>${esc(b.name)}</b> went through Cloudflare's test registrar: nothing was registered.`,
    }[b.status] || '';
    return `<details>${sum('Own web address', esc(b.name))}
<p class="meta" style="margin:8px 0">${state}</p>
<p class="meta" style="margin:0">${b.amount ? `Bought here: ${esc(price(b))}, on top of your plan. ` : ''}${b.status === 'active' ? 'To stop renewing it, cancel it under <b>Billing</b> at the top of this page.' : ''}</p>${moveDomainForm(app, { user, targets })}</details>`;
  }

  // Buy one (only while the app has no address of its own).
  let buy = '';
  const s = domainInfo?.search?.slug === app.slug ? domainInfo.search : null;
  if (!d && domainInfo?.mayBuy(app)) {
    const failed = app.bought?.status === 'failed' ? app.bought : null;
    const results = !s ? '' : !s.results.length
      ? (s.q ? '<p class="meta" style="margin:8px 0 0">Nothing found for that. Try another name.</p>' : '')
      : `<div style="margin-top:10px">${s.results.map((r) => r.available
        ? `<form method="post" action="/apps/${esc(app.slug)}/domain/buy" class="copy" style="margin:6px 0;align-items:center" onsubmit="return confirm('Buy ${esc(r.name)} for ${esc(price(r))}? It renews every year until you cancel. A domain name can\'t be refunded once it is registered.')">${csrf}<input type="hidden" name="name" value="${esc(r.name)}"><span style="flex:1"><b>${esc(r.name)}</b> <span class="meta">${esc(price(r))}</span><label class="meta" style="font-weight:400;display:flex;gap:6px;align-items:flex-start;margin:4px 0 0"><input type="checkbox" name="ack" value="1" required style="width:auto;margin-top:3px"><span>I agree to the <a href="/domain-terms" target="_blank" rel="noopener">Domain Name Terms</a>: ${esc(BRAND)} holds the name, and it can't be refunded once registered.</span></label></span><button class="small">Buy</button></form>`
        : `<div class="meta" style="margin:6px 0"><s>${esc(r.name)}</s> ${esc(r.reason)}</div>`).join('')}</div>`;
    buy = `<h4 style="margin:12px 0 4px">Buy a domain</h4>
<p class="meta" style="margin:0 0 8px">We register it, point it at this app and renew it each year. It's charged yearly, on top of your plan.</p>
${failed ? `<div class="err">We couldn't register <b>${esc(failed.name)}</b>${failed.error ? ` (${esc(failed.error)})` : ''}. You won't be charged again, and we'll refund what you paid for it. You can choose another name.</div>` : ''}
<form method="get" action="/apps/${esc(app.slug)}/domain/search" class="row" style="align-items:center">
<input name="q" value="${esc(s?.q || '')}" required maxlength="80" placeholder="yourname.com, or a few words" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Domain name to look for" style="flex:3">
<button style="flex:0 0 auto;min-width:0">Search</button></form>${results}
<h4 style="margin:16px 0 4px">Or use a domain you already own</h4>`;
  }

  return `<details${d || s ? ' open' : ''}>${sum('Own web address', d ? esc(d) : 'none')}
${buy}<p class="meta" style="margin:8px 0">At your domain provider, add a <b>CNAME</b> record for it that points to <code>${esc(target)}</code>, then enter it here. It can take up to an hour to start working; the app keeps its ${esc(target)} address too.</p>
${app.domain?.note ? `<div class="note">${esc(app.domain.note)}</div>` : ''}
<form method="post" action="/apps/${esc(app.slug)}/domain" class="row" style="margin-top:8px;align-items:center">${csrf}
<input name="domain" value="${esc(d)}" placeholder="app.yourname.com" autocomplete="off" autocapitalize="off" spellcheck="false" style="flex:3"><button style="flex:0 0 auto;min-width:0">Save</button></form>
<p class="meta" style="margin:6px 0 0">Leave it empty and save to remove it.</p>${moveDomainForm(app, { user, targets })}</details>`;
}

// "Build with Claude" from an AI chat: opens Claude with the first message written. Claude
// works on the app through the App Factory connector, so no GitHub account is needed.
// The same first message as ChatGPT gets, connector address included.
export function chatLink(app, cfg) {
  return `https://claude.ai/new?q=${encodeURIComponent(connectorPrompt(app, { cfg }))}`;
}

function appCard(app, { user, cfg, live, perms, review, profile, storageReady, connected = false, refCode, limitsOf, isOver, domainInfo = null, androidInfo = null, payInfo = null, readOnly = false, health = null, targets = [], messages = null }) {
  const canManage = perms ? perms.canManage(app) : user.isAdmin || app.createdBy === user.email;
  const canEdit = perms ? perms.canEdit(app) : canManage;
  const linked = !!(profile?.verified && profile.githubUser);
  const myBranch = linked ? `edit/${String(profile.githubUser).toLowerCase()}` : '';
  // Putting changes live in a limited app is for its owner only: an admin can open it to
  // help, but doesn't decide what it shows.
  const canPublish = openToAllOf(app) ? canManage : app.createdBy === user.email;
  // One row per app; the row opens to show everything else. Apps being set up start open.
  const busy = ['queued', 'provisioning', 'building', 'checking'].includes(app.status);
  const search = [app.name, app.slug, app.createdBy, app.description].join(' ').toLowerCase();
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const ready = app.steps.repo && canEdit;
  const set = ready && app.coolifyUuid;
  const planLimits = limitsOf ? limitsOf(app) : null;
  const lim = planLimits?.kind === 'plan' ? planLimits : null;
  const up = !app.suspended && app.status === 'ready' && mayOpen(app, user);
  // The same from ChatGPT: App Factory is an MCP connector there too.
  const openai = !ready ? '' : `<a class="btn" href="${connected ? esc(openaiLink(app, { cfg })) : '#connector'}"${connected ? ' target="_blank" rel="noopener"' : ''}>Build it with OpenAI</a>`;
  // Build with Claude: from the AI chat once it's connected (or straight to the steps to
  // connect it); Claude Code stays on offer for people who have connected GitHub.
  const build = !ready ? ''
    : cfg.githubOptional
      ? `<a class="btn" href="${connected ? esc(chatLink(app, cfg)) : '#connector'}"${connected ? ' target="_blank" rel="noopener"' : ''}>Build with Claude</a>`
      : `<a class="btn" href="${esc(claudeLink(app, { cfg, branch: myBranch }))}" target="_blank" rel="noopener">Build with Claude</a>`;
  const more = [
    ready && (linked || user.isAdmin) ? `<a href="${esc(app.repoUrl)}" target="_blank" rel="noopener">GitHub repo</a>` : '',
    ready && cfg.githubOptional && linked ? `<a href="${esc(claudeLink(app, { cfg, branch: myBranch }))}" target="_blank" rel="noopener">Open in Claude Code</a>` : '',
    canEdit && app.coolifyUuid && ['ready', 'failed'].includes(app.status) ? `<form method="post" action="/apps/${esc(app.slug)}/redeploy">${csrf}<button>Redeploy</button></form>` : '',
    `<span>Created ${esc(app.createdAt.slice(0, 10))}</span>`,
    lim && canManage ? `<span>${esc(lim.plan.replace(/^./, (c) => c.toUpperCase()))}: ${esc(size(lim.memoryMb))} memory${app.database ? ` · database ${app.usage?.dbBytes != null ? `${esc(mb(app.usage.dbBytes))} of ` : ''}${esc(size(lim.storageMb))}` : ''}${lim.badge ? ' · "Built with" line shown (Pro turns it off)' : ''}</span>` : '',
  ].filter(Boolean).join('');
  const rows = [
    app.coolifyUuid && canManage ? accessSection(app, { user, cfg, canManage }) : '',
    app.steps.repo && canManage ? editorsSection(app, { user, cfg }) : '',
    messagesRow(app, messages),
    set ? reviewSection(app, { user, cfg, canManage: canPublish, review, profile, messages }) : '',
    set && canManage ? secretsSection(app, { user }) : '',
    set ? storageSection(app, { user, canManage, storageReady }) : '',
    set && (!lim || lim.openPaths) ? openSection(app, { user, canManage }) : '',
    set && canManage && PUBLIC_APPS ? domainSection(app, { user, lim, domainInfo, targets }) : '',
    set && canManage ? paymentsSection(app, { user, info: payInfo }) : '',
    set && canManage ? androidSection(app, { user, cfg, planLimits, androidInfo }) : '',
    user.isAdmin ? removeSection(app, { user }) : '',
  ].join('');
  return `<details class="card app" id="app-${esc(app.slug)}" data-search="${esc(search)}"${busy || domainInfo?.search?.slug === app.slug ? ' open' : ''}>
<summary><div class="t"><h3>${esc(app.name)}</h3><span class="meta">${esc(app.url.replace('https://', ''))}${app.createdBy === user.email ? '' : ` · ${esc(app.createdBy)}`}</span></div>${accessModeOf(app) === 'all' ? '' : accessModeOf(app) === 'public' ? (PUBLIC_APPS ? '<span class="pill">Public</span>' : '') : '<span class="pill warn">Limited</span>'}<span data-health="${esc(app.slug)}">${app.status === 'ready' && health?.label ? healthPill(health) : statusPill(app, live)}</span></summary>
${health ? `<div class="meta" data-health-detail="${esc(app.slug)}">${healthDetail(health)}</div>` : ''}
<div class="app-body">
${app.description ? `<div>${esc(app.description)}</div>` : ''}
${app.error ? `<div class="err">${esc(app.error)}</div>` : ''}
${app.suspended ? `<div class="err">Paused since ${when(app.suspended.at)}: ${esc(app.suspended.reason)}. Nothing has been deleted. It starts again within a few minutes of ${app.createdBy === user.email ? 'you choosing a plan' : 'the owner choosing a plan'}.</div>` : ''}
${app.asleep && !app.suspended ? `<div class="note">Asleep: nobody had opened it for ${esc(lim?.sleepAfterMinutes || 'a few')} minutes. It starts by itself when someone opens it (the first visit waits up to a minute).${lim?.sleepAfterMinutes ? ' Pro apps never sleep.' : ''}</div>` : ''}
${isOver?.(app) && canEdit ? `<div class="err">This app has used the ${esc(lim?.requestsPerMonth?.toLocaleString('en-GB') || '')} requests its plan allows this month, so visitors see a "limit reached" page until the 1st. A bigger plan opens it again straight away.</div>` : ''}
${app.quota?.storageOver && canEdit ? `<div class="err">This app's database is over its plan's space${lim?.storageMb ? ` (${esc(size(lim.storageMb))})` : ''}, so it can be read but nothing new can be saved. Remove data you no longer need, or move to a bigger plan.</div>` : ''}
${progress(app)}
<div class="acts">
${up ? `<a class="btn ghost" href="${esc(app.url)}" target="_blank" rel="noopener">Open app</a>` : ''}
${build}
${openai}
${up ? appShare(app, { cfg, refCode }) : ''}
${canEdit && app.status === 'failed' ? `<form method="post" action="/apps/${esc(app.slug)}/retry">${csrf}<button>Retry</button></form>` : ''}
</div>
${app.steps.repo && !canEdit ? (readOnly && app.createdBy === user.email ? `<p class="meta" style="margin-top:8px">Your free plan has ended, so this app can't be changed. It stays online. <a href="/plans">Upgrade</a> to change it again.</p>` : `<p class="meta" style="margin-top:8px">To change this app, ask ${esc(app.createdBy)} to add you as an editor.</p>`) : ''}
${app.coolifyUuid && !canManage ? accessSection(app, { user, cfg, canManage }) : ''}
${rows.trim() ? `<div class="sets">${rows}</div>` : ''}
<div class="more">${more}</div>
</div></details>`;
}

function githubBox({ user, cfg, profile = {}, waiting = [] }) {
  const linked = profile.verified ? profile.githubUser : '';
  if (linked) {
    const org = profile.org?.login === linked ? profile.org : null;
    const invite = org?.state === 'pending'
      ? ` · <a href="https://github.com/orgs/${esc(cfg.githubOwner)}/invitation" target="_blank" rel="noopener"><b>Accept your invitation to ${esc(cfg.githubOwner)}</b></a>`
      : '';
    return `<p class="meta" style="margin:0 0 14px">GitHub: <b>${esc(linked)}</b> <span class="pill ok">connected</span>${invite} · <a href="/github/connect">change</a></p>`;
  }
  // Where people build from their AI chat, GitHub is an extra for Claude Code users.
  if (cfg.githubOptional) return '<p class="meta" style="margin:0 0 14px">Prefer Claude Code? <a href="/github/connect">Connect GitHub</a> (optional).</p>';
  const hint = '<div class="preview" style="margin-top:8px">No GitHub account? You can make a free one on the next screen.</div>';
  if (waiting.length) {
    return `<div class="card" style="border-color:#f0c36d;background:#fffaf0"><b>You've been added as an editor of ${waiting.map((a) => esc(a.name)).join(', ')}.</b>
<p style="margin:6px 0 10px">Connect GitHub to get access.</p><a class="btn" href="/github/connect">Connect GitHub</a>${hint}</div>`;
  }
  return `<div class="card"><b>Step 1: connect your GitHub account</b>
<p style="margin:6px 0 10px">Claude works on your apps through GitHub. It's free and takes a minute.</p><a class="btn" href="/github/connect">Connect GitHub</a>${hint}</div>`;
}

// How to connect an AI tool to App Factory: three steps until it's done, one line after.
// Claude's own "add this connector" link: opens its dialog with the name and address filled in.
// https://claude.com/docs/connectors/building/directory-vs-custom
export const claudeAddLink = (cfg) => `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(cfg.orgName || 'App Factory')}&connectorUrl=${encodeURIComponent(`${cfg.publicUrl}/mcp`)}`;
const FIRST_MESSAGE = (cfg) => `Use ${cfg.orgName || 'App Factory'} to build me an app that `;
const copyBox = (text) => `<span class="cp"><code>${esc(text)}</code><button type="button" onclick="var b=this;navigator.clipboard&amp;&amp;navigator.clipboard.writeText(b.previousElementSibling.textContent).then(function(){b.textContent='Copied'})">Copy</button></span>`;

const startCss = `.go{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,270px),1fr));gap:14px;margin:14px 0}.go>div{background:#fff;color:#0E1A2B;border:1px solid #DDE5EA;border-radius:14px;padding:18px;min-width:0}
.go h3{margin:0 0 8px;font-size:18px}.go ol{margin:12px 0 0;padding-left:20px;color:#4A5A6E;font-size:15px;line-height:1.5}.go li{margin:6px 0}
.cp{display:flex;gap:8px;align-items:center;margin:6px 0;max-width:100%}.cp code{flex:1;min-width:0;overflow-wrap:anywhere;background:#EEF3F6;color:#0E1A2B;border-radius:8px;padding:8px 10px;font-size:13px;user-select:all}
.cp button{flex:none;background:#fff;color:#0E1A2B;border:1px solid #0E1A2B;border-radius:8px;padding:7px 12px;font:inherit;font-size:14px;font-weight:600;cursor:pointer}`;

// How each AI is connected. The one set of steps used on the sales page, the plans page and
// the dashboard. Signing in on the way is what makes the account.
function startCards(cfg) {
  const url = `${cfg.publicUrl}/mcp`;
  const allow = 'Sign in with Google and tap <b>Allow</b>.';
  return `<div class="go">
<div id="start-claude"><h3>Claude</h3><a class="btn" href="${esc(claudeAddLink(cfg))}" target="_blank" rel="noopener">Add to Claude</a>
<ol><li>The address is already filled in. Tap <b>Add</b>, then <b>Connect</b>.</li><li>${allow}</li></ol></div>
<div id="start-chatgpt"><h3>ChatGPT</h3><a class="btn" href="https://chatgpt.com/plugins" target="_blank" rel="noopener">Open ChatGPT</a>
<ol><li>First time only: turn on <b>Developer mode</b> in Settings → Security and login.</li><li>In Plugins, tap <b>+</b>, create an MCP app, choose <b>OAuth</b> and paste:${copyBox(url)}</li><li>${allow}</li></ol></div>
<div id="start-codex"><h3>Codex or Claude Code</h3>
<p style="margin:0;color:#4A5A6E;font-size:15px">Codex:</p>${copyBox(`codex mcp add appfactory --url ${url}`)}${copyBox('codex mcp login appfactory')}
<p style="margin:10px 0 0;color:#4A5A6E;font-size:15px">Claude Code, then type <b>/mcp</b> to sign in:</p>${copyBox(`claude mcp add --transport http appfactory ${url}`)}
<p style="margin:10px 0 0;color:#4A5A6E;font-size:15px">${allow}</p></div>
</div>`;
}

function connectorBox({ user, connector, cfg }) {
  if (!connector) return '';
  const list = connector.connections || [];
  if (!list.length) {
    return `<style>${startCss}</style><div class="card setup" id="connector"><h3>Connect your AI</h3><span class="meta">Once, about a minute. After that you make and change your apps by asking in your AI chat.</span>
${startCards(cfg)}
<p style="margin:0">Then tell it what you want:</p>${copyBox(FIRST_MESSAGE(cfg))}
<p class="meta" style="margin:8px 0 0">Another AI tool? Any that takes MCP connectors works, with this address:</p>${copyBox(connector.url)}</div>`;
  }
  return `<style>${startCss}</style><details class="card slim" id="connector"><summary><span class="tick">✓</span> AI connected<span class="sp"></span><span class="meta">Manage</span></summary><div>
${list.map((c) => `<div class="meta"><b>${esc(c.client)}</b> since ${esc(String(c.since).slice(0, 10))}</div>`).join('')}
<p class="meta" style="margin:8px 0">Your AI acts as you here. To connect another one (Claude, ChatGPT, Codex, or any tool that takes MCP connectors), add this address as a connector:</p>${copyBox(connector.url)}
<form method="post" action="/connector/disconnect" style="margin-top:10px"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="ghost small">Disconnect all</button></form></div>
</details>`;
}

// Shown when an AI tool asks to act as the signed-in person. For someone new it is also the
// sign-up: the Terms (askTerms) and the start of the free plan (freeDays) are on it.
export function connectPage({ user, cfg, request, q, error = '', askTerms = false, termsChanged = false, freeDays = 0, noPlan = false }) {
  const host = new URL(request.redirectUri).host;
  const keep = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];
  const hidden = keep.filter((k) => q[k] != null && q[k] !== '').map((k) => `<input type="hidden" name="${k}" value="${esc(q[k])}">`).join('');
  return layout({
    title: 'Connect an AI tool',
    user,
    body: `<div class="card" style="max-width:520px;margin:4vh auto"><h1>Connect ${esc(request.client.client_name)}?</h1>
<p class="lead" style="margin-bottom:12px">It is asking to use App Factory as <b>${esc(user.email)}</b>.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
${freeDays ? `<div class="note" style="margin-bottom:12px"><b>This starts your free plan:</b> ${esc(freeDays)} days, one app, no card. After that your app stays online, but you need a paid plan to change it.</div>` : ''}
${noPlan ? '<div class="note" style="margin-bottom:12px">You have no plan at the moment. Once connected, your AI can give you the link to choose one.</div>' : ''}
<p style="margin:0 0 6px"><b>It will be able to:</b></p>
<ul style="margin:0 0 12px 18px;padding:0">
<li>make new apps in your name</li>
<li>read and change the code of apps you own or edit</li>
<li>rebuild them, and read their build and app logs</li>
<li>change who can open your apps, their settings, storage and review</li>
<li>merge, publish or turn down changes waiting for review on apps you own</li>
</ul>
<p class="meta">It can't open paths without sign-in or remove apps${cfg.allowGuests ? ', and it can never charge you' : ''}. You'll be sent back to <b>${esc(host)}</b>. Only allow this if you just asked an AI tool to connect to App Factory. You can disconnect on the App Factory page at any time.</p>
<form method="post" action="/oauth/authorize" style="margin-top:14px">
<input type="hidden" name="csrf" value="${esc(user.csrf)}">${hidden}
${askTerms ? `${termsChanged ? '<p><b>Our terms have changed.</b> Please agree to the new ones to carry on.</p>' : ''}<p class="meta" style="margin:0">You are responsible for your apps and everything in them, including code your AI writes. No illegal, harmful or deceptive apps: we can remove them and close the account.</p>${termsTicks()}` : ''}
<div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap"><button name="decision" value="allow">${askTerms ? 'Agree and allow' : 'Allow'}</button>
<button name="decision" value="deny" class="ghost" formnovalidate>Cancel</button></div>
</form></div>`,
  });
}

export function homePage({ messages = {}, paymentsInfo = {}, user, cfg, apps, live, error, notice, form = {}, missing = [], profile = {}, waiting = [], perms, reviews = {}, storageReady = false, connector = null, plan = null, upsell = null, refCode = '', limitsOf = null, allowance = null, isOver = null, domainInfo = null, androidInfo = null, myTickets = [], readOnly = false, health = null }) {
  const busy = apps.some((a) => ['queued', 'provisioning', 'building', 'checking'].includes(a.status));
  const mine = apps.filter((a) => a.createdBy === user.email);
  const editing = apps.filter((a) => a.createdBy !== user.email && (a.editors || []).some((e) => e.email === user.email));
  const others = apps.filter((a) => a.createdBy !== user.email && !editing.includes(a));
  const connected = !!connector?.connections?.length;
  const card = (a) => appCard(a, { user, cfg, live: live[a.slug], perms, review: reviews[a.slug], profile, storageReady, connected, refCode, limitsOf, isOver, domainInfo, androidInfo, payInfo: paymentsInfo[a.slug], readOnly, health: health?.apps[a.slug], targets: apps, messages: messages[a.slug] });
  const mayCreate = cfg.githubOptional || (profile.verified && profile.githubUser) || user.isAdmin;
  const planName = plan?.id ? plan.id.charAt(0).toUpperCase() + plan.id.slice(1) : '';
  return layout({
    title: 'Apps',
    help: { apps: [...mine, ...editing], tickets: myTickets },
    user,
    refresh: busy ? 5 : 0,
    body: `${health ? `<div id="health">${healthBox(health)}</div>` : ''}<div class="hello"><h1>Hi ${esc(user.name.split(' ')[0])}</h1><span class="sp"></span>
${plan ? (plan.id === 'trial' && plan.free
  ? `<div class="myplan"><span><b>Free plan</b> · ${plan.free.ended ? `<span style="color:var(--bad)">ended ${esc(new Date(plan.free.endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}: your app stays online but can't be changed</span>` : `${esc(plan.free.daysLeft)} day${plan.free.daysLeft === 1 ? '' : 's'} left, no card needed`}${plan.max ? ` · ${mine.length} of ${esc(plan.max)} app${plan.max === 1 ? '' : 's'}` : ''}</span><a class="btn small" href="/plans">Upgrade</a></div>`
  : `<form method="post" action="/billing/portal" class="myplan"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><span>${plan.id === 'trial' ? `<b>Free month</b>${plan.trialEnd ? ` until ${esc(new Date(plan.trialEnd * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}, then Starter` : ''}` : planName ? `<b>${esc(planName)}</b> plan` : 'No plan'}${plan.max ? ` · ${mine.length} of ${esc(plan.max)} app${plan.max === 1 ? '' : 's'}` : ''}${allowance?.buildsPerDay != null ? ` · ${esc(allowance.buildsToday)} of ${esc(allowance.buildsPerDay)} builds today` : ''}${allowance?.supportHours != null && cfg.supportEmail ? ` · <a href="mailto:${esc(cfg.supportEmail)}">Help</a> within ${esc(allowance.supportHours)}h` : ''}${plan.status === 'past_due' ? ' · <span style="color:var(--bad)">payment failed</span>' : ''}</span><button class="ghost small">Billing</button></form>`) : ''}</div>
${upsell && (editing.length || others.length) ? `<p class="lead">${editing.length ? `You can change ${editing.length === 1 ? esc(editing[0].name) : `${editing.length} apps`} with Claude or ChatGPT. ` : ''}${others.length ? 'Apps shared with you are under <b>Shared with you</b>.' : ''}</p>` : ''}
${notice ? `<div class="note" style="margin-bottom:14px">${esc(notice)}</div>` : ''}
${missing.length ? `<div class="err">App Factory isn't fully set up yet. Missing settings: ${missing.map(esc).join(', ')}.</div>` : ''}
${connected ? '' : connectorBox({ user, connector, cfg })}
${cfg.githubOptional ? '' : githubBox({ user, cfg, profile, waiting })}
${upsell ? (error ? `<div class="err">${esc(error)}</div>` : '') : readOnly ? `${error ? `<div class="err">${esc(error)}</div>` : ''}<div class="note" style="margin-bottom:14px"><b>Your free plan has ended.</b> Your app stays online, but changes are switched off and new apps can't be made. <a href="/plans">Upgrade</a> to change it again.</div>` : `<details class="card new" id="new"${(!mine.length && (connected || !cfg.githubOptional)) || error || form.name ? ' open' : ''}><summary>New app</summary><form method="post" action="/apps" id="f">
<input type="hidden" name="csrf" value="${esc(user.csrf)}">
${error ? `<div class="err">${esc(error)}</div>` : ''}
<label for="name">Name</label>
<input id="name" name="name" required maxlength="60" value="${esc(form.name)}" autocomplete="off" placeholder="tap_placement">
<div class="preview" id="pv"></div>
<label for="description">What should it do?</label>
<textarea id="description" name="description" maxlength="2000" placeholder="A map of tap locations where field staff can propose new tap sites…">${esc(form.description)}</textarea>
<div style="margin-top:14px">${mayCreate ? '<button>Create app</button>' : '<button disabled style="opacity:.5;cursor:not-allowed">Create app</button> <span class="meta">Connect GitHub first</span>'}</div>
</form></details>
<script>
const n=document.getElementById('name'),pv=document.getElementById('pv');
const slug=v=>v.trim().toLowerCase().replace(/[\\s_.]+/g,'-').replace(/[^a-z0-9-]/g,'').replace(/-+/g,'-').replace(/^-|-$/g,'');
const up=()=>{const s=slug(n.value);pv.innerHTML=s?'It will live at <b>'+s+'.${esc(cfg.appsDomain)}</b>':''};
n.addEventListener('input',up);up();
</script>`}
<div class="apps-bar"><button type="button" class="tab on" data-tab="mine">Your apps <span class="n">${mine.length + editing.length}</span></button>
<button type="button" class="tab" data-tab="others"${others.length ? '' : ' hidden'}>${upsell ? 'Shared with you' : "Others' apps"} <span class="n">${others.length}</span></button><span class="sp"></span>
<input type="search" id="q" placeholder="Search apps" aria-label="Search apps" autocomplete="off"${apps.length > 5 ? '' : ' hidden'}></div>
<section data-panel="mine"><h4 class="panel-title" hidden>Your apps</h4>
${mine.length ? mine.map(card).join('') : editing.length ? '' : `<p class="meta">${upsell ? 'Nothing yet.' : cfg.githubOptional ? 'None yet. Ask your AI to make the first one.' : 'None yet. Make your first one above.'}</p>`}
${editing.length ? `<h4 class="panel-title" style="color:var(--ink)">Apps you can edit</h4>${editing.map(card).join('')}` : ''}</section>
<section data-panel="others"><h4 class="panel-title" hidden>${upsell ? 'Shared with you' : "Others' apps"}</h4>
${others.map(card).join('')}</section>
<p class="meta" id="none" hidden>No apps match your search.</p>
<div style="margin-top:22px">${refCode && mine.length ? `<div class="card" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:200px"><b>Know someone with an app idea?</b></div>${shareBox({ url: `${siteOf(cfg)}/?ref=${encodeURIComponent(refCode)}`, title: BRAND, text: `I'm making web apps just by describing them to my AI, with ${BRAND}. It works with Claude and ChatGPT.`, label: `Share ${BRAND}` })}</div>` : ''}${upsell ? upsellCard(upsell, user) : ''}${connected ? connectorBox({ user, connector, cfg }) : ''}${cfg.githubOptional ? githubBox({ user, cfg, profile, waiting }) : ''}</div>
<script>
(function(){
var S=sessionStorage,apps=[].slice.call(document.querySelectorAll('details.app')),tabs=[].slice.call(document.querySelectorAll('.tab')),panels=[].slice.call(document.querySelectorAll('[data-panel]')),q=document.getElementById('q'),none=document.getElementById('none');
var get=function(k,d){try{return JSON.parse(S.getItem(k))||d}catch(e){return d}},set=function(k,v){try{S.setItem(k,JSON.stringify(v))}catch(e){}};
// Remember which rows are open, the tab and the search, because the page reloads itself while an app is being set up.
var tab=get('af-tab','mine'),open=get('af-open',{});q.value=get('af-q','');
var target=location.hash.length>1&&document.getElementById(location.hash.slice(1));
if(target&&target.matches('details.app')){open[target.id]=true;tab=target.closest('[data-panel]').getAttribute('data-panel');q.value=''}
apps.forEach(function(a){if(a.id in open)a.open=open[a.id];a.querySelector('summary').addEventListener('click',function(){setTimeout(function(){open[a.id]=a.open;set('af-open',open)},0)})});
function render(){var term=q.value.trim().toLowerCase(),shown=0;
apps.forEach(function(a){var m=!term||a.getAttribute('data-search').indexOf(term)>=0;a.hidden=!m;if(m)shown++});
panels.forEach(function(p){var name=p.getAttribute('data-panel'),has=[].some.call(p.querySelectorAll('details.app'),function(a){return !a.hidden});p.hidden=term?!has:name!==tab;p.querySelector('.panel-title').hidden=!term});
tabs.forEach(function(t){t.classList.toggle('on',!term&&t.getAttribute('data-tab')===tab)});
none.hidden=!(term&&!shown);set('af-tab',tab);set('af-q',q.value);set('af-open',open)}
tabs.forEach(function(t){t.addEventListener('click',function(){tab=t.getAttribute('data-tab');q.value='';render()})});
q.addEventListener('input',render);render();
if(target&&target.scrollIntoView)target.scrollIntoView();
})();
</script>${health ? `<script>
// Fresh health figures every 20 seconds, only while the page is on screen.
(function(){
var box=document.getElementById('health');if(!box)return;
function each(attr,fn){[].forEach.call(document.querySelectorAll('['+attr+']'),function(el){fn(el,el.getAttribute(attr))})}
function look(){if(document.hidden)return;
fetch('/health.json',{headers:{accept:'application/json'}}).then(function(r){if(!r.ok||r.redirected)throw 0;return r.json()}).then(function(d){
box.innerHTML=d.box;box.style.opacity='';
each('data-health',function(el,k){if(d.apps[k])el.innerHTML=d.apps[k].pill});
each('data-health-detail',function(el,k){if(d.apps[k])el.innerHTML=d.apps[k].detail});
}).catch(function(){box.style.opacity='.5'})}
setTimeout(look,4000);setInterval(look,20000);document.addEventListener('visibilitychange',look);
})();
</script>` : ''}${shareScript}`,
  });
}

const mb = (bytes) => (bytes < 1048576 ? '<1 MB' : `${Math.round(bytes / 1048576)} MB`);

// Admin page: who is in the GitHub organisation, and whether members can see every repo.
function membersRow(checks, cfg) {
  if (checks.personalOwner) return `<code>${esc(cfg.githubOwner)}</code> is a personal GitHub account, so there are no members: people who connect GitHub are invited to each app's repo instead.`;
  if (checks.membersError) return `<span class="err">${esc(checks.membersError)}</span>`;
  const rows = checks.members || [];
  const pill = { active: '<span class="pill ok">Member</span>', pending: '<span class="pill">Invited, not accepted yet</span>', error: '<span class="pill bad">Not added</span>' };
  const list = rows.length
    ? rows.map((r) => `${pill[r.state] || pill.error} <b>${esc(r.login)}</b> <span class="meta">${esc(r.email)}</span>${r.error ? `<div class="err">${esc(r.error)}</div>` : ''}`).join('<br>')
    : '<span class="meta">Nobody has connected GitHub yet.</span>';
  const base = checks.basePermission && checks.basePermission !== 'none'
    ? `<div class="err" style="margin-top:6px">Every member of ${esc(cfg.githubOwner)} can currently ${esc(checks.basePermission)} every app's repo, including apps with limited access. In GitHub, set the organisation's Settings → Member privileges → Base permissions to "No permission".</div>`
    : '';
  return `Everyone who connects GitHub is invited to <code>${esc(cfg.githubOwner)}</code> as a member.<br>${list}${base}`;
}

function storageRow(s) {
  if (!s?.configured) return '<span class="meta">Not set up. Set <code>DATABASE_ADMIN_URL</code> to let apps have a database (see the README).</span>';
  if (!s.ok) return `<span class="err">${esc(s.error)}</span>`;
  const b = s.backup;
  const backup = !b
    ? '<span class="pill warn">Backups not shown</span> <span class="meta">Set <code>COOLIFY_DATABASE_UUID</code> to see the last backup here. Until then, check it in Coolify → the database → Backups.</span>'
    : b.error
      ? `<span class="pill warn">Backups unknown</span> <span class="meta">Couldn't read them from Coolify (${esc(b.error)}). Check in Coolify → the database → Backups.</span>`
      : !b.schedules
        ? '<span class="pill bad">No backup</span> <span class="meta">The database server has no scheduled backup in Coolify. Add one, to S3 storage.</span>'
        : !b.newest
          ? `<span class="pill warn">No backup yet</span> <span class="meta">A backup is scheduled${b.toS3 ? '' : ', but not to S3 storage'}; none has run so far.</span>`
          : `<span class="pill ${/success|finished/i.test(b.newest.status) && b.toS3 ? 'ok' : 'bad'}">Last backup ${esc(b.newest.status)}</span> <span class="meta">${when(b.newest.at)}${b.toS3 ? '' : ' — kept on the server only; turn on S3 storage for it in Coolify'}</span>`;
  const list = s.databases.length
    ? s.databases.map((d) => `<div><code>${esc(d.name)}</code> ${esc(mb(d.bytes))}${d.app ? ` <span class="meta">· ${esc(d.app)}</span>` : ' <span class="meta">· no app uses it now (kept after the app was removed)</span>'}</div>`).join('')
    : '<span class="meta">No app has a database yet.</span>';
  return `<div>Connected to the database server.</div><div style="margin:4px 0">${backup}</div>${list}`;
}

// Admin: the guardrails and template repos every AI building apps here is given.
export function guidancePage({ user, cfg, guardrails = [], sources = [], files = {}, error, notice, form = {} }) {
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const when = (iso) => (iso ? esc(String(iso).slice(0, 16).replace('T', ' ')) : 'never');
  const rail = (g) => `<details class="app"><summary><b>${esc(g.title)}</b> <span class="meta"><code>${esc(g.name)}</code> · ${Math.max(1, Math.round(g.size / 1024))} KB · changed ${when(g.updatedAt)}</span></summary>
<form method="post" action="/admin/guardrails/save" style="margin-top:10px">${csrf}<input type="hidden" name="name" value="${esc(g.name)}">
<textarea name="content" rows="14" style="font-family:ui-monospace,monospace;font-size:13px" required>${esc(g.text)}</textarea>
<div style="margin-top:8px"><button>Save changes</button></div></form>
<form method="post" action="/admin/guardrails/delete" style="margin-top:8px" onsubmit="return confirm('Remove this guardrail? AIs will no longer be given it.')">${csrf}<input type="hidden" name="name" value="${esc(g.name)}"><button class="danger">Remove</button></form></details>`;
  const src = (s) => `<details class="app"><summary><b>${esc(s.name)}</b> <span class="meta"><code>${esc(s.url)}</code> · ${s.error ? '<span class="pill bad">Not fetched</span>' : `${s.files ?? 0} files`} · fetched ${when(s.syncedAt)}${s.hasToken ? ' · token saved' : ''}</span></summary>
${s.error ? `<div class="err" style="margin-top:10px">Couldn't fetch it: ${esc(s.error)}</div>` : ''}
<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
<form method="post" action="/admin/templates/sync" style="margin:0">${csrf}<input type="hidden" name="id" value="${esc(s.id)}"><button>Fetch again now</button></form>
<form method="post" action="/admin/templates/delete" style="margin:0" onsubmit="return confirm('Remove this template repo and App Factory\\'s copy of it?')">${csrf}<input type="hidden" name="id" value="${esc(s.id)}"><button class="danger">Remove</button></form></div>
${(files[s.id] || []).length ? `<details><summary>Files AIs can read (${files[s.id].length})</summary><div class="meta" style="margin-top:6px">${files[s.id].slice(0, 300).map((f) => `<code>${esc(f.path)}</code>`).join(' ')}${files[s.id].length > 300 ? ' …' : ''}</div></details>` : ''}</details>`;
  return layout({
    title: 'Guardrails and templates',
    user,
    body: `<h1>Guardrails and templates</h1>
<p class="lead">What every AI building apps here is given. <a href="/admin">Back to Admin</a></p>
${notice ? `<div class="note" style="margin-bottom:14px">${esc(notice)}</div>` : ''}${error ? `<div class="err">${esc(error)}</div>` : ''}
<h2>Guardrails</h2>
<p class="meta">Rules, as .md files. An AI working through the connector must read every guardrail before it can save code, and reads them again whenever one changes. Each new app also gets them as <code>GUARDRAILS.md</code>. Apps that already exist keep the copy they were made with.</p>
${guardrails.map(rail).join('') || '<p class="meta">No guardrails yet.</p>'}
<div class="card" style="margin-top:14px"><b>Add a guardrail</b>
<form method="post" action="/admin/guardrails/save" style="margin-top:8px">${csrf}
<label for="gname">Name <small>e.g. data-rules</small></label><input id="gname" name="name" maxlength="60" required value="${esc(form.name)}">
<label for="gfile">Upload a .md file <small>or type below</small></label><input id="gfile" type="file" accept=".md,.markdown,.txt,text/markdown,text/plain">
<label for="gtext">Content</label><textarea id="gtext" name="content" rows="10" style="font-family:ui-monospace,monospace;font-size:13px" required placeholder="# Data rules&#10;&#10;- Never store customer phone numbers in an app's code…">${esc(form.content)}</textarea>
<div style="margin-top:10px"><button>Save guardrail</button></div></form></div>
<script>
document.getElementById('gfile').addEventListener('change',function(){var f=this.files[0];if(!f)return;if(f.size>102400){alert('That file is over 100 KB.');this.value='';return}var r=new FileReader();r.onload=function(){document.getElementById('gtext').value=r.result;var n=document.getElementById('gname');if(!n.value)n.value=f.name.replace(/\\.(md|markdown|txt)$/i,'')};r.readAsText(f)});
</script>
<h2 style="margin-top:26px">Template repos</h2>
<p class="meta">Git repos of patterns and examples. App Factory keeps a copy of each, refreshed daily, and AIs can list and read the files. They are examples to follow, not rules.</p>
${sources.map(src).join('') || '<p class="meta">No template repos yet.</p>'}
<div class="card" style="margin-top:14px"><b>Add a template repo</b>
<form method="post" action="/admin/templates/add" style="margin-top:8px" autocomplete="off">${csrf}
<label for="tname">Name <small>e.g. eWATER templates</small></label><input id="tname" name="name" maxlength="60" value="${esc(form.tname)}">
<label for="turl">Clone address <small>https only</small></label><input id="turl" name="url" required placeholder="https://git.example.org/group/templates.git" value="${esc(form.url)}">
<label for="tuser">Username <small>if the repo is private</small></label><input id="tuser" name="username" autocomplete="off" value="${esc(form.username)}">
<label for="ttoken">Access token <small>read-only is enough</small></label><input id="ttoken" name="token" type="password" autocomplete="new-password">
<p class="meta" style="margin:8px 0 0">The token is kept on App Factory's server, never shown again here and never given to an AI. You can also paste a whole <code>git clone https://user:token@…</code> line as the address.</p>
<div style="margin-top:10px"><button>Add and fetch</button></div></form></div>`,
  });
}

// Own domain names: whether buying is on, how they're priced, and any that need a hand.
function androidRow(a) {
  if (!a?.on) return `<span class="meta">Off: ${esc(a?.why || 'not set up')}. Set it to a DigitalOcean API token that can create and delete droplets.</span>`;
  if (a.error) return `<span class="err">${esc(a.error)}</span>`;
  const server = a.server ? `A build server is running (droplet <code>${esc(a.server.id ?? '?')}</code>, since ${when(a.server.created)}; last heard: ${esc(a.server.note || 'nothing yet')}).` : 'No build server is running, so nothing is being paid for.';
  const builds = (a.builds || []).map((b) => `<div><code>${esc(b.build)}</code> ${esc(b.app)}: ${esc(b.state)}${b.error ? ` — ${esc(b.error)}` : ''}</div>`).join('');
  return `On. Builds run on a <code>${esc(a.size)}</code> droplet in <code>${esc(a.region)}</code>, deleted after ${esc(a.deleted_after_idle_minutes)} minutes with nothing to build. ${server}${builds}`;
}

function domainsRow(d) {
  if (!d?.on) return `<span class="meta">Off${d?.why ? `: ${esc(d.why)}` : ''}.</span>`;
  const head = d.error
    ? `<span class="err">${esc(d.error)}</span>`
    : `<span class="pill ${d.sandbox ? 'warn' : 'ok'}">${d.sandbox ? 'Test mode' : 'On'}</span> <span class="meta">${d.sandbox ? 'Cloudflare\'s test registrar: nothing is registered or charged by Cloudflare. ' : ''}For plans with an own web address. Cloudflare's price × ${esc(d.rate)} + ${esc(d.markup)}%, rounded up${d.currency ? `, in ${esc(d.currency)}` : ''}. New names point at <code>${esc(d.ip || '?')}</code>. ${esc(d.registered ?? '?')} registered in the Cloudflare account.</span>`;
  const apps = (d.apps || []).map((a) => `<div><b>${esc(a.name)}</b> for ${esc(a.slug)}: ${a.status === 'failed'
    ? `<span class="pill bad">Failed</span> ${esc(a.error || '')}. ${a.refundDue ? `<b>Refund ${esc(a.by)} in Stripe</b> (subscription <code>${esc(a.subscription)}</code>${a.cancelled ? ', already cancelled' : ', and cancel it'}).` : ''}`
    : `<span class="pill ${a.status === 'active' ? 'ok' : 'warn'}">${esc(a.status)}</span>${a.error ? ` ${esc(a.error)}` : ''}`}</div>`).join('');
  return head + apps;
}

// Everyone who has signed in to the website or connected an AI tool, with where each stands.
export function usersPage({ user, cfg, people, billingOn }) {
  const ago = (iso) => {
    const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
    return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  const at = (iso) => (iso ? `${esc(String(iso).slice(0, 16).replace('T', ' '))} UTC <span class="meta">(${esc(ago(iso))})</span>` : '<span class="meta">never recorded</span>');
  const online = people.filter((p) => p.dashboard.signedIn || p.claude.connections.length).length;
  const card = (p) => {
    const d = p.dashboard;
    const c = p.claude;
    const web = d.signedIn
      ? `<span class="pill ok">${d.activeNow ? 'Active now' : 'Signed in'}</span>`
      : d.lastLoginAt ? '<span class="pill">Signed out</span>' : '<span class="pill">No sign-in recorded</span>';
    const ai = c.connections.length
      ? `<span class="pill ok">${c.activeNow ? 'Active now' : 'Connected'}</span>`
      : '<span class="pill">Not connected</span>';
    const seen = [d.lastSeenAt, c.lastSeenAt].filter(Boolean).sort().pop();
    return `<details class="card app"><summary><div class="t"><h3>${esc(p.name || p.email)}${p.role === 'Admin' ? ' <span class="pill">Admin</span>' : p.role.startsWith('Guest') ? ' <span class="pill warn">Guest</span>' : ''}</h3><span class="meta">${esc(p.email)}${seen ? ` · seen ${esc(ago(seen))}` : ''}</span></div><span class="meta">Website</span> ${web} <span class="meta">AI</span> ${ai}</summary>
<div class="app-body"><table>
<tr><th>Website</th><td>${web}<div class="meta">Last signed in: ${at(d.lastLoginAt)}<br>Last seen: ${at(d.lastSeenAt)}<br>${esc(d.logins)} sign-in${d.logins === 1 ? '' : 's'} recorded${d.signedOutAt ? `<br>Signed out: ${at(d.signedOutAt)}` : ''}</div></td></tr>
<tr><th>Claude / AI tools</th><td>${ai}${c.connections.length ? `<div class="meta">${c.connections.map((x) => `${esc(x.client)}, connected ${at(x.since)}`).join('<br>')}<br>Last used: ${at(c.lastSeenAt)}${c.client ? ` (${esc(c.client)})` : ''}</div>` : c.lastSeenAt ? `<div class="meta">Last used: ${at(c.lastSeenAt)}${c.client ? ` (${esc(c.client)})` : ''}</div>` : ''}</td></tr>
<tr><th>Access</th><td>${esc(p.role)}${p.invited ? ' <span class="meta">(invited)</span>' : ''}</td></tr>
<tr><th>Plan</th><td>${esc(p.plan)}${billingOn && p.subscription ? ` <span class="pill ${p.subscription === 'active' || p.subscription === 'trialing' ? 'ok' : 'warn'}">${esc(p.subscription)}</span>` : ''}${p.trialEnd ? ` <span class="meta">trial ends ${esc(String(p.trialEnd).slice(0, 10))}</span>` : ''}${p.freeEnds ? ` <span class="meta">free plan ${Date.parse(p.freeEnds) > Date.now() ? 'ends' : 'ended'} ${esc(String(p.freeEnds).slice(0, 10))}</span>` : ''}</td></tr>
<tr><th>Terms</th><td>${p.terms ? `<span class="pill ok">Accepted</span>${p.terms === true ? '' : ` <span class="meta">${esc(String(p.terms).slice(0, 10))}</span>`}` : '<span class="pill warn">Not accepted</span>'}</td></tr>
<tr><th>GitHub</th><td>${p.github ? `${esc(p.github.user)} ${p.github.verified ? '<span class="pill ok">verified</span>' : '<span class="pill warn">not verified</span>'}` : '<span class="meta">not linked</span>'}</td></tr>
<tr><th>Apps</th><td>${p.apps.length ? p.apps.map((a) => `<a href="/#app-${esc(a.slug)}">${esc(a.slug)}</a> <span class="meta">${esc(a.suspended ? 'paused' : a.status)}</span>`).join(' · ') : '<span class="meta">owns none</span>'}${p.editorOf.length ? `<div class="meta">Editor on: ${p.editorOf.map(esc).join(', ')}</div>` : ''}</td></tr>
</table></div></details>`;
  };
  return layout({
    title: 'People signed in',
    user,
    body: `<h1>People signed in</h1>
<p class="lead">Everyone who has signed in to the website (the dashboard) or connected an AI tool such as Claude. ${esc(online)} of ${esc(people.length)} signed in or connected right now. <a href="/admin">Back to Admin</a></p>
<p class="meta">One line each: open a person to see their full status. The website only started recording sign-ins when this page was added, so people who haven't signed in since then show "no sign-in recorded". "Signed in" means a session within the last ${esc(12)} hours that was not signed out; "Active now" means seen in the last 15 minutes. AI connections last until they are disconnected or 30 days pass.</p>
${people.length ? people.map(card).join('') : '<p class="meta">Nobody yet.</p>'}`,
  });
}

// The switch for payments in apps (src/payments.js).
function paymentsRow(s, user) {
  if (!s?.configured) return 'Off: App Factory has no Stripe key.';
  const now = { off: '<span class="pill">Off</span>', admins: '<span class="pill warn">On for admins\' own apps only</span>', all: '<span class="pill ok">On for everyone on Pro</span>' }[s.audience];
  const opt = (v, label) => `<option value="${v}"${s.audience === v ? ' selected' : ''}>${label}</option>`;
  return `<div id="payments">${now} ${s.mode === 'test' ? 'Stripe test mode: no real money.' : 'Real money, through Stripe.'}</div>
<div class="meta">${s.audience !== 'off' && !s.webhook ? '<span class="pill bad">No webhook</span> Save again to set it up. ' : ''}${s.webhook ? 'Stripe webhook set up. ' : ''}${esc(BRAND)} takes ${s.feePercent ? `${esc(s.feePercent)}% of each sale` : 'no cut'}.${s.by ? ` Last changed by ${esc(s.by)}, ${when(s.at)}.` : ''}</div>
<form method="post" action="/admin/payments" style="margin-top:8px"><input type="hidden" name="csrf" value="${esc(user.csrf)}">
<select name="audience" aria-label="Who can take payments">${opt('off', 'Off')}${opt('admins', 'On for my own apps only (admins)')}${s.mode === 'test' ? '' : opt('all', 'On for everyone on Pro')}</select> <button class="small">Save</button></form>
<div class="meta" style="margin-top:6px">Turn on <a href="https://dashboard.stripe.com/connect" target="_blank" rel="noopener">Connect in Stripe</a> first. App Factory sets up the webhook itself. Start with your own apps, buy something and refund it, then open it to everyone.</div>`;
}

export function adminPage({ user, cfg, missing, checks, payments = null, notice = null, error = null }) {
  const row = (k, v) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`;
  const list = (items, configured) =>
    Array.isArray(items)
      ? items.map((i) => `<div><code>${esc(i.uuid)}</code> ${esc(i.name || '')}${configured === i.uuid ? ' <span class="pill ok">in use</span>' : ''}</div>`).join('') || '<span class="meta">none</span>'
      : `<span class="err">${esc(items)}</span>`;
  return layout({
    title: 'Admin',
    user,
    body: `<h1>Setup check</h1>${error ? `<div class="err">${esc(error)}</div>` : ""}${notice ? `<div class="note">${esc(notice)}</div>` : ""}<p class="lead">What App Factory can see. Copy UUIDs into its settings in Coolify if more than one is listed.</p>
<p><a class="btn ghost" href="/admin/users">People signed in</a> <a class="btn ghost" href="/admin/guidance">Guardrails and templates</a> <a class="btn ghost" href="/admin/limits">Plans, limits and capacity</a></p>
${missing.length ? `<div class="err">Missing settings: ${missing.map(esc).join(', ')}</div>` : '<div class="note">All required settings are present.</div>'}
<div class="card"><table>
${row('Coolify', checks.coolifyVersion ? `connected, version ${esc(checks.coolifyVersion)}` : `<span class="err">${esc(checks.coolifyError || 'not checked')}</span>`)}
${row('Projects', list(checks.projects, cfg.coolifyProjectUuid))}
${row('Servers', list(checks.servers, cfg.coolifyServerUuid))}
${row('GitHub apps', list(checks.githubApps, cfg.coolifyGithubAppUuid))}
${row('GitHub members', membersRow(checks, cfg))}
${row('GitHub template', checks.template === true ? `<code>${esc(cfg.githubTemplate)}</code> found and marked as a template` : `<span class="err">${esc(checks.template)}</span>`)}
${row('Apps domain', `<code>*.${esc(cfg.appsDomain)}</code> (needs a wildcard DNS record pointing at the server)`)}
${row('Sign-in gate', checks.traefikDir === true ? `Connected: App Factory writes each app's protected route to <code>${esc(cfg.traefikDir)}</code>; the proxy checks sign-ins at <code>${esc(checks.verifyAddress || '')}</code>` : `<span class="err">Not connected: ${esc(checks.traefikDir)}. Until then no new apps can be created and existing apps are left as they are.</span>`)}
${row('App protection', (checks.protection || []).length ? checks.protection.map((a) => {
    const ok = a.route && !a.fqdn && !a.error;
    const why = a.error ? esc(a.error) : [!a.route ? 'route file missing' : '', a.fqdn ? `has a public Coolify address (${esc(a.fqdn)}) that skips sign-in` : ''].filter(Boolean).join('; ');
    let open = '';
    if (a.open) {
      const paths = a.open.paths.map((p) => `<code>${esc(p)}</code>`).join(' ');
      const c = a.open.check || {};
      open = a.open.closed
        ? `<div class="meta" style="margin:0 0 6px 12px"><span class="pill warn">Open paths closed</span> ${paths}: ${esc(a.open.closed)}</div>`
        : c.ok
          ? `<div class="meta" style="margin:0 0 6px 12px"><span class="pill warn">Open, no sign-in</span> ${paths}: the app turns away callers with no credentials (${c.results.map((r) => `${esc(r.path)} answers ${esc(r.status)}`).join(', ')})</div>`
          : `<div class="meta" style="margin:0 0 6px 12px"><span class="pill bad">Open, not guarded</span> ${paths}: ${esc(c.reason || 'could not be checked')}. Tap Redeploy on the app to re-check and close them.</div>`;
    }
    return `<div>${ok ? '<span class="pill ok">Protected</span>' : `<span class="pill bad">Not protected</span>`} <b>${esc(a.slug)}</b>${ok ? '' : ` — ${why}. Tap Redeploy on the app to fix.`}</div>${open}`;
  }).join('') : '<span class="meta">No apps yet.</span>')}
${row('Shared storage', storageRow(checks.storage))}
${payments ? row('Payments in apps', paymentsRow(payments, user)) : ''}
${row('Domain names', domainsRow(checks.domains))}
${row('Android apps', androidRow(checks.android))}
${checks.legal ? row('Terms', `Version <code>${esc(checks.legal.version)}</code>: ${esc(checks.legal.accepted)} of ${esc(checks.legal.people)} people have agreed. ${checks.legal.missing.length ? `<span class="meta">Not set yet: ${checks.legal.missing.map(esc).join(', ')}.</span>` : 'All of HyTech\'s details are filled in.'} <a href="/terms">Read them</a>`) : ''}
${row('Version', `<code>${esc(VERSION)}</code> (version number, then the commit that is running)`)}
${cfg.allowedDomains.length ? row('Allowed Google domains', cfg.allowedDomains.map(esc).join(', ')) : ''}
${cfg.allowedEmails.length ? row('Invited people', cfg.allowedEmails.map(esc).join(', ')) : ''}
${row('Admins', cfg.adminEmails.map(esc).join(', ') || '<span class="meta">none set</span>')}
</table></div>`,
  });
}

// A native Android app asks to sign in as this person: say which app, and ask first, so that
// another app on the phone can't sign in as them without their knowing.
export function nativeLoginPage({ user, app, fields }) {
  const hidden = Object.entries({ ...fields, csrf: user.csrf }).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return layout({ title: 'Sign in on your phone', user, body: `<div class="card"><h1>Sign in to ${esc(app.name)}?</h1>
<p>The <b>${esc(app.name)}</b> Android app on this phone is asking to sign in as <b>${esc(user.email)}</b>. It will be able to use ${esc(app.name)} as you for 30 days.</p>
<p class="meta">Only continue if you just tapped sign in, in that app.</p>
<form method="post" action="/native/login">${hidden}<button>Sign in</button> <a class="btn ghost" href="/">Cancel</a></form></div>` });
}

export function errorPage({ user, title, message, status = 400 }) {
  return { status, html: layout({ title, user, body: `<div class="card"><h1>${esc(title)}</h1><p>${esc(message)}</p><a class="btn ghost" href="/">Back</a></div>` }) };
}

// ---- Paid plans and the sales home page ----

const money = (p) => {
  if (p.amount == null || !p.currency) return '';
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency: p.currency, minimumFractionDigits: p.amount % 100 ? 2 : 0 }).format(p.amount / 100);
  } catch {
    return `${(p.amount / 100).toFixed(2)} ${p.currency}`;
  }
};
const per = (p) => (p.interval ? ` / ${p.interval}` : '');
export const planPrice = (p) => (money(p) ? `${money(p)}${per(p)}` : '');
export const planName = (p) => (p.name || p.id).replace(/^./, (c) => c.toUpperCase());

// For someone added to others' apps but on no plan: what a plan gives them.
function upsellCard({ plans = [], site = '' }, user) {
  return `<div class="card"><h3 style="margin:0 0 4px;font-size:17px">Make apps of your own</h3>
<p class="meta" style="margin:0 0 8px">Describe what you need and your AI (Claude or ChatGPT) builds it, live at its own web address.</p>
${plans.length
    ? plans.map((p) => `<div class="offer"><div><b>${esc(planName(p))}</b><br><span class="meta">${p.maxApps ? `up to ${esc(p.maxApps)} apps` : ''}</span></div><span class="sp"></span><span><b>${esc(money(p))}</b><span class="meta">${esc(per(p))}</span></span><a class="btn small" style="padding:6px 12px;font-size:14px" href="/billing/start?plan=${encodeURIComponent(p.id)}">Choose</a></div>`).join('')
    : site ? `<a class="btn" href="${esc(site)}">See the plans</a>` : '<p class="meta">Ask an admin if you need to make apps of your own.</p>'}
</div>`;
}

function planCards(plans, { action, chosen, cta = 'Choose' }) {
  const top = Math.max(...plans.map((p) => p.limits?.priority ?? 0));
  return plans.map((p, i) => {
    const featured = chosen ? p.id === chosen : plans.length > 1 && i === plans.length - 1;
    return `<div class="plan${featured ? ' featured' : ''}">
<h3>${esc(planName(p))}</h3>
${p.description ? `<p class="plan-desc">${esc(p.description)}</p>` : ''}
<div class="price">${money(p) ? `${esc(money(p))}<small>${esc(per(p))}</small>` : '<small>Price shown at checkout</small>'}</div>
<ul><li>Up to <b>${esc(p.maxApps)}</b> app${p.maxApps === 1 ? '' : 's'}</li>${p.limits ? `<li><b>${esc(size(p.limits.memoryMb))}</b> memory${p.limits.cpus ? ` and ${esc(p.limits.cpus)} CPU` : ''} for each app</li><li><b>${esc(size(p.limits.storageMb))}</b> database for each app</li>${p.limits.buildsPerDay != null ? `<li>${esc(p.limits.buildsPerDay)} builds a day${p.limits.priority > 0 && p.limits.priority === top ? ', first in the build queue' : ''}</li>` : ''}<li>${p.limits.badge ? `A small grey "Built with ${esc(BRAND)}" line at the top of your apps` : '<b>No "Built with" line</b> on your apps'}</li>${p.limits.requestsPerMonth != null ? `<li>${esc(p.limits.requestsPerMonth.toLocaleString('en-GB'))} requests a month for each app</li>` : ''}<li>${p.limits.sleepAfterMinutes != null ? `Apps sleep after ${esc(p.limits.sleepAfterMinutes)} minutes with no visitors, and wake on the next visit` : '<b>Always on</b>: apps never sleep'}</li>${p.limits.customDomains ? '<li><b>Your own domain</b> for each app</li>' : ''}${ANDROID && p.limits.androidBuildsPerDay !== 0 ? '<li><b>Android app</b> (APK) of each app</li>' : ''}${p.limits.publicApps ? '<li>Take payments: Stripe webhooks work on public apps</li>' : ''}${PAYMENTS && p.limits.appPayments ? '<li><b>Built-in payments</b>, paid to your own bank</li>' : ''}${p.limits.openPaths ? '<li>Connectors and webhooks on sign-in apps too</li>' : ''}${p.id === 'pro' ? '<li><b>Health monitor</b> for the server and your apps</li>' : ''}${p.limits.supportHours != null ? `<li>Support replies within ${p.limits.supportHours % 24 === 0 ? `${esc(p.limits.supportHours / 24)} day${p.limits.supportHours === 24 ? '' : 's'}` : `${esc(p.limits.supportHours)} hours`}</li>` : ''}` : ''}<li>Own web address with HTTPS</li><li>Sign-in built in, or public</li><li>Private code repo for each app</li><li>Build with Claude or ChatGPT (OpenAI), through an MCP connector</li></ul>
<a class="btn${featured ? '' : ' ghost'}" href="${esc(action(p))}">${esc(cta)} ${esc(planName(p))}</a></div>`;
  }).join('');
}

const planCss = `.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px;margin:18px 0}
.plan{background:#fff;border:1px solid #dde5ea;border-radius:16px;padding:24px;display:flex;flex-direction:column;gap:10px}
.plan.featured{border:2px solid #FFB020;box-shadow:0 8px 30px rgba(14,26,43,.10)}
.plan h3{margin:0;font-size:20px}.plan-desc{margin:0;color:#4A5A6E;font-size:14px}
.price{font-size:34px;font-weight:800;color:#0E1A2B}.price small{font-size:15px;font-weight:500;color:#4A5A6E}
.plan ul{margin:4px 0 8px;padding-left:18px;color:#24364A;font-size:14.5px;line-height:1.8}.plan .btn{text-align:center;margin-top:auto}`;

// Signed in with Google, but not on a plan yet.
// The free plan as a card: what it includes, and that no card is needed.
function trialCard(trial, { href = '', csrf = '' } = {}) {
  const l = trial.limits;
  const then = trial.then && money(trial.then) ? `${money(trial.then)}${per(trial.then)}` : 'a paid plan';
  const cta = csrf
    ? `<form method="post" action="/billing/free" style="margin:0"><input type="hidden" name="csrf" value="${esc(csrf)}"><button class="btn ghost">Start free, no card</button></form>`
    : `<a class="btn ghost" href="${esc(href)}">Start free, no card</a>`;
  return `<div class="plan">
<h3>Free plan</h3>
<p class="plan-desc">Try it with one app. No card needed. Free for ${esc(trial.days)} days.</p>
<div class="price">£0<small> for ${esc(trial.days)} days</small></div>
<ul><li><b>1</b> app, ${esc(l.memoryMb)} MB memory</li><li>${esc(l.storageMb)} MB database, ${esc((l.requestsPerMonth || 0).toLocaleString('en-GB'))} requests a month</li><li>${esc(l.buildsPerDay)} builds a day; sleeps after ${esc(l.sleepAfterMinutes)} idle minutes</li><li>Build it with Claude or ChatGPT (OpenAI)</li><li>A small grey "Built with" line at the top</li><li>After ${esc(trial.days)} days your app stays online, but can't be changed until you upgrade (from ${esc(then)})</li></ul>
${cta}</div>`;
}

export function plansPage({ user, cfg, plans, chosen, error, trial = null, upgrade = false }) {
  return layout({
    title: 'Choose a plan',
    user,
    body: `<style>${planCss}</style><h1>${upgrade ? 'Upgrade' : 'Choose a plan'}, ${esc(user.name.split(' ')[0])}</h1>
<p class="lead">You're signed in as <b>${esc(user.email)}</b>. ${upgrade ? 'Pick a plan to keep building. Your app stays exactly as it is.' : trial ? 'Start free from your AI, or pick a plan now.' : 'Pick a plan to start making apps.'} Payment is handled by Stripe, and you can change or cancel at any time.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
${trial && cfg.githubOptional ? `<style>${startCss}</style><div class="card"><h2 style="margin:0 0 4px">Start in your AI</h2><p class="meta" style="margin:0">Connect it and your ${esc(trial.days)} free days start by themselves. No card, and nothing else to fill in here.</p>${startCards(cfg)}</div><h2>Or choose a plan first</h2>` : ''}
${plans.length ? `<div class="plans">${trial ? trialCard(trial, { csrf: user.csrf }) : ''}${planCards(plans, { action: (p) => `/billing/start?plan=${encodeURIComponent(p.id)}`, chosen })}${enterpriseCard()}</div>` : '<div class="card">Plans are being set up. Please check back soon.</div>'}
${LEGAL ? `<p class="meta">Your plan renews monthly until you cancel. ${legalLinks()}</p>` : ''}
<p class="meta">Wrong account? <form method="post" action="/auth/logout" style="display:inline"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><button class="ghost small">Sign out</button></form></p>`,
  });
}

// The sales home page (MARKETING_HOST). Every price on it comes from Stripe.
// Every plan side by side, from the same limits the server enforces.
function compareTable(plans, trial) {
  const cols = [
    ...(trial ? [{ name: 'Free', price: `£0, ${trial.days} days`, apps: trial.limits.apps, l: trial.limits }] : []),
    ...plans.filter((p) => p.limits).map((p) => ({ id: p.id, name: planName(p), price: planPrice(p) || 'At checkout', apps: p.maxApps, l: p.limits })),
  ];
  if (!cols.length) return '';
  const top = Math.max(...cols.map((c) => c.l.priority ?? 0));
  const num = (v, unit = '') => (v == null ? 'No limit' : `${v.toLocaleString('en-GB')}${unit}`);
  const mem = (v) => (v == null ? 'No limit' : size(v));
  const yes = (v) => (v ? '✓' : '✗');
  const rows = [
    ['Price', (c) => c.price],
    ['Apps', (c) => num(c.apps)],
    ['Editors per app', (c) => num(c.l.editorsPerApp)],
    ['Selected viewers per app', (c) => num(c.l.viewersPerApp)],
    ['Memory per app', (c) => mem(c.l.memoryMb)],
    ['CPU per app', (c) => num(c.l.cpus)],
    ['Database per app', (c) => mem(c.l.storageMb)],
    ['Code per app', (c) => mem(c.l.repoMb)],
    ['Builds a day', (c) => num(c.l.buildsPerDay)],
    ['Longest build', (c) => num(c.l.buildMinutes, ' min')],
    ['Build queue', (c) => ((c.l.priority ?? 0) >= top ? 'First' : c.l.priority > 0 ? 'Middle' : 'Last')],
    ['Requests a month per app', (c) => num(c.l.requestsPerMonth)],
    ['Sleeps when idle', (c) => (c.l.sleepAfterMinutes == null ? 'Never' : `${c.l.sleepAfterMinutes} min`)],
    ['AI calls a minute', (c) => num(c.l.connectorCallsPerMinute)],
    ['Log lines', (c) => num(c.l.logLines)],
    ['Support reply', (c) => (c.l.supportHours == null ? '✗' : c.l.supportHours % 24 === 0 ? `${c.l.supportHours / 24} day${c.l.supportHours === 24 ? '' : 's'}` : `${c.l.supportHours} hours`)],
    ['"Built with" line', (c) => (c.l.badge ? 'Shown' : 'Removed')],
    ['Public apps', (c) => yes(c.l.publicApps)],
    ['Your own domain', (c) => yes(c.l.customDomains)],
    ['Webhooks on public apps (Stripe and others)', (c) => yes(c.l.publicApps)],
    ['Connectors and webhooks on sign-in apps', (c) => yes(c.l.openPaths)],
    ...(PAYMENTS ? [['Built-in payments, paid to your bank', (c) => yes(c.l.appPayments)]] : []),
    ...(ANDROID ? [['Android app builds a day', (c) => (c.l.androidBuildsPerDay === 0 ? '✗' : num(c.l.androidBuildsPerDay))]] : []),
    ['Health monitor', (c) => yes(c.id === 'pro')],
  ];
  return `<div class="compare"><table><thead><tr><th>Feature</th>${cols.map((c) => `<th>${esc(c.name)}</th>`).join('')}</tr></thead><tbody>${rows.map(([label, value]) => `<tr><th>${esc(label)}</th>${cols.map((c) => `<td>${esc(value(c))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function landingPage({ cfg, plans = [], ref = '', trial = null }) {
  const f = cfg.publicUrl;
  // Someone who arrived from a share link keeps its code through sign-in and checkout.
  const r = ref ? `ref=${encodeURIComponent(ref)}` : '';
  const login = `${f}/auth/login${r ? `?${r}` : ''}`;
  const pauseDays = cfg.suspendAfterDays > 0 ? cfg.suspendAfterDays : 0;
  const name = esc(cfg.orgName || 'App Factory');
  const icon = cfg.siteIcon ? '/icon.svg' : '';
  const db = !!cfg.databaseAdminUrl;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${name}: vibe it together, ship it today</title>
<meta name="description" content="Build apps and websites with the people you need. Marketing shapes the look, ops plugs in the data, your CEO drives the UX. One app, everyone on their own AI.">
<meta property="og:title" content="${name}: vibe it together, ship it today"><meta property="og:description" content="Build apps and websites with the people you need. Marketing shapes the look, ops plugs in the data, your CEO drives the UX. One app, everyone on their own AI."><meta property="og:type" content="website"><meta property="og:url" content="https://${esc(cfg.marketingHost || '')}/">
${icon ? `<link rel="icon" href="${icon}" type="image/svg+xml"><link rel="alternate icon" href="/favicon.ico">` : ''}
<style>
:root{--navy:#0E1A2B;--navy2:#16263D;--amber:#FFB020;--amber-ink:#8A5A00;--ink:#0E1A2B;--muted:#4A5A6E;--line:#DDE5EA;--bg:#F3F5F8}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:inherit}.wrap{max-width:1120px;margin:0 auto;padding:0 20px}
.btn{display:inline-block;background:var(--amber);color:var(--navy);font-weight:700;border-radius:12px;padding:14px 22px;text-decoration:none;border:2px solid var(--amber)}
.btn.ghost{background:transparent;color:inherit;border-color:currentColor}.btn:hover{filter:brightness(1.05)}
nav{display:flex;align-items:center;gap:12px;padding:18px 0}nav .brand{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px;text-decoration:none}
nav .brand img{width:34px;height:34px;border-radius:9px;box-shadow:0 0 0 1px rgba(255,255,255,.25)}nav .sp{flex:1}nav a.link{color:#C9D6E6;text-decoration:none;font-weight:600}nav .btn{padding:9px 16px}
.hero{background:radial-gradient(1200px 500px at 80% -10%,#24406B 0,transparent 60%),var(--navy);color:#fff;padding-bottom:72px}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:48px;align-items:center;padding-top:40px}
h1{font-size:clamp(38px,6vw,64px);line-height:1.04;letter-spacing:-1.5px;margin:0 0 18px}h1 em{font-style:normal;color:var(--amber)}
.hero p.lead{font-size:20px;color:#C9D6E6;margin:0 0 28px;max-width:560px}.cta{display:flex;gap:12px;flex-wrap:wrap}
.mock{background:#fff;color:var(--ink);border-radius:18px;padding:22px;box-shadow:0 30px 80px rgba(0,0,0,.35);transform:rotate(1.2deg)}
.mock .bar{display:flex;gap:6px;margin-bottom:14px}.mock .bar i{width:10px;height:10px;border-radius:50%;background:#DDE5EA}
.mock label{display:block;font-size:12px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;margin:10px 0 4px}
.mock .field{border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:15px}
.mock .live{margin-top:16px;display:flex;align-items:center;gap:10px;background:#EAF7EF;border-radius:10px;padding:10px 12px;font-weight:600;color:#14613A}
.mock .dot{width:10px;height:10px;border-radius:50%;background:#1A7F4B;box-shadow:0 0 0 6px rgba(26,127,75,.15)}
section{padding:80px 0}h2{font-size:clamp(28px,4vw,40px);letter-spacing:-.8px;margin:0 0 12px}.sub{color:var(--muted);font-size:18px;margin:0 0 36px;max-width:680px}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.step{background:#fff;border-radius:16px;padding:24px;border:1px solid var(--line)}
.step b.n{display:inline-grid;place-items:center;width:36px;height:36px;border-radius:10px;background:var(--navy);color:var(--amber);font-size:18px;margin-bottom:12px}
.step h3{margin:0 0 6px;font-size:19px}.step p{margin:0;color:var(--muted)}
.features{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.feature{padding:6px 2px}.feature h3{margin:0 0 6px;font-size:17px}.feature p{margin:0;color:var(--muted);font-size:15px}
.feature svg{width:28px;height:28px;margin-bottom:8px;stroke:var(--amber-ink)}
.dark{background:var(--navy);color:#fff}.dark .sub{color:#C9D6E6}
${planCss}.dark .plan{color:var(--ink)}
${startCss}.go .btn{padding:10px 18px}.say{background:#fff;border:1px solid var(--line);border-radius:14px;padding:18px;margin-top:14px}.say p{margin:0 0 6px;font-weight:600}
details{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:10px}summary{font-weight:700;cursor:pointer}details p{margin:8px 0 0;color:var(--muted)}
footer{padding:36px 0;color:var(--muted);font-size:14px;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
.ais{display:grid;grid-template-columns:1fr 1fr;gap:18px}.ai{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px}.ai h3{margin:0 0 8px;font-size:19px}.ai ol{margin:0 0 14px;padding-left:20px;color:var(--muted)}.ai .btn{padding:10px 16px}
.share{display:inline-block;position:relative}.share>summary{list-style:none;cursor:pointer}.share>summary::-webkit-details-marker{display:none}.share-panel{margin-top:10px;padding:14px;border:1px solid var(--line);border-radius:12px;background:#fff;color:var(--ink);max-width:460px;text-align:left}.share-panel input{width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:14px}.share-panel .links{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}.share-panel .btn,.share-panel button{padding:6px 12px;font-size:14px;border-radius:8px;border:1px solid var(--navy);background:#fff;color:var(--navy);font-weight:600;cursor:pointer;text-decoration:none}.share-panel .meta{color:var(--muted);font-size:13px}
.does{display:grid;grid-template-columns:repeat(3,1fr);gap:22px 28px}.does>div{border-left:3px solid var(--amber);padding:2px 0 2px 14px}.does b{display:block;font-size:18px;margin-bottom:4px}.does span{color:var(--muted)}
@media(max-width:860px){.does{grid-template-columns:1fr;gap:16px}}
.gains{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.gain{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px}.gain .big{font-size:30px;font-weight:800;color:var(--navy);letter-spacing:-.5px;margin:0 0 4px}.gain h3{margin:0 0 6px;font-size:19px}.gain p{margin:0;color:var(--muted)}
.uses{display:grid;grid-template-columns:1fr 1fr;gap:18px}.use{background:#fff;border:1px solid var(--line);border-radius:16px;padding:24px}.use h3{margin:0 0 12px;font-size:19px}.use ul{margin:0;padding:0;list-style:none}.use li{padding:9px 0;border-top:1px solid var(--line);color:var(--muted)}.use li:first-child{border-top:0}.use li b{color:var(--ink)}
.mock .was{font-size:14px;color:var(--muted);text-decoration:line-through;text-decoration-color:#E0A0A0;margin:0 0 4px}
.quote{font-size:clamp(20px,2.6vw,26px);line-height:1.4;max-width:820px;margin:0 auto;text-align:center;font-weight:600}.quote span{color:var(--amber)}
nav .btn{white-space:nowrap}
.compare{overflow-x:auto;background:#fff;color:var(--ink);border-radius:16px;margin:0 0 18px}.compare table{width:100%;border-collapse:collapse;font-size:14.5px}.compare th,.compare td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:center}.compare tbody th{text-align:left;font-weight:600}.compare thead th:first-child{text-align:left}
@media(max-width:560px){.compare table{font-size:12.5px}.compare th,.compare td{padding:7px 6px}}
@media(max-width:560px){nav a.link{display:none}}
@media(max-width:860px){.gains,.uses{grid-template-columns:1fr}.gain{padding:18px}.gain .big{font-size:24px}.use{padding:18px}}
@media(max-width:860px){.hero-grid,.steps,.features,.ais{grid-template-columns:1fr}.mock{transform:none}section{padding:56px 0}}
</style></head><body>
<header class="hero"><div class="wrap">
<nav><a class="brand" href="/">${icon ? `<img src="${icon}" alt="">` : ''}${name}</a><span class="sp"></span><a class="link" href="#start">Start</a><a class="link" href="#plans">Plans</a><a class="btn ghost" href="${esc(login)}">Sign in</a></nav>
<div class="hero-grid"><div>
<h1>Vibe it together.<br><em>Ship it today.</em></h1>
<p class="lead">Build apps and websites with the people you need. Marketing nails the look and feel. Ops plugs in the right data. Your CEO drives the UI and UX. One app, everyone on their own AI. Collaboration has never been easier.</p>
<div class="cta"><a class="btn" href="${esc(claudeAddLink(cfg))}" target="_blank" rel="noopener">Add to Claude</a><a class="btn" href="#start-chatgpt">Add to ChatGPT</a><a class="btn ghost" href="#start-codex">Codex or Claude Code</a></div>
<p style="color:#C9D6E6;font-size:15px;margin:14px 0 0">${trial ? `Free for ${esc(trial.days)} days, no card. ` : ''}Connect it once, then just say what you want.</p>
</div>
<div class="mock" aria-hidden="true"><div class="bar"><i></i><i></i><i></i></div>
<label>Before</label><p class="was">A stock sheet emailed round every Monday, three versions by Wednesday.</p>
<label>You told your AI</label><div class="field">An app where each site enters its stock on a phone, and I see every site's totals, with a warning when something runs low.</div>
<div class="live"><span class="dot"></span>Live today at stock-check.${esc(cfg.appsDomain || 'appfactory.build')}</div></div>
</div></div></header>

<section id="start"><div class="wrap">
<h2>Start in the AI you already use</h2><p class="sub">Connect ${name} to it, sign in with Google, and say what you want. There is no separate sign-up${trial ? `, and your ${esc(trial.days)} free days start by themselves` : ''}.</p>
${startCards(cfg)}
<div class="say"><p>Then say what you want, in your own words:</p>${copyBox(FIRST_MESSAGE(cfg))}<span style="color:var(--muted);font-size:15px">Your AI names it, builds it, puts it online and gives you the link.</span></div>
</div></section>

<section id="what" style="background:#fff"><div class="wrap">
<h2>What ${name} does</h2><p class="sub">You tell your AI (Claude or ChatGPT) what you want, in plain words. ${name} gives it everything it needs to build a real app for you, and then keeps that app running.</p>
<div class="does">
<div><b>Builds it</b><span>Your AI writes the app from your description, and changes it whenever you ask.</span></div>
<div><b>Puts it online</b><span>It gets its own web address, like <i>your-app.${esc(cfg.appsDomain || 'appfactory.build')}</i>, that opens on any phone or computer.</span></div>
<div><b>Keeps it private</b><span>Sign-in is built in: only the people you choose get in, or anyone at all if you like.</span></div>
${db ? `<div><b>Remembers your data</b><span>Everything people enter is kept in the app's own database, shared by everyone and backed up every night.</span></div>` : '<div><b>One link for everyone</b><span>Send the address and everyone sees the same app, always the latest version.</span></div>'}
<div><b>Updates in minutes</b><span>Ask for a change and it's live a couple of minutes later. If something breaks, the working version stays.</span></div>
<div><b>Lets others help</b><span>Invite people to use the app, or to improve it with their own AI.</span></div>
</div>
<p class="sub" style="margin:24px 0 0;font-weight:600;color:var(--ink)">In short: you describe it, your AI builds it, ${name} runs it.</p>
</div></section>

<section id="why"><div class="wrap">
<h2>What changes when the app fits the job</h2><p class="sub">Most people work around software that was made for someone else. ${name} lets you have the tool that fits how you actually work, and change it the moment your work changes.</p>
<div class="gains">
<div class="gain"><p class="big">Hours back</p><h3>Stop copying, chasing and re-typing</h3><p>Things get entered once, by the person who knows them. Totals, reminders and reports happen by themselves instead of on your Friday afternoon.</p></div>
<div class="gain"><p class="big">Today, not next year</p><h3>Ideas stop dying on a wish list</h3><p>No waiting for a developer, a budget or a quote. Describe it this morning, use it this afternoon, improve it tomorrow by asking.</p></div>
<div class="gain"><p class="big">Your way</p><h3>Fits how you really work</h3><p>Off-the-shelf software makes you fit its shape. Your app does exactly what your team needs, in your words, and nothing you don't.</p></div>
<div class="gain"><p class="big">One link</p><h3>Everyone on the same page</h3><p>No more "which version is the latest?". The whole team opens the same app on a phone or laptop and sees the same, up-to-date picture.</p></div>
<div class="gain"><p class="big">Looks the part</p><h3>Something you're proud to send</h3><p>Its own web address, secure sign-in, and on Pro your own domain. Send it to a customer, a client or the whole family.</p></div>
<div class="gain"><p class="big">Safe to try</p><h3>Nothing to lose</h3><p>Every change is checked before it goes live, and a broken one never replaces a working one. Nothing to install; cancel any time.</p></div>
</div></div></section>

<section style="padding-top:0"><div class="wrap">
<h2>What people make</h2><p class="sub">If you can explain it to a colleague, your AI can build it.</p>
<div class="uses">
<div class="use"><h3>For your work</h3><ul>
<li><b>Job tracker</b> for a small team: who's on what, what's late, photos from site.</li>
<li><b>Stock and orders</b> entered on a phone, with a warning before you run out.</li>
<li><b>Booking or enquiry form</b> that lands in one list instead of five inboxes.</li>
<li><b>Inspection checklist</b> that turns into a tidy report the moment it's done.</li>
<li><b>Client portal</b> where customers see their own jobs, documents and invoices.</li>
</ul></div>
<div class="use"><h3>For your life</h3><ul>
<li><b>Family chores and pocket money</b>, ticked off on the kids' phones.</li>
<li><b>Club or team hub</b>: fixtures, who's available, subs paid.</li>
<li><b>Wedding or party site</b> with RSVPs, dietary needs and directions.</li>
<li><b>Trip planner</b> shared with friends: plans, costs and who owes what.</li>
<li><b>A game</b> for the family, with your own rules and a high-score table.</li>
</ul></div>
</div></div></section>

<section class="dark" style="padding:56px 0"><div class="wrap"><p class="quote">You already know what would make your week easier. <span>Now you can just have it.</span></p></div></section>

<section style="background:#fff"><div class="wrap">
<h2>The technical bits, already done</h2><p class="sub">The parts that usually take a developer weeks are built in, so your AI spends its time on what your app is for.</p>
<div class="features">
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg><h3>Its own web address</h3><p>Every app lives at its own name, with HTTPS set up and renewed for you.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg><h3>Sign-in built in</h3><p>Choose who can open each app: only you, people you name, or anyone on the web.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/></svg><h3>Your code, in a repo</h3><p>Each app has its own private GitHub repo you're invited to, with its full history.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg><h3>Automatic deploys</h3><p>Push a change and it's live in minutes. Turn on review, and nothing goes live until you approve it.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h16v11H8l-4 4z"/></svg><h3>Build from your AI chat</h3><p>Connect Claude or ChatGPT once with an MCP connector, and it can make an app, change it, watch the build and read the logs for you.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 20h5v-2a3 3 0 0 0-5-2M9 20H2v-2a4 4 0 0 1 8 0v2"/><circle cx="6" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/></svg><h3>Work with others</h3><p>Add editors to an app, and each works with their own AI on their own branch.</p></div>
<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 10.7l6.8-4M8.6 13.3l6.8 4"/></svg><h3>Share in one tap</h3><p>Every app has a Share button: your phone's share sheet, WhatsApp, X, LinkedIn, email or a copied link.</p></div>
${db ? '<div class="feature"><svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg><h3>A database when you need one</h3><p>Turn on shared storage and your app gets its own database, backed up every night.</p></div>' : ''}
</div></div></section>

<section class="dark" id="plans"><div class="wrap">
<h2>Plans</h2><p class="sub">Pick the plan that fits how many apps you want to run. Change or cancel any time.</p>
${plans.length ? `<div class="plans">${trial ? trialCard(trial, { href: '#start' }) : ''}${planCards(plans, { action: (p) => `${f}/billing/start?plan=${encodeURIComponent(p.id)}${r ? `&${r}` : ''}`, cta: 'Start with' })}${enterpriseCard()}</div>${compareTable(plans, trial)}<p class="sub" style="font-size:14px;margin:0">Payments are handled securely by Stripe.</p>` : `<div class="plan" style="max-width:520px"><h3>Plans are on their way</h3><p class="plan-desc">Sign in now and you'll be able to choose one as soon as they open.</p><a class="btn" href="${esc(login)}">Sign in</a></div>`}
</div></section>

<section><div class="wrap" style="max-width:820px">
<h2>Questions</h2>
<details><summary>Do I need to know how to code?</summary><p>No. You describe what you want in plain words and your AI writes the code. If you do code, the repo is yours to work in directly.</p></details>
<details><summary>What if it isn't quite right?</summary><p>Tell your AI what to change, the way you'd tell a colleague: "make the buttons bigger", "add a column for the supplier", "email me when stock is low". It changes the app and it's live a couple of minutes later. If a change breaks something, the working version stays live.</p></details>
<details><summary>Which AI can I use?</summary><p>Claude, or ChatGPT from OpenAI. Both connect to ${name} with an MCP connector, which you add once in the AI's settings. Codex, Claude Code and any other AI tool that takes MCP connectors work the same way. You pay your AI provider separately. Claude lets you add a connector on its free plan; ChatGPT needs one of its paid plans.</p></details>
<details><summary>What do I need besides a plan?</summary><p>A Google account to sign in, and an AI to build with. A free GitHub account is needed only if you want to work in the code yourself.</p></details>
<details><summary>What are the limits?</summary><p>Each plan sets how many apps you can have, and how much memory, processor time, database space, visits a month and how many builds a day each one gets. Starter apps go to sleep when nobody is using them and wake on the next visit; Pro apps are always on and can use your own domain. The plans above list them. If an app outgrows Starter, moving to Pro raises its limits within a few minutes.</p></details>
<details><summary>What is the "Built with" line?</summary><p>On Starter, a small grey line at the top of your apps says "Built with ${name}". Pro turns it off.</p></details>
<details><summary>Who can see my apps?</summary><p>A new app opens for you alone. You can add named people, or make it public for anyone on the web.</p></details>
<details><summary>How do I upgrade?</summary><p>Ask your AI. When you reach a limit${trial ? ' or your free days end' : ''}, it tells you which plan you need and gives you the link. You pay on Stripe's page, then tell it to carry on. Your AI can't charge you itself.</p></details>
${trial ? `<details><summary>Is there a free plan?</summary><p>Yes: ${esc(trial.days)} days with one small app, and no card needed. After that your app stays online, but it can't be changed unless you upgrade, and we'll email you now and then to remind you. One free plan per account.</p></details>` : ''}
<details><summary>Can I cancel?</summary><p>Yes, any time, from Manage billing. When your plan ends you can no longer change your apps${pauseDays ? `, and after ${pauseDays} days they are paused. They are kept for at least 90 days: choose a plan again and they start within a few minutes` : ''}.</p></details>
</div></section>

<div class="wrap"><footer><span>${name}</span><span class="sp" style="flex:1"></span>${shareBox({ url: `https://${cfg.marketingHost || new URL(f).host}/${r ? `?${r}` : ''}`, title: cfg.orgName || 'App Factory', text: `Vibe it together, ship it today: build apps and websites with the people you need. ${cfg.orgName || 'App Factory'} works with Claude and ChatGPT.`, label: 'Share' })}<a href="${esc(login)}">Sign in</a><a href="#plans">Plans</a></footer>${cfg.requireTerms ? `<p style="font-size:13px;color:var(--muted);padding:0 0 28px;margin:0;display:flex;gap:6px 14px;flex-wrap:wrap">${DOCS.map(([slug, title]) => `<a href="/${slug}" style="color:inherit">${esc(title)}</a>`).join('')}</p>` : ''}</div>
${shareScript}${helpWidget({ cfg })}</body></html>`;
}

// Admin: what each plan may use, how full the server is, the build queue, and every app
// against its plan.
export function limitsPage({ user, cfg, fields, plans = [], overrides = {}, report, notice, error }) {
  const csrf = `<input type="hidden" name="csrf" value="${esc(user.csrf)}">`;
  const c = report.capacity;
  const pct = (n, of) => (of > 0 ? Math.min(100, Math.round((n / of) * 100)) : 0);
  const bar = (n, of) => `<div class="bar${pct(n, of) >= 90 ? ' hot' : ''}"><i style="width:${pct(n, of)}%"></i></div>`;
  const of = (n, max, unit = '') => (n == null ? '<span class="meta">not measured yet</span>' : `${esc(n)}${max == null ? '' : ` of ${esc(max)}`}${unit}`);
  const planForm = (p) => `<details class="card app"${plans.length <= 3 ? ' open' : ''}><summary><h3>${esc(p.plan.replace(/^./, (x) => x.toUpperCase()))}</h3><span class="meta">${esc(p.apps ?? 'no limit on')} apps · ${esc(size(p.memoryMb))} memory · ${p.badge ? '"Built with" line shown' : 'no "Built with" line'}</span></summary>
<form method="post" action="/admin/limits/save" style="padding:14px 16px 16px">${csrf}<input type="hidden" name="plan" value="${esc(p.plan)}">
${fields.map((f) => `<div style="border-top:1px solid var(--line);padding:10px 0"><label style="margin:0 0 4px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><span style="flex:1;min-width:150px">${esc(f.label)}</span>${f.kind === 'bool'
    ? `<input type="checkbox" name="${f.key}" style="width:auto"${p[f.key] ? ' checked' : ''}>`
    : `<input name="${f.key}" value="${esc(p[f.key] == null ? 'none' : p[f.key])}" inputmode="decimal" autocomplete="off" style="width:110px;padding:6px 8px"><small style="min-width:54px">${esc(f.unit)}</small>`}</label><div class="meta">${esc(f.help)}${overrides[p.plan] && f.key in overrides[p.plan] ? ' <b>Set here.</b>' : ''}</div></div>`).join('')}
<p class="meta" style="margin:8px 0">Type <code>none</code> for no limit. Leave a box empty to go back to the built-in value. Changes to memory and CPU reach running apps within a few minutes, one app at a time.</p>
<button>Save ${esc(p.plan)} limits</button></form></details>`;
  const q = report.queue;
  return layout({
    title: 'Plans, limits and capacity',
    user,
    body: `<h1>Plans, limits and capacity</h1>
<p class="lead">What each plan may use, how full the server is, and every app against its plan. <a href="/admin">Back to Admin</a></p>
${notice ? `<div class="note" style="margin-bottom:14px">${esc(notice)}</div>` : ''}${error ? `<div class="err">${esc(error)}</div>` : ''}
<h2>The server</h2>
<div class="card"><table>
<tr><th>Memory promised to apps</th><td>${esc(c.committedMb)} of ${esc(c.budgetMb)} MB ${bar(c.committedMb, c.budgetMb)}<div class="meta">${esc(c.apps)} apps. The server has ${esc(c.totalMb)} MB; ${esc(cfg.capacityReserveMb)} MB is kept back, and the rest is promised ${esc(cfg.capacityOvercommit)} times over, because apps rarely use their whole limit at once. When this is full, new apps and new sign-ups are paused until you add a server or raise the settings.</div></td></tr>
<tr><th>Memory free right now</th><td>${esc(c.host.availableMb)} MB <span class="meta">(builds wait below ${esc(cfg.buildMinFreeMb)} MB)</span></td></tr>
<tr><th>Disk free</th><td>${c.host.diskFreeGb == null ? '<span class="meta">unknown</span>' : `${esc(c.host.diskFreeGb)} of ${esc(c.host.diskTotalGb)} GB`}${c.diskLow ? ` <span class="pill bad">Low</span> <span class="meta">below ${esc(cfg.diskMinFreeGb)} GB: new apps are paused. In Coolify, run the server's Docker cleanup.</span>` : ''}</td></tr>
<tr><th>Load</th><td>${esc(Math.round(c.host.load * 100) / 100)} <span class="meta">on ${esc(c.host.cpus)} processors</span></td></tr>
<tr><th>Build queue</th><td>${q ? `${q.running.length} building${q.running.length ? ` (${q.running.map((x) => esc(x.slug)).join(', ')})` : ''}, ${q.waiting.length} waiting${q.waiting.length ? ` (${q.waiting.map((x) => esc(x.slug)).join(', ')})` : ''}. At most ${esc(q.max)} at once.${q.held ? ` <span class="pill warn">Held</span> <span class="meta">${esc(q.held)}</span>` : ''}` : '<span class="meta">off</span>'}</td></tr>
<tr><th>Last checks</th><td>${report.last.at ? `${when(report.last.at)} UTC` : '<span class="meta">not run yet</span>'}${report.last.actions.length ? `<div class="meta">${report.last.actions.map(esc).join('<br>')}</div>` : ''}${report.last.problems.length ? `<div class="err">${report.last.problems.map(esc).join('<br>')}</div>` : ''}
<form method="post" action="/admin/limits/check" style="margin-top:6px">${csrf}<button class="ghost small">Run the checks now</button></form></td></tr>
</table></div>
<h2>Plans</h2>
${plans.length ? plans.map(planForm).join('') : '<p class="meta">No plans are set (PLANS). People let in by the settings keep MAX_APPS_PER_USER and APP_MEMORY_LIMIT.</p>'}
<h2>Apps</h2>
${report.over.length ? `<div class="err">Own more apps than their plan allows: ${report.over.map((o) => `${esc(o.email)} (${o.n} of ${o.allowed})`).join(', ')}. They can't make more; their existing apps keep running.</div>` : ''}
<div class="card" style="overflow-x:auto"><table><tr><th>App</th><th>Owner</th><th>Plan</th><th>Memory</th><th>Database</th><th>Code</th><th>Builds today</th><th>Requests this month</th><th></th></tr>
${report.apps.map((a) => `<tr><td><b>${esc(a.slug)}</b></td><td class="meta">${esc(a.owner)}</td><td>${esc(a.plan)}</td><td>${a.memoryMb ? `${esc(a.memoryMb)} MB` : '<span class="meta">default</span>'}</td><td>${of(a.dbMb, a.dbAllowedMb, ' MB')}</td><td>${of(a.repoMb, a.repoAllowedMb, ' MB')}</td><td>${of(a.buildsToday, a.buildsAllowed)}</td><td>${of(a.requests, a.requestsAllowed)}</td><td>${a.asleep ? '<span class="pill">Asleep</span>' : ''}${a.over ? '<span class="pill bad">Month\'s requests used</span>' : ''}${a.domain ? `<span class="pill">${esc(a.domain)}</span>` : ''}${a.suspended ? '<span class="pill bad">Paused</span>' : ''}${a.readOnly ? '<span class="pill bad">Database read-only</span>' : ''}${a.badge ? '<span class="pill">Built-with line</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="meta">No apps yet.</td></tr>'}
</table></div>
<h2>Share links</h2>
<div class="card">${Object.keys(report.refs).length ? `<table><tr><th>Code</th><th>Visits to the sales page</th><th>Plans bought</th></tr>${Object.entries(report.refs).sort((x, y) => (y[1].signups - x[1].signups) || (y[1].visits - x[1].visits)).slice(0, 50).map(([k, v]) => `<tr><td><code>${esc(k)}</code> <span class="meta">${k.startsWith('app-') ? 'the "Built with" line of that app' : 'a customer\'s share link'}</span></td><td>${esc(v.visits || 0)}</td><td>${esc(v.signups || 0)}</td></tr>`).join('')}</table>` : '<span class="meta">Nobody has arrived from a share link or a "Built with" line yet.</span>'}</div>`,
  });
}

// ---- Get help: the big button at the bottom right of every page ----
//
// One self-contained widget (its own styles, so it looks the same on the sales page and
// inside App Factory). It posts to /help. AI first: for a problem with an app, it offers
// to hand the problem to the person's own AI (which can read the app's logs and fix it)
// before sending it to us. Everything sent here reaches the admins' AI through the
// connector (list_requests).
const HELP_KINDS = [['help', 'Get help'], ['bug', 'Report a bug'], ['feature', 'Request a feature'], ['enterprise', 'Custom factory']];
const HELP_HINT = {
  help: 'What are you trying to do, and what is getting in the way?',
  bug: 'What happened, and what did you expect? Which app, and which page?',
  feature: 'What would you like App Factory to do, and what would it help you with?',
  enterprise: 'Tell us about your organisation and what you would like your own factory to do: how many people, your sign-in, your brand, where it should run.',
};
const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${Math.max(1, m)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function helpForm({ cfg, user = null, apps = [], kind = 'help', action = '/help', page = '', error = '', text = '' }) {
  const k = HELP_KINDS.some(([x]) => x === kind) ? kind : 'help';
  return `<form method="post" action="${esc(action)}" class="afh-form">
${user ? `<input type="hidden" name="csrf" value="${esc(user.csrf)}">` : ''}<input type="hidden" name="page" value="${esc(page)}">
<div class="afh-kinds" role="radiogroup" aria-label="What do you need?">${HELP_KINDS.map(([v, l]) => `<label><input type="radio" name="kind" value="${v}"${v === k ? ' checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div>
${error ? `<div class="afh-err">${esc(error)}</div>` : ''}
${apps.length ? `<label class="afh-l">Which app? <select name="app"><option value="">Not about one app</option>${apps.map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join('')}</select></label>` : ''}
<label class="afh-l"><span class="afh-q" data-hints='${esc(JSON.stringify(HELP_HINT))}'>${esc(HELP_HINT[k])}</span><textarea name="text" rows="5" maxlength="5000" required>${esc(text)}</textarea></label>
${user ? '' : '<label class="afh-l">Your email <input type="email" name="email" required autocomplete="email" placeholder="name@company.com"></label><label class="afh-l">Your name <input name="name" autocomplete="name"></label>'}
<input name="website" tabindex="-1" autocomplete="off" class="afh-hp" aria-hidden="true">
${user ? `<div class="afh-ai"><b>Fastest fix: ask your AI.</b> It can read your app's logs and change its code right now. <span class="afh-ai-links"><a href="#" data-ai="claude">Ask Claude</a> <a href="#" data-ai="chatgpt">Ask ChatGPT</a></span><span class="afh-brief" hidden>${esc(connectorBrief(cfg))}</span></div>` : ''}
<button type="submit" class="afh-send">Send to ${esc(BRAND)}</button>
<p class="afh-m">Read by our AI first, with a person behind it. Replies come by email${user ? ' and appear under Your requests' : ''}.</p>
</form>`;
}

function myRequests({ user, tickets = [] }) {
  if (!tickets.length) return '';
  return `<div class="afh-mine"><b>Your requests</b>${tickets.slice(0, 5).map((t) => {
    const last = [...t.messages].reverse().find((m) => m.from !== 'note');
    return `<details><summary><span class="afh-st afh-${esc(t.status)}">${esc(t.status)}</span> ${esc(t.id)} · ${esc(t.subject)}</summary>
${t.messages.filter((m) => m.from !== 'note').map((m) => `<p class="afh-msg${m.from === 'admin' ? ' afh-us' : ''}"><small>${m.from === 'admin' ? esc(BRAND) : 'You'} · ${esc(ago(m.at))}</small><br>${esc(m.text).replace(/\n/g, '<br>')}</p>`).join('')}
${last ? '' : ''}<form method="post" action="/help/${esc(t.id)}"><input type="hidden" name="csrf" value="${esc(user.csrf)}"><textarea name="text" rows="2" maxlength="5000" placeholder="Add a message"></textarea><button type="submit" class="afh-send afh-small">Send</button></form></details>`;
  }).join('')}</div>`;
}

const helpCss = `.afh-btn{position:fixed;right:20px;bottom:20px;z-index:9999;display:flex;align-items:center;gap:8px;background:#0E1A2B;color:#fff;border:0;border-radius:999px;padding:16px 24px;font:600 17px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(14,26,43,.28);cursor:pointer;text-decoration:none}
.afh-btn:hover{background:#1b2c44}.afh-btn i{display:inline-flex;width:24px;height:24px;border-radius:50%;background:#FFB020;color:#0E1A2B;align-items:center;justify-content:center;font-style:normal;font-weight:800}
.afh-panel{position:fixed;right:20px;bottom:84px;z-index:9999;width:min(420px,calc(100vw - 24px));max-height:calc(100vh - 110px);overflow:auto;background:#fff;color:#0E1A2B;border:1px solid #dde5ea;border-radius:16px;box-shadow:0 16px 48px rgba(14,26,43,.22);padding:18px;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:left}
.afh-panel h2{margin:0 0 10px;font-size:19px}.afh-x{float:right;background:none;border:0;font-size:22px;line-height:1;cursor:pointer;color:#4A5A6E;padding:0 4px}
.afh-kinds{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:0 0 10px}.afh-kinds label{display:block;cursor:pointer}.afh-kinds input{position:absolute;opacity:0}
.afh-kinds span{display:block;border:1px solid #dde5ea;border-radius:10px;padding:8px 10px;font-size:14px;text-align:center}.afh-kinds input:checked+span{border:2px solid #0E1A2B;padding:7px 9px;font-weight:600}.afh-kinds input:focus-visible+span{outline:2px solid #FFB020}
.afh-l{display:block;margin:8px 0;font-size:14px;color:#4A5A6E}.afh-l textarea,.afh-l input,.afh-l select{display:block;width:100%;margin-top:4px;padding:9px 11px;border:1px solid #dde5ea;border-radius:8px;font:inherit;color:#0E1A2B;background:#fff;box-sizing:border-box}
.afh-hp{position:absolute;left:-5000px;width:1px;height:1px}.afh-err{background:#fdecea;color:#b42318;border-radius:8px;padding:8px 10px;margin:6px 0;font-size:14px}
.afh-ai{background:#FFF6E0;border-radius:10px;padding:10px 12px;margin:10px 0;font-size:14px}.afh-ai-links{display:inline-flex;gap:10px;margin-left:4px}.afh-ai a{font-weight:600;color:#0E1A2B}
.afh-send{display:block;width:100%;background:#0E1A2B;color:#fff;border:0;border-radius:10px;padding:12px;font:600 16px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;cursor:pointer;margin-top:10px}.afh-small{width:auto;padding:7px 14px;font-size:14px;margin-top:6px}
.afh-m{margin:8px 0 0;font-size:13px;color:#4A5A6E}.afh-mine{margin-top:16px;border-top:1px solid #dde5ea;padding-top:12px;font-size:14px}.afh-mine details{margin:8px 0}.afh-mine summary{cursor:pointer}
.afh-msg{margin:8px 0;padding:8px 10px;border-radius:8px;background:#f4f8fa}.afh-us{background:#eef6ff}.afh-st{display:inline-block;font-size:12px;border-radius:6px;padding:1px 6px;background:#eef3f6}.afh-open{background:#FFF6E0}.afh-answered{background:#e8f6ee}
@media(max-width:520px){.afh-btn{right:12px;bottom:12px;padding:14px 20px}.afh-panel{right:12px;bottom:76px}}`;

// The button, its panel, and the script that opens it. Without scripts the button is a
// plain link to /help, a page with the same form.
export function helpWidget({ cfg, user = null, apps = [], tickets = [], page = '' }) {
  return `<style>${helpCss}</style>
<a class="afh-btn" href="/help" id="afh-open" aria-haspopup="dialog" aria-controls="afh-panel"><i aria-hidden="true">?</i>Get help</a>
<div class="afh-panel" id="afh-panel" role="dialog" aria-label="Get help" hidden><button type="button" class="afh-x" id="afh-close" aria-label="Close">×</button><h2>How can we help?</h2>
${helpForm({ cfg, user, apps, page })}${user ? myRequests({ user, tickets }) : ''}</div>
<script>
(function(){var b=document.getElementById('afh-open'),p=document.getElementById('afh-panel');if(!b||!p)return;
function open(kind){p.hidden=false;if(kind){var r=p.querySelector('input[name=kind][value='+kind+']');if(r){r.checked=true;hint()}}var t=p.querySelector('textarea[name=text]');if(t)t.focus()}
function hint(){var q=p.querySelector('.afh-q'),k=p.querySelector('input[name=kind]:checked'),ai=p.querySelector('.afh-ai');if(q&&k){try{q.textContent=JSON.parse(q.getAttribute('data-hints'))[k.value]}catch(e){}}if(ai)ai.hidden=!(k&&(k.value==='help'||k.value==='bug'))}
b.addEventListener('click',function(e){e.preventDefault();p.hidden?open():p.hidden=true});
document.getElementById('afh-close').addEventListener('click',function(){p.hidden=true;b.focus()});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&!p.hidden){p.hidden=true;b.focus()}});
p.addEventListener('change',function(e){if(e.target.name==='kind')hint()});hint();
var pg=p.querySelector('input[name=page]');if(pg&&!pg.value)pg.value=location.pathname;
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('[data-help]');if(a){e.preventDefault();open(a.getAttribute('data-help'))}
var ai=e.target.closest&&e.target.closest('[data-ai]');if(ai){e.preventDefault();var f=p.querySelector('.afh-form'),txt=f.text.value.trim(),app=f.app?f.app.value:'';
var q=(app?'My app "'+app+'" on ${esc(BRAND)}':'I am using ${esc(BRAND)}')+(txt?' has a problem: '+txt:'. I need help.')+'\\n\\nUse the App Factory connector: get_app'+(app?' and get_app_logs for '+app:'')+' first, find the cause and fix it if it is in my app. If the fault is in App Factory itself rather than my app, tell me, and file it with send_feedback.\\n\\n'+p.querySelector('.afh-brief').textContent;
window.open(ai.getAttribute('data-ai')==='claude'?'https://claude.ai/new?q='+encodeURIComponent(q):'https://chatgpt.com/?q='+encodeURIComponent(q),'_blank','noopener')}});
if(location.hash==='#help')open();var m=location.hash.match(/^#help-(\\w+)$/);if(m)open(m[1]);})();
</script>`;
}

// The enterprise card that sits after the plans.
export function enterpriseCard() {
  return `<div class="plan">
<h3>Enterprise</h3>
<p class="plan-desc">A custom factory: your own App Factory, built around your organisation.</p>
<div class="price">Let's talk</div>
<ul><li>Your own factory on its own servers, in the region you choose</li><li>Your brand and your web address</li><li>Sign-in with your company's accounts, only your people</li><li>Your own rules and templates for every app the AI builds</li><li>Limits and apps set for you, no "Built with" line</li><li>Connections to your own systems and data</li><li>Priority support and a named contact</li></ul>
<a class="btn ghost" href="/help?kind=enterprise" data-help="enterprise">Contact us</a></div>`;
}

// /help without scripts, and the answer after sending.
export function helpPage({ cfg, user = null, apps = [], tickets = [], kind = 'help', error = '', text = '', sent = null }) {
  return layout({
    title: sent ? 'Request sent' : 'Get help',
    user,
    noHelp: true,
    body: `<style>${helpCss}.afh-page{max-width:560px}</style><div class="card afh-page">
${sent ? `<h1>Thanks, it's with us</h1><p class="lead">Your request is <b>${esc(sent.id)}</b>. Our AI reads it first, with a person behind it, and the reply comes to <b>${esc(sent.email)}</b>${user ? ' and under Your requests' : ''}.</p><p><a class="btn" href="/">${user ? 'Back to your apps' : 'Back'}</a></p>`
    : `<h1>How can we help?</h1>${helpForm({ cfg, user, apps, kind, error, text })}${user ? myRequests({ user, tickets }) : ''}`}</div>`,
  });
}
