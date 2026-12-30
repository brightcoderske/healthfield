import Feather from "@expo/vector-icons/Feather";
import { LinearGradient } from "expo-linear-gradient";
import { Tabs } from "expo-router";
import { StyleSheet } from "react-native";
import { colors, gradients } from "@/components/ui";
import { useCart } from "@/lib/cart";

const icon = (name: "home" | "package" | "shopping-cart" | "user") => function TabIcon({ color }: { color: unknown }) {
  return <Feather name={name} color={color as string} size={20} />;
};
const icons = { index: icon("home"), orders: icon("package"), cart: icon("shopping-cart"), account: icon("user") };

export default function TabLayout() {
  const { count } = useCart();
  return (
    <Tabs screenOptions={{
      tabBarActiveTintColor: colors.active, tabBarInactiveTintColor: "#e5d3ea", tabBarLabelStyle: { fontFamily: "Geist_600SemiBold", fontSize: 11 },
      tabBarStyle: { backgroundColor: gradients.tabs[0], borderTopWidth: 0 },
      tabBarBackground: () => <LinearGradient colors={gradients.tabs} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />,
      headerTintColor: colors.white, headerTitleStyle: { fontFamily: "Geist_700Bold" }, headerStyle: { backgroundColor: colors.purple },
      headerBackground: () => <LinearGradient colors={gradients.header} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0.3 }} style={StyleSheet.absoluteFill} />,
      sceneStyle: { backgroundColor: colors.page },
    }}>
      <Tabs.Screen name="index" options={{ title: "Home", headerShown: false, tabBarIcon: icons.index }} />
      <Tabs.Screen name="orders" options={{ title: "Orders", tabBarIcon: icons.orders }} />
      <Tabs.Screen name="cart" options={{ title: "Cart", tabBarBadge: count ? (count > 99 ? "99+" : count) : undefined, tabBarBadgeStyle: { backgroundColor: colors.badge, color: colors.white }, tabBarIcon: icons.cart }} />
      <Tabs.Screen name="account" options={{ title: "Account", tabBarIcon: icons.account }} />
    </Tabs>
  );
}
