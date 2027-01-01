import { Alert, Platform } from "react-native";
import type { TFunction } from "i18next";
import type { HealthSyncCategory, HealthSyncResult } from "./useHealthSync";

/**
 * Tell the user what a manual health resync actually did. HealthKit
 * never says whether a category was denied, only that there's nothing
 * to read, so empty categories get a hint to check access instead of
 * being reported as synced.
 */
export function showHealthSyncResult(res: HealthSyncResult, t: TFunction) {
  const app = Platform.OS === "ios" ? "Apple Health" : "Health Connect";
  const accessHint =
    Platform.OS === "ios"
      ? t("home.resync_access_hint_ios")
      : t("home.resync_access_hint_android");

  if (!res.ok) {
    if (res.reason === "auth_failed") {
      Alert.alert(t("home.resync_auth_failed_title"), accessHint);
    } else {
      Alert.alert(
        t("home.resync_unsupported_title"),
        t("home.resync_unsupported_body")
      );
    }
    return;
  }

  const names = (categories: HealthSyncCategory[]) =>
    categories
      .map((c) => t(`home.resync_category.${c}`))
      .join(t("home.resync_separator"));

  const lines: string[] = [];
  if (res.synced.length > 0) {
    lines.push(t("home.resync_updated", { items: names(res.synced) }));
  }
  if (res.failed.length > 0) {
    lines.push(t("home.resync_failed", { items: names(res.failed) }));
  }
  if (res.empty.length > 0) {
    lines.push(
      `${t("home.resync_empty", { items: names(res.empty) })} ${accessHint}`
    );
  }

  const title =
    res.failed.length > 0
      ? t("home.resync_partial_title")
      : res.synced.length > 0
        ? t("home.resync_success_title", { app })
        : t("home.resync_none_title");
  Alert.alert(title, lines.join("\n\n"));
}
