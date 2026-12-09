"use client";

import { ArrowLeft, ImagePlus, Megaphone, Package, Pencil, Plus, Save, Search, Trash2, X } from "lucide-react";
import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from "react";

export type BannerProduct = { id:number; name:string; imageUrl:string|null; price:string; discountPrice:string|null };
export type BannerOffer = { id:number; title:string; slug:string; endsAt:string|null };
// A banner opens one product, or one or more offers: exactly one of productId and offerIds is set.
export type PromotionalBanner = { id:number; title:string; imageUrl:string; productId:number|null; offerId?:number|null; offerIds?:number[]; isActive:boolean; displayOrder:number };
type Target = "product" | "offer";

const blank: PromotionalBanner = { id:0, title:"", imageUrl:"", productId:null, offerId:null, offerIds:[], isActive:true, displayOrder:0 };
const linkedOffers = (banner: PromotionalBanner) => banner.offerIds?.length ? banner.offerIds : banner.offerId ? [banner.offerId] : [];

export function PromotionalBannerManager({ initial, products, offers = [] }: { initial: PromotionalBanner[]; products: BannerProduct[]; offers?: BannerOffer[] }) {
  const [editing, setEditing] = useState<PromotionalBanner | null>(null);
  const [target, setTarget] = useState<Target>("product");
  const [selectedProductId, setSelectedProductId] = useState(0);
  // In the order ticked: the first one ticked leads.
  const [selectedOfferIds, setSelectedOfferIds] = useState<number[]>([]);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => () => {
    if (preview.startsWith("blob:")) URL.revokeObjectURL(preview);
  }, [preview]);

  const selectedProduct = products.find((product) => product.id === selectedProductId) || null;
  const matches = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    return products.filter((product) => product.id !== selectedProductId && product.name.toLowerCase().includes(term)).slice(0, 7);
  }, [products, query, selectedProductId]);

  function open(banner: PromotionalBanner) {
    setEditing(banner);
    setTarget(linkedOffers(banner).length ? "offer" : "product");
    setSelectedProductId(banner.productId ?? 0);
    // Offers switched off since are dropped: an advert can only open offers that are on.
    setSelectedOfferIds(linkedOffers(banner).filter((offerId) => offers.some((offer) => offer.id === offerId)));
    setImageFile(null);
    setPreview(banner.imageUrl);
    setQuery("");
    setMessage("");
  }

  function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] || null;
    if (file && file.size > 2 * 1024 * 1024) {
      event.target.value = "";
      setImageFile(null);
      return setMessage("Advert images must be 2 MB or smaller.");
    }
    setMessage("");
    setImageFile(file);
    if (file) setPreview(URL.createObjectURL(file));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (!editing) return;
    if (target === "product" && !selectedProductId) return setMessage("Choose the product this advert should open.");
    if (target === "offer" && !selectedOfferIds.length) return setMessage("Tick at least one offer for this advert to open.");
    if (!preview) return setMessage("Upload the advert image customers should see.");
    setSaving(true);
    setMessage("");
    let imageUrl = editing.imageUrl;
    if (imageFile) {
      const upload = new FormData();
      upload.set("image", imageFile);
      const response = await fetch("/api/promotional-banners/image", { method:"POST", body:upload });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setSaving(false);
        return setMessage(data.error || "The advert image could not be uploaded.");
      }
      imageUrl = data.imageUrl;
    }
    const payload = {
      title:String(form.get("title")), imageUrl,
      productId:target === "product" ? selectedProductId : null,
      offerIds:target === "offer" ? selectedOfferIds : [],
      isActive:form.get("isActive") === "on",
      displayOrder:Number(form.get("displayOrder") || 0),
    };
    const response = await fetch(editing.id ? `/api/promotional-banners/${editing.id}` : "/api/promotional-banners", {
      method:editing.id ? "PATCH" : "POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    setSaving(false);
    if (!response.ok) return setMessage(data.error || "The promotional banner could not be saved.");
    setMessage(editing.id ? "Promotional banner updated." : "Promotional banner added to the storefront randomizer.");
    window.setTimeout(() => location.reload(), 450);
  }

  async function remove(banner: PromotionalBanner) {
    if (!confirm(`Delete "${banner.title}"?`)) return;
    const response = await fetch(`/api/promotional-banners/${banner.id}`, { method:"DELETE" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return setMessage(data.error || "The promotional banner could not be deleted.");
    location.reload();
  }

  return <main className="promotion-admin">
    <header>
      <div><a href="/admin"><ArrowLeft/> Dashboard</a><span><Megaphone/><div><h1>Promotional banners</h1><p>Upload image adverts and link each one directly to a catalogue product or an offer.</p></div></span></div>
      <button type="button" onClick={() => open(blank)}><Plus/> New banner</button>
    </header>

    {message && !editing ? <div className="promotion-admin-message" role="alert">{message}</div> : null}
    <section className="promotion-admin-list">
      {initial.map((banner) => {
        const product = products.find((item) => item.id === banner.productId);
        const offerIds = linkedOffers(banner);
        const offerNames = offerIds.map((offerId) => offers.find((item) => item.id === offerId)?.title || `#${offerId} (switched off)`);
        const opens = offerIds.length > 1 ? `${offerIds.length} offers: ${offerNames.join(", ")}` : offerIds.length ? `offer: ${offerNames[0]}` : product?.name || `product #${banner.productId}`;
        return <article key={banner.id}>
          <img src={banner.imageUrl} alt={banner.title}/>
          <div><small className={banner.isActive ? "live" : "draft"}>{banner.isActive ? "Live" : "Hidden"}</small><strong>{banner.title}</strong><p>Opens {opens}</p></div>
          <div className="promotion-admin-actions"><button type="button" onClick={() => open(banner)}><Pencil/> Edit</button><button type="button" className="danger" onClick={() => remove(banner)} aria-label={`Delete ${banner.title}`}><Trash2/></button></div>
        </article>;
      })}
      {!initial.length ? <div className="promotion-admin-empty"><Megaphone/><strong>No promotional banners yet</strong><span>Upload the first image advert to add it to the storefront randomizer.</span></div> : null}
    </section>

    {editing ? <div className="promotion-modal" onClick={() => !saving && setEditing(null)}>
      <form className="promotion-editor" onSubmit={submit} onClick={(event) => event.stopPropagation()}>
        <header><div><small>{editing.id ? "Edit promotional banner" : "Create promotional banner"}</small><h2>{editing.title || "New image advert"}</h2></div><button type="button" onClick={() => setEditing(null)} aria-label="Close editor"><X/></button></header>
        <div className="promotion-editor-body">
          <section>
            <label>Internal name<input name="title" defaultValue={editing.title} maxLength={180} required placeholder="e.g. August allergy campaign"/><small>Used in the dashboard and as accessible image text; it is not printed over the advert.</small></label>
            <label>Display priority<input name="displayOrder" type="number" min="0" max="10000" defaultValue={editing.displayOrder}/><small>Lower numbers are loaded first before the storefront randomizes the banners.</small></label>
            <label className="promotion-active-toggle"><input name="isActive" type="checkbox" defaultChecked={editing.isActive}/><span><strong>Show on the storefront</strong><small>Hidden banners stay saved but do not join the randomizer.</small></span></label>
          </section>
          <aside>
            <h3>Advert image</h3>
            <div className="promotion-size-guide"><strong>Use a 16:9 landscape image</strong><span>1920 × 1080 pixels is recommended. Other image sizes are accepted and centre-cropped to fill the card, so keep important text and branding away from the edges.</span></div>
            <label className="promotion-image-upload">{preview ? <img src={preview} alt="Advert preview"/> : <span><ImagePlus/><strong>Upload advert artwork</strong><small>JPEG, PNG or WebP · maximum 2 MB</small></span>}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={chooseImage}/></label>
            <small className="promotion-image-note">No text, padding, label, or button is added on the storefront. The whole 16:9 card is clickable.</small>
            <div className="promotion-target" role="radiogroup" aria-label="What this advert opens">
              <h3>Opens</h3>
              <div>
                <button type="button" role="radio" aria-checked={target === "product"} className={target === "product" ? "is-on" : undefined} onClick={() => { setTarget("product"); setMessage(""); }}>A product</button>
                <button type="button" role="radio" aria-checked={target === "offer"} className={target === "offer" ? "is-on" : undefined} onClick={() => { setTarget("offer"); setMessage(""); }}>An offer</button>
              </div>
            </div>
            {target === "offer" ? <div className="promotion-product-picker">
              <h3>Linked offers{selectedOfferIds.length ? ` (${selectedOfferIds.length} ticked)` : ""}</h3>
              {offers.length ? <fieldset className="promotion-offer-list" aria-label="Offers this advert opens">
                {offers.map((offer) => {
                  const position = selectedOfferIds.indexOf(offer.id);
                  return <label key={offer.id} className={position >= 0 ? "is-on" : undefined}>
                    <input type="checkbox" checked={position >= 0} onChange={(event) => { setMessage(""); setSelectedOfferIds((current) => event.target.checked ? [...current, offer.id] : current.filter((id) => id !== offer.id)); }}/>
                    <span>{offer.title}{offer.endsAt ? <small> · ends {new Date(offer.endsAt).toLocaleDateString("en-KE")}</small> : null}</span>
                    {position >= 0 && selectedOfferIds.length > 1 ? <b aria-label={`Shown ${position + 1} of ${selectedOfferIds.length}`}>{position + 1}</b> : null}
                  </label>;
                })}
              </fieldset> : <p>No offers are switched on. Create or switch one on under Offers first.</p>}
              <small className="promotion-image-note">Tick one offer to open its page, or several to open a page listing just those, in the order ticked. The advert shows while at least one of them is live; ended offers drop off by themselves.</small>
            </div> : <div className="promotion-product-picker">
              <h3>Linked product</h3>
              {selectedProduct ? <article>{selectedProduct.imageUrl ? <img src={selectedProduct.imageUrl} alt=""/> : <span><Package/></span>}<div><strong>{selectedProduct.name}</strong><small>KES {Number(selectedProduct.discountPrice ?? selectedProduct.price).toLocaleString()}</small></div><button type="button" onClick={() => setSelectedProductId(0)} aria-label={`Remove ${selectedProduct.name}`}><X/></button></article> : null}
              <label><Search/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search for the product to open"/></label>
              {matches.length ? <div>{matches.map((product) => <button type="button" key={product.id} onClick={() => { setSelectedProductId(product.id); setQuery(""); }}>{product.imageUrl ? <img src={product.imageUrl} alt=""/> : <span><Package/></span>}<span><strong>{product.name}</strong><small>KES {Number(product.discountPrice ?? product.price).toLocaleString()}</small></span></button>)}</div> : null}
              {query.trim() && !matches.length ? <p>No matching products.</p> : null}
            </div>}
          </aside>
        </div>
        {message ? <div className="promotion-admin-message" role="alert">{message}</div> : null}
        <footer><button type="button" onClick={() => setEditing(null)}>Cancel</button><button type="submit" disabled={saving}><Save/>{saving ? "Saving…" : "Save banner"}</button></footer>
      </form>
    </div> : null}
  </main>;
}
