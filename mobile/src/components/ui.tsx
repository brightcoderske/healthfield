import { useState } from "react";
import { LinearGradient } from "expo-linear-gradient";
import { ActivityIndicator, Linking, Pressable, StyleSheet, View, type TextInputProps } from "react-native";
import { Text, TextInput } from "./text";

export const colors = {
  ink: "#181529", muted: "#5f5b6c", purple: "#762584", pink: "#d62f90", green: "#137a3b", red: "#b3261e", line: "#ece9ef", soft: "#f8f5fa", white: "#ffffff",
  page: "#f7f5f9", strip: "#176b42", badge: "#19954a", active: "#7be08f", blush: "#f6dfeb",
};
/** The website's own gradients. */
export const gradients = {
  header: ["#5e2177", "#8a278d", "#cf318f"], tabs: ["#5b2073", "#85268b"], hero: ["#ffffff", "#fff6fa", "#fdeaf3"],
  action: ["#db1d68", "#ec346e"], cart: ["#762685", "#a82d96"], button: ["#762584", "#d92f91"], done: ["#19954a", "#19954a"],
} as const;

export function Button({ title, onPress, busy, disabled, quiet }: { title: string; onPress: () => void; busy?: boolean; disabled?: boolean; quiet?: boolean }) {
  const off = busy || disabled;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: off, busy }} disabled={off} onPress={onPress}
      style={({ pressed }) => [styles.button, quiet && styles.quiet, (pressed || off) && styles.dim]}>
      {quiet ? null : <LinearGradient colors={gradients.button} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />}
      {busy ? <ActivityIndicator color={quiet ? colors.purple : colors.white} /> : <Text style={[styles.buttonText, quiet && styles.quietText]}>{title}</Text>}
    </Pressable>
  );
}

/** Opens the website, a call or an email. A phone that cannot says so instead of failing. */
export function LinkButton({ title, url }: { title: string; url: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Button quiet title={title} onPress={() => { Linking.openURL(url).then(() => setFailed(false), () => setFailed(true)); }} />
      {failed ? <Text style={styles.message}>This could not be opened on your phone.</Text> : null}
    </>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} {...input} style={[styles.input, input.multiline && styles.tall]} />
    </View>
  );
}

export function ErrorText({ children }: { children: string }) {
  return children ? <Text accessibilityRole="alert" style={styles.error}>{children}</Text> : null;
}

export function Loading() {
  return <View style={styles.centre}><ActivityIndicator size="large" color={colors.purple} accessibilityLabel="Loading" /></View>;
}

/** What a screen shows when it has nothing: an empty list or a problem, with a way forward. */
export function Notice({ title, message, action, onPress }: { title: string; message?: string; action?: string; onPress?: () => void }) {
  return (
    <View style={styles.centre}>
      <Text accessibilityRole="header" style={styles.title}>{title}</Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {action && onPress ? <Button title={action} onPress={onPress} /> : null}
    </View>
  );
}

export function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowText, strong && styles.strong]}>{label}</Text>
      <Text style={[styles.rowText, strong && styles.strong]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 50, paddingHorizontal: 22, borderRadius: 12, overflow: "hidden", backgroundColor: colors.purple, alignItems: "center", justifyContent: "center" },
  buttonText: { color: colors.white, fontSize: 16, fontWeight: "700" },
  quiet: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line },
  quietText: { color: colors.purple },
  dim: { opacity: 0.6 },
  centre: { flex: 1, minHeight: 260, alignItems: "center", justifyContent: "center", padding: 28, gap: 14 },
  title: { fontSize: 20, fontWeight: "700", color: colors.ink, textAlign: "center" },
  message: { fontSize: 15, lineHeight: 22, color: colors.muted, textAlign: "center" },
  field: { gap: 6 },
  label: { fontSize: 15, fontWeight: "600", color: colors.ink },
  input: { minHeight: 50, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: "#8d8798", backgroundColor: colors.white, fontSize: 16, color: colors.ink },
  tall: { minHeight: 84, paddingVertical: 12, textAlignVertical: "top" },
  error: { fontSize: 15, lineHeight: 21, color: colors.red },
  row: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  rowText: { fontSize: 15, color: colors.muted, flexShrink: 1 },
  strong: { fontSize: 17, fontWeight: "700", color: colors.ink },
});
