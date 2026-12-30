import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProductCard } from "@/components/product-card";
import { ProductImage } from "@/components/product-image";
import { Text } from "@/components/text";
import { Button, colors, Loading, Notice } from "@/components/ui";
import { useCart } from "@/lib/cart";
import { amount, ksh, onePerGroup, plainText, sellingPrice } from "@/lib/format";
import type { ProductDetail } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function ProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { cart, add } = useCart();
  const [added, setAdded] = useState(false);
  const { data, error, loading, refresh } = useApi<ProductDetail>(/^\d+$/.test(id ?? "") ? `products/${id}` : null);

  if (loading) return <Loading />;
  if (!data) return error && error.status !== 404
    ? <Notice title="Could not load this product" message={error.message} action="Try again" onPress={refresh} />
    : <Notice title="This product is no longer available" action="Back to the shop" onPress={() => router.replace("/")} />;

  const { product, variants } = data;
  const price = sellingPrice(product);
  const details = [product.strength, product.productForm, product.packSize].filter(Boolean).join(" · ");
  const description = plainText(product.description || product.shortDescription);
  const inCart = cart[product.id] || 0;
  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: product.groupName || product.name }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.card}>
        <ProductImage url={product.imageUrl} width="100%" height={260} size={800} label={product.name} />
        {product.brand ? <Text style={styles.brand}>{product.brand}</Text> : null}
        <Text accessibilityRole="header" style={styles.name}>{product.name}</Text>
        {details ? <Text style={styles.muted}>{details}</Text> : null}
        <View style={styles.prices}>
          <Text style={styles.price}>{ksh(price)}</Text>
          {price < amount(product.price) ? <><Text style={styles.was}>{ksh(product.price)}</Text><Text style={styles.save}>Save {Math.round((1 - price / amount(product.price)) * 100)}%</Text></> : null}
        </View>
        {variants.length > 1 ? (
          <View style={styles.section}>
            <Text style={styles.heading}>{data.optionName || "Options"}</Text>
            <View style={styles.options}>
              {variants.map((variant) => {
                const selected = variant.id === product.id;
                return (
                  <Pressable key={variant.id} accessibilityRole="button" accessibilityState={{ selected }} style={[styles.option, selected && styles.optionOn]}
                    onPress={() => { setAdded(false); router.setParams({ id: String(variant.id) }); }}>
                    <Text style={[styles.optionText, selected && styles.optionTextOn]}>{variant.variantLabel || "Standard"}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
        </View>
        {description ? <View style={styles.card}><Text style={styles.heading}>About this product</Text><Text style={styles.body}>{description}</Text></View> : null}
        {data.related.length ? (
          <View style={styles.section}>
            <Text style={styles.heading}>Related products</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.related}>
              {onePerGroup(data.related).map((item) => <ProductCard key={item.id} product={item} width={150} />)}
            </ScrollView>
          </View>
        ) : null}
      </ScrollView>
      <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        {product.prescriptionRequired ? (
          <>
            <Text style={styles.muted}>This medicine needs a prescription.</Text>
            <Button title="Send your prescription" onPress={() => router.push(`/prescription/send?product=${product.id}`)} />
          </>
        ) : (
          <>
            <Button title={inCart ? `Add another (${inCart} in cart)` : "Add to cart"} disabled={inCart >= 99} onPress={() => { add(product.id); setAdded(true); }} />
            {added && inCart ? <Button quiet title="View cart" onPress={() => router.navigate("/cart")} /> : null}
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { padding: 10, gap: 12 },
  card: { padding: 12, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  brand: { fontSize: 12, letterSpacing: 1, textTransform: "uppercase", fontWeight: "700", color: colors.pink },
  save: { overflow: "hidden", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, fontSize: 12, fontWeight: "700", color: colors.white, backgroundColor: "#c91d63" },
  name: { fontSize: 22, lineHeight: 29, fontWeight: "700", color: colors.ink },
  muted: { fontSize: 15, color: colors.muted },
  prices: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  price: { fontSize: 24, fontWeight: "800", color: colors.ink },
  was: { fontSize: 16, color: colors.muted, textDecorationLine: "line-through" },
  section: { marginTop: 14, gap: 10 },
  heading: { fontSize: 17, fontWeight: "700", color: colors.ink },
  body: { fontSize: 15, lineHeight: 23, color: colors.ink },
  options: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  option: { minHeight: 44, justifyContent: "center", paddingHorizontal: 16, borderRadius: 12, borderWidth: 1, borderColor: colors.line },
  optionOn: { borderColor: colors.purple, backgroundColor: colors.purple },
  optionText: { fontSize: 15, color: colors.ink },
  optionTextOn: { color: colors.white, fontWeight: "700" },
  related: { gap: 12 },
  bar: { padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.white },
});
