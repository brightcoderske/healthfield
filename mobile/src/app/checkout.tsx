import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/text";
import { Button, colors, ErrorText, Field, LinkButton, Loading, Notice, Row } from "@/components/ui";
import { api, ApiError, SITE_URL } from "@/lib/api";
import { useCart } from "@/lib/cart";
import { checkoutToken, currentPoint, finishCheckout, type Point } from "@/lib/checkout";
import { cartSignature, ksh, sellingPrice, vatOn } from "@/lib/format";
import { useSession } from "@/lib/session";
import type { CheckoutInfo, PlacedOrder, ProductDetail, Quote } from "@/lib/types";
import { useApi } from "@/lib/use-api";

export default function CheckoutScreen() {
  const session = useSession();
  const router = useRouter();
  const { cart } = useCart();
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const info = useApi<CheckoutInfo>(session.loading ? null : "checkout", session.token);

  if (placed) return (
    <Notice title={placed.duplicate ? "This order was already placed" : "Thank you, your order is placed"}
      message={`Order ${placed.orderNumber}\nPlease have ${ksh(placed.total)} in cash ready for the rider.`}
      action={session.token ? "See my orders" : "Back to the shop"} onPress={() => router.dismissTo(session.token ? "/orders" : "/")} />
  );
  if (!Object.keys(cart).length) return <Notice title="Your cart is empty" action="Start shopping" onPress={() => router.dismissTo("/")} />;
  if (session.loading || info.loading) return <Loading />;
  if (!info.data) return <Notice title="Could not open checkout" message={info.error?.message} action="Try again" onPress={info.refresh} />;
  if (!info.data.payment.onlineCodEnabled) return (
    <View style={styles.page}>
      <Text style={styles.heading}>Cash on delivery is not available right now</Text>
      <Text style={styles.note}>You can order and pay with M-Pesa on our website.</Text>
      <LinkButton title="Open the website" url={SITE_URL} />
    </View>
  );
  // The form starts from the customer's saved details, so it is only drawn once they are here.
  return <Form info={info.data} onPlaced={setPlaced} />;
}

function Form({ info, onPlaced }: { info: CheckoutInfo; onPlaced: (order: PlacedOrder) => void }) {
  const insets = useSafeAreaInsets();
  const { token } = useSession();
  const { cart, clear } = useCart();
  const { customer } = info;
  const [name, setName] = useState(customer ? `${customer.firstName} ${customer.lastName}`.trim() : "");
  const [phone, setPhone] = useState(customer?.phone ?? "");
  const [email, setEmail] = useState(customer?.email ?? "");
  const [address, setAddress] = useState("");
  const [point, setPoint] = useState<Point | null>(null);
  const [priced, setPriced] = useState<{ subtotal: number; quote: Quote } | null>(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const items = Object.entries(cart).map(([id, quantity]) => ({ productId: Number(id), quantity }));

  async function price(at: Point) {
    const products = await Promise.all(items.map((item) => api<ProductDetail>(`products/${item.productId}`)));
    const subtotal = products.reduce((sum, { product }, index) => sum + sellingPrice(product) * items[index].quantity, 0);
    const quote = await api<Quote>("delivery/quote", { method: "POST", body: { ...at, subtotal, items } });
    return { subtotal, quote };
  }

  async function locate() {
    setLocating(true);
    setError("");
    const found = await currentPoint();
    try {
      if ("problem" in found) throw new ApiError(0, found.problem);
      const result = await price(found.point);
      if (!alive.current) return;
      setPoint(found.point);
      setPriced(result);
    } catch (caught) {
      if (alive.current) setError(caught instanceof ApiError ? caught.message : "The delivery fee could not be worked out. Please try again.");
    } finally {
      if (alive.current) setLocating(false);
    }
  }

  async function place() {
    // A ref, because two quick taps both arrive before the button has been redrawn as busy.
    if (sending.current) return;
    const digits = phone.replace(/\D/g, "");
    if (name.trim().length < 3) return setError("Enter your full name.");
    if (digits.length < 9 || digits.length > 13) return setError("Enter a phone number the rider can call.");
    if (!customer && !/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter your email address.");
    if (address.trim().length < 5) return setError("Describe where to deliver: the building, street or estate.");
    if (!point || !priced) return setError("Use your current location so we can work out the delivery fee.");
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const order = await api<PlacedOrder>("orders", {
        method: "POST", token,
        body: {
          fullName: name.trim(), phone: phone.trim(), email: email.trim(), fulfilmentMethod: "DELIVERY", paymentMethod: "CASH_ON_DELIVERY",
          deliveryAddress: address.trim(), deliveryLatitude: point.latitude, deliveryLongitude: point.longitude,
          checkoutToken: await checkoutToken(cart), items,
        },
      });
      await finishCheckout();
      onPlaced(order);
      clear();
    } catch (caught) {
      const lost = caught instanceof ApiError && (caught.status === 0 || caught.status >= 500);
      const message = caught instanceof ApiError ? caught.message : "The order could not be sent. Please try again.";
      if (alive.current) setError(lost ? `${message} You will not be charged twice or get two orders.` : message);
    } finally {
      sending.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const vat = priced ? vatOn(priced.subtotal, info.vat) : 0;
  const deliverable = priced?.quote.available;
  return (
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : "height"} key={cartSignature(cart)}>
      <ScrollView contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={styles.heading}>Deliver to</Text>
        <Field label="Full name" value={name} onChangeText={setName} autoComplete="name" textContentType="name" maxLength={200} />
        <Field label="Phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" maxLength={20} />
        {customer ? null : <Field label="Email" value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="emailAddress" maxLength={190} />}
        <Field label="Building, street and estate" value={address} onChangeText={setAddress} multiline maxLength={1000} autoComplete="street-address" textContentType="fullStreetAddress" />
        <Button quiet title={point ? "Update my location" : "Use my current location"} busy={locating} disabled={busy} onPress={locate} />
        <Text style={styles.note}>The delivery fee depends on where you are, so do this at the place you want the order delivered.</Text>

        {priced && !deliverable ? <ErrorText>{priced.quote.message || "We cannot deliver to this location."}</ErrorText> : null}
        {priced && deliverable ? (
          <View style={styles.summary}>
            <Row label="Products" value={ksh(priced.subtotal)} />
            {vat ? <Row label="VAT" value={ksh(vat)} /> : null}
            <Row label="Delivery" value={priced.quote.fee ? ksh(priced.quote.fee) : "Free"} />
            <Row strong label="To pay" value={ksh(priced.subtotal + vat + priced.quote.fee)} />
            <Text style={styles.note}>Pay the rider in cash when your order arrives.</Text>
          </View>
        ) : null}
        <ErrorText>{error}</ErrorText>
        <Button title="Place order" busy={busy} disabled={locating || (priced !== null && !deliverable)} onPress={place} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  page: { padding: 20, gap: 14 },
  heading: { fontSize: 20, fontWeight: "700", color: colors.ink },
  note: { fontSize: 14, lineHeight: 20, color: colors.muted },
  summary: { padding: 16, gap: 10, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white },
});
