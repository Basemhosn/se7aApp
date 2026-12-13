/**
 * Thin RevenueCat REST API client. Server-side only — uses the RC
 * secret API key which must never touch the mobile bundle.
 *
 * Docs: https://www.revenuecat.com/docs/api-v1
 * The v1 REST API is what supports promotional entitlements; v2 is
 * data-plane focused and doesn't (as of 2026-09) expose promo grants.
 */

const RC_API_BASE = "https://api.revenuecat.com/v1";

const PRO_ENTITLEMENT_ID = process.env.RC_PRO_ENTITLEMENT_ID ?? "pro";

export interface RcPromoResult {
  ok: boolean;
  status: number;
  body?: unknown;
  error?: string;
}

/**
 * Grant a promotional entitlement to a user. `duration` can be one of
 * RC's presets ('daily','three_day','weekly','monthly','two_month',
 * 'three_month','six_month','yearly','lifetime') or 'custom' with
 * duration_seconds set.
 *
 * Returns { ok:true } on success (RC responds with the updated subscriber
 * object). On failure, returns the RC error string for the caller to log.
 * We never throw — callers decide whether the failure is retryable.
 */
export async function grantPromotionalEntitlement(args: {
  appUserId: string;
  duration?: string;
  durationSeconds?: number;
  entitlementId?: string;
}): Promise<RcPromoResult> {
  const apiKey = process.env.RC_SECRET_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 503, error: "RC_SECRET_API_KEY not set" };
  }
  const entitlement = args.entitlementId ?? PRO_ENTITLEMENT_ID;
  const url = `${RC_API_BASE}/subscribers/${encodeURIComponent(args.appUserId)}/entitlements/${encodeURIComponent(entitlement)}/promotional`;

  const body: Record<string, unknown> = {
    duration: args.duration ?? "monthly",
  };
  if (args.duration === "custom" && args.durationSeconds != null) {
    body.duration_seconds = args.durationSeconds;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, status: 0, error: (e as Error).message };
  }

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }

  if (!res.ok) {
    const message =
      parsed && typeof parsed === "object" && "message" in parsed
        ? String((parsed as { message: unknown }).message)
        : text.slice(0, 200);
    return { ok: false, status: res.status, body: parsed, error: message };
  }

  return { ok: true, status: res.status, body: parsed };
}

/**
 * Read a subscriber's active Pro entitlement directly from RC.
 *
 * Used as a fallback by lib/entitlement.getEntitlement when our own
 * `subscriptions` table shows free — covers the window between a
 * successful purchase on-device and RC's webhook landing in our
 * `/api/rc/webhook` route, which can be anywhere from 2 seconds to a
 * few minutes. Returns null when RC isn't configured, the subscriber
 * is unknown, the API call failed, or no Pro entitlement is active.
 * Never throws.
 */
export async function getSubscriberProEntitlement(
  appUserId: string
): Promise<{
  productId: string | null;
  expiresAt: string | null;
} | null> {
  const apiKey = process.env.RC_SECRET_API_KEY;
  if (!apiKey) return null;

  const url = `${RC_API_BASE}/subscribers/${encodeURIComponent(appUserId)}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      // Bypass Next.js Data Cache — entitlement reads are per-request
      // and should never be cached. We've been bitten by the Supabase
      // cache for the same reason.
      cache: "no-store",
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;

  type RcEntitlement = {
    product_identifier?: string | null;
    expires_date?: string | null;
  };
  type RcSubscriberResponse = {
    subscriber?: {
      entitlements?: Record<string, RcEntitlement>;
    };
  };

  let body: RcSubscriberResponse | null = null;
  try {
    body = (await res.json()) as RcSubscriberResponse;
  } catch {
    return null;
  }

  const ent = body?.subscriber?.entitlements?.[PRO_ENTITLEMENT_ID];
  if (!ent) return null;

  // Treat `expires_date === null` as an active non-expiring entitlement
  // (lifetime / promotional without expiration). Otherwise require the
  // expiry to be in the future.
  if (ent.expires_date) {
    const expires = new Date(ent.expires_date);
    if (!(expires.getTime() > Date.now())) return null;
  }

  return {
    productId: ent.product_identifier ?? null,
    expiresAt: ent.expires_date ?? null,
  };
}
