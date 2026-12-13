import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/server";
import { getSubscriberProEntitlement } from "@/lib/rcApi";

/**
 * Server-side Pro entitlement check.
 *
 * Reads from v_active_pro (the "is_pro right now" view over subscriptions).
 * The mobile RC SDK renders the paywall client-side for UX responsiveness,
 * but every Pro-only route must re-check server-side — a jailbroken client
 * can lie about entitlements. Source of truth is RevenueCat's webhook.
 */
export interface EntitlementStatus {
  is_pro: boolean;
  tier: "free" | "pro";
  status: string;
  product_id: string | null;
  expires_at: string | null;
  will_renew: boolean;
}

const FREE: EntitlementStatus = {
  is_pro: false,
  tier: "free",
  status: "inactive",
  product_id: null,
  expires_at: null,
  will_renew: false,
};

export async function getEntitlement(
  supabase: SupabaseClient,
  userId: string
): Promise<EntitlementStatus> {
  // Apple App Review reviewer bypass. Set APPLE_REVIEW_USER_ID on Vercel
  // to the Supabase auth.users.id of the reviewer account, and that user
  // alone gets forced-Pro without needing a real RevenueCat subscription.
  // UUID is not guessable, env var is server-only — safe to ship.
  const reviewerId = process.env.APPLE_REVIEW_USER_ID;
  if (reviewerId && userId === reviewerId) {
    return {
      is_pro: true,
      tier: "pro",
      status: "active",
      product_id: "apple_review_override",
      expires_at: null,
      will_renew: false,
    };
  }

  const { data } = await supabase
    .from("v_active_pro")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();

  // Fast path: Supabase already knows the user is Pro. Trust it and skip
  // the RC round-trip.
  if (data?.is_pro) {
    return {
      is_pro: true,
      tier: (data.tier ?? "pro") as "free" | "pro",
      status: (data.status ?? "active") as string,
      product_id: data.rc_product_id ?? null,
      expires_at: data.expires_at ?? null,
      will_renew: !!data.will_renew,
    };
  }

  // Fallback: Supabase says free. That might be true, OR we may be in
  // the window between a fresh on-device purchase and the RC webhook
  // landing in /api/rc/webhook (usually 2s-2min, occasionally longer).
  // Ask RC directly before billing the user as free. Only runs for
  // users who aren't already Pro in our table, so Pro users in steady
  // state pay no latency cost.
  const rcEnt = await getSubscriberProEntitlement(userId);
  if (rcEnt) {
    // Backfill our subscriptions row so future requests take the fast
    // path above. Uses admin client (service role) so RLS doesn't
    // block the write. Non-blocking — if the upsert fails for any
    // reason, we still return Pro for this request; next request
    // will hit RC again and retry the backfill.
    try {
      const admin = getAdminClient();
      await admin.from("subscriptions").upsert(
        {
          user_id: userId,
          tier: "pro",
          status: "active",
          rc_app_user_id: userId,
          rc_product_id: rcEnt.productId,
          expires_at: rcEnt.expiresAt,
          will_renew: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      );
    } catch {
      /* best-effort backfill; next request retries */
    }
    return {
      is_pro: true,
      tier: "pro",
      status: "active",
      product_id: rcEnt.productId,
      expires_at: rcEnt.expiresAt,
      will_renew: true,
    };
  }

  // Still no Pro — either Supabase had a stale "free" row, or the user
  // genuinely isn't subscribed. Map through the Supabase row if present.
  if (!data) return FREE;
  return {
    is_pro: !!data.is_pro,
    tier: (data.tier ?? "free") as "free" | "pro",
    status: (data.status ?? "inactive") as string,
    product_id: data.rc_product_id ?? null,
    expires_at: data.expires_at ?? null,
    will_renew: !!data.will_renew,
  };
}

/**
 * Guard a route handler with a Pro check. Returns null if allowed,
 * otherwise a NextResponse to return immediately.
 */
export async function requirePro(
  supabase: SupabaseClient,
  userId: string,
  feature: string
): Promise<NextResponse | null> {
  const ent = await getEntitlement(supabase, userId);
  if (ent.is_pro) return null;
  return NextResponse.json(
    {
      error: "pro_required",
      details: `${feature} is a Pro feature. Upgrade to unlock.`,
      feature,
      current_tier: ent.tier,
    },
    { status: 402 }
  );
}
