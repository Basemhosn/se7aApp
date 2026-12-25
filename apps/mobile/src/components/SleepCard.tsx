import { StyleSheet, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Card } from "./Card";
import { colors, font, spacing } from "@/lib/theme";

interface Props {
  lastNight: {
    duration_minutes: number;
    sleep_score: number | null;
    hrv_ms: number | null;
    source: string;
  } | null;
  sevenDay: {
    nights_logged: number;
    avg_duration_minutes: number | null;
  };
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Home-screen sleep summary. Only renders when there is last-night
 * data OR at least one night in the 7-day window. No empty state —
 * users without a tracker don't need to see "0 nights logged."
 */
export function SleepCard({ lastNight, sevenDay }: Props) {
  const { t } = useTranslation();
  if (!lastNight && sevenDay.nights_logged === 0) return null;

  return (
    <Card kicker={t("home.sleep_card.kicker")} tone="info">
      <View style={styles.row}>
        <View style={styles.cell}>
          <Text style={styles.value}>
            {lastNight ? formatDuration(lastNight.duration_minutes) : "—"}
          </Text>
          <Text style={styles.label}>{t("home.sleep_card.last_night")}</Text>
        </View>
        <View style={styles.cell}>
          <Text style={styles.value}>
            {lastNight?.sleep_score != null ? String(lastNight.sleep_score) : "—"}
          </Text>
          <Text style={styles.label}>{t("home.sleep_card.score")}</Text>
        </View>
        <View style={styles.cell}>
          <Text style={styles.value}>
            {sevenDay.avg_duration_minutes != null
              ? formatDuration(sevenDay.avg_duration_minutes)
              : "—"}
          </Text>
          <Text style={styles.label}>{t("home.sleep_card.seven_day_avg")}</Text>
        </View>
      </View>
      {lastNight ? (
        <Text style={styles.source}>
          {t("home.sleep_card.source", { source: capitalize(lastNight.source) })}
        </Text>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  cell: {
    flex: 1,
    alignItems: "flex-start",
  },
  value: {
    fontFamily: font.displayBold,
    fontSize: 22,
    color: colors.ink,
  },
  label: {
    fontFamily: font.mono,
    fontSize: 10,
    letterSpacing: 1.1,
    color: colors.dim,
    marginTop: 4,
  },
  source: {
    fontFamily: font.body,
    fontSize: 11,
    color: colors.dim,
    marginTop: 4,
  },
});
