import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import * as Location from "expo-location";
import { cartSignature } from "./format";

const KEY = "healthfield_checkout";

/**
 * The one-time code sent with an order. If the signal drops after the order reached the
 * pharmacy, trying again with the same code gives back that order instead of making a second
 * one. It is kept on the phone, so this holds even if the app was closed in between, and it
 * belongs to one exact basket, so a different basket is always a new order.
 */
export async function checkoutToken(cart: Record<number, number>): Promise<string> {
  const basket = cartSignature(cart);
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(KEY)) || "null") as { basket?: string; token?: string } | null;
    if (saved?.basket === basket && typeof saved.token === "string") return saved.token;
  } catch { /* unreadable is the same as none */ }
  const token = Crypto.randomUUID();
  await AsyncStorage.setItem(KEY, JSON.stringify({ basket, token })).catch(() => undefined);
  return token;
}
export const finishCheckout = () => AsyncStorage.removeItem(KEY).catch(() => undefined);

export type Point = { latitude: number; longitude: number };

/** Where the phone is now. Every way it can fail comes back as a sentence, never an exception. */
export async function currentPoint(): Promise<{ point: Point } | { problem: string }> {
  try {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (!permission.granted) return { problem: "Allow location for this app in your phone's settings, then try again. It is needed to work out the delivery fee." };
    if (!(await Location.hasServicesEnabledAsync())) return { problem: "Turn on location on your phone, then try again." };
    const waited = new Promise<null>((resolve) => setTimeout(() => resolve(null), 20_000));
    const found = await Promise.race([Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }), waited])
      ?? await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000, requiredAccuracy: 200 });
    if (found) return { point: { latitude: found.coords.latitude, longitude: found.coords.longitude } };
  } catch { /* told below */ }
  return { problem: "Your location could not be found. Move near a window or outside and try again." };
}
