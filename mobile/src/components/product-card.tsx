import Feather from "@expo/vector-icons/Feather";
import { LinearGradient } from "expo-linear-gradient";
import { useRouter } from "expo-router";
import { memo, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useCart } from "@/lib/cart";
import { amount, ksh, sellingPrice } from "@/lib/format";
import type { Product } from "@/lib/types";
import { ProductImage } from "./product-image";
import { Text } from "./text";
import { colors, gradients } from "./ui";

export const ProductCard = memo(function ProductCard({ product, width }: { product: Product; width: number }) {
  const router = useRouter();
  const { add } = useCart();
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), 1500);
    return () => clearTimeout(timer);
  }, [added]);
  const price = sellingPrice(product);
  const regular = amount(product.price);
  const name = product.groupName || product.name;
  const open = () => router.push(`/product/${product.id}`);
  // A colour or size has to be chosen, and a prescription sent, on the product's own page.
  const choose = product.prescriptionRequired || product.groupName || product.variantOf || product.variantLabel;
  return (
    <View style={[styles.card, { width }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${ksh(price)}`} onPress={open} style={({ pressed }) => [styles.main, pressed && styles.pressed]}>
        <ProductImage url={product.imageUrl} width="100%" />
        <Text numberOfLines={2} style={styles.name}>{name}</Text>
        {product.prescriptionRequired ? <Text style={styles.rx}>Prescription needed</Text> : null}
      </Pressable>
      {price < regular ? <LinearGradient colors={gradients.action} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.save}><Text style={styles.saveText}>Save {Math.round((1 - price / regular) * 100)}%</Text></LinearGradient> : null}
      <View style={styles.foot}>
        <View style={styles.prices}>
          <Text style={styles.price}>{ksh(price)}</Text>
          {price < regular ? <Text style={styles.was}>{ksh(regular)}</Text> : null}
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={choose ? `Choose ${name}` : `Add ${name} to cart`} hitSlop={7}
          onPress={() => { if (choose) return open(); add(product.id); setAdded(true); }}>
          <LinearGradient colors={added ? gradients.done : gradients.cart} style={styles.cart}><Feather name={added ? "check" : "shopping-cart"} size={16} color={colors.white} /></LinearGradient>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: 11, borderWidth: 1, borderColor: colors.line, padding: 8, boxShadow: "0px 5px 15px rgba(55, 24, 63, 0.055)" },
  main: { flexGrow: 1, gap: 7 },
  pressed: { opacity: 0.7 },
  name: { fontSize: 14, lineHeight: 18, fontWeight: "700", color: colors.ink },
  rx: { fontSize: 12, fontWeight: "600", color: colors.red },
  save: { position: "absolute", top: 8, left: 8, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 4 },
  saveText: { color: colors.white, fontSize: 11, fontWeight: "800" },
  foot: { minHeight: 36, marginTop: 5, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  prices: { flex: 1 },
  price: { fontSize: 14, fontWeight: "800", color: colors.ink },
  was: { fontSize: 12, color: colors.muted, textDecorationLine: "line-through" },
  cart: { width: 34, height: 34, borderRadius: 9, alignItems: "center", justifyContent: "center" },
});
