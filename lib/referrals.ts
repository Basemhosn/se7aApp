import { getAdminClient } from "@/lib/supabase/server";

/**
 * Look up who owns an invite code.
 *
 * Uses the admin client because row-level security only lets people read
 * their own profile, so this lookup always came back empty with the
 * caller's client. Returns only the two fields the invite flow needs.
 */
export async function findReferrerByCode(
  code: string
): Promise<{ user_id: string; display_name: string | null } | null> {
  const { data } = await getAdminClient()
    .from("profiles")
    .select("user_id, display_name")
    .eq("referral_code", code)
    .maybeSingle();
  return data ?? null;
}
