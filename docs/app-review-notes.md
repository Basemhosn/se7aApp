# SE7A — Notes for the App Store reviewer

Paste this (or a subset) into the "App Review Information → Notes"
field on App Store Connect when submitting.

---

Hi Apple review team,

SE7A is an AI nutrition and fitness coach for the Gulf region. Below is
what you need to test the app in ~5 minutes.

## Sign in

SE7A primarily uses passwordless magic-link + Google OAuth. For App
Review we've enabled a password-based demo account:

1. On the Sign In screen, use the email + password fields (default tab).
2. Enter:
   - **Email:** `se7atest@gmail.com`
   - **Password:** `ReviewSE7a-2026!xP9`
3. Tap **Sign in**.

The account is pre-granted Pro status server-side (bypass tied to the
account's user ID; does not affect real users). All Pro features are
accessible without purchase.

## Core flows to try

1. **Onboarding** — 11 short questions. If reviewer account already
   completed it, you'll land on Home directly.
2. **Log tab → Scan a plate** — take any food photo (or use the photo
   library). Grants camera + photo library permission on first use.
   AI returns calorie and macro RANGES (not point values) — intentional;
   see "Honest ranges" below.
3. **Progress tab → Log a weigh-in** — enter weight in kg. Chart updates.
4. **Coach tab (Pro)** — chat interface. Ask "what should I eat for
   lunch?" or "is shawarma OK tonight?" Response is generated
   server-side via our AI providers (see data flow below).
5. **More → Meal plan (Pro)** — tap "Generate week" → ~15–20 sec to build.
6. **Scan tab → Menu (Pro)** — point camera at any restaurant menu.
7. **More → Body scan (Pro)** — front/side/back photos; estimates body-fat
   range. Photos are NOT stored.
8. **Settings → Delete my account** (per your requirement §5.1.1) — hard
   deletes all user data from our DB + storage buckets.

## HealthKit (Apple Health)

Where to find it: **Settings → Apple Health & connections**. The Apple
Health card says what is read and written. Tap **Enable** to see the iOS
permission sheet. The same sheet appears on first launch of the Home tab.

- **Reads:** weight, body fat, steps, active energy, walking/running and
  cycling distance, heart rate, workouts, sleep.
- **Writes:** weight, when the user logs a weigh-in (Progress tab).
- **Shown in:** Home → swipe to the Activity page (labelled "Steps and
  active energy from Apple Health") and the Progress tab weight chart.

CareKit is not used. Attach a screen recording from a physical iPhone
showing these screens with every submission.

## Push notifications

Requested on first launch of the Home tab. Used for a daily meal
reminder (opt-in per time-of-day) and a weekly recap every Sunday
(last week's stats). No marketing pushes. User can disable each
notification type in Settings → Notifications.

## Pricing / IAP

- **Pro Monthly:** 9.99 AED (~$2.70 USD)
- **Pro Annual:** 99.99 AED (~$27 USD) — ~17% savings

IAPs are managed via RevenueCat. Reviewer account is pre-entitled to
Pro — you do not need to make a purchase to test gated features. To
see the paywall UI: Settings → Subscription → "Manage subscription."

## The "honest ranges" rule

Every calorie or macro estimate SE7A shows is a RANGE (e.g. "540–680
kcal"), not a single number. This is a deliberate product principle —
a photo can't see the oil, and pretending otherwise misleads users.
Please don't flag ranges as "unclear information"; they're the correct
representation of underlying uncertainty.

## Body scan privacy

The body-scan feature analyzes a physique photo in memory server-side,
returns a body-fat range, and never stores the photo. This is a privacy
commitment stated in our `/privacy` page and enforced in
`app/api/scan/body/route.ts` (image_path is always null for kind='body'
in the scans table).

## Medical disclaimer

SE7A includes prominent disclaimers throughout that outputs are estimates,
not medical advice. The coach refuses to prescribe for users under 16 or
with BMI < 17 and redirects them to a physician.

## AI providers (data flow)

- **Permission first (guideline 5.1.2(i)):** before the first AI request
  the app shows a full-screen question that says what data is sent and
  links to the privacy policy, which names each provider. Nothing goes to an AI provider unless the user taps Allow.
  They can change it in Settings → AI data sharing.
- **All AI calls route through our Vercel server.** Mobile never calls
  providers directly.
- **Primary — Anthropic:** vision for scans + text for coach/meal plans.
- **Scan vision fallback — OpenAI:** used only when the primary is
  temporarily unavailable; receives the same scan photo and context
  as the primary would have.
- **Scan vision second fallback — Google:** used only when both the
  primary and OpenAI are unavailable.
- **Voice logging — OpenAI:** voice-to-text transcription only,
  triggered by the user tapping record.
- All providers' enterprise API terms prohibit training on our
  users' requests.

See https://se7a.app/privacy for complete data handling disclosure.

## Contact

For any questions during review, email `basem.aboulhosn@gmail.com`
(responsive within 24h).

Thanks!
The SE7A team
