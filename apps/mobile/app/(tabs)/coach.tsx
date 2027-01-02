import { memo, useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router } from "expo-router";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { api, ProRequiredError, streamTextPost } from "@/lib/api";
import { Btn } from "@/components/Btn";
import { InlineMarkdown } from "@/components/InlineMarkdown";
import { useEntitlement } from "@/lib/EntitlementContext";
import { colors, font, radius, spacing } from "@/lib/theme";

interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
}

interface HistoryResponse {
  messages: Message[];
}

interface Suggestion {
  icon: keyof typeof Ionicons.glyphMap;
  en: string;
  ar: string;
}

const SUGGESTIONS: Suggestion[] = [
  {
    icon: "restaurant-outline",
    en: "What should I eat right now?",
    ar: "شنو آكل هالحين؟",
  },
  {
    icon: "trending-up-outline",
    en: "How's my week going?",
    ar: "كيف أسبوعي؟",
  },
  {
    icon: "fitness-outline",
    en: "How do I hit my next PR?",
    ar: "كيف أكسر الPR القادم؟",
  },
  {
    icon: "flame-outline",
    en: "Am I eating enough protein?",
    ar: "أكل بروتين كافي؟",
  },
];

export default function Coach() {
  const { t, i18n } = useTranslation();
  const isArabic = i18n.language === "ar";
  const { ent, loading: entLoading } = useEntitlement();
  const insets = useSafeAreaInsets();
  // Input bar sits above the floating pill tab bar. Pill geometry:
  //   bottom: Math.max(insets.bottom, 8) + 4
  //   height: ~68pt (paddingVertical 8 × 2 + icon slot 44 + item
  //                  paddingVertical 4 × 2)
  // Input clears pill top with a 16pt breathing gap. Matches the
  // QuickLogFab math so the two floating UI elements stay aligned.
  const inputBarBottomInset = Math.max(insets.bottom, 8) + 4 + 68 + 16;
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const scrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<HistoryResponse>("/api/chat/history?limit=50");
      setMessages(res.messages);
    } catch (e) {
      setErr((e as Error).message || t("coach.error_load"));
    }
    setLoading(false);
  }, [t]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (messages.length > 0) {
      requestAnimationFrame(() =>
        scrollRef.current?.scrollToEnd({ animated: true })
      );
    }
  }, [messages]);

  const sendMessage = async (text: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    setInput("");
    setErr("");
    const userTurnId = Date.now();
    const assistantTurnId = userTurnId + 1;
    const optimistic: Message = {
      id: userTurnId,
      role: "user",
      content: clean,
      created_at: new Date().toISOString(),
    };
    // Push the user turn + an empty assistant placeholder in one batch
    // so the streamed response fills in-place rather than popping a
    // second bubble when the first chunk arrives.
    setMessages((m) => [
      ...m,
      optimistic,
      {
        id: assistantTurnId,
        role: "assistant",
        content: "",
        created_at: new Date().toISOString(),
      },
    ]);
    setBusy(true);
    try {
      await streamTextPost(
        "/api/chat/send",
        { content: clean },
        (full) => {
          // Overwrite the assistant placeholder with the accumulated
          // text on every network flush.
          setMessages((m) =>
            m.map((msg) =>
              msg.id === assistantTurnId ? { ...msg, content: full } : msg
            )
          );
        }
      );
    } catch (e) {
      // Drop the empty assistant placeholder on failure — the UX is
      // the user's turn + an error banner, not a blank reply bubble.
      setMessages((m) => m.filter((msg) => msg.id !== assistantTurnId));
      if (e instanceof ProRequiredError) {
        router.push({ pathname: "/paywall", params: { feature: "ai_coach" } });
      } else {
        setErr((e as Error).message || t("coach.error_send"));
      }
    }
    setBusy(false);
  };

  if (!entLoading && !ent.is_pro) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <View style={styles.headRow}>
          <Text style={styles.headTitle}>{t("coach.title")}</Text>
          <Pressable
            style={styles.headAvatar}
            onPress={() => router.push("/settings")}
          >
            <Ionicons name="person-outline" size={18} color={colors.ink} />
          </Pressable>
        </View>
        <View style={styles.gate}>
          <Text style={styles.gateKicker}>PRO</Text>
          <Text style={styles.gateH}>
            {isArabic ? "الكوتش على Pro" : "Coach is a Pro feature"}
          </Text>
          <Text style={styles.gateBody}>
            {isArabic
              ? "دردشة مع كوتش يعرف سجلك، أهدافك، وPR اللي كسرتها هالأسبوع."
              : "Chat with an AI dietitian that knows your logs, goals, and the PRs you broke this week."}
          </Text>
          <View style={{ height: spacing.md }} />
          <Btn
            label={isArabic ? "افتح Pro" : "Unlock Pro"}
            onPress={() =>
              router.push({
                pathname: "/paywall",
                params: { feature: "ai_coach" },
              })
            }
          />
        </View>
      </SafeAreaView>
    );
  }

  const canSend = !!input.trim() && !busy;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.headRow}>
        <View>
          <Text style={styles.headTitle}>{t("coach.title")}</Text>
          {busy ? (
            <Text style={styles.headSub}>
              {isArabic ? "يفكر…" : "Thinking…"}
            </Text>
          ) : null}
        </View>
        <Pressable
          style={styles.headAvatar}
          onPress={() => router.push("/settings")}
        >
          <Ionicons name="person-outline" size={18} color={colors.ink} />
        </Pressable>
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={styles.flex}
        keyboardVerticalOffset={80}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.transcript}
          contentContainerStyle={styles.transcriptContent}
          keyboardShouldPersistTaps="handled"
        >
          {loading ? (
            <View style={{ marginTop: spacing.xl, alignItems: "center" }}>
              <TypingDots />
            </View>
          ) : messages.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.emptyTitle}>{t("coach.empty_title")}</Text>
              <Text style={styles.emptyBody}>{t("coach.empty_body")}</Text>
              <View style={styles.promptStack}>
                {SUGGESTIONS.map((s) => {
                  const text = isArabic ? s.ar : s.en;
                  return (
                    <Pressable
                      key={s.en}
                      onPress={() => sendMessage(text)}
                      style={styles.promptCard}
                    >
                      <View style={styles.promptIcon}>
                        <Ionicons
                          name={s.icon}
                          size={18}
                          color={colors.gold}
                        />
                      </View>
                      <Text style={styles.promptText}>{text}</Text>
                      <Ionicons
                        name="chevron-forward"
                        size={16}
                        color={colors.dim}
                      />
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : (
            messages.map((m, i) => {
              const prev = messages[i - 1];
              const groupWithPrev = prev && prev.role === m.role;
              return <Bubble key={m.id} msg={m} groupWithPrev={groupWithPrev} />;
            })
          )}
          {busy && (
            <View style={styles.assistantRow}>
              <View style={styles.coachAvatar}>
                <Image
                  source={require("../../assets/icon.png")}
                  style={styles.coachAvatarImg}
                />
              </View>
              <View style={[styles.bubble, styles.bubbleAssistant, styles.typingBubble]}>
                <TypingDots />
              </View>
            </View>
          )}
          {!!err && <Text style={styles.err}>{err}</Text>}
        </ScrollView>

        <View style={[styles.inputBar, { paddingBottom: inputBarBottomInset }]}>
          <View style={[styles.inputPill, busy && { opacity: 0.6 }]}>
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder={t("coach.input_placeholder")}
              placeholderTextColor={colors.dim}
              style={styles.input}
              multiline
              maxLength={2000}
              editable={!busy}
            />
            <Pressable
              onPress={() => sendMessage(input)}
              disabled={!canSend}
              style={[
                styles.sendBtn,
                !canSend && styles.sendBtnDisabled,
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={20}
                color={canSend ? colors.bg : colors.dim}
              />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

// Memoised so a streamed reply or a keystroke doesn't re-render the whole
// conversation, only the message that changed.
const Bubble = memo(function Bubble({
  msg,
  groupWithPrev,
}: {
  msg: Message;
  groupWithPrev?: boolean;
}) {
  const isUser = msg.role === "user";
  const bubble = (
    <View
      style={[
        styles.bubble,
        isUser ? styles.bubbleUser : styles.bubbleAssistant,
        groupWithPrev && { marginTop: 2 },
        // Sharpen the tail-side corner when it's the first of a group.
        !groupWithPrev &&
          (isUser
            ? { borderBottomRightRadius: 4 }
            : { borderBottomLeftRadius: 4 }),
      ]}
    >
      {isUser ? (
        <Text style={styles.userText}>{msg.content}</Text>
      ) : (
        <InlineMarkdown
          text={msg.content}
          style={styles.assistantText}
          boldStyle={{ fontFamily: font.bodyBold }}
        />
      )}
    </View>
  );

  if (isUser) return bubble;

  // Assistant row: SE7A mark on the left of the first message in a
  // group (not every bubble when the response is split across turns).
  return (
    <View style={styles.assistantRow}>
      {!groupWithPrev ? (
        <View style={styles.coachAvatar}>
          <Image
            source={require("../../assets/icon.png")}
            style={styles.coachAvatarImg}
          />
        </View>
      ) : (
        <View style={styles.coachAvatarSpacer} />
      )}
      <View style={{ flex: 1 }}>{bubble}</View>
    </View>
  );
});

function TypingDots() {
  const [a] = useState(new Animated.Value(0));
  const [b] = useState(new Animated.Value(0));
  const [c] = useState(new Animated.Value(0));

  useEffect(() => {
    const cycle = (v: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(v, {
            toValue: 1,
            duration: 320,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(v, {
            toValue: 0,
            duration: 320,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ])
      );
    const A = cycle(a, 0);
    const B = cycle(b, 150);
    const C = cycle(c, 300);
    A.start();
    B.start();
    C.start();
    return () => {
      A.stop();
      B.stop();
      C.stop();
    };
  }, [a, b, c]);

  const dotStyle = (v: Animated.Value) => ({
    opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }),
    transform: [
      {
        translateY: v.interpolate({
          inputRange: [0, 1],
          outputRange: [0, -3],
        }),
      },
    ],
  });

  return (
    <View style={styles.dotsRow}>
      <Animated.View style={[styles.dot, dotStyle(a)]} />
      <Animated.View style={[styles.dot, dotStyle(b)]} />
      <Animated.View style={[styles.dot, dotStyle(c)]} />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  headRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  headTitle: {
    color: colors.ink,
    fontFamily: font.displayBold,
    fontSize: 28,
  },
  headSub: {
    color: colors.dim,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 0.6,
    marginTop: 2,
  },
  headAvatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  gate: {
    flex: 1,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xl,
    gap: spacing.xs,
    justifyContent: "center",
  },
  gateKicker: {
    fontFamily: font.mono,
    fontSize: 11,
    color: colors.gold,
    letterSpacing: 1.4,
  },
  gateH: {
    fontFamily: font.displayBold,
    fontSize: 28,
    color: colors.ink,
  },
  gateBody: {
    fontFamily: font.body,
    fontSize: 15,
    color: colors.dim,
    lineHeight: 22,
    marginTop: 4,
  },
  transcript: { flex: 1 },
  transcriptContent: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    // Extra bottom padding so the latest chat bubbles aren't hidden
    // under the floating pill tab bar when the user is at the end.
    paddingBottom: spacing.xxl * 2,
    gap: spacing.sm,
  },
  empty: {
    marginTop: spacing.xl,
    alignItems: "flex-start",
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  emptyKicker: {
    fontFamily: font.mono,
    fontSize: 11,
    color: colors.gold,
    letterSpacing: 1.8,
  },
  emptyRule: {
    width: 40,
    height: 1,
    backgroundColor: colors.gold,
    marginVertical: spacing.md,
  },
  emptyTitle: {
    fontFamily: font.displayBold,
    fontSize: 26,
    color: colors.ink,
  },
  emptyBody: {
    fontFamily: font.body,
    fontSize: 14,
    color: colors.dim,
    lineHeight: 21,
    marginTop: 4,
    marginBottom: spacing.md,
  },
  promptStack: {
    marginTop: spacing.lg,
    gap: spacing.sm,
    width: "100%",
  },
  promptCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  promptIcon: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: colors.gold + "18",
    alignItems: "center",
    justifyContent: "center",
  },
  promptText: {
    flex: 1,
    fontFamily: font.body,
    fontSize: 14,
    color: colors.ink,
    lineHeight: 20,
  },
  bubble: {
    padding: spacing.md,
    borderRadius: radius.lg,
    maxWidth: "88%",
  },
  bubbleUser: {
    alignSelf: "flex-end",
    backgroundColor: colors.gold,
  },
  bubbleAssistant: {
    alignSelf: "flex-start",
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.line,
  },
  assistantRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
  },
  coachAvatar: {
    width: 28,
    height: 28,
    borderRadius: 14,
    overflow: "hidden",
    backgroundColor: colors.panel2,
    marginBottom: 4,
  },
  coachAvatarImg: {
    width: 28,
    height: 28,
    resizeMode: "cover",
  },
  coachAvatarSpacer: {
    width: 28,
  },
  typingBubble: {
    paddingVertical: 14,
    paddingHorizontal: spacing.md,
  },
  userText: {
    fontFamily: font.body,
    fontSize: 15,
    color: colors.bg,
    lineHeight: 22,
  },
  assistantText: {
    fontFamily: font.body,
    fontSize: 15,
    color: colors.ink,
    lineHeight: 22,
  },
  dotsRow: {
    flexDirection: "row",
    gap: 6,
    alignItems: "center",
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: colors.gold,
  },
  inputBar: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.bg,
  },
  inputPill: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.sm,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 26,
    paddingLeft: spacing.md,
    paddingRight: 6,
    paddingVertical: 6,
  },
  input: {
    flex: 1,
    minHeight: 32,
    maxHeight: 120,
    color: colors.ink,
    fontFamily: font.body,
    fontSize: 15,
    paddingVertical: 4,
    paddingHorizontal: 0,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.gold,
    alignItems: "center",
    justifyContent: "center",
  },
  sendBtnDisabled: {
    backgroundColor: colors.line,
  },
  err: {
    color: colors.coral,
    fontFamily: font.body,
    fontSize: 13,
    textAlign: "center",
    marginTop: spacing.sm,
  },
});
