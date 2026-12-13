import { Platform } from "react-native";
import * as Sentry from "@sentry/react-native";
import Purchases, {
  type CustomerInfo,
  type PurchasesOffering,
  type PurchasesPackage,
  LOG_LEVEL,
} from "react-native-purchases";

// Re-export SDK types so callers (paywall, onboarding, EntitlementContext)
// stay decoupled from the SDK package name.
export type { CustomerInfo, PurchasesOffering, PurchasesPackage };

/**
 * RevenueCat client wrapper. Configuration happens once at app boot;
 * downstream code calls the small facade below rather than importing
 * Purchases directly, so we can swap SDKs or add mocks later.
 *
 * Entitlement identifier: "pro" — configured in the RC dashboard to
 * grant when either se7a_pro_monthly or se7a_pro_annual is active.
 * Product IDs are LOWERCASE across ASC + RC + webhook. The earlier
 * capital-S naming ("Se7a_...") caused silent purchase failures —
 * Apple's StoreKit lookup is case-sensitive, so a mismatched constant
 * returns zero products.
 */

export const PRO_ENTITLEMENT = "pro";

let configured = false;

function apiKey(): string | null {
  const raw =
    Platform.OS === "ios"
      ? process.env.EXPO_PUBLIC_RC_IOS_KEY
      : Platform.OS === "android"
        ? process.env.EXPO_PUBLIC_RC_ANDROID_KEY
        : null;
  if (!raw) return null;
  // RC public keys are `appl_...` (iOS) or `goog_...` (Android). Anything
  // else — like the `test_` demo string from the RC signup wizard — will
  // make the native SDK throw an NSException on configure(), which
  // crashes the app before any JS try/catch can help. Refuse to init
  // rather than crash; the paywall will show its empty-offering state.
  const isValidShape =
    (Platform.OS === "ios" && raw.startsWith("appl_")) ||
    (Platform.OS === "android" && raw.startsWith("goog_"));
  if (!isValidShape) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        `[rc] EXPO_PUBLIC_RC_${Platform.OS.toUpperCase()}_KEY doesn't look like a real RC key (expected appl_/goog_ prefix). Skipping IAP init.`
      );
    }
    return null;
  }
  return raw;
}

/**
 * Boot the SDK. Safe to call multiple times — RC configure is
 * idempotent per-user but we track it locally to skip the noop.
 * The `appUserId` is our Supabase auth user id, so RC events carry
 * it back into our webhook without a mapping table.
 */
export function configureRc(appUserId: string | null) {
  const key = apiKey();
  if (!key) {
    Sentry.addBreadcrumb({
      category: "rc",
      level: "warning",
      message: "configureRc skipped: no_api_key",
      data: { platform: Platform.OS },
    });
    return; // env not set — Simulator or preview build w/o keys
  }
  if (configured) {
    if (appUserId) {
      Purchases.logIn(appUserId).catch(() => {});
    }
    return;
  }
  // Wrap the whole init — a malformed key, missing RC dashboard config,
  // or bundle-id mismatch can throw synchronously and take down the app.
  // We'd rather ship without IAP than crash on launch.
  try {
    Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.WARN : LOG_LEVEL.ERROR);
    Purchases.configure({
      apiKey: key,
      appUserID: appUserId ?? undefined,
    });
    configured = true;
    Sentry.addBreadcrumb({
      category: "rc",
      level: "info",
      message: "configureRc succeeded",
      data: { platform: Platform.OS, hasAppUserId: !!appUserId },
    });
  } catch (e) {
    // Leave `configured` false so subsequent calls no-op; the paywall
    // will show its empty-offering state instead of crashing.
    Sentry.captureException(e, { tags: { where: "rc.configureRc" } });
  }
}

export async function identifyRc(appUserId: string) {
  if (!apiKey()) return;
  try {
    await Purchases.logIn(appUserId);
  } catch {
    /* transient login failure — retry on next boot */
  }
}

export async function resetRc() {
  if (!apiKey()) return;
  try {
    await Purchases.logOut();
  } catch {
    /* if user was already anonymous, RC throws — safe to ignore */
  }
}

export type FetchOfferingResult =
  | { offering: PurchasesOffering; reason: null }
  | { offering: null; reason: "no_api_key" | "no_current_offering" | string };

export async function fetchOffering(): Promise<PurchasesOffering | null> {
  const res = await fetchOfferingWithReason();
  return res.offering;
}

/**
 * Same as fetchOffering but returns the failure reason too. Used by
 * the paywall to show a concrete error line ("no current offering" vs
 * "billing_unavailable") instead of the generic "unavailable" copy —
 * so when subscriptions aren't loading we can tell whether it's the
 * RC dashboard (no current tag) or the device (billing disabled).
 */
