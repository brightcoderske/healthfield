import Feather from "@expo/vector-icons/Feather";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCart } from "@/lib/cart";
import type { Home } from "@/lib/types";
import { Text } from "./text";
import { colors, gradients } from "./ui";

/** The website's header: the green strip, then the logo on purple. */
export function ShopHeader({ contact }: { contact?: Home["contact"] }) {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { count } = useCart();
  const phone = contact?.phone?.replace(/[^\d+]/g, "");
  return (
    <View>
      <View style={[styles.strip, { paddingTop: insets.top + 4 }]}>
        <Feather name="truck" size={13} color={colors.white} />
        <Text numberOfLines={1} style={styles.stripText}>{contact?.deliveryMessage || "Fast Delivery Across Kenya"}</Text>
        {contact?.licenceNumber ? <><Feather name="shield" size={12} color={colors.white} /><Text numberOfLines={1} style={styles.licence}>Licence: {contact.licenceNumber}</Text></> : null}
      </View>
      <LinearGradient colors={gradients.header} locations={[0, 0.52, 1]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.3 }} style={styles.bar}>
        <View style={styles.side}>
          {phone ? <Icon name="phone" label="Call the pharmacy" onPress={() => { Linking.openURL(`tel:${phone}`).catch(() => undefined); }} /> : null}
        </View>
        <Image source={require("../../assets/logo.png")} tintColor={colors.white} style={styles.logo} contentFit="contain" accessibilityLabel="Healthfield Pharmacy" />
        <View style={[styles.side, styles.end]}>
          <Icon name="user" label="Account" onPress={() => router.navigate("/account")} />
          <Icon name="shopping-cart" label={`Cart, ${count} items`} badge={count} onPress={() => router.navigate("/cart")} />
        </View>
      </LinearGradient>
    </View>
  );
}

function Icon({ name, label, onPress, badge }: { name: "phone" | "user" | "shopping-cart"; label: string; onPress: () => void; badge?: number }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.icon}>
      <Feather name={name} size={21} color={colors.white} />
      {badge === undefined ? null : <View style={styles.badge}><Text style={styles.badgeText}>{badge > 99 ? "99+" : badge}</Text></View>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  strip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingBottom: 5, backgroundColor: colors.strip },
  stripText: { flex: 1, color: colors.white, fontSize: 11, fontWeight: "600" },
  licence: { flexShrink: 1, color: colors.white, fontSize: 11, fontWeight: "600" },
  bar: { height: 66, flexDirection: "row", alignItems: "center", paddingHorizontal: 6 },
  side: { width: 92, flexDirection: "row" },
  end: { justifyContent: "flex-end" },
  logo: { flex: 1, height: 52 },
  icon: { width: 44, height: 48, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: 3, right: 0, minWidth: 17, height: 17, paddingHorizontal: 4, borderRadius: 9, backgroundColor: colors.badge, alignItems: "center", justifyContent: "center" },
  badgeText: { color: colors.white, fontSize: 10, fontWeight: "700" },
});
