"use client";

import { LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";
import { askIphone, isIphoneApp, type LockAnswer } from "../iphone-app";

/** In the iPhone app only: asks for Face ID before the account is shown. The app itself does the locking. */
export function AppLockCard() {
  const [lock, setLock] = useState<LockAnswer | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isIphoneApp()) return;
    let live = true;
    askIphone("lock.state").then((answer) => { if (live) setLock(answer); }).catch(() => undefined);
    return () => { live = false; };
  }, []);

  async function change() {
    setBusy(true);
    // A refused Face ID changes nothing, and the app answers with how things still are.
    try { setLock(await askIphone("lock.change")); } catch { /* the card stays as it was */ } finally { setBusy(false); }
  }

  if (!lock?.available) return null;
  return (
    <div className="notification-card" role="region" aria-label="Account lock">
      <LockKeyhole aria-hidden="true" />
      <span>
        <strong>{lock.on ? `Locked with ${lock.name}` : `Lock with ${lock.name}`}</strong>
        <small role="status">{lock.on ? "Only you can open your orders and prescriptions on this phone." : "Keep your orders and prescriptions private on this phone."}</small>
      </span>
      <button type="button" onClick={change} disabled={busy}>{busy ? "Please wait" : lock.on ? "Turn off" : "Turn on"}</button>
    </div>
  );
}
