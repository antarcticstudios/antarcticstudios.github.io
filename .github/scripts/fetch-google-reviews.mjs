#!/usr/bin/env node
// Fetches the studio's Google reviews into reviews.json (repo root), which script.js renders
// into the #reviews section. Run hourly by .github/workflows/google-reviews.yml; zero
// dependencies (Node 18+ for global fetch).
//
// Two sources — the first one configured wins:
//
// 1. Google Business Profile API (preferred: returns EVERY review, newest first)
//      GBP_CLIENT_ID, GBP_CLIENT_SECRET, GBP_REFRESH_TOKEN   (get the token once with gbp-auth.mjs)
//      GBP_LOCATION   optional "accounts/…/locations/…"; found automatically from the place id
//    This list is complete, so reviews.json is REPLACED by it (a review deleted on Google
//    disappears here too) — except hand-added reviews with an id starting "manual/" (e.g.
//    "manual/bobby"), which are kept and added to the rating/count until Google returns a review
//    by the same author.
//
// 2. Places API (New) (fallback: max 5 "most relevant" reviews per call)
//      GOOGLE_PLACES_API_KEY
//    Reviews already on file are KEPT and merged by id, so the list grows over time. Reviews can
//    be added by hand (any id not starting "places/", e.g. "manual-1"); when Google returns a
//    review by the same author, Google's copy replaces the hand-added one.
//
// Both: GOOGLE_PLACE_ID (defaults to Antarctic Music Studios), MIN_RATING (default 1 = keep every
// rating; text-less ratings are never kept). The star cutoff shown on the site and per-review
// hiding are set in the website editor (content.json → reviewsDisplay.minRating / .hidden). "hidden": true on a review in reviews.json
// hides it on the site and survives later runs (matched by id, else by author name).
// The file is only rewritten when something visible changed, so quiet hours make no commit.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { accessToken, findLocation, listReviews, originalText, explain, STARS } from './gbp.mjs';

const OUT = fileURLToPath(new URL('../../reviews.json', import.meta.url));
const env = process.env;
const PLACE_ID = env.GOOGLE_PLACE_ID || 'ChIJg-AyWRf1K4gR1kd4rYqOGpc';
const MIN_RATING = Number(env.MIN_RATING || 1);
const useGbp = Boolean(env.GBP_CLIENT_ID && env.GBP_CLIENT_SECRET && env.GBP_REFRESH_TOKEN);

if (!useGbp && !env.GOOGLE_PLACES_API_KEY) {
  console.error('No credentials: set GBP_CLIENT_ID + GBP_CLIENT_SECRET + GBP_REFRESH_TOKEN (Business Profile API)\n' +
    'or GOOGLE_PLACES_API_KEY (Places API) under Settings → Secrets and variables → Actions.');
  process.exit(1);
}

let existing = { reviews: [] };
try { existing = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* first run */ }

const httpsOnly = u => (typeof u === 'string' && u.startsWith('https://') ? u : '');
const normName = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const keep = r => r.id && r.rating >= MIN_RATING && r.text;

// ---------------------------------------------------------------- sources → common shape
async function fromBusinessProfile() {
  const token = await accessToken({
    clientId: env.GBP_CLIENT_ID, clientSecret: env.GBP_CLIENT_SECRET, refreshToken: env.GBP_REFRESH_TOKEN,
  });
  let location = env.GBP_LOCATION;
  if (!location) {
    const found = await findLocation(token, PLACE_ID);
    if (!found.location) {
      throw new Error(`No managed business profile has place id ${PLACE_ID}. Profiles visible: ` +
        (found.seen.map(s => `${s.title} (${s.name}, ${s.placeId})`).join('; ') || 'none'));
    }
    location = found.location;
  }
  const data = await listReviews(token, location);
  return {
    authoritative: true,
    returned: data.reviews.length,
    place: { rating: data.averageRating ?? null, count: data.totalReviewCount ?? null },
    reviews: data.reviews.map(g => ({
      id: `gbp/${g.reviewId}`,
      author: g.reviewer?.displayName || 'Google user',
      authorUrl: '', // not provided by this API; carried over from earlier entries below
      authorPhoto: httpsOnly(g.reviewer?.profilePhotoUrl),
      rating: STARS[g.starRating] || 0,
      text: originalText(g.comment),
      publishTime: g.createTime || '',
      url: '',
    })),
  };
}

