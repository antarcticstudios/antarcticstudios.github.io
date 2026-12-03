#!/usr/bin/env node
// Fetches the studio's Google reviews and merges them into reviews.json (repo root),
// which script.js renders into the #reviews section. Run hourly by
// .github/workflows/google-reviews.yml; zero dependencies (Node 18+ for global fetch).
//
//   GOOGLE_PLACES_API_KEY=... node .github/scripts/fetch-google-reviews.mjs
//
// Env:
//   GOOGLE_PLACES_API_KEY  required — a key with "Places API (New)" enabled
//   GOOGLE_PLACE_ID        optional — defaults to Antarctic Music Studios
//   MIN_RATING             optional — reviews below this star rating are not published (default 3)
//
// Google only ever returns 5 reviews per request, so reviews already in the file are KEPT
// (merged by their Google id) — the list grows as new reviews come in. To hide one from the
// site, set "hidden": true on it in reviews.json; the flag survives later runs.
// Reviews can also be added by hand (any id NOT starting with "places/", e.g. "manual-1"); if
// Google later returns a review by the same author, Google's copy replaces the hand-added one.
// The file is only rewritten when something visible changed, so quiet hours make no commit.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../../reviews.json', import.meta.url));
const KEY = process.env.GOOGLE_PLACES_API_KEY;
const PLACE_ID = process.env.GOOGLE_PLACE_ID || 'ChIJg-AyWRf1K4gR1kd4rYqOGpc';
const MIN_RATING = Number(process.env.MIN_RATING || 3);

if (!KEY) {
  console.error('GOOGLE_PLACES_API_KEY is not set (add it under Settings → Secrets and variables → Actions).');
  process.exit(1);
}

const FIELDS = ['displayName', 'rating', 'userRatingCount', 'googleMapsUri', 'reviews'];
const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(PLACE_ID)}`, {
  headers: { 'X-Goog-Api-Key': KEY, 'X-Goog-FieldMask': FIELDS.join(',') },
});
const body = await res.text();
if (!res.ok) {
  console.error(`Places API error ${res.status}: ${body.slice(0, 2000)}`);
  process.exit(1);
}
const place = JSON.parse(body);

let existing = { reviews: [] };
try { existing = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }

const httpsOnly = u => (typeof u === 'string' && u.startsWith('https://') ? u : '');

const byId = new Map((existing.reviews || []).map(r => [r.id, r]));
const normName = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
let added = 0;
for (const g of place.reviews || []) {
  const text = (g.originalText?.text ?? g.text?.text ?? '').trim();
  const rating = Number(g.rating) || 0;
  if (!g.name || rating < MIN_RATING || !text) continue;
  let prev = byId.get(g.name);
  if (!prev) {
    // A hand-added review (id not starting "places/") by the same author is this same review —
    // Google allows one review per account per place — so Google's copy replaces it.
    const author = normName(g.authorAttribution?.displayName);
    const manual = author && [...byId.values()].find(r => !String(r.id).startsWith('places/') && normName(r.author) === author);
    if (manual) {
      byId.delete(manual.id);
      prev = manual;
    } else {
      added++;
    }
  }
  byId.set(g.name, {
    id: g.name,
    author: g.authorAttribution?.displayName || 'Google user',
    authorUrl: httpsOnly(g.authorAttribution?.uri),
    authorPhoto: httpsOnly(g.authorAttribution?.photoUri),
    rating,
    text,
    publishTime: g.publishTime || prev?.publishTime || '',
    url: httpsOnly(g.googleMapsUri),
    ...(prev?.hidden ? { hidden: true } : {}),
  });
}

const reviews = [...byId.values()].sort((a, b) => (b.publishTime || '').localeCompare(a.publishTime || ''));
const out = {
  place: {
    name: place.displayName?.text || existing.place?.name || '',
    rating: place.rating ?? existing.place?.rating ?? null,
    count: place.userRatingCount ?? existing.place?.count ?? 0,
    url: httpsOnly(place.googleMapsUri) || existing.place?.url || '',
    writeReviewUrl: `https://search.google.com/local/writereview?placeid=${PLACE_ID}`,
  },
  reviews,
};

const next = JSON.stringify(out, null, 2) + '\n';
const prevText = JSON.stringify(existing, null, 2) + '\n';
if (next === prevText) {
  console.log(`No changes (${reviews.length} reviews on file, Google returned ${place.reviews?.length || 0}).`);
} else {
  await writeFile(OUT, next);
  console.log(`Updated reviews.json: ${added} new, ${reviews.length} total, rating ${out.place.rating} from ${out.place.count} reviews.`);
}
