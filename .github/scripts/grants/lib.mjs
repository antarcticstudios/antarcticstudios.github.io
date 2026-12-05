// Shared code for the artist grants list (antarcticstudios.ca/grants).
// Used by scrape.mjs (the monthly check, GitHub Actions), editor/tools/update-grants.mjs (Claude,
// local) and the site editor's server (review queue). Zero dependencies.
//
// Files:
//   _src/grants.json          the approved list the page is built from:
//                             { updated, grants: [entry], rejected: [{ key, name, date }] }
//   _src/grants-pending.json  suggestions from the latest check, waiting for review:
//                             { generated, source, notes, checkedIds, unconfirmed, failed, changes }
//                             change types: add, update, remove (full entries) and page (the
//                             funder's page changed: { added, removed } lines for a person to read)
//   _src/grants-snapshots.json what scrape.mjs saw on each page last time, to compare against
// Research output is untrusted (it comes from the web), so every entry goes through cleanEntry()
// before it is stored, and build.js HTML-escapes everything again when it renders the page.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_DIR = path.join(HERE, '..', '..', '..');
export const GRANTS_JSON = path.join(SITE_DIR, '_src', 'grants.json');
export const PENDING_JSON = path.join(SITE_DIR, '_src', 'grants-pending.json');
export const SNAPSHOTS_JSON = path.join(SITE_DIR, '_src', 'grants-snapshots.json');
export const RULES_MD = path.join(HERE, 'rules.md');
export const SOURCES_JSON = path.join(HERE, 'sources.json');

export const CATEGORIES = ['Recording', 'Touring & Live', 'Marketing & Release', 'Creation & Development',
  'Professional Development', 'Multiple uses'];
export const REGIONS = ['National', 'British Columbia', 'Alberta', 'Saskatchewan', 'Manitoba', 'Ontario',
  'Quebec', 'New Brunswick', 'Nova Scotia', 'Prince Edward Island', 'Newfoundland and Labrador',
  'Yukon', 'Northwest Territories', 'Nunavut'];
export const FIELDS = { // field: max length
  id: 80, name: 160, funder: 120, region: 40, local: 60, category: 40, forWho: 600,
  amount: 260, deadline: 300, howToApply: 900, url: 400, lastChecked: 10,
};
export const REQUIRED = ['id', 'name', 'funder', 'region', 'category', 'forWho', 'howToApply', 'url'];
// Fields shown on the page; a difference in any of these is a change that needs review.
export const COMPARED = ['name', 'funder', 'region', 'local', 'category', 'forWho', 'amount', 'deadline', 'howToApply', 'url'];
export const FIELD_LABELS = {
  name: 'Name', funder: 'Funder', region: 'Region', local: 'City/area', category: 'Category',
  forWho: "Who it's for", amount: 'Amount', deadline: 'Deadline', howToApply: 'How to apply', url: 'Link',
};
export const REJECT_DAYS = 180; // a rejected suggestion is not made again for this long

export const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time

// ---------- reading & writing ----------
export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw new Error(`${path.basename(file)} is not valid JSON: ${e.message}`);
  }
}
export const readApproved = () => {
  const d = readJson(GRANTS_JSON, {});
  return { updated: d.updated || '', grants: d.grants || [], rejected: d.rejected || [] };
};
export function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

// ---------- validation ----------
/**
 * The site's voice uses no em or en dashes, so rewrite them:
 *   "$1,000 – $5,000"            → "$1,000 to $5,000"
 *   "(April 1 — confirm in Nova)" → "(April 1; confirm in Nova)"
 *   "Varies — the maximum is…"    → "Varies. The maximum is…"
 *   "Arts Touring – Individuals"  → "Arts Touring: Individuals" (", " if the rest has a colon)
 */
export function dedash(s) {
  s = s.replace(/(\d[^\s–—]*)\s*[–—]\s*(\$?\d)/g, '$1 to $2');
  let prev;
  do { prev = s; s = s.replace(/\(([^()]*?)\s+[–—]\s+([^()]*)\)/g, '($1; $2)'); } while (s !== prev);
  s = s.replace(/\s+[–—]\s+([a-z])/g, (m, c) => '. ' + c.toUpperCase());
  s = s.replace(/\s+[–—]\s+(?=(.*))/g, (m, rest) => (rest.includes(':') ? ', ' : ': '));
  return s.replace(/[–—]/g, '-');
}

