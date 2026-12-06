# Finish Sign in with Apple — Supabase JWT step

Open this file in your editor (not the terminal). The terminal filter was blanking out the values I was trying to give you.

## Where you are right now

Phase 1 — Apple Developer portal: **done**
- Services ID created: `app.se7a.mobile.auth`
- Services ID configured with your Supabase domain + return URL
- Signing key downloaded: `AuthKey_2KC97L766T.p8` (in your Downloads folder — move it somewhere safer after this is done)
- Team ID: `WFPM8238WC`
- Key ID: `2KC97L766T`

Phase 2 — Supabase: **almost done**
- Client IDs field is filled with `app.se7a.mobile.auth` ✅
- Secret Key field needs a JWT generated from your p8 file ← **this is where we are**
- Allow users without an email: toggle this ON before saving
- Click Save at the bottom

Phase 3 — Code + build + test: I'll do the code once Supabase is saved.

## Generate the JWT for the Secret Key field

The Supabase Secret Key field does NOT take the raw p8 file. It takes a JWT (a signed token) that is derived from the p8 plus your three IDs. The JWT is valid for 6 months — set a calendar reminder for approximately May 2027 to regenerate before it expires, otherwise Apple sign-in on the web breaks silently.

I wrote a one-shot local script for this: `docs/generate-apple-jwt.js`. It uses Node's built-in crypto (no `npm install` needed, no external packages) and has your values already filled in. It pipes the JWT to stdout so you can send it straight to clipboard without it showing on screen.

### Step 1 — Open the macOS Terminal (your regular one, not Claude Code)

Applications → Utilities → Terminal
(Or Cmd+Space → type "Terminal" → Enter.)

We do this outside Claude Code so the JWT doesn't land in my transcript.

### Step 2 — cd to the repo and run the script

Paste into Terminal:

```
cd /Users/basemaboulhosn/Downloads/se7aApp
node docs/generate-apple-jwt.js | pbcopy
```

- `node docs/generate-apple-jwt.js` runs the script.
- `| pbcopy` pipes the JWT directly to your macOS clipboard. You never see the JWT, and it's not in your scrollback.

If you want to also save it to a file (optional, for backup):
```
node docs/generate-apple-jwt.js > ~/apple-jwt.txt
pbcopy < ~/apple-jwt.txt
```

### Step 3 — Paste into Supabase

The JWT is now in your clipboard.

1. Switch to your Supabase Apple provider browser tab
2. Click into the Secret Key (for OAuth) field
3. Clear whatever placeholder dots are there (select-all + delete)
4. Paste (Cmd+V)
5. Toggle ON the "Allow users without an email" switch
6. Click **Save** at the bottom of the page

Supabase shows a success message if it accepts the JWT. If it says "invalid key" or similar, one of the IDs in the script is wrong — check them against the top of `docs/generate-apple-jwt.js` and compare to what's in your Apple Developer portal.

## When you're done

Come back to the Claude Code chat and reply **"saved"**. I'll restore the Apple sign-in code, push it, and we'll move to the Codemagic build.

## Troubleshooting

**Terminal says "command not found: npx"** — Node.js isn't installed or isn't on PATH. Install Node from https://nodejs.org (LTS version), close and reopen Terminal, try again.

**Helper asks for a passphrase on the .p8 file** — Apple p8 files don't have passphrases. Just press Enter to skip. If it still errors, the p8 file may be corrupted — redownload is not possible, you'd need to revoke in Apple Developer and generate a new key.

**Supabase rejects the JWT after save** — most likely cause is a wrong Team ID or Key ID typo. Double-check by comparing to the top-right of the Apple Developer portal (Team ID) and the filename of your p8 (Key ID is the part between AuthKey_ and .p8).
