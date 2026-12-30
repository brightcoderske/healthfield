import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { ProductImage } from "@/components/product-image";
import { Text } from "@/components/text";
import { Button, colors, Notice, Row } from "@/components/ui";
import { useCart } from "@/lib/cart";
import { ksh, sellingPrice } from "@/lib/format";
import type { ProductDetail } from "@/lib/types";
import { useApi } from "@/lib/use-api";

// Each line asks for its own product: that is the price with any running offer applied, and one
// product that is gone or slow never takes the rest of the cart down with it.
function CartLine({ id, quantity, onPrice }: { id: number; quantity: number; onPrice: (id: number, price: number | null) => void }) {
  const router = useRouter();
  const { set } = useCart();
  const { data, error, loading, refresh } = useApi<ProductDetail>(`products/${id}`);
  const product = data?.product;
  const price = product && !product.prescriptionRequired ? sellingPrice(product) : null;
  useEffect(() => { if (!loading) onPrice(id, price); }, [id, price, loading, onPrice]);
  const name = product?.name ?? (loading ? "Loading…" : error?.status === 404 ? "No longer available" : "Could not load this item");
  return (
    <View style={styles.line}>
      <ProductImage url={product?.imageUrl} width={76} height={76} />
      <View style={styles.info}>
        <Text style={styles.name} numberOfLines={2} onPress={product ? () => router.push(`/product/${id}`) : undefined}>{name}</Text>
        {price !== null ? <Text style={styles.price}>{ksh(price * quantity)}</Text> : null}
        {product?.prescriptionRequired ? <Text style={styles.small}>Needs a prescription, so it is not in the total.</Text> : null}
        {!product && error && error.status !== 404 ? <Text accessibilityRole="button" style={styles.link} onPress={refresh}>Try again</Text> : null}
        <View style={styles.steps}>
          {price !== null ? (
            <>
              <Step label="Fewer" sign="−" onPress={() => set(id, quantity - 1)} />
              <Text style={styles.quantity} accessibilityLabel={`Quantity ${quantity}`}>{quantity}</Text>
              <Step label="More" sign="+" disabled={quantity >= 99} onPress={() => set(id, quantity + 1)} />
            </>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${name}`} style={styles.remove} onPress={() => set(id, 0)}><Text style={styles.removeText}>Remove</Text></Pressable>
        </View>
      </View>
    </View>
  );
}

function Step({ label, sign, onPress, disabled }: { label: string; sign: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={[styles.step, disabled && styles.off]}><Text style={styles.sign}>{sign}</Text></Pressable>;
}

export default function CartScreen() {
  const router = useRouter();
  const { cart } = useCart();
  const [prices, setPrices] = useState<Record<number, number | null>>({});
  const onPrice = useCallback((id: number, price: number | null) => setPrices((now) => (now[id] === price ? now : { ...now, [id]: price })), []);
  const lines = Object.entries(cart).map(([id, quantity]) => ({ id: Number(id), quantity }));

  if (!lines.length) return <Notice title="Your cart is empty" message="Products you add will wait for you here." action="Start shopping" onPress={() => router.navigate("/")} />;
  const ready = lines.every((line) => typeof prices[line.id] === "number");
  const total = lines.reduce((sum, line) => sum + (prices[line.id] ?? 0) * line.quantity, 0);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {lines.map((line) => <CartLine key={line.id} {...line} onPrice={onPrice} />)}
      <Row strong label="Total" value={ksh(total)} />
      <Text style={styles.small}>Delivery and any VAT are added at checkout.</Text>
      {ready ? null : <Text style={styles.small}>{lines.some((line) => prices[line.id] === undefined) ? "Checking prices…" : "Remove the items without a price to continue."}</Text>}
      <Button title="Checkout" disabled={!ready} onPress={() => router.push("/checkout")} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 14 },
  line: { flexDirection: "row", gap: 12, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  info: { flex: 1, gap: 6 },
  name: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: colors.ink },
  price: { fontSize: 16, fontWeight: "800", color: colors.ink },
  small: { fontSize: 14, lineHeight: 20, color: colors.muted },
  link: { fontSize: 15, fontWeight: "700", color: colors.purple, paddingVertical: 8 },
  steps: { flexDirection: "row", alignItems: "center", gap: 10 },
  step: { width: 44, height: 44, borderRadius: 12, backgroundColor: colors.soft, alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.4 },
  sign: { fontSize: 22, color: colors.purple },
  quantity: { minWidth: 24, textAlign: "center", fontSize: 16, fontWeight: "700", color: colors.ink },
  remove: { minHeight: 44, justifyContent: "center", marginLeft: "auto" },
  removeText: { fontSize: 14, color: colors.red },
});
