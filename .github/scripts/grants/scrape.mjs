#!/usr/bin/env node
/*
 * Monthly grants check for antarcticstudios.ca/grants. No AI and no API keys: it reads the
 * funders' own pages and compares them with what it saw last time.
 *
 *   node .github/scripts/grants/scrape.mjs
 *
 * - Every program on the list: its page is read and the lines with a date, a dollar amount or an
 *   intake status ("closed", "deadline"...) are kept, plus the documents it links to. If those
 *   changed since last time, a "page changed" suggestion shows the old and new lines.
 *   A page that is gone (404) is suggested for removal.
 * - Every funder in sources.json: its list of programs is read, and a link that wasn't there
 *   last time is suggested as a new program, with what its page says about dates and money.
 *
 * Suggestions go to _src/grants-pending.json (nothing on the live list changes) and the owner
 * reviews them in the site editor. What it saw is kept in _src/grants-snapshots.json; the first
 * run only records it. Sites whose robots.txt asks automated tools to stay away are not read,
 * and are listed for checking by hand.
 *
 * Env: GRANTS_SUMMARY_FILE  if set, the email subject + text are written here as JSON (mail.mjs)
 */

import * as lib from './lib.mjs';
import { facts, links, docs, isDoc, toLines, mainPart, decode } from './extract.mjs';

const UA = 'antarcticstudios.ca grants checker (+https://antarcticstudios.ca/grants)';
const UA_TOKEN = 'antarcticstudios';
const GAP_MS = 1500; // pause between two requests to the same site
const log = (...a) => console.log(...a);
const TODAY = lib.today();

// ---------- polite fetching ----------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hostChain = new Map(); // one request at a time per site
function queued(host, fn) {
  const run = (hostChain.get(host) || Promise.resolve()).then(fn).finally(() => sleep(GAP_MS));
  hostChain.set(host, run.catch(() => {}));
  return run;
}

