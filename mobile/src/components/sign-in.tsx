import { Image } from "expo-image";
import { useRef, useState, type ComponentRef } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type TextInput as NativeTextInput } from "react-native";
import { ApiError, SITE_URL } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Text, TextInput } from "./text";
import { Button, colors, LinkButton } from "./ui";

export function SignIn() {
  const { signIn } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const passwordField = useRef<ComponentRef<typeof NativeTextInput>>(null);

  async function submit() {
    if (busy) return;
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    setError("");
    try {
      await signIn(email.trim(), password);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : "Could not sign in. Please try again.");
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
        <Image source={require("../../assets/logo.png")} style={styles.logo} contentFit="contain" accessibilityLabel="Healthfield Pharmacy" />
        <Text accessibilityRole="header" style={styles.title}>Log in</Text>
        <Text style={styles.label}>Email</Text>
        <TextInput value={email} onChangeText={setEmail} accessibilityLabel="Email" autoCapitalize="none" autoCorrect={false} autoComplete="email" keyboardType="email-address"
          textContentType="username" returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => passwordField.current?.focus()} style={styles.input} />
        <Text style={styles.label}>Password</Text>
        <TextInput ref={passwordField} value={password} onChangeText={setPassword} accessibilityLabel="Password" secureTextEntry autoCapitalize="none" autoComplete="current-password"
          textContentType="password" returnKeyType="go" onSubmitEditing={submit} style={styles.input} />
        {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
        <Button title="Log in" busy={busy} onPress={submit} />
        <LinkButton title="Create an account" url={`${SITE_URL}/register`} />
        <LinkButton title="Forgot password" url={`${SITE_URL}/forgot-password`} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  form: { padding: 16, flexGrow: 1, justifyContent: "center" },
  title: { fontSize: 26, fontWeight: "800", color: colors.ink, textAlign: "center" },
  label: { fontSize: 15, fontWeight: "600", color: colors.ink },
  input: { height: 50, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: "#8d8798", fontSize: 16, color: colors.ink },
  error: { fontSize: 15, lineHeight: 21, color: colors.red },
  card: { padding: 18, gap: 11, borderRadius: 18, backgroundColor: colors.white, boxShadow: "0px 16px 45px rgba(66, 28, 76, 0.12)" },
  logo: { height: 68, alignSelf: "stretch", marginBottom: 4 },
});
