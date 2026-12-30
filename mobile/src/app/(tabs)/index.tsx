import Feather from "@expo/vector-icons/Feather";
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { ShopHeader } from "@/components/header";
import { Banner, Conditions, Heading, PrescriptionHero, QuickActions } from "@/components/home-top";
import { ProductCard } from "@/components/product-card";
import { Text, TextInput } from "@/components/text";
import { colors, Loading, Notice } from "@/components/ui";
import { onePerGroup } from "@/lib/format";
import type { Home, Product } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const EDGE = 12;
const GAP = 9;
type Filter = { kind: "category" | "condition"; id: number } | null;

export default function Shop() {
  const { width } = useWindowDimensions();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>(null);
  const home = useApi<Home>("home");

  // Search once typing pauses, not on every letter.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 400);
    return () => clearTimeout(timer);
  }, [text]);

  const categories = home.data?.categories;
  const conditions = home.data?.conditions ?? [];
  const main = useMemo(() => (categories ?? []).filter((item) => !item.parentId), [categories]);
  const path = useMemo(() => {
    if (query.length > 1) return `search?q=${encodeURIComponent(query.slice(0, 100))}`;
    if (!filter) return null;
    if (filter.kind === "condition") return `browse?condition=${filter.id}`;
    // A main category includes everything filed under it, at any depth.
    const ids = [filter.id];
    for (const id of ids) for (const item of categories ?? []) if (item.parentId === id && !ids.includes(item.id)) ids.push(item.id);
    return `browse?categories=${ids.join(",")}`;
  }, [query, filter, categories]);
  const list = useApi<{ products: Product[] }>(path);

  const active = path ? list : home;
  const all = useMemo(() => onePerGroup((path ? list.data?.products : home.data?.catalog) ?? []), [path, list.data, home.data]);
  const columns = Math.max(2, Math.floor(width / 190));
  const cardWidth = (width - EDGE * 2 - GAP * (columns - 1)) / columns;
  const featured = useMemo(() => (path ? [] : all.filter((item) => item.isFeatured).slice(0, columns * 2)), [path, all, columns]);
  const rest = useMemo(() => (featured.length ? all.filter((item) => !featured.includes(item)) : all), [all, featured]);
  const choose = (next: Filter) => { setText(""); setQuery(""); setFilter(next); };

  const chosen = filter ? (filter.kind === "condition" ? conditions : categories ?? []).find((item) => item.id === filter.id)?.name : undefined;
  const chips = main.length ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.chips}>
      {[{ id: null, name: "All" }, ...main].map((item) => {
        const selected = !text && (item.id === null ? !filter : filter?.kind === "category" && filter.id === item.id);
        return (
          <Pressable key={item.id ?? "all"} accessibilityRole="button" accessibilityState={{ selected }} style={[styles.chip, selected && styles.chipOn]}
            onPress={() => choose(item.id === null ? null : { kind: "category", id: item.id })}>
            <Text style={[styles.chipText, selected && styles.chipTextOn]}>{item.name}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  ) : null;
  const top = path ? (
    <View style={styles.top}>{chips}<Heading>{query.length > 1 ? `Results for “${query}”` : chosen ?? "Products"}</Heading></View>
  ) : (
    <View style={styles.top}>
      <PrescriptionHero />
      <QuickActions />
      {conditions.length ? <><Heading>Shop by Condition</Heading><Conditions items={conditions} onChoose={(id) => choose({ kind: "condition", id })} /></> : null}
      {featured.length ? <><Heading>Featured products</Heading><View style={styles.featured}>{featured.map((item) => <ProductCard key={item.id} product={item} width={cardWidth} />)}</View></> : null}
      {(home.data?.promotions ?? []).slice(0, 2).map((promotion) => <Banner key={promotion.id} promotion={promotion} />)}
      <Heading>Shop Health & Wellness</Heading>
      {chips}
    </View>
  );

  return (
    <View style={styles.page}>
      <ShopHeader contact={home.data?.contact} />
      <View style={styles.searchBar}>
        <View style={styles.search}>
          <Feather name="search" size={19} color={colors.muted} />
          <TextInput value={text} onChangeText={(value) => { setText(value); setFilter(null); }} placeholder="Search products, categories..." placeholderTextColor={colors.muted}
            accessibilityLabel="Search products" returnKeyType="search" autoCorrect={false} maxLength={100} style={styles.input} />
          {text ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={12} onPress={() => choose(null)}><Feather name="x" size={19} color={colors.muted} /></Pressable> : null}
        </View>
      </View>
      <FlatList
        key={columns} data={rest} numColumns={columns} keyExtractor={(item) => String(item.id)}
        renderItem={({ item }) => <ProductCard product={item} width={cardWidth} />}
        style={styles.fill} columnWrapperStyle={styles.gap} contentContainerStyle={styles.list} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        initialNumToRender={6} windowSize={7} ListHeaderComponent={top}
        refreshControl={<RefreshControl refreshing={active.refreshing} onRefresh={active.refresh} tintColor={colors.purple} />}
        ListEmptyComponent={
          active.loading ? <Loading />
            : active.error ? <Notice title="Could not load products" message={active.error.message} action="Try again" onPress={active.refresh} />
              : featured.length ? undefined : <Notice title="Nothing found" message={query ? "Try another name or a shorter word." : "There is nothing here yet."} />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.page },
  fill: { flex: 1 },
  searchBar: { padding: EDGE, paddingVertical: 10, backgroundColor: colors.white, boxShadow: "0px 6px 14px rgba(66, 28, 76, 0.08)", zIndex: 1 },
  search: { height: 46, paddingHorizontal: 14, gap: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, flexDirection: "row", alignItems: "center" },
  input: { flex: 1, height: "100%", padding: 0, fontSize: 15, color: colors.ink },
  top: { gap: 11, marginBottom: 2 },
  featured: { flexDirection: "row", flexWrap: "wrap", gap: GAP },
  chips: { gap: 7 },
  chip: { minHeight: 40, justifyContent: "center", paddingHorizontal: 14, borderRadius: 20, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
  chipOn: { backgroundColor: colors.purple, borderColor: colors.purple },
  chipText: { fontSize: 13, fontWeight: "600", color: colors.ink },
  chipTextOn: { color: colors.white },
  list: { padding: EDGE, gap: GAP, flexGrow: 1 },
  gap: { gap: GAP },
});
