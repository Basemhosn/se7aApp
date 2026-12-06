#!/usr/bin/env node
/**
 * One-shot: generate the ES256 JWT that Supabase's Apple provider
 * expects in the "Secret Key (for OAuth)" field.
 *
 * This JWT is valid for ~6 months per Apple's rules. Set a calendar
 * reminder to regenerate before it expires or web Sign in with Apple
 * will silently break.
 *
 * Run with:
 *   node docs/generate-apple-jwt.js | pbcopy
 *   (JWT gets copied to clipboard; paste directly into Supabase.)
 *
 * Or to save to a file:
 *   node docs/generate-apple-jwt.js > /tmp/apple-jwt.txt
 *
 * No npm install needed — uses Node's built-in crypto. Requires Node 16+.
 */

const crypto = require("crypto");
const fs = require("fs");

// These were set up in the Apple Developer portal earlier.
// If any value is wrong, Supabase will reject the JWT on save.
const TEAM_ID = "WFPM8238WC";
const CLIENT_ID = "app.se7a.mobile.auth";
const KEY_ID = "2KC97L766T";
const P8_PATH = "/Users/basemaboulhosn/Desktop/Se7a/SE7A Apple Sign in Key/AuthKey_2KC97L766T.p8";

if (!fs.existsSync(P8_PATH)) {
  console.error(`p8 file not found at ${P8_PATH}`);
  console.error("If you moved it, edit the P8_PATH value at the top of this script.");
  process.exit(1);
}

const privateKey = crypto.createPrivateKey({
  key: fs.readFileSync(P8_PATH, "utf8"),
  format: "pem",
});

const now = Math.floor(Date.now() / 1000);
const header = { alg: "ES256", kid: KEY_ID };
const payload = {
  iss: TEAM_ID,
  iat: now,
  exp: now + 6 * 30 * 24 * 60 * 60, // ~6 months
  aud: "https://appleid.apple.com",
  sub: CLIENT_ID,
};

const b64url = (obj) =>
  Buffer.from(JSON.stringify(obj))
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

const signingInput = `${b64url(header)}.${b64url(payload)}`;
const signature = crypto.sign("sha256", Buffer.from(signingInput), {
  key: privateKey,
  dsaEncoding: "ieee-p1363", // raw R||S, JWT spec for ES256
});

const jwt =
  signingInput +
  "." +
  signature
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");

process.stdout.write(jwt);