async function rawGet(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await queued(new URL(url).host, () => fetch(url, {
        redirect: 'follow', signal: AbortSignal.timeout(30000),
        headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml,*/*' },
      }).then(async r => ({ status: r.status, url: r.url, body: await r.text() })));
      if (res.status >= 500 && attempt < 2) continue;
      return res;
    } catch (e) {
      if (attempt < 2) continue;
      return { error: e.name === 'TimeoutError' ? 'timed out' : (e.cause && e.cause.code) || e.message };
    }
  }
}

// robots.txt: the rules for our user agent, or for everyone. Longest matching rule wins.
const robots = new Map();
function robotsRules(txt) {
  const groups = [];
  let cur = null, lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) groups.push(cur = { agents: [], rules: [] });
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === 'allow' || key === 'disallow') && val) cur.rules.push({ allow: key === 'allow', path: val });
    }
  }
  const mine = groups.find(g => g.agents.some(a => a !== '*' && UA_TOKEN.includes(a)));
  return (mine || groups.find(g => g.agents.includes('*')) || { rules: [] }).rules;
}
async function allowed(url) {
  const u = new URL(url);
  if (!robots.has(u.origin)) {
    robots.set(u.origin, rawGet(u.origin + '/robots.txt').then(r =>
      r.status === 200 && !/<html/i.test(r.body.slice(0, 500)) ? robotsRules(r.body) : []));
  }
  const rules = await robots.get(u.origin);
  const target = u.pathname + u.search;
  let best = null;
  for (const r of rules) {
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(target) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return !best || best.allow;
}

/** Read a page once per run: { html, url } or { gone, why } or { problem, why }. */
// Bot-check pages some sites serve with a normal 200 status instead of the real page.
const BOT_CHECK = /pardon our interruption|made us think you were a bot|verify (that )?you are (a )?human|checking your browser|just a moment\.\.\.|enable javascript and cookies to continue|access denied/i;
const pages = new Map();
function page(url) {
  if (!pages.has(url)) pages.set(url, (async () => {
    if (!(await allowed(url))) return { problem: true, why: "the site asks automated tools not to visit (robots.txt)" };
    const r = await rawGet(url);
    if (r.error) return { problem: true, why: r.error };
    if (r.status === 404 || r.status === 410) return { gone: true, why: `the page is gone (HTTP ${r.status})` };
    if (r.status >= 400) return { problem: true, why: `HTTP ${r.status}` + (r.status === 403 ? ' (the site blocks automated tools)' : '') };
    const text = toLines(mainPart(r.body)).join(' ');
    if (BOT_CHECK.test(text.slice(0, 2000))) return { problem: true, why: 'the site showed a "are you a bot?" check instead of the page' };
    if (text.length < 300) return { problem: true, why: 'the page only loads in a browser' };
    return { html: r.body, url: r.url };
  })());
  return pages.get(url);
}

const title = html => {
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(mainPart(html)) || /<title>([\s\S]*?)<\/title>/i.exec(html);
  let t = h1 ? decode(h1[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  if (t === t.toUpperCase()) t = t.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
  return t;
};
const slug = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
const plainUrl = u => u.replace(/^https?:\/\//, '').replace(/\/$/, '').toLowerCase();

// ---------- the check ----------
async function main() {
  const approved = lib.readApproved();
  const sources = lib.readJson(lib.SOURCES_JSON);
  const snap = lib.readJson(lib.SNAPSHOTS_JSON, { pages: {}, lists: {} });
  const firstRun = !Object.keys(snap.pages).length;
  const rejected = new Set(approved.rejected
    .filter(r => Date.parse(r.date) >= Date.now() - lib.REJECT_DAYS * 864e5).map(r => r.key));
  const changes = [], unconfirmed = [], failed = [], checkedIds = [];
  const listedUrls = new Set(approved.grants.map(g => plainUrl(g.url)));

  log(`Reading the pages of ${approved.grants.length} programs…`);
  const newPages = {};
  await Promise.all(approved.grants.map(async g => {
    const r = await page(g.url);
    if (r.gone) {
      if (!rejected.has('remove:' + g.id)) changes.push({ key: 'remove:' + g.id, type: 'remove', id: g.id, before: g, reason: `The program page is gone ${r.why.replace('the page is gone ', '')}. Check the funder's site for a new address before removing it.` });
      log(`  ✖ ${g.name}: ${r.why}`);
      return;
    }
    if (r.problem) {
      unconfirmed.push({ id: g.id, name: g.name, funder: g.funder, url: g.url, why: r.why });
      if (snap.pages[g.id]) newPages[g.id] = snap.pages[g.id]; // keep what we saw last time
      log(`  ? ${g.name}: ${r.why}`);
      return;
    }
    const now = [...facts(r.html), ...docs(r.html, r.url)];
    const before = snap.pages[g.id];
    if (!now.length && before && before.lines.length) { // more likely a broken page than a program with no dates or money
      unconfirmed.push({ id: g.id, name: g.name, funder: g.funder, url: g.url, why: 'the page came back without any dates or amounts' });
      newPages[g.id] = before;
      log(`  ? ${g.name}: page came back empty`);
      return;
    }
    newPages[g.id] = { url: g.url, lines: now, checked: TODAY };
    checkedIds.push(g.id);
    if (!before || before.url !== g.url) return; // first look at this page: just remember it
    const added = now.filter(l => !before.lines.includes(l));
    const removed = before.lines.filter(l => !now.includes(l));
    if (added.length || removed.length) {
      changes.push({ key: 'page:' + g.id + ':' + TODAY, type: 'page', id: g.id, before: g, added, removed });
      log(`  ≠ ${g.name}: ${added.length} lines new, ${removed.length} gone`);
    }
  }));

  log(`\nReading the lists of programs of ${sources.funders.length} funders…`);
  const newLists = {};
  await Promise.all(sources.funders.map(async f => {
    const lists = [...(f.pages || []), ...(f.sitemap ? [f.sitemap] : [])];
    if (!lists.length) return;
    const before = snap.lists[f.funder];
    const found = new Map();
    let anyRead = false, allRead = true;
    for (const url of lists) {
      const r = await page(url);
      if (!r.html) { failed.push(`${f.funder}, list of programs: ${r.why} (${url})`); allRead = false; continue; }
      anyRead = true;
      const got = url === f.sitemap
        ? [...r.html.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => ({ url: decode(m[1]).replace(/\/$/, ''), text: '' }))
          .filter(l => { try { return new RegExp(f.match || '.', 'i').test(decodeURI(new URL(l.url).pathname)); } catch { return false; } })
        : links(r.html, r.url, { match: f.match, exclude: f.exclude }).filter(l => !isDoc(l.url));
      for (const l of got) if (!found.has(l.url)) found.set(l.url, l);
    }
    if (!anyRead) { if (before) newLists[f.funder] = before; return; }
    const seen = new Set([...(before ? before.links : []), ...found.keys()]);
    // Links only count as new against a list that was read in full; until then, just remember.
    const complete = allRead || !!(before && before.complete);
    newLists[f.funder] = { links: [...seen].sort(), checked: TODAY, complete };
    if (!before || !before.complete) return;
    for (const l of found.values()) {
      if (before.links.includes(l.url) || listedUrls.has(plainUrl(l.url))) continue;
      const key = 'add:' + slug(plainUrl(l.url));
      if (rejected.has(key)) continue;
      const p = await page(l.url);
      const name = (p.html && title(p.html)) || l.text || l.url;
      changes.push({
        key, type: 'add', id: slug(f.funder + ' ' + name), incomplete: true,
        grant: { id: slug(f.funder + ' ' + name), name, funder: f.funder, region: f.region, local: f.local || '',
          category: '', forWho: '', amount: '', deadline: '', howToApply: '', url: l.url, lastChecked: '' },
        facts: p.html ? facts(p.html).slice(0, 15) : [`(couldn't read the page: ${p.why})`],
      });
      log(`  + ${f.funder}: ${name}\n      ${l.url}`);
    }
  }));

  // Suggestions from last time that haven't been reviewed yet stay in the queue.
  const prev = lib.readJson(lib.PENDING_JSON, null);
  const ids = new Set(approved.grants.map(g => g.id));
  for (const c of (prev && prev.changes) || []) {
    if (c.type === 'add' ? listedUrls.has(plainUrl(c.grant.url)) : !ids.has(c.id)) continue; // dealt with by hand
    const same = changes.find(n => n.type === c.type && (c.type === 'add' ? n.key === c.key : n.id === c.id));
    if (!same) { changes.push(c); continue; }
    if (c.type === 'page') { // fold the older change into this one
      same.removed = [...c.removed, ...same.removed.filter(l => !c.added.includes(l))];
      same.added = [...c.added.filter(l => !same.removed.includes(l)), ...same.added];
      same.removed = same.removed.filter(l => !same.added.includes(l));
      same.key = c.key;
    }
  }
  const final = changes.filter(c => c.type !== 'page' || c.added.length || c.removed.length);

  lib.writeJson(lib.SNAPSHOTS_JSON, { pages: newPages, lists: newLists });
  const pending = {
    generated: TODAY, source: 'automatic',
    notes: firstRun ? 'First run: this check recorded what every page says today. From next month on it will point out what changed.' : '',
    checkedIds, unconfirmed: unconfirmed.sort((a, b) => a.funder.localeCompare(b.funder)), failed: failed.sort(), linkProblems: [],
    changes: final,
  };
  lib.writeJson(lib.PENDING_JSON, pending);
  const summary = lib.describeChanges(pending, approved.grants.length);
  log('\n' + summary.subject + '\n\n' + summary.text);
  if (process.env.GRANTS_SUMMARY_FILE) lib.writeJson(process.env.GRANTS_SUMMARY_FILE, summary);
}

main().catch(e => { console.error('\n✖ ' + (e.stack || e.message)); process.exit(1); });
