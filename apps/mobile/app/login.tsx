import { useEffect, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import * as AppleAuthentication from "expo-apple-authentication";
import { Ionicons } from "@expo/vector-icons";
import { Screen } from "@/components/Screen";
import { Btn } from "@/components/Btn";
import { Wordmark } from "@/components/Wordmark";
import { supabase } from "@/lib/supabase";
import { track } from "@/lib/analytics";
import { routeAfterAuth } from "@/lib/postAuthRoute";
import {
  isGoogleSignInConfigured,
  signInWithGoogleNative,
} from "@/lib/googleSignIn";
import { colors, font, radius, spacing } from "@/lib/theme";

/**
 * Login supports three flows:
 *   1. Email + password (primary) — Sign In or Create Account.
 *      Create Account calls supabase.auth.signUp which emails a
 *      confirmation link to se7a://auth/callback?code=... The user
 *      must confirm before signing in.
 *   2. Google OAuth — see signInWithGoogle below.
 *   3. Sign in with Apple — iOS 13+ native button, wired to Supabase's
 *      signInWithIdToken({ provider: "apple" }). Required for App Store
 *      Guideline 4.8 compliance since we offer Google OAuth.
 *
 * All flows funnel through /auth/callback which handles code exchange
 * and routes to onboarding or home based on profile state.
 */

WebBrowser.maybeCompleteAuthSession();

type Mode = "signin" | "signup";

export default function Login() {
  const { t } = useTranslation();
  const params = useLocalSearchParams<{ mode?: string }>();
  const [mode, setMode] = useState<Mode>(
    params.mode === "signup" ? "signup" : "signin"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [appleBusy, setAppleBusy] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [msg, setMsg] = useState("");
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    // Sign in with Apple is iOS-only, 13+. Rendering the native button on
    // an unsupported device crashes, so gate on isAvailableAsync().
    if (Platform.OS !== "ios") return;
    AppleAuthentication.isAvailableAsync()
      .then(setAppleAvailable)
      .catch(() => setAppleAvailable(false));
  }, []);

  const anyBusy = busy || googleBusy || appleBusy;

  const submit = async () => {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setMsg(t("auth.login.invalid_email"));
      return;
    }
    if (password.length < 8) {
      setMsg(t("auth.login.password_too_short"));
      return;
    }
    setBusy(true);
    setMsg("");

    if (mode === "signup") {
      const emailRedirectTo = Linking.createURL("/auth/callback");
      const { data, error } = await supabase.auth.signUp({
        email: clean,
        password,
        options: { emailRedirectTo },
      });
      setBusy(false);
      if (error) {
        setMsg(error.message);
        return;
      }
      // When email confirmation is required, Supabase returns a user
      // but no session. Show the "check your inbox" message. If
      // confirmation is disabled, a session is returned immediately
      // and we route to onboarding.
      if (data.session) {
        track("signup_completed", { method: "password" });
        router.replace("/onboarding");
        return;
      }
      setSuccess(true);
      setMsg(t("auth.login.signup_sent", { email: clean }));
      return;
    }

    // Sign in
    const { data, error } = await supabase.auth.signInWithPassword({
      email: clean,
      password,
    });
    if (error || !data.user) {
      setBusy(false);
      setMsg(error?.message ?? t("auth.login.signin_err"));
      return;
    }
    await routeAfterAuth(data.user.id, router);
    setBusy(false);
  };

  const signInWithGoogle = async () => {
    setGoogleBusy(true);
    setMsg("");
    try {
      // Preferred path: native Google Sign-In SDK. Avoids the iOS
      // "SE7A Wants to Use supabase.co to Sign In" system dialog and
      // shows SE7A branding directly in Google's account picker. Only
      // available when the two client IDs are set via env; otherwise
      // fall back to the WebBrowser OAuth path below.
      if (isGoogleSignInConfigured()) {
        const res = await signInWithGoogleNative();
        if (res.kind === "cancelled") {
          setMsg(t("auth.login.google_cancelled"));
          setGoogleBusy(false);
          return;
        }
        if (res.kind === "error") {
          setMsg(`${t("auth.login.google_err")}: ${res.message}`);
          setGoogleBusy(false);
          return;
        }
        const { data: exData, error: exErr } =
          await supabase.auth.signInWithIdToken({
            provider: "google",
            token: res.idToken,
          });
        if (exErr || !exData.user) {
          setMsg(
            `${t("auth.login.google_err")}: ${exErr?.message ?? "no user"}`
          );
          setGoogleBusy(false);
          return;
        }
        // Fresh-signup detection: no profile row means Supabase just
        // provisioned the user. Mirrors the WebBrowser path's logic.
        const { data: profile } = await supabase
          .from("profiles")
          .select("user_id")
          .eq("user_id", exData.user.id)
          .maybeSingle();
        if (!profile) {
          track("signup_completed", { method: "google" });
        }
        await routeAfterAuth(exData.user.id, router);
        setGoogleBusy(false);
        return;
      }

      // Fallback: WebBrowser OAuth. Used when native Google Sign-In
      // isn't configured yet (missing env vars, local dev before the
      // Google Cloud iOS OAuth client is set up).
      const redirectTo = Linking.createURL("/auth/callback");
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo,
          skipBrowserRedirect: true,
        },
      });
      if (error || !data?.url) {
        setMsg(error?.message ?? t("auth.login.google_err"));
        setGoogleBusy(false);
        return;
      }
      const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
      if (result.type !== "success") {
        if (result.type === "cancel" || result.type === "dismiss") {
          setMsg(t("auth.login.google_cancelled"));
        } else {
          setMsg(t("auth.login.google_err"));
        }
        setGoogleBusy(false);
        return;
      }
      const code = extractCodeFromReturnUrl(result.url);
      if (!code) {
        setMsg(`${t("auth.login.google_err")} (no code in redirect)`);
        setGoogleBusy(false);
        return;
      }
      const { error: exErr } = await supabase.auth.exchangeCodeForSession(code);
      if (exErr) {
        setMsg(`${t("auth.login.google_err")}: ${exErr.message}`);
        setGoogleBusy(false);
        return;
      }
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setMsg(`${t("auth.login.google_err")} (no user after exchange)`);
        setGoogleBusy(false);
        return;
      }
      const { data: profile } = await supabase
        .from("profiles")
        .select("user_id")
        .eq("user_id", user.id)
        .maybeSingle();
      if (!profile) {
        track("signup_completed", { method: "google" });
      }
      await routeAfterAuth(user.id, router);
    } catch (e) {
      setMsg((e as Error).message || t("auth.login.google_err"));
    }
    setGoogleBusy(false);
  };

  function extractCodeFromReturnUrl(rawUrl: string): string | null {
    try {
      const u = new URL(rawUrl);
      const q = u.searchParams.get("code");
      if (q) return q;
      const frag = u.hash?.startsWith("#") ? u.hash.slice(1) : u.hash ?? "";
      if (frag) {
        const fragParams = new URLSearchParams(frag);
        const c = fragParams.get("code");
        if (c) return c;
      }
      return null;
    } catch {
      return null;
    }
  }

  const signInWithApple = async () => {
    setAppleBusy(true);
    setMsg("");
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      const idToken = credential.identityToken;
      if (!idToken) {
        setMsg(t("auth.login.apple_err"));
        setAppleBusy(false);
        return;
      }
      const { data, error } = await supabase.auth.signInWithIdToken({
        provider: "apple",
        token: idToken,
      });
      if (error || !data.user) {
        setMsg(error?.message ?? t("auth.login.apple_err"));
        setAppleBusy(false);
        return;
      }
      const { data: profile } = await supabase
        .from("profiles")
        .select("onboarded_at")
        .eq("user_id", data.user.id)
        .maybeSingle();
      if (!profile) {
        track("signup_completed", { method: "apple" });
      }
      router.replace(profile?.onboarded_at ? "/" : "/onboarding");
    } catch (e) {
      const err = e as { code?: string; message?: string };
      // ERR_REQUEST_CANCELED fires when the user dismisses the Apple
      // sheet. Silent-ignore so there's no scary red error on a benign
      // cancel.
      if (err.code === "ERR_REQUEST_CANCELED") {
        setMsg("");
      } else {
        setMsg(err.message ?? t("auth.login.apple_err"));
      }
    }
    setAppleBusy(false);
  };

  const handleForgot = async () => {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      setMsg(t("auth.login.forgot_need_email"));
      return;
    }
    setBusy(true);
    setMsg("");
    const redirectTo = Linking.createURL("/auth/callback");
    const { error } = await supabase.auth.resetPasswordForEmail(clean, {
      redirectTo,
    });
    setBusy(false);
    if (error) {
      setMsg(error.message);
      return;
    }
    setSuccess(true);
    setMsg(t("auth.login.forgot_sent", { email: clean }));
  };

  return (
    <Screen>
      <View style={styles.head}>
        <Wordmark size={26} />
      </View>

      <View style={styles.tabs}>
        <Pressable
          onPress={() => {
            setMode("signin");
            setSuccess(false);
            setMsg("");
          }}
          style={[styles.tab, mode === "signin" && styles.tabActive]}
        >
          <Text style={[styles.tabText, mode === "signin" && styles.tabTextActive]}>
            {t("auth.login.tab_signin")}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => {
            setMode("signup");
            setSuccess(false);
            setMsg("");
          }}
          style={[styles.tab, mode === "signup" && styles.tabActive]}
        >
          <Text style={[styles.tabText, mode === "signup" && styles.tabTextActive]}>
            {t("auth.login.tab_signup")}
          </Text>
        </Pressable>
      </View>

      <Text style={styles.h1}>
        {mode === "signin" ? t("auth.login.h1_signin") : t("auth.login.h1_signup")}
      </Text>
      <Text style={styles.sub}>
        {mode === "signin" ? t("auth.login.sub_signin") : t("auth.login.sub_signup")}
      </Text>

      <View style={styles.field}>
        <Text style={styles.label}>{t("auth.login.email_label")}</Text>
        <TextInput
          value={email}
          onChangeText={setEmail}
          placeholder={t("auth.login.email_placeholder")}
          placeholderTextColor={colors.dim}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!success && !anyBusy}
          style={styles.input}
        />
      </View>

      <View style={styles.field}>
        <Text style={styles.label}>{t("auth.login.password_label")}</Text>
        <TextInput
          value={password}
          onChangeText={setPassword}
          placeholder={t("auth.login.password_placeholder")}
          placeholderTextColor={colors.dim}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          editable={!success && !anyBusy}
          style={styles.input}
        />
      </View>

      {mode === "signin" && !success && (
        <Pressable onPress={handleForgot} disabled={anyBusy}>
          <Text style={styles.forgot}>{t("auth.login.forgot")}</Text>
        </Pressable>
      )}

      <Btn
        label={
          busy
            ? t("auth.login.submit_busy")
            : mode === "signin"
              ? t("auth.login.submit_signin")
              : t("auth.login.submit_signup")
        }
        onPress={submit}
        loading={busy}
        disabled={success || googleBusy}
      />

      <View style={styles.divider}>
        <View style={styles.dividerLine} />
        <Text style={styles.dividerText}>{t("auth.login.or_divider")}</Text>
        <View style={styles.dividerLine} />
      </View>

      {appleAvailable && (
        <AppleAuthentication.AppleAuthenticationButton
          buttonType={
            mode === "signin"
              ? AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN
              : AppleAuthentication.AppleAuthenticationButtonType.SIGN_UP
          }
          buttonStyle={
            AppleAuthentication.AppleAuthenticationButtonStyle.WHITE
          }
          cornerRadius={radius.md}
          style={styles.appleBtn}
          onPress={signInWithApple}
        />
      )}

      <Pressable
        onPress={signInWithGoogle}
        disabled={anyBusy || success}
        style={({ pressed }) => [
          styles.googleBtn,
          (anyBusy || success) && styles.googleBtnDisabled,
          pressed && { opacity: 0.85 },
        ]}
      >
        <Ionicons name="logo-google" size={18} color={colors.ink} />
        <Text style={styles.googleBtnText}>
          {googleBusy ? t("auth.login.google_busy") : t("auth.login.google")}
        </Text>
      </Pressable>

      {!!msg && (
        <Text style={[styles.note, success ? styles.ok : styles.err]}>{msg}</Text>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  head: { marginTop: spacing.md, marginBottom: spacing.md },
  tabs: {
    flexDirection: "row",
    backgroundColor: colors.panel2,
    borderRadius: radius.md,
    padding: 4,
    gap: 4,
  },
  tab: {
    flex: 1,
    paddingVertical: spacing.sm + 2,
    alignItems: "center",
    borderRadius: radius.md - 2,
  },
  tabActive: {
    backgroundColor: colors.panel,
  },
  tabText: {
    fontFamily: font.bodyBold,
    fontSize: 13,
    color: colors.dim,
    letterSpacing: 0.2,
  },
  tabTextActive: {
    color: colors.ink,
  },
  h1: {
    fontFamily: font.displayBold,
    fontSize: 28,
    color: colors.ink,
  },
  sub: { color: colors.dim, fontFamily: font.body, fontSize: 14 },
  appleBtn: {
    width: "100%",
    height: 48,
    marginBottom: spacing.sm,
  },
  googleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
  },
  googleBtnDisabled: {
    opacity: 0.5,
  },
  googleBtnText: {
    fontFamily: font.bodyBold,
    fontSize: 15,
    color: colors.ink,
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.line,
  },
  dividerText: {
    fontFamily: font.mono,
    fontSize: 10,
    color: colors.dim,
    letterSpacing: 1.2,
  },
  field: { gap: spacing.xs },
  label: {
    fontFamily: font.mono,
    fontSize: 11,
    color: colors.dim,
    letterSpacing: 1.2,
  },
  input: {
    backgroundColor: colors.panel2,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    color: colors.ink,
    fontFamily: font.body,
    fontSize: 16,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
  },
  forgot: {
    fontFamily: font.body,
    fontSize: 13,
    color: colors.gold,
    textAlign: "right",
    paddingVertical: spacing.xs,
  },
  note: { fontFamily: font.body, fontSize: 13 },
  ok: { color: colors.mint },
  err: { color: colors.coral },
});
