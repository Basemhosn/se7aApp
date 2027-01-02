import AsyncStorage from "@react-native-async-storage/async-storage";
import { track } from "./analytics";
import { supabase } from "./supabase";

/**
 * Permission to send personal data to third-party AI providers.
 *
 * App Review guideline 5.1.2(i) requires explicit permission before
 * personal data is shared with third-party AI. Every request to an AI
 * route goes through `requireAiConsent` in api.ts, so a new screen can't
 * skip the question by accident. The choice is stored per account on the
 * device; bump the version if what we share, or with whom, changes.
 */
const KEY_PREFIX = "se7a.ai_consent_v1.";

type Choice = "granted" | "declined";

/** Routes that pass user data to an AI provider. Keep in sync with the
 *  server routes that import lib/ai or call OpenAI. /api/wrapped is
 *  absent because it works without AI: weekly-wrapped.tsx passes ai=0. */
const AI_POST_ROUTES = [
  "/api/chat/send",
  "/api/food/lookup",
  "/api/meal-plan/generate",
  "/api/meal-plan/regenerate-meal",
  "/api/meals/suggest",
  "/api/reports/generate",
  "/api/reports/weekly-refresh",
  "/api/scan/body",
  "/api/scan/menu",
  "/api/scan/plate",
  "/api/voice-log",
];

export function needsAiConsent(path: string, method: string): boolean {
  return (
    method.toUpperCase() === "POST" &&
    AI_POST_ROUTES.includes(path.split("?")[0] ?? path)
  );
}

async function storageKey(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  const uid = data.session?.user.id;
  return uid ? `${KEY_PREFIX}${uid}` : null;
}

export async function getAiConsent(): Promise<Choice | null> {
  const key = await storageKey();
  if (!key) return null;
  const value = await AsyncStorage.getItem(key).catch(() => null);
  return value === "granted" || value === "declined" ? value : null;
}

export async function setAiConsent(choice: Choice): Promise<void> {
  const key = await storageKey();
  if (!key) return;
  await AsyncStorage.setItem(key, choice);
  track("ai_consent_changed", { choice });
}

// The prompt itself is a component mounted once in app/_layout.tsx.
type Presenter = () => Promise<boolean>;
let presenter: Presenter | null = null;
let pending: Promise<boolean> | null = null;

export function registerAiConsentPresenter(p: Presenter): () => void {
  presenter = p;
  return () => {
    if (presenter === p) presenter = null;
  };
}

/**
 * Resolves true when the user has allowed AI sharing, asking if needed.
 * Pass `auto` for requests the user didn't start themselves: someone who
 * already said no isn't asked again just for opening a screen.
 */
export async function ensureAiConsent(
  opts: { auto?: boolean } = {}
): Promise<boolean> {
  const current = await getAiConsent();
  if (current === "granted") return true;
  if (current === "declined" && opts.auto) return false;
  if (!presenter) return false;
  // Parallel requests share one prompt.
  if (!pending) {
    pending = presenter()
      .then(async (allowed) => {
        await setAiConsent(allowed ? "granted" : "declined");
        return allowed;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}
