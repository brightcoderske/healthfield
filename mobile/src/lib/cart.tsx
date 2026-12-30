import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { readCart } from "./format";

/** The basket: product ids and quantities only. Prices are always asked for fresh. */
const KEY = "healthfield_cart";
type Cart = Record<number, number>;
type Value = { cart: Cart; count: number; add: (id: number, quantity?: number) => void; set: (id: number, quantity: number) => void; clear: () => void };
const Context = createContext<Value | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<Cart>({});
  const loaded = useRef(false);

  useEffect(() => {
    let current = true;
    AsyncStorage.getItem(KEY).catch(() => null).then((saved) => {
      if (!current) return;
      loaded.current = true;
      // Anything added in the moment before the saved basket was read is kept.
      setCart((now) => ({ ...readCart(saved), ...now }));
    });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (loaded.current) AsyncStorage.setItem(KEY, JSON.stringify(cart)).catch(() => undefined);
  }, [cart]);

  const set = useCallback((id: number, quantity: number) => setCart((now) => {
    const next = { ...now };
    if (quantity > 0) next[id] = Math.min(99, quantity);
    else delete next[id];
    return next;
  }), []);
  const add = useCallback((id: number, quantity = 1) => setCart((now) => ({ ...now, [id]: Math.min(99, (now[id] || 0) + quantity) })), []);
  const clear = useCallback(() => setCart({}), []);
  const count = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  const value = useMemo(() => ({ cart, count, add, set, clear }), [cart, count, add, set, clear]);
  return <Context value={value}>{children}</Context>;
}

export function useCart() {
  const value = use(Context);
  if (!value) throw new Error("useCart needs CartProvider.");
  return value;
}
