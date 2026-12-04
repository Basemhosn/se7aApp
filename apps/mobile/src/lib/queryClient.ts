import { QueryClient } from "@tanstack/react-query";

// Single process-wide QueryClient. Lives at module scope so
// hot-reloads during dev don't wipe the cache between renders.
//
// Defaults tuned for a nutrition tracker where the same endpoints are
// hit as the user bounces between tabs:
//   - staleTime 30s: within half a minute of logging a meal, don't
//     refetch on every focus — the data hasn't meaningfully changed.
//   - gcTime 10m: keep cached pages around after unmount so Home →
//     Log → Home shows instantly.
//   - retry 1: our `api()` already has a 20s timeout and fire-and-forget
//     error handling. One retry handles transient flakes without
//     stacking requests.
//   - refetchOnWindowFocus false: RN doesn't have a window to focus.
//     Expo Router's useFocusEffect is the mobile analog — we trigger
//     refetches explicitly via query invalidation on mutations.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
    },
  },
});
