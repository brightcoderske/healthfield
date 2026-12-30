import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { Geist_700Bold } from "@expo-google-fonts/geist/700Bold";
import { Geist_800ExtraBold } from "@expo-google-fonts/geist/800ExtraBold";
import { useFonts } from "expo-font";
import { LinearGradient } from "expo-linear-gradient";
import { Stack, type ErrorBoundaryProps } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { StyleSheet } from "react-native";
import { colors, gradients, Notice } from "@/components/ui";
import { CartProvider } from "@/lib/cart";
import { SessionProvider } from "@/lib/session";

/** The last line of defence: a fault in any screen lands here instead of closing the app. */
export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return <Notice title="Something went wrong" message="Your cart is safe. Please try again." action="Try again" onPress={() => { void retry(); }} />;
}

// Opening a product from a link still puts the shop behind it, so Back always works.
export const unstable_settings = { anchor: "(tabs)" };

export default function RootLayout() {
  // The fonts are inside the app. If one ever failed to load, the phone's own font is used.
  const [ready, failed] = useFonts({ Geist_400Regular, Geist_600SemiBold, Geist_700Bold, Geist_800ExtraBold });
  if (!ready && !failed) return null;
  return (
    <SessionProvider>
      <CartProvider>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerTintColor: colors.white, headerTitleStyle: { fontFamily: "Geist_700Bold", color: colors.white }, headerStyle: { backgroundColor: colors.purple },
          headerBackground: () => <LinearGradient colors={gradients.header} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.3 }} style={StyleSheet.absoluteFill} />, headerBackButtonDisplayMode: "minimal", contentStyle: { backgroundColor: colors.page } }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false, title: "Shop" }} />
          <Stack.Screen name="product/[id]" options={{ title: "Product" }} />
          <Stack.Screen name="order/[id]" options={{ title: "Order" }} />
          <Stack.Screen name="checkout" options={{ title: "Checkout" }} />
          <Stack.Screen name="prescription/send" options={{ title: "Send a prescription" }} />
          <Stack.Screen name="prescription/[id]" options={{ title: "Prescription" }} />
          <Stack.Screen name="+not-found" options={{ title: "Not found" }} />
        </Stack>
      </CartProvider>
    </SessionProvider>
  );
}
