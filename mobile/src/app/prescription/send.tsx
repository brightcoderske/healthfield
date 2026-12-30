import { Image } from "expo-image";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Text } from "@/components/text";
import { Button, colors, ErrorText, Loading, Notice } from "@/components/ui";
import { api, ApiError } from "@/lib/api";
import { choosePdf, choosePhoto, recoverPhoto, takePhoto, type Pick, type Picked } from "@/lib/prescription-file";
import { useSession } from "@/lib/session";

export default function SendPrescription() {
  const router = useRouter();
  const { product } = useLocalSearchParams<{ product?: string }>();
  const { loading, token, expire } = useSession();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<number | null>(null);
  const sending = useRef(false);

  useEffect(() => {
    let current = true;
    void recoverPhoto().then((result) => { if (current && result && "picked" in result) setPicked(result.picked); });
    return () => { current = false; };
  }, []);

  async function choose(from: () => Promise<Pick>) {
    setError("");
    const result = await from();
    if (!result) return;
    if ("problem" in result) setError(result.problem);
    else setPicked(result.picked);
  }

  async function send() {
    if (!picked || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.append("prescription", picked.file);
      form.append("items", JSON.stringify(/^\d+$/.test(product ?? "") ? [{ productId: Number(product), quantity: 1 }] : []));
      setSent((await api<{ id: number }>("prescriptions", { method: "POST", form, token })).id);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) return expire();
      setError(caught instanceof ApiError ? caught.message : "The prescription could not be sent. Please try again.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  if (loading) return <Loading />;
  if (!token) return <Notice title="Sign in first" message="You need an account so the pharmacist can reply to you privately." action="Sign in" onPress={() => router.dismissTo("/account")} />;
  if (sent) return <Notice title="Prescription sent" message="A pharmacist will review it and confirm the medicines and prices." action="Follow its progress" onPress={() => router.replace(`/prescription/${sent}`)} />;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.text}>Send a clear photo or PDF of the whole prescription, with the doctor’s name, date and stamp showing.</Text>
      {picked ? (
        <View style={styles.picked}>
          {picked.preview ? <Image source={picked.preview} style={styles.preview} contentFit="contain" accessibilityLabel="Your prescription" /> : null}
          <Text style={styles.name}>{picked.name}</Text>
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>
      {picked ? <Button title="Send to the pharmacist" busy={busy} onPress={send} /> : null}
      <Button quiet title={picked ? "Take another photo" : "Take a photo"} disabled={busy} onPress={() => { void choose(takePhoto); }} />
      <Button quiet title="Choose a photo" disabled={busy} onPress={() => { void choose(choosePhoto); }} />
      <Button quiet title="Choose a PDF" disabled={busy} onPress={() => { void choose(choosePdf); }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 14 },
  text: { fontSize: 15, lineHeight: 22, color: colors.ink },
  picked: { padding: 12, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: colors.line },
  preview: { width: "100%", height: 260 },
  name: { fontSize: 15, fontWeight: "600", color: colors.ink, textAlign: "center" },
});
