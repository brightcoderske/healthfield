import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "@/components/text";
import { colors, Loading, Notice, Row } from "@/components/ui";
import { amount, ksh, orderStatus, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { OrderDetail } from "@/lib/types";
import { useApi } from "@/lib/use-api";

const payments: Record<string, string> = { PAID: "Paid", FAILED: "Payment failed", REFUNDED: "Refunded" };

export default function OrderScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const session = useSession();
  const { expire } = session;
  const { data, error, loading, refreshing, refresh } = useApi<OrderDetail>(session.token && /^\d+$/.test(id ?? "") ? `account/orders/${id}` : null, session.token);
  useEffect(() => { if (error?.status === 401) expire(); }, [error, expire]);

  if (session.loading || loading) return <Loading />;
  if (!session.token) return <Notice title="Please sign in again" action="Sign in" onPress={() => router.navigate("/account")} />;
  if (!data) return <Notice title="Could not load this order" message={error?.message} action="Try again" onPress={refresh} />;
  const { order, items } = data;
  return (
    <ScrollView contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.purple} />}>
      <Text accessibilityRole="header" style={styles.title}>{order.orderNumber}</Text>
      <Row label="Placed" value={shortDate(order.createdAt)} />
      <Row label="Status" value={orderStatus(order.status)} />
      <Row label="Payment" value={payments[order.paymentStatus] ?? "Not paid yet"} />
      <Row label={order.fulfilmentMethod === "PICKUP" ? "Collection" : "Delivery to"} value={order.fulfilmentMethod === "PICKUP" ? "Pick up at the pharmacy" : order.deliveryAddress || "Your address"} />
      <View style={styles.rule} />
      {items.map((item) => <Row key={item.id} label={`${item.quantity} × ${item.productName}`} value={ksh(item.lineTotal)} />)}
      <View style={styles.rule} />
      <Row label="Subtotal" value={ksh(order.subtotal)} />
      {amount(order.discount) ? <Row label="Discount" value={`− ${ksh(order.discount)}`} /> : null}
      {amount(order.vat) ? <Row label="VAT" value={ksh(order.vat)} /> : null}
      <Row label="Delivery" value={amount(order.deliveryFee) ? ksh(order.deliveryFee) : "Free"} />
      <Row strong label="Total" value={ksh(order.total)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 12 },
  title: { fontSize: 21, fontWeight: "700", color: colors.ink },
  rule: { height: 1, backgroundColor: colors.line, marginVertical: 4 },
});
