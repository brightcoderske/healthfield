"use client";

import { Bell, BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { canNotify, currentSubscription, forgetPhone, registerPhone } from "../phone-notifications";

type State = "checking" | "unavailable" | "off" | "on" | "blocked";

/** Asks only when tapped: a permission box that appears by itself is usually refused, and Android then never asks again. */
export function NotificationCard() {
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let live = true;
    const read = async (): Promise<State> => {
      if (!canNotify()) return "unavailable";
      if (Notification.permission === "denied") return "blocked";
      return Notification.permission === "granted" && (await currentSubscription()) ? "on" : "off";
    };
    read().catch((): State => "unavailable").then((value) => { if (live) setState(value); });
    return () => { live = false; };
  }, []);

  async function change() {
    setBusy(true);
    setProblem("");
    try {
      if (state === "on") {
        await forgetPhone();
        setState("off");
      } else {
        const answer = await Notification.requestPermission();
        if (answer === "denied") setState("blocked");
        else if (answer === "granted") {
          await registerPhone();
          setState("on");
        }
      }
    } catch (error) {
      setProblem(error instanceof Error && error.message.startsWith("Notifications") ? error.message : "That did not work. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking" || state === "unavailable") return null;
  return (
    <div className="notification-card" role="region" aria-label="Notifications">
      {state === "on" ? <BellRing aria-hidden="true" /> : <Bell aria-hidden="true" />}
      <span>
        <strong>{state === "on" ? "Notifications are on" : "Know when your order moves"}</strong>
        <small role="status">
          {problem || (state === "on"
            ? "We'll tell you about orders, prescriptions and consultations."
            : state === "blocked"
              ? "Notifications are blocked. Allow them for Healthfield in your phone's settings."
              : "Get updates on orders, prescriptions and consultations.")}
        </small>
      </span>
      {state !== "blocked" && <button type="button" onClick={change} disabled={busy}>{busy ? "Please wait" : state === "on" ? "Turn off" : "Turn on"}</button>}
    </div>
  );
}
