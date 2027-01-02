# AppFactory.build

The public App Factory at https://factory.appfactory.build. It began as a copy of eWATER's App Factory (Ewater-app-factory/App-factory, version 0.16.1) and is now developed on its own. Its settings are in "A public App Factory" below.


Anyone with an eWATER Google account signs in, types an app name such as `tap_placement`, and gets:

1. a private GitHub repo `<owner>/tap-placement`, made from `ewater-app-template`, with an `APP.md` brief Claude reads first;
2. an invite to that repo for their GitHub username, so they (and Claude working for them) can push;
3. a Coolify app on `https://tap-placement.<APPS_DOMAIN>` that rebuilds and goes live on every push to `main`;
4. eWATER Google sign-in in front of it, which the app's own code cannot remove.

Then they open the repo in Claude Code, describe what they want, and Claude builds and pushes it.

Underscores and spaces become hyphens, because web addresses and HTTPS certificates can't contain underscores.

While `APPS_DOMAIN` is an sslip.io or nip.io address (one with the server's IP in it), names can't end in a hyphen and a number: `test-2.164.90.200.203.sslip.io` is read as the IP `2.164.90.200`, a different server. App Factory refuses such names and suggests `test2`. A real domain (`*.apps.ewater.services`) has no such limit.

## One-time setup

### 1. GitHub

1. Push this repo and `ewater-app-template` to GitHub. On the template repo, tick **Settings → General → Template repository**.
2. Make sure two GitHub Apps cover **all repositories** of the owner (so every new repo is included automatically):
   - **Coolify's GitHub App**: github.com → Settings → Applications → the Coolify app → Configure → Repository access → All repositories.
   - **Claude** (the app Claude Code uses): same place, All repositories.
3. Create a fine-grained token (github.com → Settings → Developer settings → Fine-grained tokens): resource owner = the account or organisation that will own the repos, **All repositories**, permissions **Administration: read and write**, **Contents: read and write**, and under Organization permissions **Members: read and write** (so App Factory can invite people to the organisation). This is `GITHUB_TOKEN`.

A GitHub organisation for eWATER (rather than a personal account) is the better long-term owner: repos then belong to the company, and people can be managed in teams.

### 2. DNS

Add a wildcard A record `*.<APPS_DOMAIN>` pointing at the server (for example `*.apps.ewater.services → 164.90.200.203`). One record covers every app. App Factory itself can live at `factory.<APPS_DOMAIN>`.

### 3. Google sign-in

In Google Cloud console, signed in with the eWATER Workspace admin account:

1. **APIs & Services → OAuth consent screen**: user type **Internal**. Google then refuses anyone outside the Workspace before App Factory even sees them.
2. **Credentials → Create credentials → OAuth client ID → Web application**. Authorised redirect URI: `https://factory.<APPS_DOMAIN>/auth/callback`.

App Factory also checks the Workspace domain on every sign-in (`ALLOWED_GOOGLE_DOMAINS`), so personal Gmail accounts are refused even if the consent screen is changed later.

### 4. Coolify token

Coolify → **Keys & Tokens → API tokens** → new token named `app-factory` with **write** and **deploy** permissions. Store it only in App Factory's environment variables.

### 5. Deploy App Factory in Coolify

1. **+ New resource → Private repository (with GitHub App)** → this repo, branch `main`, build pack **Dockerfile**, port **3000**.
2. Domain: `https://factory.<APPS_DOMAIN>`.
3. **Persistent storage**: add a volume mounted at `/data` (the list of apps lives there).
4. **Environment variables**: everything in `.env.example`.
5. Deploy, sign in, and open **/admin**. It shows whether Coolify, the template repo and the domain settings are working, and lists the project / server / GitHub-app UUIDs if Coolify has more than one of any.


### Looking at a running app: `fetch_app_path`

`fetch_app_path(app, path)` lets a connected AI see what a running app serves: a page, its JSON, or a picture. App Factory makes one GET to the app's own address inside the server and sets `X-Auth-Email` and `X-Auth-Name` from the connector's sign-in, as the gate does for a browser.

- **Who:** the app's owner, its editors and admins, and only if they could open the app in a browser. Every call is logged (who, app, path, status, size), and an admin's call is marked `ADMIN`.
- **What it can't do:** anything but GET; send a body or headers; reach any address but the named app (the path must start with one `/`, with no `..`, `//`, `\`, `@` or scheme, plain or encoded); follow a redirect (it is reported instead).
- **Limits:** 15 seconds; text and JSON up to 1 MB; PNG, JPEG or WebP up to 5 MB, returned as an image and only if the bytes really are that kind of image.
- **For app makers:** a GET must never change data, because this tool, like a browser, makes them freely.

## Guardrails and templates

Admins set these at **/admin/guidance** (linked from the Admin page).

- **Guardrails** are rules written as `.md` files: type them in, or upload a file. An AI working through the connector is told to read them, and `write_files` is refused until it has read every guardrail as it stands now, so an edit makes each AI read it again. Each new app is also given them as `GUARDRAILS.md`. Apps that already exist keep the copy they were made with.
- **Template repos** are git repos of patterns and examples. App Factory clones each one (https only), refreshes its copy daily, and lets AIs list and read the files with `list_guidance` and `read_guidance`. They are examples, not rules.
- A private repo's username and access token are entered in the form. They are kept in `DATA_DIR/guidance/sources.json` on App Factory's server, never shown again and never given to an AI. Use a read-only token.

Both are stored under `DATA_DIR/guidance`, so they survive a redeploy only if `DATA_DIR` is on a persistent volume, like the rest of App Factory's data.

## The connector: build from an AI chat

App Factory is also an MCP server, at `<PUBLIC_URL>/mcp`. A person adds that address as a custom connector in their AI tool (in Claude: Settings → Connectors → Add custom connector), signs in with their eWATER Google account, taps **Allow**, and the AI can then work on their apps as them. No GitHub account is needed: the AI reads and writes code through App Factory.

| Tool | What it does |
|---|---|
| `whoami`, `list_apps`, `get_app` | Who the AI is acting as, their apps, and one app's state |
| `create_app` | Starts a new app from the template |
| `list_files`, `read_file`, `write_files` | Reads the code and saves a change (several files in one commit) |
| `deploy`, `get_build_status`, `get_app_logs` | Rebuilds, shows the latest builds with the build log, shows what the app printed |
| `set_access`, `set_review`, `enable_storage` | Who can open the app, review before live, a database |
| `list_changes`, `get_change` | With review on: every change waiting to go live, who made it, the files and lines it touches, and which changes touch the same files |
| `update_change`, `combine_changes` | Merges the live version into a change, or one change into another. A clash comes back with both versions of each file; the AI sends the final version and the merge goes through |
| `approve_change`, `reject_change` | Publishes a change (rolled back if it fails its checks), or takes it off the list with its commits kept and sends its maker the reason |
| `list_messages`, `post_message` | The app's message board, and the comments on each waiting change |
| `list_settings`, `set_setting` | Environment variables (names only are ever shown) |

How it is kept safe:

- **Sign-in.** App Factory is its own OAuth 2.1 server (`/oauth/register`, `/oauth/authorize`, `/oauth/token`, PKCE required). The only way through is the eWATER Google sign-in, followed by an Allow page that names the tool and where it returns to.
- **Same permissions as the website.** Every call is checked against the person's role on the app. An app they can't see doesn't exist for their AI.
- **Two things stay on the website:** opening paths that skip sign-in, and removing an app.
- **With review on**, `write_files` saves to the person's own branch (`edit/<name>`) and nothing goes live until it is approved. Approving, combining and rejecting are for the app's owner (or an admin, unless access to the app is limited), on the website or through their AI. Editors can bring only their own branch up to date.
- **The owner's AI can run the whole review.** It reads every waiting change, merges them, decides clashes and publishes. How much it decides alone is up to what the owner tells it; App Factory gives it both sides of every clash and never picks one itself.
- **No overwriting from an old copy.** A save is refused if a file changed after that person's AI last read it. A branch with nothing new on it is moved up to the live version before work starts.
- **Tokens.** Access tokens last an hour. A connection ends 30 days after sign-in and the person signs in again. **Disconnect all AI tools** on the home page ends every connection at once.
- **Limits.** 60 files and 2 MB per change, no `.git` or `.github/workflows` paths, 120 calls a minute per person. Passwords inside connection addresses are removed from logs before the AI sees them.
- **Optional:** set `CONNECTOR_ALLOWED_HOSTS` (for example `claude.ai,claude.com`) to limit which AI tools can connect.

Connections are stored in `oauth.json` in `DATA_DIR` (refresh tokens hashed).

## Using it

1. Go to `https://factory.<APPS_DOMAIN>` and sign in with Google.
2. Enter the app name, your GitHub username, and a sentence or two about what it should do. Click **Create app**.
3. Accept the GitHub invite (email, or github.com/notifications).
4. Click **Build with Claude**, pick the repo, and describe the first screen you want. Ask Claude to push; the app updates about two minutes later.

The page lists apps as one row each: tap a row to open its details. **Your apps** and **Others' apps** are separate tabs, and the search box finds an app in either by name, address, owner or description.

## The sign-in gate (why it can't be bypassed)

Apps are created in Coolify with **no public address**, so Coolify's proxy has no route to them. App Factory writes the only route, as a file in the proxy's dynamic-configuration folder on the server (`/data/coolify/proxy/dynamic/af-<app>.yml`). That route always runs Traefik's forward-auth check against App Factory's `/_gate/verify`, which only lets through people signed in with an allowed Google Workspace account.

- The route lives on the server, outside every repo, so nothing an app maker or Claude pushes can change it.
- Each app gets its own sign-in cookie, valid for that app's address only; an app can't use it to get into App Factory or another app.
- App Factory re-checks protection on every create, Retry and Redeploy: it removes any public address someone adds to an app in Coolify, rewrites the route, and only marks the app Live once a signed-out request is sent to sign-in. The Admin page shows each app as Protected or Not protected.
- Apps receive the visitor's identity in the `X-Auth-Email` and `X-Auth-Name` headers.

Setup: in App Factory's Coolify settings, add **Persistent Storage → Directory mount** with source `/data/coolify/proxy/dynamic` and destination `/traefik-dynamic`. Until that's in place, App Factory refuses to create apps and changes nothing on existing ones.

Only Coolify admins can get round the gate, by editing the proxy folder or Coolify directly. Keep Coolify admin access to as few people as possible.

## Who can open an app

Everyone signs in with their eWATER Google account first. After that, the app's owner (or an admin) chooses who gets in, under **Who can open it** on the app's card:

- **All eWATER** (the default): anyone who signs in.
- **Selected people**: the owner and the eWATER email addresses they list.
- **Only me**: the owner alone.

The gate checks this on every request, so a change applies straight away, including to people who already had the app open. Someone who isn't included sees a page saying whose app it is and who to ask.

A limited app is marked **Limited access** and appears in App Factory's list only for the people who can open it, its editors and admins. Everyone else doesn't see it at all.

Editors can change the code but can only open the app if they are included. Admins can always open every app, so that they can support and debug it; the app sees their email like anyone else's. While an app's access is limited, though, an admin can't decide what goes live in it: turning review on or off and approving changes are for the owner alone. (App Factory can only enforce this for what it deploys. With review off, anyone who can push to the repo's `main` on GitHub puts changes live, and GitHub organisation owners can always push.) Open paths (below) are separate: they have no sign-in at all, so this setting doesn't apply to them.

