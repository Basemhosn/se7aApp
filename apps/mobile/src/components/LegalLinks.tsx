import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { PRIVACY_URL, TERMS_URL } from "@/lib/legalUrls";
import { colors, font, spacing } from "@/lib/theme";

/**
 * Terms + Privacy links for every screen that sells a subscription.
 * Apple requires both to be reachable in the app (Developer Program
 * License Agreement, Schedule 2, section 3.8(b)).
 */
export function LegalLinks() {
  const { i18n } = useTranslation();
  const isArabic = i18n.language === "ar";
  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => Linking.openURL(TERMS_URL)}
        accessibilityRole="link"
        hitSlop={10}
      >
        <Text style={styles.link}>
          {isArabic ? "الشروط والأحكام" : "Terms of Service"}
        </Text>
      </Pressable>
      <Text style={styles.dot}>·</Text>
      <Pressable
        onPress={() => Linking.openURL(PRIVACY_URL)}
        accessibilityRole="link"
        hitSlop={10}
      >
        <Text style={styles.link}>
          {isArabic ? "سياسة الخصوصية" : "Privacy Policy"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
  },
  link: {
    fontFamily: font.body,
    fontSize: 13,
    color: colors.gold,
    textDecorationLine: "underline",
  },
  dot: { fontFamily: font.body, fontSize: 13, color: colors.dim },
});
