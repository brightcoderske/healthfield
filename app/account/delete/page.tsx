import type { Metadata } from "next";
import Link from "next/link";
import { DeleteAccountForm } from "./delete-account-form";

export const metadata: Metadata = { title: "Delete my account" };

export default function DeleteAccountPage() {
  return (
    <main className="info-page delete-account">
      <article>
        <Link href="/account">← My account</Link>
        <h1>Delete my account</h1>
        <p>Your name, email, phone number and password are removed from your account, notifications stop, and you can no longer sign in. This cannot be undone.</p>
        <p>We keep records of orders, prescriptions and consultations, because a pharmacy has to. If an order is still on its way, wait for it before deleting your account.</p>
        <DeleteAccountForm />
      </article>
    </main>
  );
}
