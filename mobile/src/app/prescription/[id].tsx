import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "@/components/text";
import { colors, LinkButton, Loading, Notice, Row } from "@/components/ui";
import { SITE_URL } from "@/lib/api";
import { amount, ksh, prescriptionStatus, shortDate } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { PrescriptionDetail } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function PrescriptionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const session = useSession();
  const { expire } = session;
  const { data, error, loading, refreshing, refresh } = useApi<PrescriptionDetail>(session.token && /^\d+$/.test(id ?? "") ? `account/prescriptions/${id}` : null, session.token);
  useEffect(() => { if (error?.status === 401) expire(); }, [error, expire]);

  if (session.loading || loading) return <Loading />;
  if (!session.token) return <Notice title="Please sign in again" action="Sign in" onPress={() => router.dismissTo("/account")} />;
  if (!data) return <Notice title="Could not load this prescription" message={error?.message} action="Try again" onPress={refresh} />;
  const { request, items, order } = data;
  const toPay = request.status === "APPROVED" && order && order.paymentStatus !== "PAID";
  return (
    <ScrollView contentContainerStyle={styles.page} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.purple} />}>
      <Text accessibilityRole="header" style={styles.title}>{prescriptionStatus(request.status)}</Text>
      <Row label="Prescription" value={`#${request.id}`} />
      <Row label="Sent" value={shortDate(request.createdAt)} />
      {request.pharmacistNotes ? <View style={styles.note}><Text style={styles.strong}>From the pharmacist</Text><Text style={styles.text}>{request.pharmacistNotes}</Text></View> : null}
      {items.length ? <Text style={styles.strong}>Medicines</Text> : <Text style={styles.text}>The pharmacist will list your medicines and prices here.</Text>}
      {items.map((item) => {
        const quantity = item.approvedQuantity ?? item.requestedQuantity;
        return <Row key={item.id} label={`${quantity} × ${item.productName}`} value={item.availability === "UNAVAILABLE" ? "Not available" : item.unitPrice ? ksh(amount(item.unitPrice) * quantity) : "To be confirmed"} />;
      })}
      {order ? <Row strong label="Total" value={ksh(order.total)} /> : null}
      {toPay ? <LinkButton title="Pay with M-Pesa on our website" url={`${SITE_URL}/account/prescriptions/${request.id}`} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 12 },
  title: { fontSize: 21, fontWeight: "700", color: colors.ink },
  note: { padding: 14, gap: 6, borderRadius: 14, backgroundColor: colors.soft },
  strong: { fontSize: 16, fontWeight: "700", color: colors.ink },
  text: { fontSize: 15, lineHeight: 22, color: colors.ink },
});
