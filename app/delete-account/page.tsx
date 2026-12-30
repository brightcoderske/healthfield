import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Deleting your account", description: "How to delete your Healthfield Pharmacy account and what is kept." };

/** The public page Google Play links to, so someone who has removed the app can still find how to delete their account. */
export default async function DeleteAccountHelp({ searchParams }: { searchParams: Promise<{ done?: string }> }) {
  if ((await searchParams).done) return (
    <main className="info-page delete-account"><article><h1>Your account is deleted</h1><p>Your details have been removed and you are signed out. You can still shop without an account.</p><Link className="delete-account-link" href="/">Back to the shop</Link></article></main>
  );
  return (
    <main className="info-page delete-account">
      <article>
        <h1>Deleting your Healthfield account</h1>
        <p>Sign in, open your account and choose “Delete my account”, or use the button below. Your password is needed to confirm. If you cannot sign in, <Link href="/contact">contact the pharmacy</Link>.</p>
        <h2>What is removed</h2>
        <p>Your name, email, phone number and password on the account, your marketing choice, and the phones that receive notifications.</p>
        <h2>What is kept</h2>
        <p>Records of orders, payments, prescriptions and consultations, which a pharmacy has to keep for safety, tax and legal reasons.</p>
        <Link className="delete-account-link" href="/account/delete">Delete my account</Link>
      </article>
    </main>
  );
}