export function cleanEntry(g) {
  const problems = [];
  if (!g || typeof g !== 'object' || Array.isArray(g)) return { problems: ['not an object'] };
  const out = {};
  for (const [f, max] of Object.entries(FIELDS)) {
    let v = g[f] == null ? '' : g[f];
    if (typeof v !== 'string') { problems.push(`${f} is not text`); continue; }
    v = dedash(v.replace(/\s+/g, ' ').trim());
    if (v.length > max) problems.push(`${f} is too long (${v.length} > ${max})`);
    if (/[<>]/.test(v)) problems.push(`${f} contains HTML`);
    out[f] = v;
  }
  for (const f of REQUIRED) if (!out[f]) problems.push(`missing ${f}`);
  if (out.id && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(out.id)) problems.push('id is not kebab-case');
  if (out.url && !/^https:\/\/[^\s"'<>]+$/.test(out.url)) problems.push('link is not a plain https:// address');
  if (out.region && !REGIONS.includes(out.region)) problems.push(`unknown region "${out.region}"`);
  if (out.category && !CATEGORIES.includes(out.category)) problems.push(`unknown category "${out.category}"`);
  if (out.lastChecked && !/^\d{4}-\d{2}-\d{2}$/.test(out.lastChecked)) out.lastChecked = '';
  return { entry: out, problems };
}

/** Clean a list; returns the good entries and a description of each dropped one. */
export function validateList(list) {
  const kept = [], dropped = [];
  const seen = new Set();
  for (const g of Array.isArray(list) ? list : []) {
    const { entry, problems } = cleanEntry(g);
    if (entry && seen.has(entry.id)) problems.push('duplicate id');
    if (problems.length) { dropped.push(`"${(g && (g.name || g.id)) || '?'}": ${problems.join('; ')}`); continue; }
    seen.add(entry.id);
    kept.push(entry);
  }
  return { kept, dropped };
}

export function sortList(list) {
  const ri = r => REGIONS.indexOf(r);
  return list.sort((a, b) => ri(a.region) - ri(b.region) || a.funder.localeCompare(b.funder) || a.name.localeCompare(b.name));
}

// ---------- comparing ----------
// Rewording noise ("Up to $5,000." vs "up to $5,000") is not a change.
const norm = s => String(s || '').toLowerCase().replace(/https?:\/\//, '').replace(/\/+$/, '').replace(/[^a-z0-9$%]+/g, ' ').trim();
export const sameValue = (a, b) => norm(a) === norm(b);
export const sameUrl = (a, b) => norm(a) === norm(b);

function hash(s) { // FNV-1a, enough to tell two suggested edits apart
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** Is this entry already on the list (same id, same link, or same name from the same funder)? */
export function findExisting(list, g) {
  return list.find(o => o.id === g.id) ||
    list.find(o => sameUrl(o.url, g.url) && sameValue(o.name, g.name)) ||
    list.find(o => sameValue(o.name, g.name) && sameValue(o.funder, g.funder));
}

/**
 * Turn research results into reviewable changes against the approved list.
 *   proposed: entries the research confirmed or found (cleaned)
 *   removals: [{ id, reason }] programs the research says are gone
 * Suggestions the owner rejected in the last REJECT_DAYS are left out.
 */
export function computeChanges(approved, proposed, removals, rejected = []) {
  const cutoff = Date.now() - REJECT_DAYS * 864e5;
  const rejectedKeys = new Set(rejected.filter(r => Date.parse(r.date) >= cutoff).map(r => r.key));
  const changes = [];
  const touched = new Set();
  for (const g of proposed) {
    const old = findExisting(approved, g);
    if (!old) {
      const key = 'add:' + g.id;
      if (!rejectedKeys.has(key) && !changes.some(c => c.key === key)) changes.push({ key, type: 'add', id: g.id, grant: g });
      continue;
    }
    if (touched.has(old.id)) continue;
    touched.add(old.id);
    const fields = COMPARED.filter(f => !sameValue(old[f], g[f]));
    if (!fields.length) continue;
    const key = 'update:' + old.id + ':' + hash(JSON.stringify(fields.map(f => norm(g[f]))));
    if (rejectedKeys.has(key)) continue;
    changes.push({ key, type: 'update', id: old.id, fields, before: old, grant: { ...g, id: old.id } });
  }
  for (const r of removals) {
    const old = approved.find(o => o.id === r.id);
    if (!old || touched.has(old.id)) continue;
    const key = 'remove:' + old.id;
    if (rejectedKeys.has(key)) continue;
    changes.push({ key, type: 'remove', id: old.id, before: old, reason: String(r.reason || '').slice(0, 400) });
  }
  return changes;
}

/** Plain-text summary of a pending review, for the terminal and the email. */
export function describeChanges(pending, approvedCount) {
  const { changes } = pending;
  const n = t => changes.filter(c => c.type === t).length;
  const lines = [];
  const subject = changes.length
    ? `Grants check: ${n('add')} new, ${n('update') + n('page')} changed, ${n('remove')} removed (please review)`
    : 'Grants check: no changes';
  lines.push(`The ${pending.source} grants check on ${pending.generated} looked at ${approvedCount} listed programs ` +
    `and the funders' lists of programs.`, '');
  if (!changes.length) lines.push('Nothing on the list needs changing.', '');
  for (const [type, title] of [['add', 'NEW PROGRAMS'], ['page', 'PAGES THAT CHANGED'], ['update', 'CHANGED'],
    ['remove', 'SUGGESTED FOR REMOVAL']]) {
    const list = changes.filter(c => c.type === type);
    if (!list.length) continue;
    lines.push(`${title} (${list.length})`);
    for (const c of list) {
      const g = c.grant || c.before;
      lines.push(`  • ${g.name} (${g.funder}, ${g.region})`);
      if (type === 'add' && c.facts) {
        lines.push(`      ${g.url}`);
        for (const f of c.facts.slice(0, 4)) lines.push(`      > ${f}`);
      } else if (type === 'add') lines.push(`      ${g.amount || 'Varies'} · Deadline: ${g.deadline || 'see page'}`, `      ${g.url}`);
      if (type === 'page') {
        for (const l of c.removed) lines.push(`      - ${l}`);
        for (const l of c.added) lines.push(`      + ${l}`);
        lines.push(`      ${c.before.url}`);
      }
      if (type === 'update') {
        for (const f of c.fields) {
          if (['forWho', 'howToApply'].includes(f)) lines.push(`      ${FIELD_LABELS[f]}: reworded`);
          else lines.push(`      ${FIELD_LABELS[f]}: "${c.before[f]}" → "${c.grant[f]}"`);
        }
      }
      if (type === 'remove') lines.push(`      Why: ${c.reason || 'not given'}`);
    }
    lines.push('');
  }
  if (pending.unconfirmed && pending.unconfirmed.length) {
    lines.push(`CHECK THESE BY HAND (${pending.unconfirmed.length}): the check couldn't read them`);
    for (const u of pending.unconfirmed) lines.push(`  • ${u.name} (${u.funder})${u.why ? ': ' + u.why : ''}${u.url ? '\n      ' + u.url : ''}`);
    lines.push('');
  }
  if (pending.failed && pending.failed.length) {
    lines.push(`FAILED (${pending.failed.length}): these will be tried again next time`);
    for (const f of pending.failed) lines.push(`  • ${f}`);
    lines.push('');
  }
  if (pending.linkProblems && pending.linkProblems.length) {
    lines.push(`LINKS THAT DIDN'T OPEN (${pending.linkProblems.length})`);
    for (const l of pending.linkProblems) lines.push(`  • ${l}`);
    lines.push('');
  }
  if (pending.notes) lines.push('NOTES', pending.notes.replace(/^/gm, '  '), '');
  return { subject, text: lines.join('\n') };
}

// ---------- research helpers ----------
/** Pull the first JSON object out of a model's reply (bare, or in a ```json block). */
export function extractJson(text) {
  text = String(text || '');
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidates = [fenced && fenced[1], text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)];
  for (const c of candidates) {
    if (!c) continue;
    try { return JSON.parse(c); } catch {}
  }
  return null;
}

/** Fill {{TODAY}}, {{YEAR}}, {{CATEGORIES}}, {{REGIONS}} in a brief. */
export function fillBrief(text, extra = {}) {
  const vars = {
    TODAY: today(), YEAR: today().slice(0, 4),
    CATEGORIES: CATEGORIES.map(c => '`' + c + '`').join(', '),
    REGIONS: REGIONS.map(c => '`' + c + '`').join(', '),
    ...extra,
  };
  return text.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/** Open every link; returns descriptions of the ones that failed. */
export async function checkLinks(list, log = () => {}) {
  const bad = [];
  const queue = [...list];
  async function worker() {
    while (queue.length) {
      const g = queue.shift();
      let status = 0, note = '';
      for (const method of ['HEAD', 'GET']) {
        try {
          const res = await fetch(g.url, {
            method, redirect: 'follow', signal: AbortSignal.timeout(20000),
            headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) grants-link-check', accept: 'text/html,*/*' },
          });
          status = res.status;
          if (res.body) await res.body.cancel().catch(() => {});
          if (status < 400) break;
        } catch (e) { note = e.name === 'TimeoutError' ? 'timed out' : (e.cause && e.cause.code) || e.message; }
      }
      if (!status || status >= 400) {
        const why = status ? `HTTP ${status}` : note;
        const hint = /HTTP (401|403|429)/.test(why) ? ' (the site blocks automated checks; probably fine)' :
          /HTTP (404|410)/.test(why) ? ' (page is gone)' : '';
        bad.push(`${g.name} (${g.funder}): ${why}${hint} ${g.url}`);
        log(`  ⚠ ${g.name} (${g.funder}): ${why}${hint}\n      ${g.url}`);
      }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  return bad;
}