## Shared storage: a database per app

An app's own disk is wiped on every deploy, and what people change in a page stays in their browser. For data that several people see or edit, the owner (or an admin) turns on **Shared storage** on the app's card. The app then has its own Postgres database:

- App Factory creates the database and a login that can reach only that database, on one shared Postgres server, and puts the address in the app's `DATABASE_URL` setting. The app restarts to pick it up.
- The password exists only in that setting. **Repair connection** on the card makes a new one; the data is kept.
- Removing an app keeps its database. The Admin page lists every database, its size and the app that uses it.
- Backups are run by Coolify, for the whole server, to storage off the server (below). The Admin page shows the last one.

### Setting it up (once)

1. **Somewhere to keep backups.** Create a private DigitalOcean Space (or any S3-style bucket) and an access key for it. In Coolify: **S3 Storages → Add**, with the Space's endpoint (`https://<region>.digitaloceanspaces.com`), bucket and key.
2. **The database server.** In Coolify, in the same project and server as the apps: **+ New → PostgreSQL** (version 16). Leave "Make it publicly available" off. Start it.
3. **Its backup.** On that database: **Backups → add a scheduled backup**, every day, with **Backup all databases** on (each app's database is created later, so naming them here would miss new ones), **S3** on with the storage from step 1, and 30 days kept.
4. **Tell App Factory.** In App Factory's environment variables set `DATABASE_ADMIN_URL` to the database's **Postgres URL (internal)**, and `COOLIFY_DATABASE_UUID` to its UUID (the last part of its address in Coolify). Redeploy App Factory.
5. **Check.** `/admin` → **Shared storage** should say it is connected and, after the first night, show the last backup.
6. **Try a restore before anyone relies on it**: turn storage on for a test app, save something, run the backup by hand in Coolify, and restore it.

The apps and the database are on one server, so the off-server backup is the only copy if that server is lost.

## Payments in apps

An app on Pro can sell things, and the money goes to its owner's bank. App Factory never holds it. An admin switches it on at `/admin`, under **Payments in apps**: off, admins' own apps only, or everyone on Pro.

- **Linking**: the owner taps **Take payments** on the app's card. Stripe Connect gives them their own Stripe account (one for all their apps), checks who they are and takes their bank details. Stripe collects its fees from them and carries the risk of losses; they are the seller, so tax and refunds are theirs.
- **Selling**: the app asks `POST /api/payments/checkout` for a Stripe payment page, using its own `AF_PAYMENTS_KEY`. It never has a Stripe key. `get_app` tells the AI building the app how.
- **Being told**: Stripe's events come to `/stripe/connect-webhook`. App Factory passes on the payment's id to the app at `POST /af/payments`, waking it first if it is asleep, and Stripe sends the event again until the app has it (for up to a day). The app then looks the payment up.
- **Payouts**: on the last day of each month. If Stripe refuses that setting, its usual schedule applies and the card says so.
- **App Factory's cut**: `PAYMENTS_FEE_PERCENT`, none by default.
- **Which Stripe key**: the one plans use, unless `PAYMENTS_STRIPE_KEY` gives it its own. With an `sk_test_` key there, no real money moves and only apps owned by `ADMIN_EMAILS` can use it. Test and live are kept apart.

To set up: turn on [Connect](https://dashboard.stripe.com/connect) in Stripe, then choose **On for my own apps only** at `/admin`. App Factory makes its own webhook in Stripe (events on connected accounts) and keeps its secret in `payments.json` in `DATA_DIR`. Buy something, refund it, then switch it on for everyone. Switched off, no new sales can start, but earlier ones can still be looked up and refunded.

## Open paths: Claude connectors and other callers that can't sign in

Claude's servers can't do a Google sign-in, and neither can webhooks or other machines. An app that serves an MCP connector therefore needs a few paths that skip the gate, usually `/mcp` (the connector itself) and `/.well-known` (where Claude finds out how to authorise). The app secures those paths itself, with OAuth tokens.

An admin opens them on the app's card in App Factory: **Open paths (no sign-in)** → type `/mcp, /.well-known` → **Open paths**. Each entry covers that path and everything under it (`/mcp` covers `/mcp/xero`, but not `/mcpx`). The connector's address does not change.

What keeps this safe:

- **Only admins can open paths**, and only named ones: never `/`, and never the gate's own `/_af`. Owners can close them. The list lives in App Factory's registry, so nothing an app maker or Claude pushes can open a path.
- **The app is checked first.** App Factory asks the app for each open path with no credentials, and opens them only if the app refuses (anything but a success, normally `401`). `/.well-known` is exempt because it holds public metadata. The check runs again on every create, Retry, Redeploy and approved review; if a version of the app answers without credentials, all of that app's open paths are closed again and the app is marked Not live with the reason.
- **No borrowed identity.** Requests to open paths reach the app with `X-Auth-Email` and `X-Auth-Name` empty, whatever the caller sent.
- **No path tricks.** A request only counts as open if its address is written plainly: anything with `..`, `//`, a backslash or an encoded dot or slash goes to sign-in.
- The Admin page lists every app's open paths and re-checks them each time it is opened.

Two things to know:

- With review off, a push to `main` deploys through Coolify without App Factory's checks, so a later version of the app is not re-checked until someone taps Redeploy or opens the Admin page. For apps with open paths, turn on **Review before live**, so that every version is checked before it goes live.
- Pages a person opens in a browser, such as an OAuth `/authorize` screen, should stay on paths that are not open. They then keep eWATER sign-in in front of them, so only staff can approve a connector.

## Editors and GitHub accounts

Everyone connects their own GitHub account once with **Connect GitHub**, which signs them in on GitHub. App Factory asks GitHub for no permissions; it only learns which account signed in, so nobody can link someone else's account, and each GitHub account can be connected to only one eWATER email. GitHub's sign-in screen also lets people create a free account.

Connecting also makes the person a member of the GitHub organisation that owns the apps. App Factory invites them as an ordinary member, and they accept GitHub's invitation (their App Factory page links to it). Tools that check organisation membership, such as Claude's GitHub link, need this. Someone who is already a member or an owner is left as they are. People who connected before this existed are invited when App Factory starts or when an admin opens the Admin page, which lists everyone under **GitHub members**.

Members only see the repos they've been added to if the organisation's **Settings → Member privileges → Base permissions** is **No permission**. With "Read", every member can read every app's repo, including apps with limited access; the Admin page warns when it can see that. The invite needs the token's **Members: read and write** permission. Without it, connecting still works and the Admin page shows who was not added and why.

Owners add editors by @ewater.services email. Connected people are invited to the repo at once; others are invited as soon as they connect. Removing an editor removes their repo access and any pending invite.

Setup: create an OAuth app in the GitHub organization (Settings → Developer settings → OAuth Apps → New OAuth App) with callback URL `<PUBLIC_URL>/github/callback`, then set `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`. If `PUBLIC_URL` changes, update the callback URL too.

## Review before live

Owners (and admins) can switch on **Review before live** for an app. Then:

- Everyone, owner included, works on their own branch `edit/<github-username>`; App Factory creates these.
- Pushes no longer go live. Coolify is pinned to the approved commit, with deploy-on-push off.
- The app card lists every branch with changes since the live version, with a link to see the changes. Branches missing live changes must be brought up to date first (one tap).
- **Approve & go live** builds exactly that commit and runs the usual checks. If it passes, it becomes the live version and `main` is moved to it; if it fails, the previous version is put back automatically. Commits pushed straight to `main` are never deployed; they're kept on a `rescued/main-…` branch.

This works on GitHub's free plan: GitHub can't stop editors pushing to `main` on private repos without a paid plan for every editor, so App Factory controls what is deployed instead.

## Messages between an app's people

Every app, on every plan, has a message board for its owner and editors (admins can read and write too). People who can only open the app don't see it. With review on, each waiting change also has its own comments; they show on the board as well, marked with the change.

- **On the website:** the **Messages** row on the app's card, and **Comment** beside each waiting change (`/apps/<app>/messages`, `?change=<branch>`).
- **From an AI:** `list_messages` and `post_message`. `get_app` says when there are unread messages, and `get_change` includes a change's comments.
- **Turned down:** the reason given to `reject_change` is put on the board and emailed to whoever made the change.
- **Going live** ends a change's comments (and those of changes combined into it), because the branch is used again for the next change. They stay on the board.
- **Email:** the others are emailed about a new message, at most once until they have read the board, or once a day. Only people who have joined are emailed.

Kept in `DATA_DIR/discussions/<app>.json`, the newest 500 for each app, and deleted with the app. Someone whose free plan has ended can read but not write.

## Who can do what

| | Anyone in the domain | Creator of the app | Admin (`ADMIN_EMAILS`) |
|---|---|---|---|
| Create apps (up to `MAX_APPS_PER_USER`) | ✓ | | ✓ (no limit) |
| See all apps | ✓ | | ✓ |
| Retry a failed setup, redeploy | | ✓ | ✓ |
| Remove an app from Coolify, after typing its name to confirm (the GitHub repo is deleted for good; the database is kept) | | | ✓ |
| Setup check at `/admin` | | | ✓ |
| Choose who can open the app (all eWATER, selected people, only the owner) | | ✓ | ✓ |
| Turn on shared storage (a database for the app) | | ✓ | ✓ |
| Open paths that skip sign-in (for Claude connectors) | | close only | ✓ |

## Things to know

- **Every app requires eWATER Google sign-in.** Unless its owner limits it (see "Who can open an app"), anyone at eWATER can open any app; nobody outside can. The one exception is paths an admin has opened for callers that can't sign in (see "Open paths"); the app checks credentials on those itself.
- Each app is capped at `APP_MEMORY_LIMIT` (512 MB by default) so one app can't starve the others.
- The App Factory container holds the Coolify and GitHub tokens. Keep `ADMIN_EMAILS` short and rotate the tokens if anyone leaves.

## A public App Factory (people outside eWATER)

The same code runs a second App Factory for people outside eWATER. Nothing changes on the eWATER instance unless these settings are set:

| Setting | eWATER | Public instance |
|---|---|---|
| `ALLOWED_GOOGLE_DOMAINS` | `ewater.services` | empty |
| `ALLOWED_EMAILS` | empty | the Google accounts allowed in, from any domain (Gmail included), comma-separated |
| `ORG_NAME` | `eWATER` | the name on its pages, for example `AppFactory.build` |
| `PUBLIC_APPS` | `false` | `true` |
| `SITE_ICON` | empty | `appfactory-icon.svg` (from `public/`; its `-favicon.ico` is the tab icon) |
| `GITHUB_OWNER` | `Ewater-app-factory` | the account that owns its repos; a personal account works |

- **Who gets in.** Only listed addresses can sign in, and Google must have verified the address. Anyone else is told they haven't been invited. Removing an address shuts that person out of the website, the gate and the connector at once. Use an OAuth consent screen of type **External** (an Internal one only admits one Workspace); while it is in Testing, add the same people as test users.
- **Public apps.** With `PUBLIC_APPS=true`, an app's owner can choose **Anyone on the web** under **Who can open it** (or `set_access` with `"public"` through the connector). The route still passes through the gate, which then lets every request in with `X-Auth-Email` blank, whatever the caller sent. A visitor who wants the app to know them signs in at `/_af/login`. The deploy check asks `/_af/login` instead of `/` for these apps, since only App Factory's route answers it. An app marked public on an instance where the setting is off stays behind sign-in.
- **A personal GitHub owner.** There are no organisation members, so App Factory only invites people to each repo. The template repo must be readable with `GITHUB_TOKEN`, so keep a copy of the template under the same account.

## Paid plans and the sales page

With `STRIPE_SECRET_KEY` and `PLANS` set, anyone Google has verified can sign in, but until they have a plan they see only the plans. Choosing one opens Stripe Checkout with their Google email fixed. Stripe's signed webhook (`/stripe/webhook`, checked with `STRIPE_WEBHOOK_SECRET`) records the plan, and from then on the website, the gate and the connector let them in, with the plan's limits (below). A cancelled or unpaid subscription takes the plan away at once, and its apps are paused a week later. **Manage billing** on the home page opens Stripe's customer portal. People on `ALLOWED_EMAILS` or `ALLOWED_GOOGLE_DOMAINS` are unaffected and keep `MAX_APPS_PER_USER`.

A paying customer's new app opens for its owner only, so customers don't see each other's apps unless an owner chooses to share.

## Buying a domain name

Where paid plans are on and Cloudflare is set up, owners whose plan includes an own web address (Pro) can buy a domain for an app, such as `patsbakery.com`, in the app's **Own web address** row, beside the option to bring one they already own.

- **Who owns it.** The name is registered through [Cloudflare Registrar](https://developers.cloudflare.com/registrar/registrar-api/) into the Cloudflare account that runs App Factory, with that account's default contact. The operator owns it; the customer pays for its use.
- **What it costs.** Cloudflare's yearly price in US dollars (the dearer of the first year and renewal), times `DOMAIN_USD_RATE`, plus `DOMAIN_MARKUP_PERCENT` (default 20), rounded up to a whole pound or dollar. It is charged yearly through Stripe as its own subscription, on top of the plan, in the plans' currency. Premium names, and names above `DOMAIN_MAX_USD`, aren't offered.
- **Payment first.** Searching and choosing registers nothing. The name is registered only after Stripe confirms payment, because a registration can't be refunded. It is then pointed at the server (an A record, not proxied) and becomes the app's own web address, behind the same sign-in gate. The purchase is kept on the app as `bought`; while it lasts, the name can't be changed through the "domain you already own" form.
- **If registration fails after payment** the Stripe subscription is cancelled and the Admin page shows who to refund. Refunds are made by hand in Stripe.
- **Cancelling.** The owner cancels under **Billing**. Auto-renew is turned off at Cloudflare straight away; the name keeps working until the paid year ends, then the app stops answering on it. Cloudflare renews up to 30 days before a name expires, so a customer whose yearly payment then fails has had a renewal the operator paid for.
- **Certificates.** Every own web address, bought or brought, that points at the server and has no trusted certificate is asked for again every 15 minutes (8 times), then once a day.
- **Moving.** The owner can move a domain, bought or brought, to another of their own apps from the app's **Own web address** row, or by asking their AI (`move_own_web_address`). A bought domain keeps its subscription.
- **Limits.** One own web address per app. A Cloudflare account holds at most 500 registered domains.

Setting it up: create a **user** API token in Cloudflare (My Profile → API Tokens; account-owned tokens can't use the Registrar) with Account → Registrar: Domains (Admin), Zone → Zone: Edit and Zone → DNS: Edit for all zones of the account. The account needs a default payment method, and a default contact with the registration agreement accepted (Domains → Registrations). Set `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `DOMAIN_USD_RATE`. The Stripe key also needs write access to Subscriptions (to cancel one after a failed registration). Start with `CLOUDFLARE_REGISTRAR_SANDBOX=true`: Cloudflare's test registrar registers and charges nothing, though Stripe still takes the payment. The Admin page shows whether it is on, how names are priced, and any that need attention.

## Android apps (APKs)

Where `DIGITALOCEAN_TOKEN` is set, owners whose plan includes it (Pro: **Android builds a day** on `/admin/limits`, 0 on Starter and the free plan) can turn an app into an Android app from its card (**Android app**) or from their AI (`build_android_app`, `get_android_app`).

- **What it is.** A small APK that opens the web app full screen from its own icon (a Trusted Web Activity: Chrome without the address bar, so Google sign-in works). The web app stays where it is, so changing its code never needs a new APK. Build again only to change the name, icon or colour. The icon is the app's own `/icon-512.png` (or `/icon-192.png`, `/apple-touch-icon.png`) if it serves a PNG there, else a plain tile in the chosen colour.
- **Where it is built.** Never on the server that runs the apps. When a build is asked for, App Factory creates one DigitalOcean droplet (`ANDROID_DROPLET_SIZE`, default `s-2vcpu-4gb`, in `ANDROID_DROPLET_REGION`, default `ams3`), which installs Docker, fetches an Android SDK image and runs `android/worker.py`. The worker fetches builds from App Factory and sends each APK back. After `ANDROID_IDLE_MINUTES` (default 5) with nothing waiting, the droplet is deleted, so it is paid for only while builds run. There is never more than one, it is deleted after two hours whatever happens, and strays are deleted at start-up (they are found by the tag `ANDROID_DROPLET_TAG`).
- **What runs there.** Only App Factory's own Android project (rendered in `src/android.js`): the customer chooses a name and a colour, and none of their code is built or run on the build server.
- **Signing keys.** Each app gets its own key the first time it is built, kept in `DATA_DIR/android/keys`. Back that folder up: without an app's key, people must uninstall the old Android app before a newer one will install.
- **Downloading.** `PUBLIC_URL/android/<app>/<app>.apk`. Anyone for a public app; otherwise people who are signed in and can open the app. The app's own address answers `/.well-known/assetlinks.json` (with no sign-in), which is what lets Android hide the address bar.
- **Google's developer verification.** From 2027 Google requires apps installed outside Google Play to be registered by a verified developer on certified phones (from September 2026 in Brazil, Indonesia, Singapore and Thailand). Register the operator in the Android Developer Console and add each app's package name (`ANDROID_PACKAGE_PREFIX`, default `build.appfactory`, then the app's name).

Setting it up: in DigitalOcean create an API token (API → Tokens) with write access to Droplets and Tags, and set it as `DIGITALOCEAN_TOKEN`. The Admin page and `get_factory_status` show whether it is on, the build server if one is running, and the last builds. A first build takes about 8 minutes (the droplet starts from plain Ubuntu); to make it faster, snapshot a droplet that already has Docker and the SDK image and set `ANDROID_DROPLET_IMAGE` to the snapshot's id.

### Native apps (Kotlin + Jetpack Compose), Pro

`build_android_app` with `source: "native"` (or "Kind: Native" on the app's card) builds the
`android/` folder of the app's own repo instead of the web wrapper. The factory reads the folder from
GitHub, drops Gradle wrappers, build output, `local.properties` and key files, and sends it to the
build server with `-PappId`, `-PappName`, `-PversionCode`, `-PappHost`, `-PappSlug`, `-PfactoryUrl`
and the app's signing key (`KS_FILE`, `KS_PASS`). Limits: 400 files, 8 MB in all, 2 MB a file,
30 minutes. Counts towards the plan's Android builds a day.

A native build runs the customer's own Gradle files, so: it gets a Gradle cache of its own (thrown
away afterwards; wrapper builds share one), its container can't reach the cloud's metadata service
(which holds the worker's token), and it runs with `no-new-privileges`.

Sign-in: the app opens `/native/login` in a browser tab. The person signs in as usual and is asked
"Sign in to <app>?" (so another app on the phone can't do it silently). The app gets a one-time code
at `<app id with - for _>://auth` and swaps it, with its PKCE verifier, at `/native/token` for a
30-day token. Sent as `Authorization: Bearer`, the gate names the person to that one app (signed
X-Auth-* headers, as for a cookie). Other bearers (an app's own API keys) pass through untouched,
and a request with an Authorization header gets a plain 401 instead of a sign-in page.

## Adding people to an app

With `INVITE_ANYONE` on (the default where `PUBLIC_APPS=true`), an owner can add anyone by email, as an **editor** (changes the app with their Claude) or under **Who can open it**. Being on one of those lists is what lets them sign in: they see and work on what's shared with them, but can't make apps of their own; where they would see **Create app** they see the plans instead. Taken off every list, they're out at once. Each newly added person is emailed what they've been given and how to start, from `EMAIL_FROM` through Resend (`RESEND_API_KEY`), with replies going to the owner. Without a key nobody is emailed, and the owner is shown the link to pass on. One person can send at most 25 invitations a day (admins: no limit).

## Plan limits and the service checks

Each plan has limits, and App Factory enforces them. Starter and Pro are built in (`src/limits.js`); any other plan name in `PLANS` gets Pro's allowances with the app count from `PLANS`.

| | Starter | Pro |
|---|---|---|
| Apps | 2 | 5 |
| Memory per app | 256 MB | 512 MB |
| CPU per app | 0.5 | 1 |
| Database per app | 250 MB | 2 GB |
| Code per app | 50 MB | 200 MB |
| Builds a day | 20 | 60 |
| Longest build | 10 minutes | 20 minutes |
| Editors per app | 1 | 5 |
| Selected people per app | 10 | 100 |
| Requests a month per app | 200,000 | 2,000,000 |
| Sleep when idle | after 60 minutes | never |
| Own domain | no | yes |
| Webhooks on public apps (Stripe and others) | yes | yes |
| Connectors and webhooks on sign-in apps (open paths) | no | yes |
| Built-in payments | no | yes |
| AI connector calls a minute | 60 | 120 |
| Log lines the AI can read | 100 | 500 |
| Support reply | 72 hours | 24 hours |
| Build queue | normal | goes first |
| "Built with" line | shown | off |

Change any of them on **/admin/limits** (kept in `DATA_DIR/limits.json`), or with the `PLAN_LIMITS` setting, for example `{"starter":{"memoryMb":384}}`. For Starter and Pro the number of apps comes from here, not from the number in `PLANS`. The price is whatever the plan's Stripe price says. People let in by `ALLOWED_EMAILS` or `ALLOWED_GOOGLE_DOMAINS`, and admins, are not on a plan: they keep `MAX_APPS_PER_USER` and `APP_MEMORY_LIMIT`, and none of this applies to them.

How each limit is enforced:

- **Apps**: creating one more is refused, on the website and through the connector.
- **Memory and CPU**: set on the app's container in Coolify. When a plan or its limits change, the service checks redeploy the owner's apps with the new values, one app per check.
- **Database**: over the allowance, the app's database login becomes read-only and the owner is emailed; under 90% of it, writable again.
- **Code**: the repo's size is read from GitHub about once an hour; over the allowance, the connector refuses saves that add files.
- **Builds a day**: builds App Factory starts (Redeploy, Retry, the connector's `deploy` and saves to `main`) are counted against the app's owner. A push made straight to GitHub isn't counted.
- **Longest build**: a build still running is cancelled in Coolify and the app marked failed.
- **Editors, selected people, public apps**: refused when the owner adds one too many.
- **Requests a month**: the gate counts every request to an app (pages, pictures and API calls alike). The owner is emailed at 80%; at 100% visitors get a "limit reached" page until the 1st, or until the owner moves up.
- **Sleep when idle**: an app nobody has asked for in that long is stopped, which frees its memory (an app that is asleep counts half towards capacity). The next visitor sees a "waking" page that reloads by itself while Coolify restarts the container from the image it already has, usually well under a minute; if that fails it is redeployed in full. Apps with open paths never sleep. Set it to `none` on /admin/limits to turn sleeping off.
- **Own domain**: the owner enters a domain on the app's card and points a CNAME at the app's App Factory address. The app's route then answers on both, with its own HTTPS certificate. Moving to a plan without it disconnects the domain; the app keeps its App Factory address.
- **Connectors and webhooks on sign-in apps**: a public app needs no open paths, because the gate lets every caller through, so webhooks reach it on every plan. For apps behind sign-in, opening paths is refused, and paths already open are closed, on a plan without them.
- **AI connector calls a minute**, **log lines**: applied in the connector.
- **Support reply**: shown on the plans, and on the dashboard beside a Help link when `SUPPORT_EMAIL` is set. A promise, not something App Factory enforces.

### The free plan

New accounts can start a free plan with no card: `FREE_DAYS` (default 7, 0 turns it off). It starts from a button on the plans page (a form, so a link on another site can't start someone's clock) and needs nothing from Stripe. While it runs, the **trial** limits apply, which are deliberately tight: 1 app, 192 MB memory, a quarter of a processor, a 20 MB database, 10 MB of code, 5 builds a day of up to 5 minutes, sleep after 15 idle minutes, 5,000 requests a month, 1 editor per app, no connectors, no own domain, and the last place in the build queue. Change them on /admin/limits like any plan. One free plan per Google account, and not for anyone who has had a plan. The capacity check runs before it starts, as for paid plans.

When the week ends the person stays signed in and their one app **stays online**, but **nothing can be changed**: the website refuses every change to apps (except removing the app), the connector refuses every tool that isn't a read (and new apps), and the service checks hold the app on its live version (review mode, locked) so a push straight to its repo can't go live. Upgrading lifts all of that within a few minutes. They are emailed to upgrade when the week ends and then every `FREE_NUDGE_DAYS` (default 3) days, at most `FREE_NUDGE_MAX` (default 6) times, with a link to stop the reminders. Emails need `RESEND_API_KEY`. Someone who has ever had a paid plan doesn't go back to the free one. Free plans that started as the older Stripe trial still run out as before.

### The build queue

Building is the heaviest thing the server does, so `MAX_CONCURRENT_BUILDS` (default 1) builds run at once and the rest show **Queued** until their turn, Pro before Starter. A build is also held back, for at most 10 minutes, while the server has less than `BUILD_MIN_FREE_MB` of memory free or less than `DISK_MIN_FREE_GB` of disk. The queue covers builds App Factory starts. Pushes made straight to GitHub are built by Coolify itself: set **Servers → your server → Concurrent builds** to 1 in Coolify so those queue too.

### Capacity

Memory is promised to apps by their limits. The server can promise `(its memory - CAPACITY_RESERVE_MB) x CAPACITY_OVERCOMMIT`: by default 1536 MB is kept back for Coolify, the proxy, the database server and one build, and the rest is promised 1.5 times over, because apps rarely use their whole limit at once. On a 4 GB server that is about 3.5 GB: 13 Starter apps, or 6 Pro apps. When it is full, or the disk is low, creating an app is refused and **choosing a plan is refused before Stripe is opened**, so nobody pays for an app there is no room to run. /admin/limits shows how full the server is. To add room, move to a bigger server (and raise nothing else), or raise `CAPACITY_OVERCOMMIT` if the apps turn out to use little.

App Factory can't see how much memory each app really uses, only its limit: Coolify's server metrics show actual use.

### When a plan ends

The person loses access at once, as before. `SUSPEND_AFTER_DAYS` (default 7) later their apps are **paused**: stopped in Coolify, with a "paused" page at their address. Nothing is deleted. A new plan starts them again within a few minutes. `0` never pauses. If the plans can't be read from Stripe's records, the checks stop rather than guess.

### The "Built with" line

Every app shows it, admins' and invited people's included, unless its owner's plan turns it off (Pro does). On those apps, a small grey line, `Built with https://AppFactory.Build` (the words after "Built with" are `BADGE_TEXT`), is added at the top of every page of the app, linking to the sales page with `?ref=app-<name>`. The app's code can't remove it, because it is added outside the app: the gate writes a second route for the app (`af--b-<app>.yml` in the proxy folder) that sends page loads, meaning `GET` requests that ask for `text/html`, through App Factory, which fetches the page from the app and adds the line (`src/badge.js`). API calls, pictures, scripts, form posts and web sockets go straight to the app as before. The sign-in gate runs in front of both routes. The service checks add or remove the route when the owner's plan changes.

The route's rule uses Traefik 3's `HeaderRegexp`. On a proxy that doesn't accept it the route is ignored: the app works, without the line.

## Get help, and requests

Every page (the sales page included) has a big **Get help** button at the bottom right. It opens a panel for four kinds of request: get help, report a bug, request a feature, and a custom factory (Enterprise; the Enterprise card's **Contact us** opens it too). Signed-in people choose which app it's about, and for help and bugs the panel first offers **Ask Claude** / **Ask ChatGPT**: it opens their AI with the problem written out, told to read the app's logs and fix it, and to send it on with `send_feedback` if the fault is in App Factory. Without scripts the button is a link to `/help`, a page with the same form. Visitors give an email; a hidden field and limits per address keep bots out.

Requests are kept in `DATA_DIR/tickets.json` and `SUPPORT_EMAIL` (else the first admin) is emailed about each new one. They are handled from an admin's AI through the connector:

- `list_requests`: open requests (or answered, closed, all), with counts.
- `get_request`: one in full, with the requester's plan and the state of the app it's about.
- `reply_request`: emails the reply to the customer and shows it under **Your requests** in their Get help panel; `close: true` marks it done; `note: true` is an internal note that's never sent.
- `update_request`: change its status.

Customers' own AIs can file requests too, with `send_feedback`. A customer's reply to a request opens it again.

## Who sees an app

With paid plans on, a customer's list (dashboard and connector) holds only apps they own, edit, or were added to by name. Other customers' apps, and their owners' addresses, aren't shown, even when an app is public or open to everyone who signs in: those still open for anyone with the link. Admins see every app. Without paid plans, colleagues see every app whose owner hasn't limited it.

## Sharing

Every live app has a **Share** button: on a phone it opens the phone's share sheet, elsewhere a panel with the link, Copy, WhatsApp, X, LinkedIn, Facebook and Email. The message carries the sharer's own link to the sales page (`?ref=u-<code>`), and the home page has a **Share AppFactory.build** button with the same link. A visitor's code is kept through sign-in and passed to Stripe with the checkout, and /admin/limits lists visits and plans bought for each code, including each app's "Built with" line.

## Claude and OpenAI

App Factory is an MCP server, so it works with any AI tool that takes MCP connectors. It is also where people start. The sales page, the plans page and the dashboard all show the same steps (`startCards` in `src/views.js`): **Claude** (a link that opens its Add connector dialog with the address filled in), **ChatGPT** (Developer mode, then Plugins → + → an MCP app with OAuth) and **Codex or Claude Code** (a command to paste).

**Connecting is the sign-up.** Someone new signs in with Google and sees one page: agree to the Terms, start the free plan (no card), and allow the AI. They go straight back to their chat, and the AI makes the app. Allow is a form with a CSRF token, so a link on another site can't start someone's week. Someone added to another person's app doesn't start a free plan by connecting.

**The AI does the upgrading.** When the free plan has ended or a plan's limit stops a tool, the answer tells the AI to stop and gives the plans that lift it, each with its price and link (`/billing/start?plan=…`). `upgrade_plan` gives the same on request. The AI can't charge anyone: the person pays on Stripe's page. Someone with no plan stays connected, but only `whoami`, `upgrade_plan` and `send_feedback` answer. Someone already paying is sent to change the subscription they have, not to a second Checkout; for that to open on the right plan, turn on switching plans in Stripe → Settings → Billing → Customer portal, with both prices listed.
 Each app has **Build with Claude** (opens Claude Code on the repo) and **Build it with OpenAI** (opens ChatGPT with a first message that tells it to use the connector). If `CONNECTOR_ALLOWED_HOSTS` is set, it must include `chatgpt.com` for ChatGPT to connect.

`MARKETING_HOST` (for example `appfactory.build`) shows the sales home page on that address; add the address to App Factory's domains in Coolify. Every price on it is read from Stripe; with no plans set it says plans are on their way.

## Version

Every page shows the version at the bottom, and so does the Admin page: the number from `package.json`, then the commit that is running, for example `0.2.0+8bc460c`. The commit comes from Coolify (`SOURCE_COMMIT`), so it says what is actually deployed.

Change the number in `package.json` with every change (`npm version patch --no-git-tag-version`, or `minor` for a new feature).

## Development

```
npm install
npm test      # end-to-end test against fake Google, GitHub and Coolify
npm start     # needs the variables in .env.example
```
