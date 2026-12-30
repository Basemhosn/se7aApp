# SE7A

AI food and fitness coach: a Next.js 14 web app and API at the root, and an Expo SDK 52
(React Native) app in `apps/mobile`. Data and auth are in Supabase. The mobile app is a thin
client of the same `/api/*` routes.

The READMEs give background, but their route lists, migration lists, test counts and
env var lists are out of date. Trust the code.

## Commands

Web, from the root (Node 20.6 or later):

```bash
npm run dev
npm test            # node:test, files matching lib/**/*.test.ts
npm run typecheck
npm run build
```

Mobile has its own `package.json` and lockfile. Install with `--legacy-peer-deps`, as CI does:

```bash
cd apps/mobile && npm ci --legacy-peer-deps
npm run typecheck
npm start
```

Run the typecheck for each side you change, plus `npm test` when you touch `lib/`.

## Layout

- `app/(marketing)`, `app/(app)`: public site and signed-in web product
- `app/api/`: backend for web and mobile
- `lib/`: shared server logic; `lib/prompts` (versioned prompts), `lib/schemas` (Zod)
- `apps/mobile/app`: expo-router screens; `apps/mobile/src`: components, hooks, i18n, API client
- `apps/mobile/plugins`: Expo config plugins that patch the native projects
- `supabase/migrations/`: numbered SQL, shared by both apps
- `docs/`: App Store, in-app purchase and sign-in setup notes

## API routes

- Use `getRouteClient(request)` from `lib/supabase/server.ts`. It accepts web cookies and the
  mobile Bearer token. Return 401 when there is no user.
- `getAdminClient()` bypasses row level security. Use it only on the server and only when needed.
- Check Pro access on the server with `lib/entitlement.ts`. Never trust the mobile client's word.
- Rate-limit AI and lookup routes with `lib/ratelimit.ts`.
- Call models through `pickModel` / `MODELS` in `lib/ai.ts`, not a provider directly. Bump
  `PROMPT_VERSION` when a scan prompt changes meaningfully.
- Scans are asynchronous: the route inserts a row, works in `waitUntil`, and the client polls.
- Compute "today" in the user's timezone with `lib/tz.ts` and `lib/dateKeys.ts`, not UTC.

## Product rules

- **AI body-scan photos are never stored.** They are analysed in memory and `image_path` stays
  null. This is a privacy policy commitment. Progress photos are a separate feature that users
  choose to save, in a private bucket.
- Scan estimates are low-high ranges with a confidence level, never false precision.
- The app supports English and Arabic, including right-to-left. Add new mobile text to both
  locales in `apps/mobile/src/lib/i18n`, and use `languageInstruction` for AI output.
- Workout features are switched off in `apps/mobile/src/lib/featureFlags.ts` on purpose. Don't remove them.
- When prices change, search the whole repo for the old price: it appears in
  web components, the support page, the mobile app and `docs/`.
  Product IDs (`se7a_pro_monthly`, `se7a_pro_annual`) are case sensitive.

## Release and database

- Pushing to `main` deploys the web app and API to production. Installed mobile versions use the
  same API, so keep response changes backward compatible.
- iOS builds run on Codemagic (`codemagic.yaml`). Keep `withSceneLifecycle.js`: iOS 27 crashes
  at launch without it, and CI fails the build if it is missing.
- Migrations are run by hand in Supabase. Adding a file does not apply it: tell the user which to
  run, and before deploying code that depends on it. New tables need row level security.

## Secrets

This repository is public. Never commit keys, tokens, `.env` files or user data. Anything named
`NEXT_PUBLIC_*` or `EXPO_PUBLIC_*` ships to users, so it must not hold a secret.