export async function fetchOfferingWithReason(): Promise<FetchOfferingResult> {
  if (!apiKey()) return { offering: null, reason: "no_api_key" };
  try {
    const offerings = await Purchases.getOfferings();
    const current = offerings.current;
    if (!current) {
      // Capture a rich breadcrumb — "current is null but offerings may
      // exist" is the single most common RC misconfig (offering not
      // tagged Current). Record every key RC returned so the Sentry
      // issue tells us whether products just aren't in any offering
      // or whether the Current tag is missing.
      const allKeys = Object.keys(offerings.all ?? {});
      Sentry.captureMessage("rc.fetchOffering: no current offering", {
        level: "warning",
        tags: { where: "rc.fetchOffering" },
        extra: { offering_keys: allKeys, has_any: allKeys.length > 0 },
      });
      return { offering: null, reason: "no_current_offering" };
    }
    return { offering: current, reason: null };
  } catch (e) {
    Sentry.captureException(e, { tags: { where: "rc.fetchOffering" } });
    const msg = (e as { message?: string })?.message ?? "getOfferings_failed";
    return { offering: null, reason: msg };
  }
}

export async function refreshCustomerInfo(): Promise<CustomerInfo | null> {
  if (!apiKey()) return null;
  try {
    return await Purchases.getCustomerInfo();
  } catch {
    return null;
  }
}

export function hasProEntitlement(info: CustomerInfo | null): boolean {
  if (!info) return false;
  return !!info.entitlements.active[PRO_ENTITLEMENT];
}

/**
 * Wrap a purchase call with a normalized result. RC surfaces user-cancel
 * as an error — we recast it as `{ cancelled: true }` so the caller can
 * treat it non-exceptionally (no red toast on a benign cancel).
 */
export async function purchasePackage(
  pkg: PurchasesPackage
): Promise<
  | { cancelled: true }
  | { cancelled: false; info: CustomerInfo }
  | { cancelled: false; info: null; error: string }
> {
  if (!apiKey()) {
    return { cancelled: false, info: null, error: "billing_unavailable" };
  }
  try {
    const { customerInfo } = await Purchases.purchasePackage(pkg);
    return { cancelled: false, info: customerInfo };
  } catch (e) {
    const err = e as { userCancelled?: boolean; message?: string };
    if (err.userCancelled) return { cancelled: true };
    return {
      cancelled: false,
      info: null,
      error: err.message ?? "purchase_failed",
    };
  }
}

/**
 * Consumable IAP for the 90-Day Plan report. Non-subscription — each
 * purchase entitles one report generation. RC still tracks it in
 * customerInfo.nonSubscriptionTransactions for restore/audit even
 * though "consumable" means the SDK finishes the transaction and
 * doesn't grant a lasting entitlement.
 *
 * Product ID must match the ASC + RC dashboard entry exactly.
 */
export const REPORT_PRODUCT_ID = "se7a_report_90day";

export async function purchaseReport(): Promise<
  | { cancelled: true }
  | { cancelled: false; info: CustomerInfo }
  | { cancelled: false; info: null; error: string }
> {
  if (!apiKey()) {
    return { cancelled: false, info: null, error: "billing_unavailable" };
  }
  try {
    const products = await Purchases.getProducts([REPORT_PRODUCT_ID]);
    const product = products[0];
    if (!product) {
      return { cancelled: false, info: null, error: "product_unavailable" };
    }
    const { customerInfo } = await Purchases.purchaseStoreProduct(product);
    return { cancelled: false, info: customerInfo };
  } catch (e) {
    const err = e as { userCancelled?: boolean; message?: string };
    if (err.userCancelled) return { cancelled: true };
    return {
      cancelled: false,
      info: null,
      error: err.message ?? "purchase_failed",
    };
  }
}

/**
 * Fetch just the report product's priceString so the CTA can show the
 * localized amount ("19 AED" for UAE, "$5" for US, etc.) instead of
 * the hardcoded 19 AED. Returns null when RC isn't configured or the
 * product isn't set up yet.
 */
export async function fetchReportPriceString(): Promise<string | null> {
  if (!apiKey()) return null;
  try {
    const products = await Purchases.getProducts([REPORT_PRODUCT_ID]);
    return products[0]?.priceString ?? null;
  } catch {
    return null;
  }
}

export async function restorePurchases(): Promise<CustomerInfo | null> {
  if (!apiKey()) return null;
  try {
    return await Purchases.restorePurchases();
  } catch {
    return null;
  }
}
