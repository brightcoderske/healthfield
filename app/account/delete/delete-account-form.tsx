"use client";

import { FormEvent, useState } from "react";
import { forgetPhone } from "../../phone-notifications";

export function DeleteAccountForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const password = new FormData(event.currentTarget).get("password");
    try {
      const response = await fetch("/api/auth/delete-account", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(data.error || "Your account could not be deleted. Please try again.");
      await forgetPhone().catch(() => undefined);
      window.location.assign("/delete-account?done=1");
    } catch (problem) {
      setError(problem instanceof TypeError ? "Check your connection and try again." : (problem as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label>
        Enter your password to confirm
        <input name="password" type="password" autoComplete="current-password" required maxLength={128} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button disabled={busy}>{busy ? "Deleting…" : "Delete my account"}</button>
    </form>
  );
}
