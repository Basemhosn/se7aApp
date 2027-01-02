import { useCallback, useRef, useState } from "react";
import {
  ActionSheetIOS,
  Alert,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { router, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import * as FileSystem from "expo-file-system";
import { Screen } from "@/components/Screen";
import { api } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/auth/AuthContext";
import { useEntitlement } from "@/lib/EntitlementContext";
import { useRamadan } from "@/lib/useRamadan";
import type { Profile } from "@/types";
import { colors, font, radius, spacing } from "@/lib/theme";

interface StreakResponse {
  current_days: number;
  longest_days: number;
}

interface WeightTrend {
  points: { weight_kg: number; logged_at: string }[];
}

interface CycleStatus {
  prefs: { enabled: boolean };
}

type IconName = keyof typeof Ionicons.glyphMap;

/**
 * "More" hub — every feature has a home here so users can find the
 * ones they don't hit daily (fasting, cycle, recipes, measurements).
 * Header shows identity + the two numbers users check most (streak,
 * weight delta). Grouped rows mirror how users think about the app:
 * habits, progress artifacts, food, account.
 */
export default function More() {
  const { user, signOut } = useAuth();
  const { i18n } = useTranslation();
  const { ent } = useEntitlement();
  const isPro = ent.is_pro;
  const isArabic = i18n.language === "ar";
  const { status: ramadan } = useRamadan();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [streak, setStreak] = useState<StreakResponse | null>(null);
  const [weightDelta, setWeightDelta] = useState<number | null>(null);
  const [cycleEnabled, setCycleEnabled] = useState(false);
  // Avatar signed URL — refreshed each profile load since Supabase
  // signed URLs expire. Null before the user has uploaded or while
  // the signed URL is still being generated.
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [reportMeta, setReportMeta] = useState<{
    week_index: number;
    total_weeks: number;
  } | null>(null);
  // Reuse a signed URL until shortly before it expires. A new one on every
  // visit made the picture reload and flash.
  const signedAvatar = useRef<{ path: string; at: number } | null>(null);
  const userId = user?.id;
  const load = useCallback(async () => {
    if (!userId) return;
    const tzOffsetMin = -new Date().getTimezoneOffset();
    const [
      { data: profileData },
      streakRes,
      trendRes,
      cycleRes,
      reportRes,
    ] = await Promise.all([
      supabase
        .from("profiles")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle(),
      api<StreakResponse>(
        `/api/streaks?tz_offset_min=${tzOffsetMin}`
      ).catch(() => null),
      api<WeightTrend>("/api/weight/trend?days=30").catch(() => null),
      api<CycleStatus>("/api/cycle/status").catch(() => null),
      api<{
        report: {
          week_index: number;
          total_weeks: number;
          checkpoints_met?: number[];
        } | null;
      }>("/api/reports/current").catch(() => ({ report: null })),
    ]);
    setProfile(profileData as Profile | null);
    setStreak(streakRes);
    if (trendRes && trendRes.points.length >= 2) {
      const first = Number(trendRes.points[0]!.weight_kg);
      const last = Number(
        trendRes.points[trendRes.points.length - 1]!.weight_kg
      );
      setWeightDelta(Math.round((last - first) * 10) / 10);
    } else {
      setWeightDelta(null);
    }
    setCycleEnabled(!!cycleRes?.prefs.enabled);
    setReportMeta(reportRes.report);
    // Refresh the avatar signed URL in parallel. Null if the user
    // hasn't uploaded yet; silently falls back to the initial-letter
    // badge in render. Signed URLs expire (1 hour TTL), which is why
    // this runs on every Home focus rather than caching.
    const path = (profileData as { avatar_url?: string | null } | null)
      ?.avatar_url;
    const signed = signedAvatar.current;
    if (path && signed?.path === path && Date.now() - signed.at < 50 * 60_000) {
      return;
    }
    signedAvatar.current = null;
    if (path) {
      try {
        const { data } = await supabase.storage
          .from("profile-pics")
          .createSignedUrl(path, 3600);
        setAvatarUrl(data?.signedUrl ?? null);
        if (data?.signedUrl) signedAvatar.current = { path, at: Date.now() };
      } catch {
        setAvatarUrl(null);
      }
    } else {
      setAvatarUrl(null);
    }
  }, [userId]);

  const pickAndUploadAvatar = useCallback(
    async (source: "camera" | "library") => {
      if (!user?.id || avatarBusy) return;
      // Request permissions first; iOS throws silently if we skip.
      const perm =
        source === "camera"
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert(
          isArabic ? "الصلاحية مرفوضة" : "Permission denied",
          isArabic
            ? "فعّل الوصول للكاميرا أو الصور من الإعدادات."
            : "Enable camera or photo library access in Settings."
        );
        return;
      }
      const result =
        source === "camera"
          ? await ImagePicker.launchCameraAsync({
              quality: 0.9,
              allowsEditing: true,
              aspect: [1, 1],
            })
          : await ImagePicker.launchImageLibraryAsync({
              mediaTypes: ["images"],
              quality: 0.9,
              allowsEditing: true,
              aspect: [1, 1],
            });
      if (result.canceled || !result.assets?.[0]) return;

      setAvatarBusy(true);
      try {
        // Resize + compress to keep avatar uploads under the 2 MB bucket
        // cap. 400×400 is plenty for the 84px display circle at @3x.
        const resized = await ImageManipulator.manipulateAsync(
          result.assets[0].uri,
          [{ resize: { width: 400 } }],
          { compress: 0.85, format: ImageManipulator.SaveFormat.JPEG }
        );
        // React Native + Supabase storage gotcha: fetch(uri).then(r =>
        // r.blob()) returns a 0-byte blob on iOS because RN's fetch
        // doesn't fully support reading local file:// URIs as blobs.
        // The upload succeeds (0 bytes written), signed URL loads 0
        // bytes, Image component renders nothing — the visible black
        // circle was the backgroundColor behind an empty <Image>.
        //
        // Correct pattern: read the file as base64 via FileSystem,
        // decode to a Uint8Array, upload the raw bytes. supabase-js
        // v2 accepts Uint8Array / ArrayBuffer and writes real bytes.
        const base64 = await FileSystem.readAsStringAsync(resized.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        if (bytes.byteLength === 0) {
          throw new Error("resized image is empty — try another photo");
        }
        const path = `${user.id}/avatar.jpg`;
        const { error: uploadErr } = await supabase.storage
          .from("profile-pics")
          .upload(path, bytes, {
            contentType: "image/jpeg",
            upsert: true,
          });
        if (uploadErr) throw uploadErr;
        const { error: profileErr } = await supabase
          .from("profiles")
          .update({ avatar_url: path })
          .eq("user_id", user.id);
        if (profileErr) throw profileErr;
        const { data, error: signErr } = await supabase.storage
          .from("profile-pics")
          .createSignedUrl(path, 3600);
        if (signErr) throw signErr;
        if (!data?.signedUrl) {
          throw new Error("signed URL missing from storage response");
        }
        setAvatarUrl(data.signedUrl);
        signedAvatar.current = { path, at: Date.now() };
      } catch (e) {
        Alert.alert(
          isArabic ? "فشل الرفع" : "Upload failed",
          (e as Error).message ?? "unknown"
        );
      } finally {
        setAvatarBusy(false);
      }
    },
    [user?.id, isArabic, avatarBusy]
  );

  const promptAvatarSource = useCallback(() => {
    if (avatarBusy) return;
    const options = [
      isArabic ? "التقط صورة" : "Take photo",
      isArabic ? "اختر من المكتبة" : "Choose from library",
      ...(avatarUrl ? [isArabic ? "احذف الصورة" : "Remove photo"] : []),
      isArabic ? "إلغاء" : "Cancel",
    ];
    const cancelIdx = options.length - 1;
    const destructiveIdx = avatarUrl ? options.length - 2 : undefined;
    const handleChoice = async (idx: number) => {
      if (idx === 0) void pickAndUploadAvatar("camera");
      else if (idx === 1) void pickAndUploadAvatar("library");
      else if (idx === destructiveIdx && user?.id) {
        try {
          await supabase.storage
            .from("profile-pics")
            .remove([`${user.id}/avatar.jpg`]);
          await supabase
            .from("profiles")
            .update({ avatar_url: null })
            .eq("user_id", user.id);
          signedAvatar.current = null;
          setAvatarUrl(null);
        } catch {
          /* silent — user can retry */
        }
      }
    };
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options,
          cancelButtonIndex: cancelIdx,
          destructiveButtonIndex: destructiveIdx,
        },
        handleChoice
      );
    } else {
      // Android fallback: 2-button Alert (camera / library). Remove is
      // less discoverable but a long-press gesture would complicate the
      // iOS-first flow; punt to a follow-up.
      Alert.alert(
        isArabic ? "تغيير الصورة" : "Change photo",
        undefined,
        [
          {
            text: isArabic ? "التقط صورة" : "Take photo",
            onPress: () => void pickAndUploadAvatar("camera"),
          },
          {
            text: isArabic ? "اختر من المكتبة" : "Choose from library",
            onPress: () => void pickAndUploadAvatar("library"),
          },
          { text: isArabic ? "إلغاء" : "Cancel", style: "cancel" },
        ]
      );
    }
  }, [avatarUrl, avatarBusy, isArabic, pickAndUploadAvatar, user?.id]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const displayName =
    profile?.display_name || user?.email?.split("@")[0] || "SE7A";
  const initial = (displayName[0] ?? "S").toUpperCase();

  return (
    <Screen>
      <ScrollView showsVerticalScrollIndicator={false}>
        {/* ── Identity header ───────────────────────────────────────── */}
        <View style={styles.head}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>
              {streak?.current_days ?? 0}
            </Text>
            <Text style={styles.statLabel}>
              {isArabic ? "أيام السلسلة" : "STREAK · DAYS"}
            </Text>
          </View>
          <Pressable
            onPress={promptAvatarSource}
            disabled={avatarBusy}
            style={styles.avatarLarge}
            accessibilityRole="button"
            accessibilityLabel={
              isArabic ? "تغيير صورة الملف الشخصي" : "Change profile picture"
            }
          >
            {avatarUrl ? (
              <Image
                source={{ uri: avatarUrl }}
                style={styles.avatarImage}
              />
            ) : (
              <Text style={styles.avatarInitial}>{initial}</Text>
            )}
            {/* Small pencil badge signals this is tappable + editable.
             * Hidden mid-upload so the busy opacity is the only feedback. */}
            {!avatarBusy ? (
              <View style={styles.avatarEditBadge}>
                <Ionicons name="pencil" size={10} color={colors.bg} />
              </View>
            ) : null}
          </Pressable>
          <View style={styles.stat}>
            <Text
              style={[
                styles.statValue,
                weightDelta !== null &&
                  weightDelta < 0 && { color: colors.mint },
                weightDelta !== null &&
                  weightDelta > 0 && { color: colors.coral },
              ]}
            >
              {weightDelta !== null
                ? `${weightDelta > 0 ? "+" : ""}${weightDelta}`
                : "—"}
            </Text>
            <Text style={styles.statLabel}>
              {isArabic ? "٣٠ يوم · كجم" : "30-DAY · KG"}
            </Text>
          </View>
        </View>
        <Text style={styles.name}>{displayName}</Text>
        {!isPro && (
          <Pressable
            onPress={() => router.push("/paywall")}
            style={styles.proCard}
          >
            <Ionicons name="star" size={16} color={colors.gold} />
            <Text style={styles.proText}>
              {isArabic ? "فعّل SE7A Pro" : "Activate SE7A Pro"}
            </Text>
            <Text style={styles.proArrow}>→</Text>
          </Pressable>
        )}

        {/* ── Featured: 90-Day Plan ────────────────────────────────── */}
        <Pressable
          onPress={() => router.push("/report")}
          style={styles.reportFeatured}
        >
          <View style={styles.reportRule} />
          <View style={{ flex: 1 }}>
            <Text style={styles.reportKicker}>
              {reportMeta
                ? isArabic
                  ? `أسبوع ${reportMeta.week_index} من ${reportMeta.total_weeks}`
                  : `WEEK ${reportMeta.week_index} OF ${reportMeta.total_weeks}`
                : isArabic
                  ? "خطة الـ ٩٠ يومًا"
                  : "90-DAY PLAN"}
            </Text>
            <Text style={styles.reportTitle}>
              {reportMeta
                ? isArabic
                  ? "افتح خطتك"
                  : "View your plan"
                : isPro
                  ? isArabic
                    ? "أنشئ خطتك"
                    : "Generate your plan"
                  : isArabic
                    ? "ترقية إلى Pro"
                    : "Upgrade to Pro"}
            </Text>
          </View>
          <Text style={styles.chevGold}>→</Text>
        </Pressable>

        {/* ── Featured: Weekly Wrapped ─────────────────────────────── */}
        <Pressable
          onPress={() => router.push("/weekly-wrapped")}
          style={styles.wrappedFeatured}
        >
          <View style={styles.wrappedRule} />
          <View style={{ flex: 1 }}>
            <Text style={styles.wrappedKicker}>
              {isArabic ? "المراجعة الأسبوعية" : "WEEKLY REVIEW"}
            </Text>
            <Text style={styles.wrappedTitle}>
              {isArabic ? "شاهد الملخص" : "See your week"}
            </Text>
          </View>
          <Text style={styles.chevGold}>→</Text>
        </Pressable>

        {/* ── Habits ───────────────────────────────────────────────── */}
        <SectionHeader
          label={isArabic ? "العادات" : "Habits"}
          isArabic={isArabic}
        />
        <MoreRow
          icon="restaurant-outline"
          label={isArabic ? "الوجبات" : "Meals"}
          hint={
            isArabic
              ? "توصيات، الأسبوع، وصفات"
              : "Recommendations, week, recipes"
          }
          onPress={() => router.push("/meals" as never)}
        />
        <MoreRow
          icon="hourglass-outline"
          label={isArabic ? "الصيام" : "Fasting"}
          onPress={() => router.push("/fasting")}
        />
        {cycleEnabled && (
          <MoreRow
            icon="water-outline"
            label={isArabic ? "الدورة" : "Cycle"}
            onPress={() => router.push("/cycle")}
          />
        )}
        {ramadan?.active && (
          <MoreRow
            icon="moon-outline"
            label={isArabic ? "وضع رمضان" : "Ramadan mode"}
            onPress={() => router.push("/settings")}
            hint={
              ramadan.day_num !== null && ramadan.total_days !== null
                ? isArabic
                  ? `يوم ${ramadan.day_num} من ${ramadan.total_days}`
                  : `Day ${ramadan.day_num} of ${ramadan.total_days}`
                : undefined
            }
          />
        )}

        {/* ── Progress ─────────────────────────────────────────────── */}
        <SectionHeader
          label={isArabic ? "التقدم" : "Progress"}
          isArabic={isArabic}
        />
        <MoreRow
          icon="sparkles-outline"
          label={isArabic ? "الأنماط" : "Patterns"}
          hint={isArabic ? "ما لاحظه SE7A" : "What SE7A noticed"}
          onPress={() => router.push("/insights")}
        />
        <MoreRow
          icon="calendar-outline"
          label={isArabic ? "التقويم" : "Calendar"}
          onPress={() => router.push("/calendar")}
        />
        <MoreRow
          icon="trophy-outline"
          label={isArabic ? "الإنجازات" : "Achievements"}
          hint={isArabic ? "40 شارة قابلة للفتح" : "40 badges to unlock"}
          onPress={() => router.push("/achievements" as never)}
        />
        <MoreRow
          icon="body-outline"
          label={isArabic ? "الجسم" : "Body"}
          hint={
            isArabic
              ? "مسح، صور، مقاسات"
              : "Scan, photos, measurements"
          }
          onPress={() => router.push("/body" as never)}
        />

        {/* ── Food ─────────────────────────────────────────────────── */}
        <SectionHeader
          label={isArabic ? "الطعام" : "Food"}
          isArabic={isArabic}
        />
        <MoreRow
          icon="add-circle-outline"
          label={isArabic ? "أضف يدوياً" : "Log meal manually"}
          onPress={() => router.push("/manual-meal")}
        />

        {/* ── Account ──────────────────────────────────────────────── */}
        <SectionHeader
          label={isArabic ? "الحساب" : "Account"}
          isArabic={isArabic}
        />
        <MoreRow
          icon="settings-outline"
          label={isArabic ? "الإعدادات" : "Settings"}
          onPress={() => router.push("/settings")}
        />
        <MoreRow
          icon="language-outline"
          label={isArabic ? "اللغة" : "Language"}
          onPress={() => router.push("/language")}
        />
        <MoreRow
          icon="log-out-outline"
          label={isArabic ? "تسجيل الخروج" : "Sign out"}
          onPress={async () => {
            await signOut();
            router.replace("/landing");
          }}
          tint={colors.coral}
          last
        />

        <View style={{ height: spacing.xl }} />
      </ScrollView>
    </Screen>
  );
}

