// All settings come from environment variables (set them in Coolify).
const list = (v) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

export function loadConfig(env = process.env) {
  const cfg = {
    port: Number(env.PORT || 3000),
    publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
    sessionSecret: env.SESSION_SECRET || '',
    dataDir: env.DATA_DIR || './data',

    // Google sign-in
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: env.GOOGLE_CLIENT_SECRET || '',
    allowedDomains: list(env.ALLOWED_GOOGLE_DOMAINS),
    // Individual Google accounts allowed in, from any domain (personal Gmail included).
    // A public App Factory lists its people here instead of, or as well as, a domain.
    allowedEmails: list(env.ALLOWED_EMAILS),
    adminEmails: list(env.ADMIN_EMAILS),
    // The name shown on pages ("eWATER App Factory"). A public instance sets its own.
    orgName: (env.ORG_NAME || 'eWATER').trim(),
    // An icon from the repo's public/ folder, shown in the header and as the browser-tab
    // icon, e.g. "appfactory-icon.svg". Empty: none (the eWATER pages are unchanged).
    siteIcon: /^[a-z0-9][a-z0-9._-]*\.svg$/i.test(env.SITE_ICON || '') ? env.SITE_ICON : '',
    // Overridable only so tests can stand in for Google.
    googleAuthUrl: env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    googleTokenUrl: env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    googleJwksUrl: env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs',
    googleIssuers: list(env.GOOGLE_ISSUERS || 'https://accounts.google.com,accounts.google.com'),

    // Apps
    appsDomain: (env.APPS_DOMAIN || '').toLowerCase().replace(/^\*\./, ''),
    maxAppsPerUser: Number(env.MAX_APPS_PER_USER || 10),
    // Lets owners make an app open to anyone on the web, with no sign-in. Off by default,
    // so the eWATER instance keeps every app behind sign-in.
    publicApps: env.PUBLIC_APPS === 'true',
    // Paid plans (src/billing.js): off unless both are set.
    stripeSecretKey: env.STRIPE_SECRET_KEY || '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    // Payments in the apps people build (src/payments.js): off unless the key is set. Its own
    // key, so it can be a test one while plans are charged for real.
    paymentsStripeKey: (env.PAYMENTS_STRIPE_KEY || '').trim(),
    paymentsWebhookSecret: (env.PAYMENTS_WEBHOOK_SECRET || '').trim(),
    paymentsFeePercent: Math.min(50, Math.max(0, Number(env.PAYMENTS_FEE_PERCENT) || 0)), // App Factory's cut of each sale
    plans: env.PLANS || '', // "starter=price_123:3, pro=price_456:15" (plan=Stripe price:app limit)
    // The address that shows the sales home page (e.g. appfactory.build). Empty: none.
    // Emails to people added to an app (Resend, https://resend.com). Off when no key is set.
    // Owners may add anyone by email (who can then sign in to what's shared with them).
    // On by default where apps can be public; off on a staff-only App Factory.
    inviteAnyone: env.INVITE_ANYONE ? env.INVITE_ANYONE === 'true' : env.PUBLIC_APPS === 'true',
    // People build from their AI chat through the connector, so a GitHub account is an
    // extra (for Claude Code). Default: on where apps can be public.
    githubOptional: env.GITHUB_OPTIONAL ? env.GITHUB_OPTIONAL === 'true' : env.PUBLIC_APPS === 'true',
    resendApiKey: env.RESEND_API_KEY || '',
    emailFrom: env.EMAIL_FROM || '',
    marketingHost: (env.MARKETING_HOST || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''),
    reservedNames: new Set(['www', 'api', 'app', 'apps', 'admin', 'coolify', 'factory', 'mail', 'smtp', 'ftp', 'dashboard', 'auth', 'login', 'status', ...list(env.RESERVED_NAMES)]),

    // GitHub
    githubToken: env.GITHUB_TOKEN || '',
    githubOwner: env.GITHUB_OWNER || '',
    githubTemplate: env.GITHUB_TEMPLATE_REPO || '', // owner/repo
    githubApiUrl: (env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
    repoPrivate: env.GITHUB_REPO_PRIVATE !== 'false',
    // "Connect GitHub" (a GitHub OAuth app) so people prove which account is theirs.
    githubOAuthClientId: env.GITHUB_OAUTH_CLIENT_ID || '',
    githubOAuthClientSecret: env.GITHUB_OAUTH_CLIENT_SECRET || '',
    githubWebUrl: (env.GITHUB_WEB_URL || 'https://github.com').replace(/\/$/, ''),

    // Coolify
    coolifyUrl: (env.COOLIFY_URL || '').replace(/\/$/, ''),
    coolifyToken: env.COOLIFY_TOKEN || '',
    coolifyProjectUuid: env.COOLIFY_PROJECT_UUID || '',
    coolifyServerUuid: env.COOLIFY_SERVER_UUID || '',
    coolifyEnvironment: env.COOLIFY_ENVIRONMENT || 'production',
    coolifyGithubAppUuid: env.COOLIFY_GITHUB_APP_UUID || '',
    // App Factory's own application in Coolify, for get_factory_status. Optional: found by
    // the container's COOLIFY_RESOURCE_UUID, or by PUBLIC_URL, when not set.
    factoryCoolifyUuid: env.FACTORY_COOLIFY_UUID || '',
    appPort: String(env.APP_PORT || '3000'),
    // Memory cap per app container, so one app can't starve the server. Empty = no cap.
    appMemoryLimit: env.APP_MEMORY_LIMIT ?? '512m',

    // Shared storage: the admin address of the one Postgres server that holds a database
    // per app, e.g. postgres://postgres:<password>@<coolify-db-uuid>:5432/postgres. Optional;
    // without it apps can't have storage. COOLIFY_DATABASE_UUID lets the Admin page show
    // the server's last backup.
    databaseAdminUrl: env.DATABASE_ADMIN_URL || '',
    coolifyDatabaseUuid: env.COOLIFY_DATABASE_UUID || '',

    // The connector (/mcp): which AI tools may connect, by the web address they send people
    // back to, e.g. "claude.ai,claude.com,chatgpt.com". Empty = any https address.
    connectorHosts: list(env.CONNECTOR_ALLOWED_HOSTS),

    // Plan limits and the service checks (src/limits.js, src/service.js).
    // PLAN_LIMITS: JSON that changes a plan's built-in limits, e.g. {"starter":{"memoryMb":384}}.
    planLimits: env.PLAN_LIMITS || '',
    // How many builds run at once; the rest wait in the queue.
    maxConcurrentBuilds: Math.max(1, Number(env.MAX_CONCURRENT_BUILDS || 1)),
    // A waiting build is held back while the server has less free memory than this.
    buildMinFreeMb: Number(env.BUILD_MIN_FREE_MB || 700),
    // Capacity: the server's memory (empty: read from the server), what is kept back for
    // Coolify, the proxy, the database server and one build, and how far the rest may be
    // over-promised (apps rarely use their whole limit at once).
    capacityMemoryMb: Number(env.CAPACITY_MEMORY_MB || 0),
    capacityReserveMb: Number(env.CAPACITY_RESERVE_MB || 1536),
    capacityOvercommit: Number(env.CAPACITY_OVERCOMMIT || 1.5),
    // New apps and builds stop when the server has less free disk than this.
    diskMinFreeGb: Number(env.DISK_MIN_FREE_GB || 5),
    // Days after a plan ends before its owner's apps are paused. 0 = never pause.
    suspendAfterDays: Number(env.SUSPEND_AFTER_DAYS ?? 7),
    // How often the service checks run.
    serviceCheckMinutes: Math.max(1, Number(env.SERVICE_CHECK_MINUTES || 5)),
    // Where customers write for help, shown with their plan's reply time. Empty: not shown.
    supportEmail: (env.SUPPORT_EMAIL || '').trim().toLowerCase(),
    // The free plan: no card. It lasts FREE_DAYS (0 = off); after that the person's one app
    // stays online but nothing can be changed, and they are emailed to upgrade (every
    // FREE_NUDGE_DAYS days, at most FREE_NUDGE_MAX times). While it runs, the "trial" limits
    // apply (src/limits.js).
    freeDays: Math.max(0, Math.min(90, Number(env.FREE_DAYS ?? 7))),
    freeNudgeDays: Math.max(1, Math.min(60, Number(env.FREE_NUDGE_DAYS ?? 3))),
    freeNudgeMax: Math.max(0, Math.min(50, Number(env.FREE_NUDGE_MAX ?? 6))),
    // The words after "Built with" on apps whose plan shows the line.
    badgeText: (env.BADGE_TEXT || '').trim().slice(0, 80),

    // eWATER sign-in gate: where App Factory writes each app's Traefik route
    // (mount the server's /data/coolify/proxy/dynamic here), and the URL Traefik
    // uses to ask App Factory whether a visitor is signed in.
    traefikDir: env.TRAEFIK_DYNAMIC_DIR || '',
    gateUrl: (env.GATE_URL || '').replace(/\/$/, ''),

    // The legal documents (legal/*.md, src/legal.js): HyTech's details, filled into them.
    // Default: HyTech Services Ltd, as registered at Companies House.
    legalName: (env.LEGAL_NAME || 'HyTech Services Ltd').trim(),
    legalCompanyNumber: (env.LEGAL_COMPANY_NUMBER || '09976938').trim(),
    legalAddress: (env.LEGAL_ADDRESS || '35 Ballards Lane, London, N3 1XW, United Kingdom').trim(),
    legalEmailDomain: (env.LEGAL_EMAIL_DOMAIN || '').trim().toLowerCase(),
    serverRegion: (env.SERVER_REGION || '').trim(),
    termsEffectiveDate: (env.TERMS_EFFECTIVE_DATE || '12 December 2026').trim(),
    // Everyone must agree to the Terms before using App Factory. On by default where apps
    // can be public and paid plans are on (a public App Factory); off for eWATER's.
    requireTerms: env.REQUIRE_TERMS ? env.REQUIRE_TERMS === 'true' : env.PUBLIC_APPS === 'true' && !!env.STRIPE_SECRET_KEY,

    // Domain names bought for apps (src/domains.js): through Cloudflare Registrar into
    // the account that runs App Factory, and paid for yearly on top of the plan. Off
    // unless the token and the account are set, and paid plans are on. Who may buy
    // follows the plan limits (an own web address, on Pro).
    cloudflareApiToken: env.CLOUDFLARE_API_TOKEN || '',
    cloudflareAccountId: env.CLOUDFLARE_ACCOUNT_ID || '',
    cloudflareApiUrl: (env.CLOUDFLARE_API_URL || 'https://api.cloudflare.com/client/v4').replace(/\/$/, ''),
    // true: Cloudflare's test registrar, which registers nothing and charges nothing.
    cloudflareSandbox: env.CLOUDFLARE_REGISTRAR_SANDBOX === 'true',
    // Cloudflare prices in US dollars. The yearly price charged is that, times
    // DOMAIN_USD_RATE (what one dollar is in the plans' currency, e.g. 0.8 for pounds),
    // plus DOMAIN_MARKUP_PERCENT, rounded up to a whole pound/dollar/euro.
    domainUsdRate: Number(env.DOMAIN_USD_RATE) > 0 ? Number(env.DOMAIN_USD_RATE) : 1,
    domainMarkupPercent: Number(env.DOMAIN_MARKUP_PERCENT) >= 0 && env.DOMAIN_MARKUP_PERCENT !== undefined && env.DOMAIN_MARKUP_PERCENT !== '' ? Number(env.DOMAIN_MARKUP_PERCENT) : 20,
    // Names that cost Cloudflare more than this a year (in dollars) aren't offered.
    domainMaxUsd: Number(env.DOMAIN_MAX_USD) > 0 ? Number(env.DOMAIN_MAX_USD) : 60,
    // Android apps (src/android.js): built on a DigitalOcean droplet that App Factory
    // creates when a build is asked for and deletes when none is waiting. Off unless the
    // token is set. Who may build follows the plan limits (Android builds a day; Pro).
    digitalOceanToken: env.DIGITALOCEAN_TOKEN || '',
    digitalOceanApiUrl: (env.DIGITALOCEAN_API_URL || 'https://api.digitalocean.com/v2').replace(/\/$/, ''),
    androidRegion: /^[a-z]{3}\d$/.test(env.ANDROID_DROPLET_REGION || '') ? env.ANDROID_DROPLET_REGION : 'ams3',
    androidSize: /^[a-z0-9-]{3,40}$/.test(env.ANDROID_DROPLET_SIZE || '') ? env.ANDROID_DROPLET_SIZE : 's-2vcpu-4gb',
    // A plain Ubuntu image, or the id of a snapshot with Docker and the SDK image already
    // on it (which starts faster).
    androidDropletImage: /^[a-z0-9.-]{3,60}$/.test(env.ANDROID_DROPLET_IMAGE || '') ? env.ANDROID_DROPLET_IMAGE : 'ubuntu-24-04-x64',
    androidSdkImage: /^[a-z0-9][a-z0-9./:_-]{2,150}$/.test(env.ANDROID_SDK_IMAGE || '') ? env.ANDROID_SDK_IMAGE : 'ghcr.io/cirruslabs/android-sdk:35',
    androidGradleVersion: /^\d+(\.\d+){1,2}$/.test(env.ANDROID_GRADLE_VERSION || '') ? env.ANDROID_GRADLE_VERSION : '8.10.2',
    // Minutes with no build waiting before the build server is deleted.
    androidIdleMinutes: Math.max(0, Math.min(120, Number(env.ANDROID_IDLE_MINUTES ?? 5) || 0)),
    // The start of every app's Android package name: "build.appfactory" gives build.appfactory.my_app.
    androidPackagePrefix: /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(env.ANDROID_PACKAGE_PREFIX || '') ? env.ANDROID_PACKAGE_PREFIX : 'build.appfactory',
    // The tag on the build server, by which App Factory finds and deletes it.
    androidTag: /^[a-z0-9:_-]{3,60}$/i.test(env.ANDROID_DROPLET_TAG || '') ? env.ANDROID_DROPLET_TAG : 'appfactory-android',
    // The server's public IPv4 address, where a bought domain is pointed. Empty: the
    // address PUBLIC_URL resolves to.
    serverIp: /^\d{1,3}(\.\d{1,3}){3}$/.test(env.SERVER_IP || '') ? env.SERVER_IP : '',
  };
  return cfg;
}

export function missingSettings(cfg) {
  const need = {
    SESSION_SECRET: cfg.sessionSecret.length >= 32,
    GOOGLE_CLIENT_ID: cfg.googleClientId,
    GOOGLE_CLIENT_SECRET: cfg.googleClientSecret,
    'ALLOWED_GOOGLE_DOMAINS or ALLOWED_EMAILS': cfg.allowedDomains.length || cfg.allowedEmails.length,
    APPS_DOMAIN: cfg.appsDomain,
    GITHUB_TOKEN: cfg.githubToken,
    GITHUB_OWNER: cfg.githubOwner,
    GITHUB_TEMPLATE_REPO: cfg.githubTemplate.includes('/'),
    GITHUB_OAUTH_CLIENT_ID: cfg.githubOAuthClientId,
    GITHUB_OAUTH_CLIENT_SECRET: cfg.githubOAuthClientSecret,
    COOLIFY_URL: cfg.coolifyUrl,
    COOLIFY_TOKEN: cfg.coolifyToken,
    TRAEFIK_DYNAMIC_DIR: cfg.traefikDir,
  };
  return Object.entries(need).filter(([, ok]) => !ok).map(([k]) => k);
}

// May this email address sign in? Listed addresses from any domain, or any address in an
// allowed Google Workspace domain. Used by the website, the gate and the connector alike.
export function emailAllowed(cfg, email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.split('@');
  if (at.length !== 2 || !at[0] || !at[1]) return false;
  return emailInvited(cfg, e) || !!cfg.isMember?.(e) || (!!cfg.inviteAnyone && !!cfg.isShared?.(e));
}

// A well-formed address that an owner may add to an app. Adding someone is what lets
// them sign in (to the apps shared with them only), so any address will do.
export function validEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return e.length <= 254 && /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e);
}

// Let in by the settings (an invited address or an allowed Workspace domain), as
// opposed to a paid plan.
export function emailInvited(cfg, email) {
  const e = String(email || '').trim().toLowerCase();
  const at = e.split('@');
  if (at.length !== 2 || !at[0] || !at[1]) return false;
  return (cfg.allowedEmails || []).includes(e) || (cfg.allowedDomains || []).includes(at[1]);
}

// How pages describe who can sign in: "@ewater.services", "invited people", or both.
export function whoMaySignIn(cfg) {
  const parts = (cfg.allowedDomains || []).map((d) => '@' + d);
  if ((cfg.allowedEmails || []).length) parts.push('invited people');
  return parts.join(' or ') || 'nobody yet';
}

// "your eWATER Google account" where sign-in is one Workspace, else "your Google account".
export function accountPhrase(cfg) {
  return (cfg.allowedEmails || []).length ? 'your Google account' : `your ${cfg.orgName || 'eWATER'} Google account`;
}
