// posthog-react-native's import runs native-module registration at
// bundle load. If anything there throws (e.g. on New Architecture,
// missing linked framework), the whole bundle fatals before RN
// renders. Import lazily via require() from inside initAnalytics so
// nothing runs unless we actually need analytics.
type PostHogInstance = {
  capture: (event: string, props?: Record<string, unknown>) => void;
  identify: (id: string, props?: Record<string, unknown>) => void;
  reset: () => void;
};

const API_KEY = process.env.EXPO_PUBLIC_POSTHOG_KEY ?? "";
const HOST = process.env.EXPO_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com";

let ph: PostHogInstance | null = null;

/**
 * Initialize PostHog once at app boot. No-op if the env var isn't set —
 * lets local dev + first-run states work without an analytics backend.
 */
export function initAnalytics() {
  if (!API_KEY || ph) return;
  try {
    // Lazy require so a bad native side of posthog-react-native can't
    // crash the app on launch — worst case, analytics silently disabled.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { default: PostHog } = require("posthog-react-native") as {
      default: new (
        key: string,
        opts: { host: string; enableSessionReplay: boolean }
      ) => PostHogInstance;
    };
    ph = new PostHog(API_KEY, {
      host: HOST,
      // Session recording off by default — user privacy first.
      enableSessionReplay: false,
    });
  } catch {
    /* analytics offline; app continues */
  }
}

type Props = Record<string, string | number | boolean | null>;

export function identify(userId: string, props?: Props) {
  ph?.identify(userId, props);
}

export function track(event: EventName, props?: Props) {
  ph?.capture(event, props);
}

export function resetAnalytics() {
  ph?.reset();
}

/**
 * Enumerated event names — keeps taxonomy from drifting via typos.
 * When you need a new event, add it here first.
 */
export type EventName =
  | "app_opened"
  | "ai_consent_changed"
  | "signup_completed"
  | "onboarding_started"
  | "onboarding_completed"
  | "onboarding_abandoned"
  | "scan_started"
  | "scan_completed"
  | "scan_failed"
  | "scan_rate_limited"
  | "meal_logged"
  | "manual_meal_logged"
  | "recent_meal_relogged"
  | "workout_started"
  | "workout_completed"
  | "weight_logged"
  | "water_added"
  | "coach_message_sent"
  | "coach_reply_received"
  | "fast_started"
  | "fast_ended"
  | "program_picked"
  | "program_changed"
  | "referral_shared"
  | "referral_attributed"
  | "account_deleted"
  | "language_changed"
  | "profile_edited"
  | "data_exported"
  | "pdf_exported"
  // Monetization funnel — must stay in sync with the server-side RC
  // webhook events (trial_started, purchase_converted, cancelled)
  // so the trial-to-paid analysis joins cleanly in PostHog.
  | "paywall_viewed"
  | "trial_started"
  | "purchase_initiated"
  | "purchase_completed"
  | "purchase_cancelled"
  | "purchase_failed"
  | "purchase_restored";
