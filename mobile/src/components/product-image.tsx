import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";
import { useState } from "react";
import { StyleSheet, View, type DimensionValue } from "react-native";
import { smallImage } from "@/lib/format";
import { colors } from "./ui";

/** A product's picture, or a plain symbol when there is none or it will not load. */
export function ProductImage({ url, width, height, size = 400, label }: { url: string | null | undefined; width: DimensionValue; height?: number; size?: 400 | 800; label?: string }) {
  const source = smallImage(url, size);
  const [failed, setFailed] = useState<string | null>(null);
  const box = [styles.box, { width, height }, height === undefined && styles.square];
  if (!source || failed === source) return <View style={[box, styles.empty]}><Ionicons name="medkit-outline" size={32} color="#b9b3c4" /></View>;
  return <Image source={source} style={box} contentFit="contain" recyclingKey={source} transition={150} accessibilityLabel={label} onError={() => setFailed(source)} />;
}

const styles = StyleSheet.create({
  box: { borderRadius: 10, backgroundColor: colors.white },
  square: { aspectRatio: 1 },
  empty: { alignItems: "center", justifyContent: "center", backgroundColor: colors.soft },
});
