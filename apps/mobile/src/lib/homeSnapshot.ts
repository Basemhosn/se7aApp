import AsyncStorage from "@react-native-async-storage/async-storage";
import { dehydrate, hydrate, type DehydratedState } from "@tanstack/react-query";
import type { Profile } from "@/types";
import { queryClient } from "./queryClient";

/**
 * Last-seen Home data other than the ledger (see ledgerCache.ts): profile
 * targets, streak, water, sleep and so on. Restored on cold start so the
 * first frame is complete, rather than showing default targets and a zero
 * streak that jump when the network responds. Never authoritative: the
 * normal fetches run regardless and overwrite it.
 */
const KEY = "home_snapshot_v1";

interface Snapshot {
  user_id: string;
  day: string;
  profile: Profile | null;
  queries: DehydratedState;
}

export async function saveHomeSnapshot(
  userId: string,
  day: string,
  profile: Profile | null
): Promise<void> {
  const snapshot: Snapshot = {
    user_id: userId,
    day,
    profile,
    queries: dehydrate(queryClient, {
      shouldDehydrateMutation: () => false,
      shouldDehydrateQuery: (q) =>
        q.queryKey[0] === "home" && q.state.status === "success",
    }),
  };
  await AsyncStorage.setItem(KEY, JSON.stringify(snapshot)).catch(() => {});
}

/**
 * Put the saved queries back in the query cache and return the profile.
 * The queries are about "today", so they are only used on the day they
 * were saved. hydrate() never replaces newer data already in the cache.
 */
export async function restoreHomeSnapshot(
  userId: string,
  day: string
): Promise<Profile | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (!raw) return null;
    const snapshot = JSON.parse(raw) as Snapshot;
    if (snapshot.user_id !== userId) return null;
    if (snapshot.day === day) hydrate(queryClient, snapshot.queries);
    return snapshot.profile;
  } catch {
    return null;
  }
}

export async function clearHomeSnapshot(): Promise<void> {
  await AsyncStorage.removeItem(KEY).catch(() => {});
}
