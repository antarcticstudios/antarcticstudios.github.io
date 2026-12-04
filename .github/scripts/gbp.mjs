// Google Business Profile API helpers, shared by fetch-google-reviews.mjs (hourly job)
// and gbp-auth.mjs (one-time local sign-in). Zero dependencies; Node 18+.
//
// Unlike the Places API (max 5 "most relevant" reviews), this returns EVERY review on the
// profile, newest first — but it needs OAuth (scope business.manage) and Google's approval
// of Business Profile API access for the Cloud project.

export const SCOPE = 'https://www.googleapis.com/auth/business.manage';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };

// fetch() that rides out Google's occasional hiccups: retries 500/502/503/504, network errors and
// hung requests (30s each) with backoff 2s, 5s, 10s, 20s (~40s worst case; the job allows 5 min).
// Anything else (400/401/403/404, and 429 — for Business Profile that means "not approved", which
// waiting won't fix) is returned straight away for the caller to report.
const RETRY_STATUS = new Set([500, 502, 503, 504]);
const RETRY_DELAYS = [2000, 5000, 10000, 20000];
export async function fetchRetry(url, opts = {}) {
  const host = new URL(url).host;
  for (let attempt = 0; ; attempt++) {
    let res, problem;
    try {
      res = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
      if (!RETRY_STATUS.has(res.status)) return res;
      problem = `HTTP ${res.status}`;
    } catch (e) {
      problem = e.name === 'TimeoutError' ? 'timed out after 30s' : `network error: ${e.cause?.code || e.message}`;
    }
    if (attempt >= RETRY_DELAYS.length) {
      if (res) return res; // let the caller turn the final 5xx into its usual error message
      throw new Error(`${host} unreachable after ${attempt + 1} tries (${problem})`);
    }
    const wait = RETRY_DELAYS[attempt];
    console.warn(`${host}: ${problem} — retrying in ${wait / 1000}s (attempt ${attempt + 2} of ${RETRY_DELAYS.length + 1})`);
    await new Promise(r => setTimeout(r, wait));
  }
}

export async function tokenRequest(params) {
  const res = await fetchRetry(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const hint = body.error === 'invalid_grant'
      ? ' (the refresh token was revoked or expired — run gbp-auth.mjs again; if this keeps happening every ~7 days, set the OAuth consent screen to "In production")'
      : '';
    throw new Error(`OAuth token error ${res.status}: ${body.error || ''} ${body.error_description || ''}${hint}`);
  }
  return body;
}

export async function accessToken({ clientId, clientSecret, refreshToken }) {
  const t = await tokenRequest({
    grant_type: 'refresh_token',
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
  });
  return t.access_token;
}

async function api(url, token) {
  const res = await fetchRetry(url, { headers: { Authorization: `Bearer ${token}` } });
  const text = await res.text();
  if (!res.ok) {
    const u = new URL(url);
    const err = new Error(`Business Profile API error ${res.status} from ${u.host}${u.pathname}: ${text.slice(0, 1500)}`);
    err.status = res.status;
    err.body = text;
    throw err;
  }
  return JSON.parse(text);
}

async function paged(url, token, key) {
  const out = [];
  let pageToken = '';
  do {
    const u = new URL(url);
    if (pageToken) u.searchParams.set('pageToken', pageToken);
    const page = await api(u.toString(), token);
    out.push(...(page[key] || []));
    pageToken = page.nextPageToken || '';
    if (out.length > 5000) break; // safety net
  } while (pageToken);
  return out;
}

// Returns "accounts/{a}/locations/{l}" for the profile whose Maps place id matches, plus
// everything seen (for a helpful error when there's no match).
export async function findLocation(token, placeId) {
  const accounts = await paged('https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20', token, 'accounts');
  const seen = [];
  for (const acc of accounts) {
    const locs = await paged(
      `https://mybusinessbusinessinformation.googleapis.com/v1/${acc.name}/locations?readMask=name,title,metadata&pageSize=100`,
      token, 'locations');
    for (const loc of locs) {
      const full = `${acc.name}/${loc.name}`; // loc.name is "locations/{l}"
      seen.push({ name: full, title: loc.title, placeId: loc.metadata?.placeId });
      if (loc.metadata?.placeId === placeId) return { location: full, seen };
    }
  }
  return { location: null, seen };
}

export async function listReviews(token, location) {
  const base = `https://mybusiness.googleapis.com/v4/${location}/reviews?pageSize=50&orderBy=${encodeURIComponent('updateTime desc')}`;
  const first = await api(base, token);
  const reviews = [...(first.reviews || [])];
  let pageToken = first.nextPageToken;
  while (pageToken && reviews.length < 5000) {
    const page = await api(`${base}&pageToken=${encodeURIComponent(pageToken)}`, token);
    reviews.push(...(page.reviews || []));
    pageToken = page.nextPageToken;
  }
  return { reviews, averageRating: first.averageRating, totalReviewCount: first.totalReviewCount };
}

// Reviews in another language come back as "(Translated by Google) …\n\n(Original)\n…" (or the
// reverse); keep only what the reviewer actually wrote.
export function originalText(comment = '') {
  const c = String(comment);
  const o = c.indexOf('(Original)');
  if (o !== -1) return c.slice(o + '(Original)'.length).trim();
  const t = c.indexOf('(Translated by Google)');
  if (t !== -1) return c.slice(0, t).trim();
  return c.trim();
}

// Plain-English explanation for the errors people actually hit during setup.
export function explain(err) {
  const b = String(err.body || err.message || '');
  if (/SERVICE_DISABLED|has not been used in project|it is disabled/i.test(b)) {
    const link = (b.match(/https:\/\/console\.developers\.google\.com\/[^"\s]+/) || [])[0];
    return 'A required API is not enabled in your Google Cloud project.' + (link ? `\nEnable it here: ${link}` : '') +
      '\nNeeded: "My Business Account Management API", "My Business Business Information API" and "Google My Business API".';
  }
  if (err.status === 429 || /RATE_LIMIT_EXCEEDED|Quota exceeded/i.test(b)) {
    return 'Quota is 0 — this Cloud project has NOT been approved for Business Profile API access yet.\n' +
      'Apply at https://developers.google.com/my-business/content/prereqs (the "access request" form), then re-run once approved.';
  }
  if (err.status === 403) return 'Permission denied — sign in with the Google account that owns/manages the business profile.';
  return '';
}
