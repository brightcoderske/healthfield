import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { SignIn } from "@/components/sign-in";
import { Text } from "@/components/text";
import { Button, colors, Loading, Notice } from "@/components/ui";
import { ksh, orderStatus, prescriptionStatus, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { Order, Prescription } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function OrdersScreen() {
  const { loading, token } = useSession();
  if (loading) return <Loading />;
  return token ? <Orders token={token} /> : <SignIn />;
}

function Orders({ token }: { token: string }) {
  const router = useRouter();
  const { expire } = useSession();
  const { data, error, loading, refreshing, refresh } = useApi<{ orders: Order[]; prescriptions: Prescription[] }>("account", token);

  useEffect(() => { if (error?.status === 401) expire(); }, [error, expire]);
  // Coming back to this tab shows the latest order status without having to pull down.
  const seen = useRef(false);
  useFocusEffect(useCallback(() => { if (seen.current) void refresh(); seen.current = true; }, [refresh]));

  if (loading) return <Loading />;
  return (
    <FlatList
      data={data?.orders ?? []} keyExtractor={(order) => String(order.id)} contentContainerStyle={styles.list}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.purple} />}
      ListHeaderComponent={
        <View style={styles.header}>
          <Button title="Send a prescription" onPress={() => router.push("/prescription/send")} />
          {data?.prescriptions.length ? <Text accessibilityRole="header" style={styles.title}>Your prescriptions</Text> : null}
          {data?.prescriptions.map((item) => (
            <Pressable key={item.id} accessibilityRole="button" style={({ pressed }) => [styles.order, pressed && styles.pressed]} onPress={() => router.push(`/prescription/${item.id}`)}>
              <View style={styles.between}><Text style={styles.number}>Prescription #{item.id}</Text><Text style={styles.status}>{prescriptionStatus(item.status)}</Text></View>
              <Text style={styles.muted}>{shortDate(item.createdAt)}</Text>
            </Pressable>
          ))}
          <Text accessibilityRole="header" style={styles.title}>Your orders</Text>
        </View>
      }
      ListEmptyComponent={error
        ? <Notice title="Could not load your orders" message={error.message} action="Try again" onPress={refresh} />
        : <Notice title="No orders yet" message="Your orders will show here." />}
      renderItem={({ item }) => (
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.order, pressed && styles.pressed]} onPress={() => router.push(`/order/${item.id}`)}>
          <View style={styles.between}><Text style={styles.number}>{item.orderNumber}</Text><Text style={styles.number}>{ksh(item.total)}</Text></View>
          <View style={styles.between}><Text style={styles.muted}>{shortDate(item.createdAt)}</Text><Text style={styles.status}>{orderStatus(item.status)}</Text></View>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 21, fontWeight: "700", color: colors.ink },
  list: { padding: 16, gap: 12, flexGrow: 1 },
  order: { padding: 16, gap: 8, borderRadius: 14, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line },
  pressed: { opacity: 0.6 },
  between: { flexDirection: "row", justifyContent: "space-between", gap: 12 },
  number: { fontSize: 15, fontWeight: "700", color: colors.ink, flexShrink: 1 },
  muted: { fontSize: 14, color: colors.muted },
  status: { fontSize: 14, fontWeight: "600", color: colors.green },
  header: { gap: 12 },
});
