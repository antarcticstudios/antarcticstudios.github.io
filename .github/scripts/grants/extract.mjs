// Turn a funder's web page into the few lines that matter for the grants list, without AI.
// Zero dependencies. Used by scrape.mjs.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: "'", lsquo: "'",
  rdquo: '"', ldquo: '"', ndash: '-', mdash: '-', hellip: '...', eacute: 'é', egrave: 'è', agrave: 'à',
  ccedil: 'ç', ecirc: 'ê', ocirc: 'ô', icirc: 'î', ucirc: 'û', acirc: 'â', Eacute: 'É' };
export const decode = s => s
  .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n))
  .replace(/&#x([\da-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? ' ');

/** The page's main content (<main> or role="main"), or the whole page if it has neither. */
export function mainPart(html) {
  const open = /<main\b[^>]*>|<(\w+)\b[^>]*\brole=["']main["'][^>]*>/i.exec(html);
  if (!open) return html;
  const tag = open[1] || 'main';
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = open.index + open[0].length;
  let depth = 1, m;
  while ((m = re.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (!depth) return html.slice(open.index, m.index);
  }
  return html.slice(open.index);
}

/** HTML to readable lines (one per paragraph, list item, table row or heading). */
export function toLines(html) {
  html = html.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|template|button)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/?(p|li|div|tr|br|dt|dd|section|article|ul|ol|table|h[1-6]|aside|blockquote|figure|details|summary)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');
  return decode(html).split('\n').map(s => s.replace(/\s+/g, ' ').replace(/^[\s|]+|[\s|]+$/g, '')).filter(Boolean);
}

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|' +
  'jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|' +
  'janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre';
const DATE = new RegExp(`\\b(${MONTHS})\\.?\\s+\\d{1,2}\\b|\\b\\d{1,2}(er)?\\s+(${MONTHS})\\b|\\b20\\d\\d-\\d\\d-\\d\\d\\b`, 'i');
const MONEY = /\$\s?\d|\d[\d\s,.]*\s?\$/;
const STATUS = /\b(deadline|date limite|closed|now open|not accepting|no longer|discontinued|suspended|paused|cancell?ed|replaced|retired|rolling|year-round|ongoing intake|en continu|fermé|annulé)\b/i;
// Lines that change without the program changing.
const NOISE = /\b(last (updated|modified|reviewed)|date modified|published|posted on|mis à jour|copyright|©|cookie)\b/i;

/**
 * The facts on a program page: every line with a date, a dollar amount or an intake status.
 * These are what a person needs to see when a page changes, and comparing them month to month
 * ignores layout, menus and rewording elsewhere on the page.
 */
export function facts(html) {
  const out = [];
  const lines = toLines(mainPart(html));
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    // A label on its own line ("Application deadline:", "Deadline") belongs with the next line.
    if (line.length <= 40 && (line.endsWith(':') || STATUS.test(line)) && i + 1 < lines.length && lines[i + 1].length <= 200) {
      line = line.replace(/:?$/, ': ') + lines[++i];
    }
    if (line.length > 400 || NOISE.test(line)) continue;
    if (!(DATE.test(line) || MONEY.test(line) || STATUS.test(line))) continue;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/**
 * Program links on a funder's list page. `match` is a regex the link's path must match;
 * `exclude` drops some of those. Returns [{ url, text }] with absolute https URLs, no #hash.
 */
export function links(html, pageUrl, { match, exclude } = {}) {
  const base = new URL(pageUrl);
  const keep = match ? new RegExp(match, 'i') : null;
  const skip = exclude ? new RegExp(exclude, 'i') : null;
  const out = new Map();
  for (const m of mainPart(html).matchAll(/<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let u;
    try { u = new URL(decode(m[1]), base); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname !== base.hostname) continue;
    u.protocol = 'https:'; u.hash = '';
    const url = u.href.replace(/\/$/, '');
    if (url === pageUrl.replace(/\/$/, '')) continue;
    if (keep && !keep.test(u.pathname + u.search)) continue;
    if (skip && skip.test(u.pathname + u.search)) continue;
    const text = decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!out.has(url) || (!out.get(url).text && text)) out.set(url, { url, text: text.slice(0, 160) });
  }
  return [...out.values()];
}

const DOC = /\.(pdf|docx?|xlsx?)$/i;
export const isDoc = url => DOC.test(new URL(url).pathname);

/**
 * Documents a program page links to (guidelines, forms), as "Document: <file name>" lines.
 * Funders put the year in these names (Guidelines_2627.pdf), so a new one means new rules.
 */
export function docs(html, pageUrl) {
  return links(html, pageUrl).filter(l => isDoc(l.url))
    .map(l => 'Document: ' + decodeURIComponent(new URL(l.url).pathname.split('/').pop()));
}
