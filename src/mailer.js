// Emails to people an owner adds to an app: what they've been given and how to start.
// Sent through Resend's HTTPS API (DigitalOcean blocks outgoing SMTP). With no
// RESEND_API_KEY nothing is sent, and the website tells the owner to pass the link on.

import { claudeAddLink } from './views.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const PER_DAY = 25; // invitations one person can send a day (admins: no limit)

export function createMailer({ cfg, fetchImpl = fetch, log = console, now = () => Date.now() }) {
  const enabled = () => !!cfg.resendApiKey;
  const from = () => cfg.emailFrom || `${cfg.orgName || 'App Factory'} <hello@${cfg.marketingHost || cfg.appsDomain}>`;
  const site = () => (cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl);
  const sent = new Map(); // sender -> times sent in the last day

  function allowance(by) {
    if (by.isAdmin) return Infinity;
    const day = now() - 24 * 3600 * 1000;
    const times = (sent.get(by.email) || []).filter((t) => t > day);
    sent.set(by.email, times);
    return PER_DAY - times.length;
  }

  // A line is a string, or parts: strings and { label, url } buttons-as-links. A list is
  // { bullets: [...] } or an array (numbered).
  const asText = (l) => [l].flat().map((p) => (typeof p === 'string' ? p : `${p.label}: ${p.url}\n`)).join('');
  const asHtml = (l) => [l].flat().map((p) => (typeof p === 'string' ? link(p) : `<a href="${esc(p.url)}" style="color:#0B5CAD;font-weight:600">${esc(p.label)}</a><br>`)).join('');
  // Plain text with its web addresses made clickable.
  const link = (s) => esc(s).replace(/https:\/\/[^\s<]+[^\s<.,)]/g, (u) => `<a href="${u}" style="color:#0B5CAD">${u}</a>`);

  async function send({ to, subject, lines, replyTo }) {
    const text = lines.map((l) => {
      if (Array.isArray(l)) return l.map((x, i) => `${i + 1}. ${asText(x)}`).join('\n');
      if (l.bullets) return l.bullets.map((x) => `- ${asText(x)}`).join('\n');
      return asText(l);
    }).join('\n\n');
    const items = (xs) => xs.map((x) => `<li style="margin-bottom:10px">${asHtml(x)}</li>`).join('');
    const html = `<div style="font:15px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0E1A2B;max-width:560px">${lines
      .map((l) => (Array.isArray(l) ? `<ol>${items(l)}</ol>` : l.bullets ? `<ul>${items(l.bullets)}</ul>` : `<p>${asHtml(l)}</p>`))
      .join('')}</div>`;
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.resendApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: from(), to: [to], subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
    });
    if (!res.ok) throw new Error(`email service answered ${res.status}`);
  }

  const who = (by) => (by.name && by.name !== by.email ? `${by.name} (${by.email})` : by.email);
  const pitch = () => `Want apps of your own? Describe what you need and your AI (Claude or ChatGPT) builds it, with its own web address and sign-in. See the plans at ${site()}`;

  const messages = {
    editor: (app, to, by) => ({
      subject: `${by.name || by.email} added you as an editor of ${app.name}`,
      lines: [
        `Hi,`,
        `${who(by)} has added you as an editor of ${app.name} on ${cfg.orgName}. That means you can change it with your AI: Claude, or ChatGPT from OpenAI.`,
        `The app: https://${app.slug}.${cfg.appsDomain}`,
        `To start, pick your AI. Signing in with Google as ${to} is all the sign-up you need.`,
        {
          bullets: [
            [{ label: 'Add to Claude', url: claudeAddLink(cfg) }, `Tap Add, then Connect. Sign in with Google and tap Allow.`],
            [{ label: 'Open ChatGPT', url: 'https://chatgpt.com/plugins' }, `Needs a paid ChatGPT plan. First time only, turn on Developer mode in Settings → Security and login. Then tap +, create an MCP app, choose OAuth and paste ${cfg.publicUrl}/mcp. Sign in with Google and tap Allow.`],
          ],
        },
        `Then ask your AI to change ${app.name}, for example: "In ${app.slug}, add a search box".`,
        `As an editor you can change ${app.name}, but you can't create apps of your own.`,
        pitch(),
        `Questions about ${app.name}? Reply to this email to reach ${by.name || by.email}.`,
      ],
    }),
    viewer: (app, to, by) => ({
      subject: `${by.name || by.email} shared ${app.name} with you`,
      lines: [
        `Hi,`,
        `${who(by)} has shared ${app.name} with you.`,
        `Open it at https://${app.slug}.${cfg.appsDomain} and sign in with Google, using this address (${to}).`,
        pitch(),
        `Questions about ${app.name}? Reply to this email to reach ${by.name || by.email}.`,
      ],
    }),
  };

  return {
    enabled,
    // A notice to an app's owner from the service checks (paused, database full).
    async notify(to, subject, lines) {
      if (!enabled()) return false;
      await send({ to, subject, lines: ['Hi,', ...lines, `${cfg.orgName}`] });
      log.info?.(`[mail] notice "${subject}" sent to ${to}`);
      return true;
    },
    // Tell each newly added person. Never throws: returns { sent: [], notSent: [] } so
    // the owner can be told who still needs the link.
    // A warning to the operator (src/alerts.js).
    alert: ({ to, subject, lines }) => send({ to, subject, lines }),
    async invite(kind, app, emails, by) {
      const out = { sent: [], notSent: [] };
      for (const to of emails) {
        if (!enabled() || allowance(by) <= 0) {
          out.notSent.push(to);
          continue;
        }
        try {
          await send({ to, replyTo: by.email, ...messages[kind](app, to, by) });
          sent.get(by.email)?.push(now()) ?? sent.set(by.email, [now()]);
          out.sent.push(to);
          log.info?.(`[mail] ${kind} invite for ${app.slug} sent to ${to}`);
        } catch (e) {
          log.error?.(`[mail] ${kind} invite for ${app.slug} to ${to} failed: ${e.message}`);
          out.notSent.push(to);
        }
      }
      return out;
    },
  };
}
