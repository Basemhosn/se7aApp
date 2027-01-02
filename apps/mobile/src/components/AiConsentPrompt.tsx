import { useEffect, useRef, useState } from "react";
import {
  BackHandler,
  Keyboard,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTranslation } from "react-i18next";
import { Btn } from "@/components/Btn";
import { LegalLinks } from "@/components/LegalLinks";
import { registerAiConsentPresenter } from "@/lib/aiConsent";
import { colors, font, radius, spacing } from "@/lib/theme";

/**
 * Full-screen question shown before the first AI request. Mounted once
 * at the provider root; aiConsent.ts opens it. A plain overlay, not a
 * native Modal, so it can't collide with another one on iOS.
 */
export function AiConsentPrompt() {
  const { t } = useTranslation();
  const [visible, setVisible] = useState(false);
  const resolveRef = useRef<((allowed: boolean) => void) | null>(null);

  const answer = (allowed: boolean) => {
    setVisible(false);
    resolveRef.current?.(allowed);
    resolveRef.current = null;
  };

  useEffect(() => {
    const unregister = registerAiConsentPresenter(
      () =>
        new Promise<boolean>((resolve) => {
          Keyboard.dismiss();
          resolveRef.current = resolve;
          setVisible(true);
        })
    );
    return () => {
      unregister();
      resolveRef.current?.(false);
      resolveRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      answer(false);
      return true;
    });
    return () => sub.remove();
  }, [visible]);

  if (!visible) return null;

  const sections = ["what", "who", "control"] as const;
  return (
    <View style={styles.overlay} accessibilityViewIsModal>
      <SafeAreaView style={styles.safe}>
        <ScrollView contentContainerStyle={styles.content}>
          <Text style={styles.title} accessibilityRole="header">
            {t("ai_consent.title")}
          </Text>
          <Text style={styles.body}>{t("ai_consent.intro")}</Text>
          {sections.map((s) => (
            <View key={s} style={styles.card}>
              <Text style={styles.cardTitle}>{t(`ai_consent.${s}_title`)}</Text>
              <Text style={styles.body}>{t(`ai_consent.${s}_body`)}</Text>
            </View>
          ))}
          <LegalLinks />
        </ScrollView>
        <View style={styles.actions}>
          {/* Apple asks that the app itself says who receives the data. */}
          <Text style={styles.providers}>{t("ai_consent.providers")}</Text>
          <Btn label={t("ai_consent.allow")} onPress={() => answer(true)} />
          <Btn
            variant="ghost"
            label={t("ai_consent.decline")}
            onPress={() => answer(false)}
          />
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.bg,
    zIndex: 9000,
    elevation: 9000,
  },
  safe: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.md },
  title: { fontFamily: font.displayBold, fontSize: 26, color: colors.ink },
  card: {
    backgroundColor: colors.panel,
    borderColor: colors.line,
    borderWidth: 1,
    borderRadius: radius.lg,
    padding: spacing.md,
    gap: spacing.xs,
  },
  cardTitle: { fontFamily: font.bodyBold, fontSize: 15, color: colors.ink },
  body: {
    fontFamily: font.body,
    fontSize: 15,
    lineHeight: 22,
    color: colors.dim,
  },
  providers: {
    fontFamily: font.body,
    fontSize: 12,
    color: colors.dim,
    textAlign: "center",
  },
  actions: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    paddingTop: spacing.sm,
    gap: spacing.sm,
  },
});