async function fromPlaces() {
  const FIELDS = ['displayName', 'rating', 'userRatingCount', 'googleMapsUri', 'reviews'];
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(PLACE_ID)}`, {
    headers: { 'X-Goog-Api-Key': env.GOOGLE_PLACES_API_KEY, 'X-Goog-FieldMask': FIELDS.join(',') },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`Places API error ${res.status}: ${body.slice(0, 2000)}`);
  const place = JSON.parse(body);
  return {
    authoritative: false,
    returned: place.reviews?.length || 0,
    place: {
      name: place.displayName?.text,
      rating: place.rating ?? null,
      count: place.userRatingCount ?? null,
      url: httpsOnly(place.googleMapsUri),
    },
    reviews: (place.reviews || []).map(g => ({
      id: g.name,
      author: g.authorAttribution?.displayName || 'Google user',
      authorUrl: httpsOnly(g.authorAttribution?.uri),
      authorPhoto: httpsOnly(g.authorAttribution?.photoUri),
      rating: Number(g.rating) || 0,
      text: (g.originalText?.text ?? g.text?.text ?? '').trim(),
      publishTime: g.publishTime || '',
      url: httpsOnly(g.googleMapsUri),
    })),
  };
}

let src;
try {
  src = useGbp ? await fromBusinessProfile() : await fromPlaces();
} catch (err) {
  console.error(err.message);
  const why = explain(err);
  if (why) console.error('\n' + why);
  process.exit(1);
}

// ---------------------------------------------------------------- merge
const old = existing.reviews || [];
const oldById = new Map(old.map(r => [r.id, r]));
const oldByAuthor = new Map(old.map(r => [normName(r.author), r]));
// Same review seen before? By id, else by author (Google allows one review per account per place).
const previous = r => oldById.get(r.id) || oldByAuthor.get(normName(r.author));

const finish = (r, prev) => ({
  ...r,
  authorUrl: r.authorUrl || prev?.authorUrl || '',
  authorPhoto: r.authorPhoto || prev?.authorPhoto || '',
  publishTime: r.publishTime || prev?.publishTime || '',
  url: r.url || prev?.url || '',
  ...(prev?.hidden ? { hidden: true } : {}),
});

let reviews;
let added = 0;
let manualKept = [];
const isManual = r => String(r.id).startsWith('manual/');
const incoming = src.reviews.filter(keep);
if (src.authoritative) {
  reviews = incoming.map(r => {
    const prev = previous(r);
    if (!prev) added++;
    return finish(r, prev);
  });
  const kept = new Set(reviews.map(r => normName(r.author)));
  // Hand-added reviews ("manual/…" ids) stay until Google returns one by the same author, whose
  // copy then takes over (matched above by author name).
  manualKept = old.filter(r => isManual(r) && !kept.has(normName(r.author)));
  reviews.push(...manualKept);
  manualKept.forEach(r => kept.add(normName(r.author)));
  const dropped = old.filter(r => !kept.has(normName(r.author)));
  if (dropped.length) console.log(`Removed (no longer on Google): ${dropped.map(r => r.author).join(', ')}`);
} else {
  const byId = new Map(oldById);
  for (const r of incoming) {
    let prev = byId.get(r.id);
    if (!prev) {
      const author = normName(r.author);
      const manual = [...byId.values()].find(x => !String(x.id).startsWith('places/') && normName(x.author) === author);
      if (manual) { byId.delete(manual.id); prev = manual; } else added++;
    }
    byId.set(r.id, finish(r, prev));
  }
  reviews = [...byId.values()];
}
reviews.sort((a, b) => (b.publishTime || '').localeCompare(a.publishTime || ''));

const ep = existing.place || {};
// Google's totals don't know about kept manual reviews: fold them in so the summary matches the cards.
if (manualKept.length && src.place.count != null) {
  const n = src.place.count;
  if (src.place.rating != null) {
    const sum = src.place.rating * n + manualKept.reduce((t, r) => t + (Number(r.rating) || 0), 0);
    src.place.rating = Math.round((sum / (n + manualKept.length)) * 10) / 10;
  }
  src.place.count = n + manualKept.length;
}
const out = {
  place: {
    name: src.place.name || ep.name || '',
    rating: src.place.rating ?? ep.rating ?? null,
    count: src.place.count ?? ep.count ?? 0,
    url: src.place.url || ep.url || '',
    writeReviewUrl: `https://search.google.com/local/writereview?placeid=${PLACE_ID}`,
    reviewsUrl: `https://search.google.com/local/reviews?placeid=${PLACE_ID}`,
  },
  reviews,
};

const label = useGbp ? 'Business Profile API' : 'Places API';
const next = JSON.stringify(out, null, 2) + '\n';
if (next === JSON.stringify(existing, null, 2) + '\n') {
  console.log(`No changes (${label}: ${src.returned} returned, ${reviews.length} on file).`);
} else {
  await writeFile(OUT, next);
  console.log(`Updated reviews.json from ${label}: ${added} new, ${reviews.length} total, rating ${out.place.rating} from ${out.place.count} reviews.`);
}
