"use client";

import { LoaderCircle, WifiOff } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PosWorkspace } from "./pos-workspace";
import { readWorkspace, reloadSales, startTill } from "./till-connection";
import { readSnapshot } from "./till-store";
import type { PosWorkspaceData } from "./types";
import { useTill } from "./use-till";
import styles from "./pos.module.css";

type Trouble = { kind: "SIGN_IN" | "NOT_PREPARED" | "NO_ACCESS" | "SERVER"; text: string };

/** The till opened on its own at /pos: with fresh figures when there is internet, else with the last ones it kept. */
export function TillApp({ version }: { version: string }) {
  const till = useTill();
  const [data, setData] = useState<PosWorkspaceData | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const open = useCallback(async () => {
    void reloadSales();
    const kept = await readSnapshot().catch(() => undefined);
    const fresh = readWorkspace();
    // A connection that hangs must not keep the cashier waiting when there is something to sell from.
    const first = kept ? await Promise.race([fresh, new Promise<null>((resolve) => { window.setTimeout(() => resolve(null), 5_000); })]) : await fresh;
    if (first?.data) return setData(first.data);
    if (first?.status === 403) return setTrouble({ kind: "NO_ACCESS", text: first.error || "This account may not use the till." });
    if (kept) {
      setData(kept.data);
      if (!first) void fresh.then((late) => { if (late.data) setData(late.data); });
      return;
    }
    if (first?.status === 401) setTrouble({ kind: "SIGN_IN", text: "Sign in with your staff account to open the till." });
    else if (first?.status) setTrouble({ kind: "SERVER", text: first.error || "The till could not be opened." });
    else setTrouble({ kind: "NOT_PREPARED", text: "This computer has no saved till for you yet. Sign in and open the till once with internet; after that it also opens without." });
  }, []);
  useEffect(() => {
    const first = window.setTimeout(() => void open(), 0);
    return () => window.clearTimeout(first);
  }, [open]);
  // Also before anyone has signed in, so that the app is saved on the computer from its first start.
  useEffect(() => startTill(null, version), [version]);
  const waitingForInternet = trouble?.kind === "NOT_PREPARED" || trouble?.kind === "SERVER";
  useEffect(() => {
    if (!waitingForInternet || data) return;
    const timer = window.setInterval(() => void open(), 10_000);
    return () => window.clearInterval(timer);
  }, [waitingForInternet, data, open]);

  if (data) return <PosWorkspace data={data} backHref={data.cashier.role === "STAFF" ? "/staff" : "/admin"} version={version} standalone/>;
  const unsent = till.sales.filter((sale) => sale.status !== "SENT").length;
  return <main className={styles.openPage}><section className={styles.openCard}>
    <div className={styles.openIcon}>{trouble?.kind === "NOT_PREPARED" ? <WifiOff/> : <LoaderCircle className={trouble ? undefined : styles.spin}/>}</div>
    <span className={styles.eyebrow}>Healthfield POS</span>
    <h1>{!trouble ? "Opening the till…" : trouble.kind === "SIGN_IN" ? "Sign in to open the till" : trouble.kind === "NOT_PREPARED" ? "No internet" : "The till did not open"}</h1>
    {trouble ? <p>{trouble.text}</p> : null}
    {trouble && unsent ? <p><b>{unsent} sale{unsent === 1 ? " is" : "s are"} safely kept on this computer</b> and will be sent after the cashier who made {unsent === 1 ? "it" : "them"} signs in.</p> : null}
    {trouble ? <div className={styles.sessionDecision} style={{ marginTop: 18 }}>
      {/* A full page load on purpose: signing in replaces whatever this page knew. */}
      <button type="button" onClick={() => window.location.assign("/login?next=/pos")}>Sign in</button>
      <button type="button" onClick={() => { setTrouble(null); void open(); }}>Try again</button>
    </div> : null}
  </section></main>;
}
