# Security Policy

*Version 1.0, effective {{effective_date}}.*

### How AppFactory protects apps and data

- **Encryption in transit.** Every app and AppFactory itself are served only over HTTPS.
- **Sign-in gate.** Unless an owner makes an app public, every request passes AppFactory's sign-in check before it reaches the app. App code cannot switch this off.
- **Separation.** Each app runs in its own container with its own memory and CPU limits, and its own database with its own password.
- **Secrets.** App settings such as API keys are stored outside the code and are never shown back through AppFactory or the AI connector.
- **Backups.** Shared-storage databases are backed up nightly.
- **Least access.** Only HyTech's named administrators can reach the servers. Every administrator look inside an app is logged.
- **Updates.** Servers and software are kept patched; security fixes are applied promptly.
- **Monitoring.** Service checks run every few minutes, and logs are kept for 90 days to investigate incidents.
- **Payments.** Card data is handled only by Stripe. HyTech never sees or stores card numbers.

### What you are responsible for

- The security of Your App's code, including code your AI tool writes.
- Choosing who can open and edit Your App, and removing people who no longer need access.
- Keeping your Google, GitHub and AI accounts secure, with two-step sign-in turned on.
- Keeping secrets in settings, not in code, and turning on paths open without sign-in only when your app checks callers itself.

### Incidents

If HyTech finds a security incident affecting customer data, we will contain it, investigate it, and tell affected customers without undue delay, as the Data Processing Addendum sets out. Where HyTech is the controller, we notify the Information Commissioner's Office within 72 hours when the law requires it.

### Reporting a vulnerability

Email {{email:security}}. Please include what you found, how to reproduce it, and its likely impact.

- We acknowledge reports within 3 working days and aim to fix serious issues within 30 days.
- If you act in good faith under these rules, we won't take legal action against you for your research.
- **In scope:** appfactory.build, factory.appfactory.build, and the AppFactory platform.
- **Out of scope:** apps built by customers (report those to their owner, or through Reporting illegal content if they are abusive), and third-party services such as Stripe, Cloudflare and Google.
- **Don't:** access or change other people's data beyond what proves the issue, run denial-of-service or load tests, use social engineering, or make the issue public before we have fixed it.

This is also published at appfactory.build/.well-known/security.txt.