function SectionHeader({
  label,
  isArabic: _isArabic,
}: {
  label: string;
  isArabic: boolean;
}) {
  return (
    <View style={styles.sectionHead}>
      <Text style={styles.sectionLabel}>{label.toUpperCase()}</Text>
    </View>
  );
}

function MoreRow({
  icon,
  label,
  hint,
  onPress,
  tint,
  last,
}: {
  icon: IconName;
  label: string;
  hint?: string;
  onPress: () => void;
  tint?: string;
  last?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.row, last && { borderBottomWidth: 0 }]}
    >
      <View style={styles.rowIcon}>
        <Ionicons name={icon} size={18} color={tint ?? colors.ink} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.rowLabel, tint ? { color: tint } : null]}>
          {label}
        </Text>
        {hint && <Text style={styles.rowHint}>{hint}</Text>}
      </View>
      <Text style={styles.chev}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  stat: { alignItems: "center", gap: 2, minWidth: 72 },
  statValue: {
    fontFamily: font.displayBold,
    fontSize: 26,
    color: colors.ink,
  },
  statLabel: {
    fontFamily: font.mono,
    fontSize: 9,
    color: colors.dim,
    letterSpacing: 1.2,
  },
  avatarLarge: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: colors.panel,
    borderWidth: 2,
    borderColor: colors.gold,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  avatarImage: {
    width: "100%",
    height: "100%",
  },
  avatarInitial: {
    fontFamily: font.displayBold,
    fontSize: 32,
    color: colors.gold,
  },
  avatarEditBadge: {
    position: "absolute",
    bottom: 2,
    right: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: colors.gold,
    borderWidth: 2,
    borderColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
  },
  name: {
    fontFamily: font.displayBold,
    fontSize: 22,
    color: colors.ink,
    textAlign: "center",
    marginTop: spacing.sm,
  },
  proCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.gold,
    borderRadius: radius.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    marginTop: spacing.md,
  },
  proText: {
    fontFamily: font.displayBold,
    fontSize: 14,
    color: colors.gold,
    flex: 1,
  },
  proArrow: {
    fontFamily: font.displayBold,
    fontSize: 16,
    color: colors.gold,
  },
  reportFeatured: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.md,
    marginTop: spacing.md,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  reportRule: {
    width: 2,
    alignSelf: "stretch",
    backgroundColor: colors.gold,
  },
  reportKicker: {
    fontFamily: font.mono,
    fontSize: 10,
    color: colors.gold,
    letterSpacing: 1.4,
  },
  reportTitle: {
    fontFamily: font.displayBold,
    fontSize: 17,
    color: colors.ink,
    marginTop: 2,
  },
  wrappedFeatured: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderColor: colors.line,
  },
  wrappedRule: {
    width: 2,
    alignSelf: "stretch",
    backgroundColor: colors.line,
  },
  wrappedKicker: {
    fontFamily: font.mono,
    fontSize: 10,
    color: colors.gold,
    letterSpacing: 1.4,
  },
  wrappedTitle: {
    fontFamily: font.displayBold,
    fontSize: 17,
    color: colors.ink,
    marginTop: 2,
  },
  chevGold: {
    fontFamily: font.displayBold,
    fontSize: 22,
    color: colors.gold,
  },
  sectionHead: {
    marginTop: spacing.lg,
    marginBottom: spacing.xs,
    paddingHorizontal: 4,
  },
  sectionLabel: {
    fontFamily: font.mono,
    fontSize: 10,
    color: colors.dim,
    letterSpacing: 1.4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  rowLabel: {
    fontFamily: font.body,
    fontSize: 15,
    color: colors.ink,
  },
  rowHint: {
    fontFamily: font.mono,
    fontSize: 11,
    color: colors.dim,
    marginTop: 2,
  },
  chev: {
    fontFamily: font.body,
    fontSize: 22,
    color: colors.dim,
    marginLeft: 4,
  },
});
