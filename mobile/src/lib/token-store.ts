import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * The sign-in token lives in the phone's keychain/keystore. The browser preview has no such
 * place, so there it is only held until the page closes. A phone whose keystore refuses is
 * treated as signed out, never as a crash.
 */
const KEY = "healthfield_session";
const native = Platform.OS !== "web";

export const loadToken = async () => (native ? SecureStore.getItemAsync(KEY).catch(() => null) : null);
export const saveToken = async (token: string) => { if (native) await SecureStore.setItemAsync(KEY, token).catch(() => undefined); };
export const clearToken = async () => { if (native) await SecureStore.deleteItemAsync(KEY).catch(() => undefined); };
