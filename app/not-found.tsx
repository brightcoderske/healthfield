import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="info-page delete-account">
      <article>
        <h1>We could not find that page</h1>
        <p>It may have moved, or the product may no longer be sold.</p>
        <Link className="delete-account-link" href="/">Back to the shop</Link>
      </article>
    </main>
  );
}
