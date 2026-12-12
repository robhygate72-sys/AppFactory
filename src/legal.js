// The legal documents (legal/*.md) as web pages, and the acceptance every account holder
// gives before using AppFactory.
//
// The documents are plain markdown in the repo, written as a pack in Claude Docs. HyTech's
// details are settings (LEGAL_NAME, LEGAL_COMPANY_NUMBER, LEGAL_ADDRESS, SERVER_REGION,
// LEGAL_EMAIL_DOMAIN, TERMS_EFFECTIVE_DATE), filled in when a page is shown; one that is
// not set shows as "[to be confirmed]" and is listed on the Admin page.
//
// TERMS_VERSION changes when the documents change in a way people must agree to again:
// everyone is then asked once more, the next time they open App Factory.
import fs from 'node:fs';

export const TERMS_VERSION = '1.0';

// Order and titles as the pages list them. The address of each page is its key.
export const DOCS = [
  ['terms', 'Terms of Service'],
  ['acceptable-use', 'Acceptable Use Policy'],
  ['privacy', 'Privacy Policy'],
  ['data-processing', 'Data Processing Addendum'],
  ['domain-terms', 'Domain Name Terms'],
  ['security', 'Security Policy'],
  ['report', 'Reporting illegal content'],
];
export const isDoc = (slug) => DOCS.some(([s]) => s === slug);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const sources = new Map();
function source(slug) {
  if (!sources.has(slug)) sources.set(slug, fs.readFileSync(new URL(`../legal/${slug}.md`, import.meta.url), 'utf8'));
  return sources.get(slug);
}

// HyTech's details, from the settings. Missing ones are listed, so the Admin page can say.
export function legalDetails(cfg) {
  const domain = cfg.legalEmailDomain || cfg.marketingHost || cfg.appsDomain || 'example.com';
  const d = {
    legal_name: cfg.legalName,
    company_number: cfg.legalCompanyNumber,
    registered_office: cfg.legalAddress,
    // Until SERVER_REGION is set, the Privacy Policy says only what is certain.
    server_region: cfg.serverRegion || 'A DigitalOcean data centre',
    effective_date: cfg.termsEffectiveDate,
    domain,
  };
  const missing = [['LEGAL_NAME', d.legal_name], ['LEGAL_COMPANY_NUMBER', d.company_number], ['LEGAL_ADDRESS', d.registered_office], ['SERVER_REGION', cfg.serverRegion]].filter(([, v]) => !v).map(([k]) => k);
  return { ...d, missing };
}

// Inline markdown: escapes, then **bold**, *italic*, [links](url) and bare addresses.
function inline(text) {
  let s = esc(text);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g, (_, t, u) => `<a href="${u}">${t}</a>`);
  s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<i>$2</i>');
  return s;
}

// The markdown the documents use: headings, paragraphs, tables, numbered and bulleted lists
// (one level of nesting, by indent).
export function renderMarkdown(md) {
  const lines = md.replace(/\r/g, '').split('\n');
  const out = [];
  let i = 0;
  const item = (l) => /^(\s*)(\d+\.|-)\s+(.*)$/.exec(l);
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = /^(#{1,4})\s+(.*)$/.exec(l))) {
      const n = Math.min(m[1].length, 4);
      out.push(`<h${n}>${inline(m[2])}</h${n}>`);
      i++;
    } else if (l.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const [head, , ...body] = rows;
      out.push(`<div class="tbl"><table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (item(l)) {
      // A list, with items indented further forming a list inside the item above them.
      const block = [];
      while (i < lines.length && (item(lines[i]) || (lines[i].trim() && /^\s+/.test(lines[i])))) block.push(lines[i++]);
      const build = (rows, depth) => {
        const tag = /^\s*\d+\./.test(rows[0]) ? 'ol' : 'ul';
        let html = `<${tag}>`;
        let k = 0;
        while (k < rows.length) {
          const mm = item(rows[k]);
          const text = mm ? mm[3] : rows[k].trim();
          const own = mm ? mm[1].length : depth;
          k++;
          const kids = [];
          while (k < rows.length && (item(rows[k])?.[1].length ?? 0) > own) kids.push(rows[k++]);
          html += `<li>${inline(text)}${kids.length ? build(kids, own + 1) : ''}</li>`;
        }
        return `${html}</${tag}>`;
      };
      out.push(build(block, 0));
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#|\||\s*(\d+\.|-)\s)/.test(lines[i])) para.push(lines[i++]);
      out.push(`<p>${inline(para.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

// One document as HTML, with HyTech's details filled in.
export function renderDoc(slug, cfg) {
  const d = legalDetails(cfg);
  const md = source(slug).replace(/\{\{([a-z_]+)(?::([a-z]+))?\}\}/g, (_, key, user) => {
    if (key === 'email') return `${user}@${d.domain}`;
    return d[key] || '[to be confirmed]';
  });
  return renderMarkdown(md);
}

// Has this person agreed to the current documents?
export const hasAccepted = (person) => person?.terms?.version === TERMS_VERSION;

// security.txt (RFC 9116), for people reporting a vulnerability.
export function securityTxt(cfg, now = Date.now()) {
  const d = legalDetails(cfg);
  const site = cfg.marketingHost ? `https://${cfg.marketingHost}` : cfg.publicUrl;
  return `Contact: mailto:security@${d.domain}\nExpires: ${new Date(now + 365 * 24 * 3600 * 1000).toISOString().replace(/\.\d+Z$/, 'Z')}\nPolicy: ${site}/security\nPreferred-Languages: en\n`;
}
