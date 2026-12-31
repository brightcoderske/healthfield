"use client";

import { useEffect } from "react";
import { startTill, tillState, TILL_USED_KEY } from "./till-connection";
import { readSnapshot, removeSnapshot } from "./till-store";

/**
 * Runs behind the back office on a computer that is also a till: goes on sending the sales made without
 * internet while the till itself is closed, and asks before someone signs out with sales still unsent.
 */
export function TillBackground({ userId, role }: { userId: number; role: string }) {
  useEffect(() => {
    try { if (localStorage.getItem(TILL_USED_KEY) !== "true") return; } catch { return; }
    // Another person signed in without the last one signing out: the saved till was theirs.
    void readSnapshot().then((kept) => kept && kept.data.cashier.id !== userId ? removeSnapshot() : undefined).catch(() => undefined);
    const askFirst = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || new URL(form.action, location.href).pathname !== "/api/auth/logout") return;
      const unsent = tillState().sales.filter((sale) => sale.status !== "SENT").length;
      if (unsent && !confirm(`${unsent} sale${unsent === 1 ? " has" : "s have"} not reached the server yet. They stay safely on this computer, but are sent only after you sign in here again. Sign out anyway?`)) event.preventDefault();
    };
    document.addEventListener("submit", askFirst, true);
    const stop = startTill({ id: userId, role });
    return () => { document.removeEventListener("submit", askFirst, true); stop(); };
  }, [userId, role]);
  return null;
}
