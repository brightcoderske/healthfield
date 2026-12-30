import Feather from "@expo/vector-icons/Feather";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SITE_URL } from "@/lib/api";
import type { Promotion } from "@/lib/types";
import { Text } from "./text";
import { colors, gradients } from "./ui";

const openSite = (path: string) => { Linking.openURL(`${SITE_URL}${path}`).catch(() => undefined); };
const consult = () => openSite("/prescriptions/consult");
const across = { start: { x: 0, y: 0 }, end: { x: 1, y: 0.6 } };

export function Heading({ children }: { children: string }) {
  return <Text accessibilityRole="header" style={styles.heading}>{children}</Text>;
}

export function PrescriptionHero() {
  return (
    <LinearGradient colors={gradients.hero} locations={[0, 0.58, 1]} {...across} style={styles.hero}>
      <Image source={require("../../assets/doctor.webp")} style={styles.doctor} contentFit="contain" contentPosition="bottom right" accessible={false} />
      <View style={styles.copy}>
        <Text accessibilityRole="header" style={styles.need}>NEED A</Text>
        <Text style={styles.prescription}>PRESCRIPTION?</Text>
        <Text style={styles.sub}>Consult a licensed doctor online from the comfort of your home.</Text>
        <Pressable accessibilityRole="link" onPress={consult} style={({ pressed }) => [styles.ctaShell, pressed && styles.pressed]}>
          <LinearGradient colors={gradients.action} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.cta}>
            <Text style={styles.ctaText}>Consult a Doctor</Text><Feather name="arrow-right" size={16} color={colors.white} />
          </LinearGradient>
        </Pressable>
      </View>
      <View style={styles.available}><Text style={styles.availableTop}>● Available</Text><Text style={styles.hours}>7am – 10pm</Text></View>
    </LinearGradient>
  );
}

export function QuickActions() {
  const router = useRouter();
  return (
    <View style={styles.quickRow}>
      <Quick icon="tray-arrow-up" title="Upload Prescription" note="Already have one?" onPress={() => router.push("/prescription/send")} />
      <Quick icon="stethoscope" title="Consult a Doctor" note="Need a prescription?" onPress={consult} />
    </View>
  );
}
function Quick({ icon, title, note, onPress }: { icon: "tray-arrow-up" | "stethoscope"; title: string; note: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.quick, pressed && styles.pressed]}>
      <View style={styles.quickIcon}><MaterialCommunityIcons name={icon} size={20} color={colors.pink} /></View>
      <View style={styles.quickCopy}><Text style={styles.quickTitle}>{title}</Text><Text style={styles.quickNote}>{note}</Text></View>
    </Pressable>
  );
}

const looks = [
  { icon: "heart-pulse", color: "#d62f90" }, { icon: "stethoscope", color: "#287bc9" }, { icon: "pulse", color: "#792789" },
  { icon: "thermometer", color: "#159847" }, { icon: "shield-check-outline", color: "#287bc9" },
] as const;
export function Conditions({ items, onChoose }: { items: { id: number; name: string }[]; onChoose: (id: number) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.conditions}>
      {items.map((item, index) => {
        const look = looks[index % looks.length];
        return (
          <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => onChoose(item.id)} style={({ pressed }) => [styles.condition, pressed && styles.pressed]}>
            <View style={styles.round}><MaterialCommunityIcons name={look.icon} size={21} color={look.color} /></View>
            <Text numberOfLines={1} style={styles.conditionName}>{item.name}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

/** The pharmacy's own banner. It keeps the picture's shape, whatever size was uploaded. */
export function Banner({ promotion }: { promotion: Promotion }) {
  const router = useRouter();
  const [ratio, setRatio] = useState(1.6);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  const slugs = promotion.offerSlugs ?? [];
  const open = () => {
    if (slugs.length > 1) openSite(`/offers?show=${slugs.map(encodeURIComponent).join(",")}`);
    else if (promotion.offerSlug) openSite(`/offers/${encodeURIComponent(promotion.offerSlug)}`);
    else if (promotion.productId) router.push(`/product/${promotion.productId}`);
  };
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={promotion.title} onPress={open}>
      <Image source={promotion.imageUrl} style={[styles.banner, { aspectRatio: ratio }]} contentFit="cover" onError={() => setFailed(true)}
        onLoad={({ source }) => { if (source.width > 0 && source.height > 0) setRatio(Math.max(0.6, Math.min(4, source.width / source.height))); }} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 17, fontWeight: "800", color: colors.ink },
  pressed: { opacity: 0.7 },
  hero: { minHeight: 194, borderRadius: 14, borderWidth: 1, borderColor: colors.blush, overflow: "hidden" },
  doctor: { position: "absolute", right: 0, bottom: 0, top: 8, width: "50%" },
  copy: { padding: 14, paddingRight: 0, width: "68%", alignItems: "flex-start" },
  need: { fontSize: 17, fontWeight: "800", color: colors.ink },
  prescription: { fontSize: 23, lineHeight: 27, fontWeight: "800", color: colors.pink },
  sub: { marginTop: 6, width: "82%", fontSize: 13, lineHeight: 18, color: colors.muted },
  ctaShell: { marginTop: 12, borderRadius: 22, boxShadow: "0px 6px 16px rgba(219, 29, 104, 0.28)" },
  cta: { minHeight: 44, paddingHorizontal: 18, borderRadius: 22, flexDirection: "row", alignItems: "center", gap: 8 },
  ctaText: { color: colors.white, fontSize: 14, fontWeight: "800" },
  available: { position: "absolute", right: 6, bottom: 14, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9, backgroundColor: colors.white, boxShadow: "0px 4px 14px rgba(66, 28, 76, 0.16)" },
  availableTop: { fontSize: 11, fontWeight: "700", color: colors.pink },
  hours: { fontSize: 12, fontWeight: "700", color: colors.ink },
  quickRow: { flexDirection: "row", gap: 9 },
  quick: { flex: 1, minHeight: 60, padding: 9, gap: 8, borderRadius: 11, borderWidth: 1, borderColor: colors.blush, backgroundColor: "#fffafc", flexDirection: "row", alignItems: "center" },
  quickIcon: { width: 32, height: 32, borderRadius: 9, backgroundColor: "#fdeaf3", alignItems: "center", justifyContent: "center" },
  quickCopy: { flex: 1 },
  quickTitle: { fontSize: 13, lineHeight: 17, fontWeight: "700", color: colors.ink },
  quickNote: { fontSize: 11, lineHeight: 15, color: colors.muted },
  conditions: { gap: 4 },
  condition: { width: 72, alignItems: "center", gap: 5 },
  round: { width: 42, height: 42, borderRadius: 21, backgroundColor: colors.white, alignItems: "center", justifyContent: "center", boxShadow: "0px 3px 10px rgba(66, 28, 76, 0.10)" },
  conditionName: { fontSize: 12, fontWeight: "600", color: colors.ink },
  banner: { width: "100%", borderRadius: 12 },
});
