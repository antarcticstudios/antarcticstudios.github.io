#!/usr/bin/env node
// ONE-TIME local sign-in for the Google Business Profile API. Run it on your own computer:
//
//   read -rsp "Client ID: " GBP_CLIENT_ID && echo && read -rsp "Client secret: " GBP_CLIENT_SECRET && echo
//   GBP_CLIENT_ID="$GBP_CLIENT_ID" GBP_CLIENT_SECRET="$GBP_CLIENT_SECRET" node .github/scripts/gbp-auth.mjs
//
// It opens Google's sign-in page, you approve access with the account that manages the
// business profile, and it then:
//   1. checks the API access actually works (APIs enabled, project approved, profile found),
//   2. prints how many reviews it can see,
//   3. prints the REFRESH TOKEN to store as the GitHub secret GBP_REFRESH_TOKEN.
// Nothing is written to disk. The OAuth client must be a "Desktop app" client, or a "Web
// application" client with the redirect URI below listed under "Authorized redirect URIs".
// GBP_REDIRECT_URI overrides it, e.g. reuse a URI the client already has:
//   GBP_REDIRECT_URI=http://localhost:3000/auth/google/callback   (listing-hub's; stop that app first)

import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { SCOPE, tokenRequest, findLocation, listReviews, originalText, explain } from './gbp.mjs';

const REDIRECT = process.env.GBP_REDIRECT_URI || 'http://127.0.0.1:8765/';
const redirect = new URL(REDIRECT);
if (redirect.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(redirect.hostname)) {
  console.error(`GBP_REDIRECT_URI must be an http://localhost… or http://127.0.0.1… address, got ${REDIRECT}`);
  process.exit(1);
}
const PORT = Number(redirect.port || 80);
const PLACE_ID = process.env.GOOGLE_PLACE_ID || 'ChIJg-AyWRf1K4gR1kd4rYqOGpc';
const clientId = process.env.GBP_CLIENT_ID;
const clientSecret = process.env.GBP_CLIENT_SECRET;

if (!clientId || !clientSecret) {
  console.error('Set GBP_CLIENT_ID and GBP_CLIENT_SECRET first (see the comment at the top of this file).');
  process.exit(1);
}

const state = randomBytes(16).toString('hex');
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId,
  redirect_uri: REDIRECT,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent', // always issue a refresh token
  state,
});

const code = await new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, REDIRECT);
    if (u.pathname !== redirect.pathname) { res.writeHead(404).end(); return; }
    const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(ok ? '<h2>Signed in — you can close this tab and go back to the terminal.</h2>'
               : '<h2>Sign-in failed — check the terminal.</h2>');
    servers.forEach(s => s.close());
    if (ok) resolve(u.searchParams.get('code'));
    else reject(new Error(`Sign-in did not complete: ${u.searchParams.get('error') || 'state mismatch'}`));
  });
  // "localhost" may resolve to IPv4 or IPv6 in the browser, so listen on both loopbacks.
  const hosts = redirect.hostname === 'localhost' ? ['127.0.0.1', '::1'] : [redirect.hostname.replace(/[[\]]/g, '')];
  const servers = [server, ...hosts.slice(1).map(() => http.createServer(server.listeners('request')[0]))];
  let pending = hosts.length;
  const ready = () => {
    if (--pending) return;
    console.log(`\nRedirect URI in use: ${REDIRECT}  (must be listed EXACTLY under "Authorized redirect URIs")`);
    console.log('Opening Google sign-in in your browser. If it does not open, visit:\n\n' + authUrl + '\n');
    execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [authUrl], () => {});
  };
  hosts.forEach((host, i) => {
    servers[i].on('error', err => {
      if (err.code === 'EADDRINUSE') reject(new Error(`Port ${PORT} is busy — stop whatever is using it (e.g. the listing-hub server) and retry.`));
      else if (host === '::1') ready(); // no IPv6 on this machine — fine
      else reject(err);
    });
    servers[i].listen(PORT, host, ready);
  });
});

const tokens = await tokenRequest({
  grant_type: 'authorization_code',
  code,
  client_id: clientId,
  client_secret: clientSecret,
  redirect_uri: REDIRECT,
});
if (!tokens.refresh_token) {
  console.error('Google did not return a refresh token. Remove this app at https://myaccount.google.com/permissions and run again.');
  process.exit(1);
}
console.log('✓ Signed in.');

try {
  const { location, seen } = await findLocation(tokens.access_token, PLACE_ID);
  if (!location) {
    console.error(`✗ No business profile with place id ${PLACE_ID} is managed by this Google account.`);
    if (seen.length) console.error('  Profiles found:\n' + seen.map(s => `   - ${s.title} (${s.name}, place id ${s.placeId})`).join('\n'));
    console.error('  Sign in with the account that manages the profile, or set GOOGLE_PLACE_ID.');
  } else {
    console.log(`✓ Found the profile: ${location}`);
    const { reviews, averageRating, totalReviewCount } = await listReviews(tokens.access_token, location);
    console.log(`✓ API access works: ${reviews.length} reviews visible (Google reports ${totalReviewCount}, average ${averageRating}).`);
    for (const r of reviews.slice(0, 3)) {
      console.log(`   - ${r.reviewer?.displayName}: ${originalText(r.comment).slice(0, 60) || '(no text)'}`);
    }
  }
} catch (err) {
  console.error('✗ ' + (explain(err) || err.message));
  console.error('\n(The refresh token below is still valid; once the problem above is fixed it will work.)');
}

console.log(`
──────────────────────────────────────────────────────────────────────
Add these as GitHub repository secrets
(Settings → Secrets and variables → Actions → Secrets → New repository secret):

  GBP_CLIENT_ID       your client ID
  GBP_CLIENT_SECRET   your client secret
  GBP_REFRESH_TOKEN   ${tokens.refresh_token}

Treat the refresh token like a password: it grants access to your business profile.
──────────────────────────────────────────────────────────────────────`);
