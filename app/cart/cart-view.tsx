"use client";

import {
  ArrowLeft,
  Lock,
  Minus,
  Package,
  Plus,
  ShoppingCart,
  Tag,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { QuantityField } from "@/app/quantity-field";
import Link from "next/link";
import { prescriptionUploadHref } from "@/lib/prescription-selection";

type Product = {
  id: number;
  name: string;
  price: string;
  discountPrice: string | null;
  imageUrl: string | null;
  packSize: string | null;
  prescriptionRequired: boolean;
};

export type CartOffer = {
  id: number;
  title: string;
  total: number;
  items: Array<{
    productId: number;
    name: string;
    quantity: number;
    prescriptionRequired: boolean;
  }>;
};

/** An approved prescription waiting for payment, as the cart presents it. */
export type PayablePrescription = {
  id: number;
  orderNumber: string;
  total: number;
  partial: boolean;
  lines: Array<{
    name: string;
    quantity: number;
    unitPrice: number;
    /** Full-course line: the pharmacist's quantity cannot be reduced. */
    locked: boolean;
    approvedQuantity: number;
    /** For an adjustable line, the least that can be bought now. */
    minimumQuantity: number | null;
    note: string | null;
  }>;
};

export function CartView({
  initialCatalog,
  initialCart,
  initialOffers = [],
  initialPrescriptions = [],
}: {
  initialCatalog: Product[];
  initialCart: Record<number, number>;
  initialOffers?: CartOffer[];
  initialPrescriptions?: PayablePrescription[];
}) {
  const catalog = initialCatalog;
  const [cart, setCart] = useState<Record<number, number>>(initialCart);
  const router = useRouter();
  const [savingLine, setSavingLine] = useState<number | null>(null);

  /**
   * Writes a typed quantity straight to the basket.
   *
   * Plus and minus used to be two little forms that reloaded the page, which is why the
   * number between them could only ever be nudged. Sending it directly means it can be
   * typed instead, and the page is refreshed afterwards so the line total, the basket
   * total and the delivery estimate all follow.
   */
  async function setLineQuantity(productId: number, quantity: number) {
    setSavingLine(productId);
    const body = new URLSearchParams({
      productId: String(productId),
      action: "set",
      quantity: String(quantity),
      return: "/cart",
    });
    try {
      const response = await fetch("/api/cart", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) return;
      // The basket this screen shows is held in state, so it has to be told: a server
      // refresh alone would re-run the page but hand the same frozen quantities back.
      if (data?.cart) setCart(data.cart);
      // And the refresh keeps everything derived on the server — the header count, the
      // delivery estimate — in step with it.
      router.refresh();
    } finally {
      setSavingLine(null);
    }
  }

  const lines = useMemo(
    () =>
      Object.entries(cart)
        .map(([id, quantity]) => ({
          product: catalog.find((product) => product.id === Number(id)),
          quantity,
        }))
        .filter((line): line is { product: Product; quantity: number } =>
          Boolean(line.product),
        ),
    [cart, catalog],
  );
  const payableLines = lines.filter(
    (line) => !line.product.prescriptionRequired,
  );
  const prescriptionLines = lines.filter(
    (line) => line.product.prescriptionRequired,
  );
  const payableOffers = initialOffers.filter(
    (offer) => !offer.items.some((item) => item.prescriptionRequired),
  );
  // A bundle is one basket item however many products it contains, and so is a prescription.
  const itemCount =
    Object.values(cart).reduce((sum, quantity) => sum + quantity, 0) +
    initialOffers.length +
    initialPrescriptions.length;
  const subtotal =
    payableLines.reduce(
      (sum, line) =>
        sum +
        Number(line.product.discountPrice ?? line.product.price) *
          line.quantity,
      0,
    ) + payableOffers.reduce((sum, offer) => sum + Number(offer.total), 0);
  // Own items ride along with the first prescription; any others are paid on their own.
  const mergedPrescription = initialPrescriptions[0] ?? null;
  const hasContents =
    lines.length > 0 || initialOffers.length > 0 || initialPrescriptions.length > 0;
  const hasPayableContents =
    payableLines.length > 0 || payableOffers.length > 0;

  const canCheckout = Boolean(hasPayableContents || mergedPrescription);
  const checkoutHref = mergedPrescription
    ? `/account/prescriptions/${mergedPrescription.id}/checkout`
    : hasPayableContents
      ? "/checkout"
      : "#";

  return (
    <main className="cart-page">
      <header>
        <Link href="/#products">
          <ArrowLeft /> Continue shopping
        </Link>
        <h1>Your cart</h1>
        <span>
          {itemCount} {itemCount === 1 ? "item" : "items"}
        </span>
      </header>
      <div className="cart-layout">
        <section>
          {initialPrescriptions.map((prescription, position) => (
            <div key={`prescription-${prescription.id}`} className="cart-prescription-ready">
              <header>
                <strong>Prescription #{prescription.id} is ready to pay</strong>
                <b>KES {prescription.total.toLocaleString()}</b>
              </header>
              <ul>
                {prescription.lines.map((line) => (
                  <li key={line.name}>
                    <span>
                      {line.quantity} × {line.name}
                      <small className={line.locked ? "is-locked" : "is-adjustable"}>
                        {line.locked ? (
                          <>
                            <Lock /> Locked: the pharmacist prescribed this exact amount
                          </>
                        ) : (
                          <>
                            You can reduce this to {line.minimumQuantity} or more
                          </>
                        )}
                      </small>
                      {line.note ? <small>{line.note}</small> : null}
                    </span>
                    <span>KES {(line.quantity * line.unitPrice).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
              {position === 0 ? (
                <div className="cart-prescription-explain">
                  <strong>How this works</strong>
                  <ul>
                    <li>The medicines above are your pharmacist&rsquo;s. They stay exactly as prescribed, apart from the amounts marked as adjustable.</li>
                    <li>Anything else you add from the shop is yours to add or remove. It is paid for together with the prescription, in one payment and one delivery.</li>
                    <li>Want to buy only part of the prescription today? Choose that first; the rest stays saved for later.</li>
                  </ul>
                </div>
              ) : (
                <p>This is a second prescription, so it is paid for separately from the one above.</p>
              )}
              <p>
                {prescription.partial
                  ? "You chose to buy only some of these medicines now; the rest stay on your prescription for later."
                  : "The pharmacist has confirmed these medicines and prices. Delivery and any tax are added at the next step."}
              </p>
              <div>
                {position > 0 ? (
                  <Link className="cart-prescription-pay" href={`/account/prescriptions/${prescription.id}/checkout`}>
                    Pay for this prescription
                  </Link>
                ) : null}
                <Link href={`/account/prescriptions/${prescription.id}`}>
                  Choose only some medicines
                </Link>
              </div>
            </div>
          ))}
          {initialOffers.map((offer) => (
            <article
              key={`offer-${offer.id}`}
              className={`cart-bundle${offer.items.some((item) => item.prescriptionRequired) ? " cart-prescription-line" : ""}`}
            >
              <span className="cart-image cart-bundle-badge">
                <Tag />
              </span>
              <div>
                <strong>{offer.title}</strong>
                <small>
                  {offer.items
                    .map(
                      (item) =>
                        `${item.quantity > 1 ? `${item.quantity} × ` : ""}${item.name}`,
                    )
                    .join(" + ")}
                </small>
                {offer.items.some((item) => item.prescriptionRequired) ? (
                  <>
                    <b>Excluded from cart total</b>
                    <span className="prescription-route-links">
                      <a
                        className="prescription-attention-link"
                        href={prescriptionUploadHref(
                          offer.items
                            .filter((item) => item.prescriptionRequired)
                            .map((item) => ({
                              id: item.productId,
                              name: item.name,
                              quantity: item.quantity,
                            })),
                        )}
                      >
                        Upload prescription
                      </a>
                      <a
                        className="prescription-attention-link"
                        href="/prescriptions/consult"
                      >
                        Get a prescription
                      </a>
                    </span>
                  </>
                ) : (
                  <b>KES {Number(offer.total).toLocaleString()}</b>
                )}
              </div>
              <div className="cart-quantity cart-bundle-quantity">
                <span>1</span>
                <small>bundle</small>
              </div>
              <form
                action="/api/cart"
                method="post"
                className="cart-remove-form"
              >
                <input type="hidden" name="offerId" value={offer.id} />
                <input type="hidden" name="action" value="remove" />
                <input type="hidden" name="return" value="/cart" />
                <button
                  type="submit"
                  className="cart-remove"
                  aria-label={`Remove ${offer.title}`}
                >
                  <Trash2 />
                </button>
              </form>
            </article>
          ))}
          {!hasContents ? (
            <div className="database-empty">
              <ShoppingCart />
              <strong>Your cart is empty</strong>
              <Link href="/#products">Browse products</Link>
            </div>
          ) : null}
          {lines.map((line) => (
            <article
              key={line.product.id}
              className={
                line.product.prescriptionRequired
                  ? "cart-prescription-line"
                  : undefined
              }
            >
              <a href={`/products/${line.product.id}`} className="cart-image">
                {line.product.imageUrl ? (
                  <img src={line.product.imageUrl} alt={line.product.name} />
                ) : (
                  <Package />
                )}
              </a>
              <div>
                <a href={`/products/${line.product.id}`}>
                  <strong>{line.product.name}</strong>
                </a>
                {line.product.packSize && (
                  <small>{line.product.packSize}</small>
                )}
                {line.product.prescriptionRequired ? (
                  <>
                    <b>Excluded from cart total</b>
                    <span className="prescription-route-links">
                      <a
                        className="prescription-attention-link"
                        href={prescriptionUploadHref([
                          {
                            id: line.product.id,
                            name: line.product.name,
                            quantity: line.quantity,
                          },
                        ])}
                      >
                        Upload prescription
                      </a>
                      <a
                        className="prescription-attention-link"
                        href="/prescriptions/consult"
                      >
                        Get a prescription
                      </a>
                    </span>
                  </>
                ) : (
                  <b>
                    KES{" "}
                    {Number(
                      line.product.discountPrice ?? line.product.price,
                    ).toLocaleString()}
                  </b>
                )}
              </div>
              {line.product.prescriptionRequired ? (
                <div className="cart-prescription-status">
                  <span>{line.quantity}</span>
                  <small>awaiting prescription</small>
                </div>
              ) : (
                <QuantityField
                  className="cart-quantity quantity-field"
                  value={line.quantity}
                  min={1}
                  onChange={(next) => void setLineQuantity(line.product.id, next)}
                  disabled={savingLine === line.product.id}
                  label={`${line.product.name} quantity`}
                />
              )}
              <form
                action="/api/cart"
                method="post"
                className="cart-remove-form"
              >
                <input type="hidden" name="productId" value={line.product.id} />
                <input type="hidden" name="action" value="remove" />
                <input type="hidden" name="return" value="/cart" />
                <button
                  type="submit"
                  className="cart-remove"
                  aria-label={`Remove ${line.product.name}`}
                >
                  <Trash2 />
                </button>
              </form>
            </article>
          ))}
        </section>
        <aside>
          <h2>Cart summary</h2>
          {mergedPrescription ? (
            <>
              <span>
                Prescription #{mergedPrescription.id}
                <strong>KES {mergedPrescription.total.toLocaleString()}</strong>
              </span>
              <span>
                Your own items<strong>KES {subtotal.toLocaleString()}</strong>
              </span>
              <span>
                Medicines in one payment
                <strong>KES {(mergedPrescription.total + subtotal).toLocaleString()}</strong>
              </span>
              <p className="cart-prescription-summary">
                Your own items are added to the prescription&rsquo;s payment, so you
                pay once and get one delivery. Delivery and any tax are added at
                the next step.
              </p>
            </>
          ) : (
            <span>
              Subtotal<strong>KES {subtotal.toLocaleString()}</strong>
            </span>
          )}
          {prescriptionLines.length ||
          initialOffers.length !== payableOffers.length ? (
            <p className="cart-prescription-summary">
              Prescription medicines are excluded until a pharmacist reviews the
              uploaded prescription.
            </p>
          ) : null}
          {initialPrescriptions.length > 1 ? (
            <p className="cart-prescription-summary">
              Your other prescription is paid separately, from its own card.
            </p>
          ) : null}
          {!mergedPrescription ? <p>Delivery is calculated during checkout.</p> : null}
          <a className={canCheckout ? "" : "disabled"} href={checkoutHref}>
            Proceed to checkout
          </a>
        </aside>
      </div>
      {canCheckout ? (
        // The summary sits above the items on phones; this is the same step for whoever has scrolled
        // to the end of a long cart.
        <div className="cart-bottom-checkout">
          <span>
            {mergedPrescription ? "Medicines in one payment" : "Subtotal"}
            <strong>KES {(mergedPrescription ? mergedPrescription.total + subtotal : subtotal).toLocaleString()}</strong>
          </span>
          <a href={checkoutHref}>Proceed to checkout</a>
        </div>
      ) : null}
    </main>
  );
}
