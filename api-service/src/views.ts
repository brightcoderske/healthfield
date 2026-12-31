import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  or,
  sql,
} from "drizzle-orm";
import {
  activityLogs,
  blogPostProducts,
  blogPosts,
  branchInventory,
  branches,
  campaigns,
  categories,
  chatConversations,
  chatMessages,
  consultationMessages,
  consultations,
  deliveryBands,
  healthConditions,
  offerItems,
  offers,
  mpesaIncomingPayments,
  orderItemFulfilments,
  orderItems,
  orders,
  paymentTransactions,
  prescriptionRequestItems,
  prescriptions,
  productHealthConditions,
  productReviews,
  products,
  promotionalBannerOffers,
  promotionalBanners,
  saleReturns,
  siteSettings,
  staffPermissions,
  users,
} from "../../db/schema";
import { requireSession, type Session } from "./auth";
import { handleConsultationThread } from "./consultations";
import { googleMapsBrowserKey, googleMapsConfigured, loadDeliveryConfiguration } from "./delivery";
import { smsBalance, smsConfigurationSummary, smsDashboardSummary, smsReport, smsTopUpUrl } from "./sms";
import { getDb } from "./db";
import { vatBalance } from "./vat";
import { json, publicImageUrl } from "./http";
import { posWorkspaceState } from "./pos";
import { withoutReturned } from "./sale-returns";
import {
  isBundle,
  loadLiveOffers,
  normalTotal,
  offerPriceMap,
  offerTotal,
  type ResolvedOffer,
} from "./offers";
import { c2bRegistrationState, paymentConfigurationSummary } from "./payment-handlers";
import { normalizePaymentReference } from "./mpesa";
import {
  requireTeamPermission,
  sessionHasPermission,
} from "./staff-permissions";
import { getSharedCache } from "./redis";
import { parseNotificationPreferences } from "../../lib/notification-events";
import { parseVatRate, vatOnNet } from "../../lib/vat";
import { searchPhrase } from "../../lib/search-rank";
import { localKenyanPhone, realEmail } from "../../lib/customer-contacts";
import { salesContacts } from "../../lib/sales-contacts";
import { loadSaleContactRows } from "./sales-contacts";
import type { StaffPermission } from "../../lib/staff-permissions";

const adminRoles = ["ADMIN", "SUPER_ADMIN"] as const;
const teamRoles = ["STAFF", "ADMIN", "SUPER_ADMIN"] as const;
/**
 * Products the storefront may put in front of someone who has not asked for them: the
 * homepage, category lists, featured, and every "you may also like" rail.
 *
 * Prescription medicines are never shown unprompted, and neither is anything the
 * pharmacy has marked search-only (medicines it sells but may not advertise). Both are
 * still found by searching for them by name, which is the one path that does not use
 * this filter.
 */
const listable = and(eq(products.prescriptionRequired, false), eq(products.searchOnly, false));
const productCard = {
  id: products.id,
  name: products.name,
  imageUrl: products.imageUrl,
  price: products.price,
  discountPrice: products.discountPrice,
  packSize: products.packSize,
  prescriptionRequired: products.prescriptionRequired,
  searchOnly: products.searchOnly,
  groupName: products.groupName,
  // Every card carries its variant fields, so a list can be collapsed into groups
  // wherever it is rendered without a second round trip to find out what a row belongs
  // to. A plain product simply reports nulls here.
  variantOf: products.variantOf,
  variantLabel: products.variantLabel,
  variantName: products.variantName,
  variantOrder: products.variantOrder,
};
const searchProductCard = {
  ...productCard,
  brand: products.brand,
  categoryId: products.categoryId,
  shortDescription: products.shortDescription,
  description: products.description,
};

async function consultationQueue() {
  const db = getDb();
  const [rows, unread] = await Promise.all([
    db
      .select({
        id: consultations.id,
        reference: consultations.reference,
        customerId: consultations.customerId,
        customerName: sql<string | null>`trim(concat(${users.firstName}, ' ', ${users.lastName}))`,
        customerEmail: users.email,
        customerPhone: users.phone,
        status: consultations.status,
        outcome: consultations.outcome,
        concern: consultations.concern,
        callbackRequested: consultations.callbackRequested,
        callbackPhone: consultations.callbackPhone,
        prescriptionId: consultations.prescriptionId,
        assignedTo: consultations.assignedTo,
        prescriberName: consultations.prescriberName,
        professionalNotes: consultations.professionalNotes,
        reviewVersion: consultations.reviewVersion,
        lastMessageAt: consultations.lastMessageAt,
        createdAt: consultations.createdAt,
      })
      .from(consultations)
      .leftJoin(users, eq(users.id, consultations.customerId))
      .orderBy(desc(consultations.lastMessageAt)),
    db
      .select({ consultationId: consultationMessages.consultationId, total: count() })
      .from(consultationMessages)
      .where(and(eq(consultationMessages.senderRole, "CUSTOMER"), eq(consultationMessages.readByProfessional, false)))
      .groupBy(consultationMessages.consultationId),
  ]);
  // The prescriber picks medicines from the same active catalogue the dispensing
  // pharmacist prices from, so an issued prescription can never name a dead product.
  const catalogue = await db
    .select({
      id: products.id,
      name: products.name,
      packSize: products.packSize,
      prescriptionRequired: products.prescriptionRequired,
    })
    .from(products)
    .where(eq(products.isActive, true))
    .orderBy(asc(products.name));
  return {
    consultations: rows.map((row) => ({
      ...row,
      unread: Number(unread.find((entry) => entry.consultationId === row.id)?.total || 0),
    })),
    products: catalogue,
  };
}

async function prescriptionQueue() {
  const db = getDb();
  const [requestRows, itemRows, catalogue, availability] = await Promise.all([
    db
      .select({
        id: prescriptions.id,
        customerId: prescriptions.customerId,
        orderId: prescriptions.orderId,
        senderName: sql<
          string | null
        >`coalesce(${prescriptions.senderName}, trim(concat(${users.firstName}, ' ', ${users.lastName})))`,
        originalFilename: prescriptions.originalFilename,
        mimeType: prescriptions.mimeType,
        sizeBytes: prescriptions.sizeBytes,
        status: prescriptions.status,
        pharmacistNotes: prescriptions.pharmacistNotes,
        reviewedBy: prescriptions.reviewedBy,
        reviewedAt: prescriptions.reviewedAt,
        reviewVersion: prescriptions.reviewVersion,
        createdAt: prescriptions.createdAt,
        updatedAt: prescriptions.updatedAt,
        orderNumber: orders.orderNumber,
        orderStatus: orders.status,
        paymentStatus: orders.paymentStatus,
        orderTotal: orders.total,
      })
      .from(prescriptions)
      .leftJoin(users, eq(users.id, prescriptions.customerId))
      .leftJoin(orders, eq(orders.id, prescriptions.orderId))
      .orderBy(desc(prescriptions.createdAt)),
    db
      .select()
      .from(prescriptionRequestItems)
      .orderBy(prescriptionRequestItems.id),
    db
      .select({
        id: products.id,
        name: products.name,
        packSize: products.packSize,
        price: products.price,
        discountPrice: products.discountPrice,
        prescriptionRequired: products.prescriptionRequired,
      })
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(asc(products.name)),
    db
      .select({
        productId: branchInventory.productId,
        available: sql<number>`sum(greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0))`,
      })
      .from(branchInventory)
      .groupBy(branchInventory.productId),
  ]);
  const availableByProduct = new Map(
    availability.map((row) => [row.productId, Number(row.available)]),
  );
  return {
    prescriptions: requestRows.map((request) => ({
      ...request,
      items: itemRows.filter((item) => item.prescriptionId === request.id),
    })),
    products: catalogue.map((product) => ({
      ...product,
      available: availableByProduct.get(product.id) || 0,
    })),
  };
}

function images<T extends { imageUrl?: string | null }>(rows: T[]) {
  return rows.map((row) => ({
    ...row,
    imageUrl: publicImageUrl(row.imageUrl),
  }));
}

/**
 * Shapes an offer for the storefront: public image paths, computed totals, and — since
 * offers carry no artwork of their own — the first product image that exists stands in
 * as the offer's picture.
 */
function offerPayload(offer: ResolvedOffer) {
  const items = offer.items.map((item) => ({
    ...item,
    imageUrl: publicImageUrl(item.imageUrl),
  }));
  return {
    ...offer,
    items,
    imageUrl:
      publicImageUrl(offer.imageUrl) ??
      items.find((item) => item.imageUrl)?.imageUrl ??
      null,
    isBundle: isBundle(offer),
    total: offerTotal(offer),
    normalTotal: normalTotal(offer),
  };
}

// How many products the homepage view draws. Wider than a first screenful so the page
// can shuffle within it, capped so the random ordering stays a cheap sort.
const homeCatalogueColumns = {
  id: products.id,
  name: products.name,
  price: products.price,
  imageUrl: products.imageUrl,
  packSize: products.packSize,
  brand: products.brand,
  categoryId: products.categoryId,
  shortDescription: products.shortDescription,
  description: products.description,
  discountPrice: products.discountPrice,
  prescriptionRequired: products.prescriptionRequired,
  searchOnly: products.searchOnly,
  isFeatured: products.isFeatured,
  groupName: products.groupName,
  variantOf: products.variantOf,
  variantLabel: products.variantLabel,
  variantName: products.variantName,
  variantOrder: products.variantOrder,
  rating: sql<
    string | null
  >`avg(case when ${productReviews.isApproved} = true then ${productReviews.rating} end)`,
  reviewCount: sql<number>`count(case when ${productReviews.isApproved} = true then 1 end)`,
};

// Room for a full featured shelf (up to FEATURED_LIMIT) with a worthwhile random draw beside it.
const HOME_CATALOGUE_DRAW = 90;
// How long one draw of the catalogue lasts. An unseeded rand() gave a different sixty
// products every time the cache lapsed, so a shopper who stepped into the basket and came
// back could find what they had been looking at simply gone. Seeding it by the clock
// means the draw holds still for a few hours, is identical for everyone (so it caches
// once rather than per visitor), and then rotates on its own.
const HOME_DRAW_HOURS = 3;
const homeDrawSeed = () => Math.floor(Date.now() / (HOME_DRAW_HOURS * 60 * 60 * 1000));

/**
 * The pharmacy's public contact details: what the footer, the contact page and receipts show.
 * One place builds it, for the home view and for the small contact view that pages needing
 * only the footer use instead of downloading the whole catalogue.
 */
function publicContact(settings: typeof siteSettings.$inferSelect | undefined) {
  return settings
    ? {
        phone: settings.phone ?? "",
        whatsapp: settings.whatsapp ?? "",
        supportEmail: settings.supportEmail ?? "",
        address: settings.address ?? "",
        openingHours: settings.openingHours ?? "",
        deliveryMessage: settings.deliveryMessage,
        facebookUrl: settings.facebookUrl ?? "",
        instagramUrl: settings.instagramUrl ?? "",
        xUrl: settings.xUrl ?? "",
        tiktokUrl: settings.tiktokUrl ?? "",
        licenceTitle: settings.licenceTitle ?? "",
        licenceNumber: settings.licenceNumber ?? "",
        licenceImageUrl: publicImageUrl(settings.licenceImageUrl),
      }
    : {
        phone: "",
        whatsapp: "",
        supportEmail: "",
        address: "",
        openingHours: "",
        deliveryMessage: "Fast Delivery Across Kenya",
        facebookUrl: "",
        instagramUrl: "",
        xUrl: "",
        tiktokUrl: "",
        licenceTitle: "",
        licenceNumber: "",
        licenceImageUrl: null,
      };
}

async function home() {
  const db = getDb();
  const [
    rows,
    mappings,
    settingsRows,
    categoryRows,
    conditionRows,
    guideRows,
    promotionalRows,
    bannerOfferRows,
  ] = await Promise.all([
    db
      .select(homeCatalogueColumns)
      .from(products)
      .leftJoin(productReviews, eq(productReviews.productId, products.id))
      // Prescription-only and search-only medicine is deliberately absent from the
      // homepage: nobody browsing casually should be shown it. It stays fully
      // searchable — /search below is unfiltered — so someone who knows what they were
      // prescribed still finds it by name.
      .where(
        and(
          eq(products.isActive, true),
          listable,
          // Leads only. A group is one card, so drawing its siblings here would let a
          // three-colour bag take three of the sixty slots and crowd out everything else.
          // The siblings are fetched below, against whatever this draw landed on.
          isNull(products.variantOf),
        ),
      )
      .groupBy(products.id)
      // The featured shelf leads, and the rest is a fresh random draw from the whole
      // catalogue rather than the newest fifty rows. Ordering by featured-then-newest
      // meant the same products led the homepage until someone added stock, which is
      // exactly the staleness this replaces. The draw is wider than the grid shows so
      // the page itself still has something to arrange per visit.
      .orderBy(desc(products.isFeatured), sql`rand(${homeDrawSeed()})`)
      .limit(HOME_CATALOGUE_DRAW),
    db.select().from(productHealthConditions),
    db.select().from(siteSettings).limit(1),
    db
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        // Which main category this one sits under, so the storefront can group the
        // menus and roll a parent's subcategories into its product list.
        parentId: categories.parentId,
        featuredOnStorefront: categories.featuredOnStorefront,
      })
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(categories.displayOrder),
    db
      .select({
        id: healthConditions.id,
        name: healthConditions.name,
        slug: healthConditions.slug,
      })
      .from(healthConditions)
      .where(eq(healthConditions.isActive, true))
      .orderBy(healthConditions.displayOrder),
    // Recent guides, used to break up the catalogue scroll with reading material.
    db
      .select({
        id: blogPosts.id,
        slug: blogPosts.slug,
        title: blogPosts.title,
        excerpt: blogPosts.excerpt,
        imageUrl: blogPosts.imageUrl,
      })
      .from(blogPosts)
      .where(eq(blogPosts.isPublished, true))
      .orderBy(desc(blogPosts.publishedAt))
      .limit(4),
    db
      .select({
        id: promotionalBanners.id,
        title: promotionalBanners.title,
        imageUrl: promotionalBanners.imageUrl,
        productId: promotionalBanners.productId,
        productName: products.name,
        offerId: promotionalBanners.offerId,
      })
      .from(promotionalBanners)
      .leftJoin(products, eq(products.id, promotionalBanners.productId))
      // A product banner needs a product that is on sale and listed; an offer banner is kept
      // here and checked against the live offers below, so it shows exactly while one of its offers does.
      .where(
        and(
          eq(promotionalBanners.isActive, true),
          or(
            and(isNotNull(promotionalBanners.productId), eq(products.isActive, true), listable),
            isNull(promotionalBanners.productId),
          ),
        ),
      )
      .orderBy(
        asc(promotionalBanners.displayOrder),
        desc(promotionalBanners.createdAt),
      ),
    db
      .select({ bannerId: promotionalBannerOffers.bannerId, offerId: promotionalBannerOffers.offerId })
      .from(promotionalBannerOffers)
      .orderBy(asc(promotionalBannerOffers.displayOrder), asc(promotionalBannerOffers.id)),
  ]);
  // Every colour and size of what the draw landed on. Fetched as a second query rather
  // than joined into the first, because the draw has to be over groups — see the
  // leads-only filter above — and a shopper still has to be able to choose.
  const leadIds = rows.map((row) => row.id);
  const siblings = leadIds.length
    ? await db
        .select(homeCatalogueColumns)
        .from(products)
        .leftJoin(productReviews, eq(productReviews.productId, products.id))
        .where(
          and(
            eq(products.isActive, true),
            listable,
            inArray(products.variantOf, leadIds),
          ),
        )
        .groupBy(products.id)
        .orderBy(asc(products.variantOf), asc(products.variantOrder))
    : [];
  const live = await loadLiveOffers();
  const overrides = offerPriceMap(live);
  const catalog = [...rows, ...siblings].map((row) => {
    // A live single-product offer presents as the selling price. The stored price is
    // left alone, so the moment the offer ends the original pricing is back.
    const offerPrice = overrides.get(row.id);
    const price = Number(row.price);
    const discountPrice =
      row.discountPrice === null ? null : Number(row.discountPrice);
    return {
      ...row,
      imageUrl: publicImageUrl(row.imageUrl),
      price,
      discountPrice: offerPrice !== undefined ? offerPrice : discountPrice,
      onOffer: offerPrice !== undefined,
      rating: row.rating === null ? null : Number(row.rating),
      reviewCount: Number(row.reviewCount),
      conditionIds: mappings
        .filter((mapping) => mapping.productId === row.id)
        .map((mapping) => mapping.conditionId),
    };
  });
  const contact = publicContact(settingsRows[0]);
  return {
    offers: live.map(offerPayload),
    catalog,
    contact,
    categories: categoryRows,
    conditions: conditionRows,
    guides: guideRows.map((guide) => ({
      ...guide,
      imageUrl: publicImageUrl(guide.imageUrl),
    })),
    promotions: promotionalRows.flatMap((promotion): Array<{ id: number; title: string; imageUrl: string | null; productId: number | null; productName: string | null; offerSlug: string | null; offerTitle: string | null; offerSlugs: string[] }> => {
      if (promotion.productId !== null) {
        return [{ id: promotion.id, title: promotion.title, imageUrl: publicImageUrl(promotion.imageUrl), productId: promotion.productId, productName: promotion.productName, offerSlug: null, offerTitle: null, offerSlugs: [] }];
      }
      const linked = bannerOfferRows.filter((row) => row.bannerId === promotion.id).map((row) => row.offerId);
      // A banner saved before banners could open several offers has only its single offer column.
      const offerIds = linked.length ? linked : promotion.offerId ? [promotion.offerId] : [];
      // Only offers that are running now; a banner none of whose offers is live is left out.
      const running = offerIds.flatMap((offerId) => live.filter((entry) => entry.id === offerId));
      if (!running.length) return [];
      return [{
        id: promotion.id,
        title: promotion.title,
        imageUrl: publicImageUrl(promotion.imageUrl),
        productId: null,
        productName: null,
        offerSlug: running[0].slug,
        offerTitle: running[0].title,
        offerSlugs: running.map((offer) => offer.slug),
      }];
    }),
  };
}

async function productDetail(id: number) {
  const db = getDb();
  const [product] = await db
    .select()
    .from(products)
    .where(and(eq(products.id, id), eq(products.isActive, true)))
    .limit(1);
  if (!product) return null;
  const [reviewSummary, reviews, conditionLinks, orderLinks, liveOffers] =
    await Promise.all([
      db
        .select({
          rating: sql<string | null>`avg(${productReviews.rating})`,
          count: sql<number>`count(*)`,
        })
        .from(productReviews)
        .where(
          and(
            eq(productReviews.productId, id),
            eq(productReviews.isApproved, true),
          ),
        )
        .then((rows) => rows[0]),
      db
        .select({
          id: productReviews.id,
          rating: productReviews.rating,
          comment: productReviews.comment,
          createdAt: productReviews.createdAt,
          firstName: users.firstName,
        })
        .from(productReviews)
        .innerJoin(users, eq(users.id, productReviews.customerId))
        .where(
          and(
            eq(productReviews.productId, id),
            eq(productReviews.isApproved, true),
          ),
        )
        .orderBy(desc(productReviews.createdAt))
        .limit(20),
      db
        .select({ conditionId: productHealthConditions.conditionId })
        .from(productHealthConditions)
        .where(eq(productHealthConditions.productId, id)),
      db
        .select({ orderId: orderItems.orderId })
        .from(orderItems)
        .where(eq(orderItems.productId, id))
        .limit(100),
      loadLiveOffers(),
    ]);
  const [related, similar, bought] = await Promise.all([
    db
      .select(productCard)
      .from(products)
      .where(
        and(
          eq(products.categoryId, product.categoryId),
          eq(products.isActive, true),
          listable,
          ne(products.id, id),
        ),
      )
      .orderBy(desc(products.isFeatured), desc(products.createdAt))
      .limit(10),
    conditionLinks.length
      ? db
          .select(productCard)
          .from(products)
          .innerJoin(
            productHealthConditions,
            eq(productHealthConditions.productId, products.id),
          )
          .where(
            and(
              inArray(
                productHealthConditions.conditionId,
                conditionLinks.map((row) => row.conditionId),
              ),
              eq(products.isActive, true),
              listable,
              ne(products.id, id),
            ),
          )
          .groupBy(products.id)
          .orderBy(desc(products.isFeatured))
          .limit(10)
      : Promise.resolve([]),
    orderLinks.length
      ? db
          .select({
            ...productCard,
            purchases: sql<number>`sum(${orderItems.quantity})`,
          })
          .from(orderItems)
          .innerJoin(products, eq(products.id, orderItems.productId))
          .where(
            and(
              inArray(
                orderItems.orderId,
                orderLinks.map((row) => row.orderId),
              ),
              ne(products.id, id),
              eq(products.isActive, true),
              listable,
            ),
          )
          .groupBy(products.id)
          .orderBy(desc(sql<number>`sum(${orderItems.quantity})`))
          .limit(10)
      : Promise.resolve([]),
  ]);
  const normalizedRelated = images(related);
  const normalizedSimilar = images(similar);
  const filteredSimilar = normalizedSimilar.filter(
    (item) =>
      !normalizedRelated.some((relatedItem) => relatedItem.id === item.id),
  );
  const liveOfferPrice = offerPriceMap(liveOffers).get(product.id);
  // The rest of this product's colours or sizes. Each is its own page — a variant has
  // its own price, stock and picture, so it earns its own address to share and for a
  // search engine to index — and the chooser on the page is a row of links between them.
  const group = product.variantOf ?? product.id;
  const siblings = await db
    .select({
      id: products.id,
      variantLabel: products.variantLabel,
      variantOrder: products.variantOrder,
      // Both are held on the lead only, and the page being viewed may be a sibling.
      variantName: products.variantName,
      groupName: products.groupName,
      price: products.price,
      discountPrice: products.discountPrice,
      imageUrl: products.imageUrl,
    })
    .from(products)
    .where(
      and(
        eq(products.isActive, true),
        or(eq(products.id, group), eq(products.variantOf, group)),
      ),
    )
    .orderBy(asc(products.variantOrder), asc(products.id));
  const offerPrices = offerPriceMap(liveOffers);
  return {
    product: {
      ...product,
      imageUrl: publicImageUrl(product.imageUrl),
      discountPrice: liveOfferPrice ?? product.discountPrice,
    },
    // What the list of options is called, and the product's label-free name: both live on
    // the lead, so a sibling's own page has to read them from there rather than itself.
    optionName: siblings.find((sibling) => sibling.id === group)?.variantName || null,
    groupName: siblings.find((sibling) => sibling.id === group)?.groupName || null,
    variants:
      siblings.length > 1
        ? siblings.map((sibling) => ({
            ...sibling,
            imageUrl: publicImageUrl(sibling.imageUrl),
            price: Number(sibling.price),
            discountPrice:
              offerPrices.get(sibling.id) ??
              (sibling.discountPrice === null ? null : Number(sibling.discountPrice)),
          }))
        : [],
    rating:
      reviewSummary?.rating === null ? null : Number(reviewSummary?.rating),
    reviewCount: Number(reviewSummary?.count ?? 0),
    reviews,
    related: normalizedRelated,
    similar: filteredSimilar.length
      ? filteredSimilar
      : normalizedRelated.slice().reverse(),
    bought: bought.length ? images(bought) : normalizedRelated.slice(0, 6),
  };
}

function idsFrom(url: URL) {
  return (url.searchParams.get("ids") || "")
    .split(",")
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0)
    .slice(0, 100);
}

export const SEARCH_RESULT_LIMIT = 250;

function searchTerms(value: string) {
  return value
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .map((term) => term.replace(/[^\p{L}\p{N}-]/gu, ""))
    .filter((term) => term.length > 1)
    .slice(0, 6);
}

/**
 * Orders search results by where the words matched, mirroring lib/search-rank so the
 * order is the same whether it comes from here or from the page's instant local results.
 * A name that starts with the search leads, then names holding every word at the start of
 * a word, then anywhere in the name, then some of the words, then the brand, then the
 * description. Featured and newest only break ties within a rank.
 */
function searchRankOrder(query: string, terms: string[]) {
  const phrase = searchPhrase(query);
  const nameLike = (pattern: string) => like(products.name, pattern);
  // "At the start of a word": at the very start, or after a space, bracket, dash or slash.
  const startsWord = (term: string) =>
    or(...["", "% ", "%(", "%-", "%/"].map((prefix) => nameLike(`${prefix}${term}%`)));
  return sql`CASE
    WHEN ${nameLike(`${phrase}%`)} THEN 0
    WHEN ${and(...terms.map(startsWord))} THEN 1
    WHEN ${and(...terms.map((term) => nameLike(`%${term}%`)))} THEN 2
    WHEN ${or(...terms.map((term) => nameLike(`%${term}%`)))} THEN 3
    WHEN ${and(...terms.map((term) => like(products.brand, `%${term}%`)))} THEN 4
    ELSE 5 END`;
}

function matchesEveryTerm(terms: string[]) {
  return terms.map((term) => {
    const match = `%${term}%`;
    return or(
      like(products.name, match),
      like(products.brand, match),
      like(products.shortDescription, match),
      like(products.description, match),
    );
  });
}

async function requireAdmin(request: Request) {
  return requireSession(request, [...adminRoles]);
}

async function requireTeamBranch(
  request: Request,
  permission?: StaffPermission,
): Promise<
  | { response: Response }
  | { session: Session; branch: { id: number; name: string } }
> {
  const auth = permission
    ? await requireTeamPermission(request, permission)
    : await requireSession(request, [...teamRoles]);
  if ("response" in auth) return { response: auth.response! };
  if (!auth.session.homeBranchId)
    return {
      response: json(
        {
          error:
            "This staff account is not assigned to a shop. Ask an administrator to assign one.",
        },
        { status: 409 },
      ),
    } as const;
  const [branch] = await getDb()
    .select({ id: branches.id, name: branches.name })
    .from(branches)
    .where(
      and(
        eq(branches.id, auth.session.homeBranchId),
        eq(branches.isActive, true),
      ),
    )
    .limit(1);
  if (!branch)
    return {
      response: json(
        {
          error:
            "The assigned shop is inactive or unavailable. Ask an administrator to update the staff account.",
        },
        { status: 409 },
      ),
    } as const;
  return { session: auth.session, branch };
}

/** The day a sale was made; one typed in later still belongs to it. */
const saleDay = sql`coalesce(${orders.transactedAt}, ${orders.createdAt})`.mapWith(orders.createdAt);

/** What was given back for a sale, for its receipt. */
async function returnedTotal(orderId: number) {
  const [row] = await getDb().select({ total: sql<string>`coalesce(sum(${saleReturns.totalAmount}), 0)` }).from(saleReturns).where(eq(saleReturns.orderId, orderId));
  return Number(row.total);
}

async function teamOrder(id: number) {
  const db = getDb();
  const [order] = await db
    .select()
    .from(orders)
    .where(eq(orders.id, id))
    .limit(1);
  if (!order) return null;
  const items = await db
    .select()
    .from(orderItems)
    .where(eq(orderItems.orderId, id));
  const [fulfilments, stores, stock, payments] = await Promise.all([
    items.length
      ? db
          .select()
          .from(orderItemFulfilments)
          .where(
            inArray(
              orderItemFulfilments.orderItemId,
              items.map((item) => item.id),
            ),
          )
      : [],
    db
      .select({ id: branches.id, name: branches.name, code: branches.code, phone: branches.phone, address: branches.address })
      .from(branches)
      .where(eq(branches.isActive, true)),
    items.some((item) => item.productId !== null)
      ? db
          .select({
            productId: branchInventory.productId,
            branchId: branchInventory.branchId,
            available: sql<number>`${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}`,
          })
          .from(branchInventory)
          .where(
            inArray(
              branchInventory.productId,
              items.flatMap((item) =>
                item.productId === null ? [] : [item.productId],
              ),
            ),
          )
      : [],
    db
      .select()
      .from(paymentTransactions)
      .where(eq(paymentTransactions.orderId, id))
      .orderBy(desc(paymentTransactions.createdAt)),
  ]);
  const receipt = await orderReceiptContext(payments);
  return { order, items, fulfilments, stores, stock, payments, receipt, returned: await returnedTotal(id) };
}

async function orderListRows() {
  const db = getDb();
  const orderRows = await db
    .select()
    .from(orders)
    // Newest first, full stop. The queue used to float NEW and under-review orders to
    // the top, which meant a just-placed order could appear below older ones and staff
    // had to hunt for it; the status filters above the table already do that job.
    .orderBy(desc(orders.createdAt));
  const paymentRows = orderRows.length
    ? await db.select({ orderId: paymentTransactions.orderId, channel: paymentTransactions.channel }).from(paymentTransactions).where(inArray(paymentTransactions.orderId, orderRows.map((order) => order.id))).orderBy(desc(paymentTransactions.createdAt))
    : [];
  const channels = new Map<number, "ONLINE" | "POS">();
  for (const payment of paymentRows) if (!channels.has(payment.orderId)) channels.set(payment.orderId, payment.channel);
  return orderRows.map((order) => ({ ...order, paymentChannel: channels.get(order.id) ?? null }));
}

async function orderReceiptContext(payments: Array<typeof paymentTransactions.$inferSelect>) {
  const db = getDb();
  const payment = payments.find((entry) => entry.status === "PAID") ?? payments[0] ?? null;
  const [settingsRows, servedByRows] = await Promise.all([
    db.select({ pharmacyName: siteSettings.pharmacyName, phone: siteSettings.phone, address: siteSettings.address, licenceNumber: siteSettings.licenceNumber, taxNumber: siteSettings.taxNumber, vatEnabled: siteSettings.vatEnabled, vatRate: siteSettings.vatRate }).from(siteSettings).limit(1),
    payment?.reviewedBy
      ? db.select({ firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, payment.reviewedBy)).limit(1)
      : Promise.resolve([]),
  ]);
  const servedBy = servedByRows[0];
  return {
    settings: settingsRows[0] ?? null,
    servedBy: servedBy ? `${servedBy.firstName} ${servedBy.lastName}`.trim() : null,
  };
}

async function contentOfferView() {
  const db = getDb();
  const [offerRows, memberRows, catalogue] = await Promise.all([
    db.select().from(offers).orderBy(asc(offers.displayOrder), desc(offers.id)),
    db
      .select()
      .from(offerItems)
      .orderBy(asc(offerItems.displayOrder), asc(offerItems.id)),
    db
      .select({
        id: products.id,
        name: products.name,
        imageUrl: products.imageUrl,
        price: products.price,
        discountPrice: products.discountPrice,
      })
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(asc(products.name)),
  ]);
  return {
    offers: offerRows.map((offer) => ({
      ...offer,
      items: memberRows
        .filter((member) => member.offerId === offer.id)
        .map((member) => ({
          productId: member.productId,
          offerPrice: member.offerPrice,
          quantity: member.quantity,
        })),
    })),
    products: catalogue.map((row) => ({
      ...row,
      imageUrl: publicImageUrl(row.imageUrl),
    })),
  };
}

async function contentBlogView() {
  const db = getDb();
  const [posts, links, catalogue] = await Promise.all([
    db.select().from(blogPosts).orderBy(desc(blogPosts.createdAt)),
    db
      .select({
        postId: blogPostProducts.postId,
        productId: blogPostProducts.productId,
      })
      .from(blogPostProducts)
      .orderBy(asc(blogPostProducts.displayOrder)),
    db
      .select({
        id: products.id,
        name: products.name,
        imageUrl: products.imageUrl,
        price: products.price,
        discountPrice: products.discountPrice,
      })
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(asc(products.name)),
  ]);
  return {
    posts: posts.map((post) => ({
      ...post,
      productIds: links
        .filter((link) => link.postId === post.id)
        .map((link) => link.productId),
    })),
    products: catalogue.map((row) => ({
      ...row,
      imageUrl: publicImageUrl(row.imageUrl),
    })),
  };
}

/**
 * The storefront card fields that live outside the product row: condition tags and
 * approved-review ratings. Fetched once for all the rows given, then handed back as a
 * shaper so a caller can split its rows (exact matches, alternatives) without querying
 * twice.
 */
async function cardDetails<
  T extends { id: number; imageUrl: string | null; price: unknown; discountPrice: unknown },
>(rows: T[]) {
  const db = getDb();
  const productIds = [...new Set(rows.map((product) => product.id))];
  const [mappings, ratings] = productIds.length
    ? await Promise.all([
        db
          .select()
          .from(productHealthConditions)
          .where(inArray(productHealthConditions.productId, productIds)),
        db
          .select({
            productId: productReviews.productId,
            rating: sql<string | null>`avg(${productReviews.rating})`,
            reviewCount: sql<number>`count(*)`,
          })
          .from(productReviews)
          .where(
            and(
              eq(productReviews.isApproved, true),
              inArray(productReviews.productId, productIds),
            ),
          )
          .groupBy(productReviews.productId),
      ])
    : [[], []];
  const conditionsByProduct = new Map<number, number[]>();
  for (const mapping of mappings)
    conditionsByProduct.set(mapping.productId, [
      ...(conditionsByProduct.get(mapping.productId) || []),
      mapping.conditionId,
    ]);
  const ratingsByProduct = new Map(
    ratings.map((rating) => [rating.productId, rating]),
  );
  return (subset: T[]) =>
    subset.map((product) => ({
      ...product,
      imageUrl: publicImageUrl(product.imageUrl),
      price: Number(product.price),
      discountPrice:
        product.discountPrice === null ? null : Number(product.discountPrice),
      rating:
        ratingsByProduct.get(product.id)?.rating === null ||
        ratingsByProduct.get(product.id)?.rating === undefined
          ? null
          : Number(ratingsByProduct.get(product.id)?.rating),
      reviewCount: Number(ratingsByProduct.get(product.id)?.reviewCount || 0),
      conditionIds: conditionsByProduct.get(product.id) || [],
    }));
}

/**
 * The counts behind the admin and staff badges, remembered for a few seconds.
 *
 * Every open admin screen asks for them every few seconds, and they are the same numbers for
 * everyone who may see them. They are cleared the moment anything that changes them happens
 * (an order, a prescription, a consultation, a chat or a payment), so a new order still rings
 * the alert at once; the ten seconds only bounds how stale they can get if something slips by.
 */
async function cachedCounts<T>(key: string, build: () => Promise<T>): Promise<T> {
  const cache = getSharedCache();
  if (cache.status === "disabled") return build();
  const version = await cache.version("counts");
  return (await cache.remember(`counts:${version}:${key}`, 10, build)).value;
}

/**
 * What the product editor needs: the whole catalogue with its health conditions, the categories and
 * conditions to choose from, and (for administrators) the shops and stock for the optional stock line.
 *
 * Shared by the admin products screen and the staff one (PRODUCTS_MANAGE). Buying prices leave the
 * server only when showsCost is set, for the owner; hiding the field in the browser would still have
 * shipped the figure to it. withStock is off for staff, who change stock from Inventory for their own shop.
 */
async function productEditorView({ showsCost, withStock }: { showsCost: boolean; withStock: boolean }) {
  const db = getDb();
  const [catalog, categoryRows, conditions, mappings, branchRows, stockRows] = await Promise.all([
    db.select().from(products).orderBy(desc(products.createdAt)),
    db
      .select()
      .from(categories)
      .where(eq(categories.isActive, true))
      .orderBy(asc(categories.displayOrder)),
    db
      .select()
      .from(healthConditions)
      .where(eq(healthConditions.isActive, true))
      .orderBy(asc(healthConditions.displayOrder)),
    db.select().from(productHealthConditions),
    // The modal offers an optional stock line, so it needs the shops to choose from
    // and whatever is already recorded for the product being edited.
    withStock
      ? db.select({ id: branches.id, name: branches.name }).from(branches).where(eq(branches.isActive, true)).orderBy(asc(branches.name))
      : Promise.resolve([] as Array<{ id: number; name: string }>),
    withStock
      ? db.select({ id: branchInventory.id, branchId: branchInventory.branchId, productId: branchInventory.productId, quantityAvailable: branchInventory.quantityAvailable, quantityReserved: branchInventory.quantityReserved, reorderLevel: branchInventory.reorderLevel }).from(branchInventory)
      : Promise.resolve([] as Array<{ id: number; branchId: number; productId: number; quantityAvailable: number; quantityReserved: number; reorderLevel: number }>),
  ]);
  return {
    branches: branchRows,
    stock: stockRows,
    canEditCost: showsCost,
    products: catalog.map((product) => ({
      ...product,
      costPrice: showsCost ? product.costPrice : null,
      costPriceEstimated: showsCost ? product.costPriceEstimated : false,
      imageUrl: publicImageUrl(product.imageUrl),
      price: Number(product.price),
      discountPrice: product.discountPrice
        ? Number(product.discountPrice)
        : null,
      conditionIds: mappings
        .filter((mapping) => mapping.productId === product.id)
        .map((mapping) => mapping.conditionId),
    })),
    categories: categoryRows,
    conditions,
  };
}

/**
 * The campaign list and what the composer can insert. Shared by the admin campaigns screen and the
 * staff one (CAMPAIGNS_MANAGE).
 *
 * The composer offers products, offers and blogs as insertable blocks, so the pickers need something
 * to list. Only live items: a campaign must never link a customer to a deactivated product or an
 * unpublished draft.
 */
async function campaignComposerView() {
  const db = getDb();
  const [campaignRows, productRows, offerRows, blogRows] = await Promise.all([
    db.select().from(campaigns).orderBy(desc(campaigns.createdAt)).limit(60),
    db.select({ id: products.id, name: products.name }).from(products).where(eq(products.isActive, true)).orderBy(asc(products.name)).limit(300),
    db.select({ id: offers.id, title: offers.title }).from(offers).where(eq(offers.isActive, true)).orderBy(desc(offers.id)).limit(100),
    db.select({ id: blogPosts.id, title: blogPosts.title }).from(blogPosts).where(isNotNull(blogPosts.publishedAt)).orderBy(desc(blogPosts.publishedAt)).limit(100),
  ]);
  return {
    campaigns: campaignRows,
    insertables: {
      products: productRows,
      offers: offerRows.map((row) => ({ id: row.id, name: row.title })),
      blogs: blogRows.map((row) => ({ id: row.id, name: row.title })),
    },
  };
}

/** The bulk SMS report and balance. Shared by the admin SMS screen and the staff one (SMS_VIEW). */
async function smsReportView() {
  const [report, balance] = await Promise.all([smsReport(200), smsBalance()]);
  return {
    ...report,
    configuration: smsConfigurationSummary(),
    // Whatever Celcom returns is passed through untouched: their balance payload is
    // not documented field by field, and guessing a shape would show a wrong number.
    balance,
    topUpUrl: smsTopUpUrl(),
  };
}

/** The most unmatched Till receipts the admin screen is sent at once; it shows them 50 to a page. */
const UNMATCHED_PAYMENTS_LIMIT = 5000;

export async function handleView(request: Request, path: string) {
  const url = new URL(request.url);
  if (path === "walk-in-sale") return posWorkspaceState(request);
  if (path === "home")
    return json(await home(), {
      headers: { "Cache-Control": "public, max-age=30" },
    });
  if (path === "contact") {
    const [settings] = await getDb().select().from(siteSettings).limit(1);
    return json({ contact: publicContact(settings) }, { headers: { "Cache-Control": "public, max-age=60" } });
  }
  if (path === "locations") {
    const stores = await getDb()
      .select({
        id: branches.id,
        name: branches.name,
        code: branches.code,
        phone: branches.phone,
        email: branches.email,
        address: branches.address,
        latitude: branches.latitude,
        longitude: branches.longitude,
        openingHours: branches.openingHours,
        deliveryAreas: branches.deliveryAreas,
        updatedAt: branches.updatedAt,
      })
      .from(branches)
      .where(eq(branches.isActive, true))
      .orderBy(asc(branches.name));
    return json(
      { stores },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  }
  if (path === "conditions") {
    const rows = await getDb()
      .select()
      .from(healthConditions)
      .where(eq(healthConditions.isActive, true))
      .orderBy(asc(healthConditions.displayOrder), asc(healthConditions.name));
    return json(
      { conditions: rows },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  }
  if (path === "blogs") {
    const rows = await getDb()
      .select()
      .from(blogPosts)
      .where(eq(blogPosts.isPublished, true))
      .orderBy(desc(blogPosts.publishedAt));
    // Reading time is derived here so the index never has to ship article bodies.
    const posts = rows.map(({ content, ...post }) => ({
      ...post,
      imageUrl: publicImageUrl(post.imageUrl),
      readMinutes: Math.max(
        1,
        Math.round(content.trim().split(/\s+/).length / 200),
      ),
    }));
    return json(
      { posts },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  }
  const blogMatch = path.match(/^blogs\/([^/]+)$/);
  if (blogMatch) {
    const db = getDb();
    const [post] = await db
      .select()
      .from(blogPosts)
      .where(
        and(
          eq(blogPosts.slug, decodeURIComponent(blogMatch[1])),
          eq(blogPosts.isPublished, true),
        ),
      )
      .limit(1);
    if (!post) return json({ error: "Article not found." }, { status: 404 });
    // Promoted products are resolved live so a de-listed item stops appearing in
    // older articles without anyone editing them.
    const promoted = await db
      .select({
        id: products.id,
        name: products.name,
        imageUrl: products.imageUrl,
        price: products.price,
        discountPrice: products.discountPrice,
        packSize: products.packSize,
        prescriptionRequired: products.prescriptionRequired,
      })
      .from(blogPostProducts)
      .innerJoin(products, eq(products.id, blogPostProducts.productId))
      .where(
        and(eq(blogPostProducts.postId, post.id), eq(products.isActive, true), listable),
      )
      .orderBy(asc(blogPostProducts.displayOrder));
    return json({
      post,
      products: promoted.map((row) => ({
        ...row,
        imageUrl: publicImageUrl(row.imageUrl),
      })),
    });
  }
  if (path === "browse") {
    // Category and condition filters on the storefront. The home view ships only the
    // first page of the catalogue, and filtering that page in the browser hid every
    // product that was not on it; this answers the filter from the whole catalogue.
    const categoryIds = [
      ...new Set(
        (url.searchParams.get("categories") || "").split(",").map(Number),
      ),
    ]
      .filter((id) => Number.isInteger(id) && id > 0)
      .slice(0, 200);
    const conditionId = Number(url.searchParams.get("condition"));
    const byCondition = Number.isInteger(conditionId) && conditionId > 0;
    if (!categoryIds.length && !byCondition)
      return json(
        { products: [], capped: false },
        { headers: { "Cache-Control": "no-store" } },
      );
    const db = getDb();
    const rows = await db
      .select(searchProductCard)
      .from(products)
      .where(
        and(
          eq(products.isActive, true),
          // Browsing a category is not asking for a medicine by name.
          listable,
          categoryIds.length
            ? inArray(products.categoryId, categoryIds)
            : undefined,
          byCondition
            ? inArray(
                products.id,
                db
                  .select({ id: productHealthConditions.productId })
                  .from(productHealthConditions)
                  .where(eq(productHealthConditions.conditionId, conditionId)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(products.isFeatured), desc(products.createdAt))
      .limit(SEARCH_RESULT_LIMIT + 1);
    const capped = rows.length > SEARCH_RESULT_LIMIT;
    if (capped) rows.length = SEARCH_RESULT_LIMIT;
    const [shape, live] = await Promise.all([
      cardDetails(rows),
      loadLiveOffers(),
    ]);
    // Priced the way the home view prices them, so a card does not change price
    // depending on which list it arrived in.
    const overrides = offerPriceMap(live);
    return json(
      {
        products: shape(rows).map((product) => {
          const offerPrice = overrides.get(product.id);
          return offerPrice === undefined
            ? product
            : { ...product, discountPrice: offerPrice };
        }),
        capped,
      },
      {
        headers: {
          "Cache-Control": "public, max-age=30, stale-while-revalidate=120",
        },
      },
    );
  }
  if (path === "search") {
    const rawQuery = url.searchParams.get("q") || "";
    const terms = searchTerms(rawQuery);
    if (!terms.length)
      return json(
        { products: [], similar: [] },
        { headers: { "Cache-Control": "no-store" } },
      );
    const matching = matchesEveryTerm(terms);
    const anyMatch = or(...matching);
    const db = getDb();
    const [exact, alternatives] = await Promise.all([
      db
        .select(searchProductCard)
        .from(products)
        .where(and(eq(products.isActive, true), ...matching))
        // Best match first, so when there are more results than are returned it is the
        // description-only matches that fall off the end, not the products named that way.
        .orderBy(searchRankOrder(rawQuery, terms), desc(products.isFeatured), desc(products.createdAt))
        .limit(SEARCH_RESULT_LIMIT + 1),
      db
        .select(searchProductCard)
        .from(products)
        // These are suggestions rather than answers, so they obey the same rule as
        // every other recommendation. The exact matches above do not.
        .where(and(eq(products.isActive, true), listable, anyMatch))
        .orderBy(searchRankOrder(rawQuery, terms), desc(products.isFeatured), desc(products.createdAt))
        .limit(12),
    ]);
    const capped = exact.length > SEARCH_RESULT_LIMIT;
    if (capped) exact.length = SEARCH_RESULT_LIMIT;
    // A match brings the rest of its options with it. Searching "green" should open the
    // product on green, not show a lone row stripped of the choice it belongs to — and
    // the matched row stays first, which is what the card opens on.
    const matchedGroups = [...new Set(exact.map((row) => row.variantOf ?? row.id))];
    const found = new Set(exact.map((row) => row.id));
    const groupSiblings = matchedGroups.length
      ? (
          await db
            .select(searchProductCard)
            .from(products)
            .where(
              and(
                eq(products.isActive, true),
                or(
                  inArray(products.id, matchedGroups),
                  inArray(products.variantOf, matchedGroups),
                ),
              ),
            )
            .orderBy(asc(products.variantOrder), asc(products.id))
        ).filter((row) => !found.has(row.id))
      : [];
    const results = [...exact, ...groupSiblings];
    const all = [...results, ...alternatives];
    const [shape, live] = await Promise.all([cardDetails(all), loadLiveOffers()]);
    // A product on a live offer is shown at its offer price, the way the home view, category
    // browsing, the product page and the cart already price it, until the offer ends.
    const overrides = offerPriceMap(live);
    const priced = <T extends { id: number }>(cards: T[]) =>
      cards.map((card) => {
        const offerPrice = overrides.get(card.id);
        return offerPrice === undefined ? card : { ...card, discountPrice: offerPrice };
      });
    const exactIds = new Set(results.map((product) => product.id));
    return json(
      {
        products: priced(shape(results)),
        capped,
        similar: priced(shape(
          alternatives
            .filter((product) => !exactIds.has(product.id))
            .slice(0, 6),
        )),
      },
      {
        headers: {
          "Cache-Control": "public, max-age=30, stale-while-revalidate=120",
        },
      },
    );
  }
  if (path === "catalogue") {
    const ids = idsFrom(url);
    const rows = ids.length
      ? await getDb()
          .select(productCard)
          .from(products)
          .where(and(eq(products.isActive, true), inArray(products.id, ids)))
      : await getDb()
          .select(productCard)
          .from(products)
          .where(eq(products.isActive, true));
    // The cart needs live bundles alongside the products it asked for.
    const liveBundles = (await loadLiveOffers())
      .filter(isBundle)
      .map(offerPayload);
    return json({ products: images(rows), offers: liveBundles });
  }
  const productMatch = path.match(/^products\/(\d+)$/);
  if (productMatch) {
    const detail = await productDetail(Number(productMatch[1]));
    return detail
      ? json(detail, { headers: { "Cache-Control": "public, max-age=60" } })
      : json({ error: "Product not found." }, { status: 404 });
  }
  if (path === "account") {
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const db = getDb();
    const [orderRows, catalog, prescriptionRows, prescriptionItems] =
      await Promise.all([
        db
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.customerId, auth.session.userId),
              ne(orders.status, "AWAITING_PAYMENT"),
            ),
          )
          .orderBy(desc(orders.createdAt)),
        db
          .select(productCard)
          .from(products)
          .where(and(eq(products.isActive, true), listable))
          .orderBy(desc(products.isFeatured), desc(products.createdAt))
          .limit(24),
        db
          .select({
            id: prescriptions.id,
            orderId: prescriptions.orderId,
            originalFilename: prescriptions.originalFilename,
            status: prescriptions.status,
            pharmacistNotes: prescriptions.pharmacistNotes,
            createdAt: prescriptions.createdAt,
            reviewedAt: prescriptions.reviewedAt,
            orderNumber: orders.orderNumber,
            orderStatus: orders.status,
            paymentStatus: orders.paymentStatus,
            orderTotal: orders.total,
          })
          .from(prescriptions)
          .leftJoin(orders, eq(orders.id, prescriptions.orderId))
          .where(eq(prescriptions.customerId, auth.session.userId))
          .orderBy(desc(prescriptions.createdAt)),
        db
          .select()
          .from(prescriptionRequestItems)
          .innerJoin(
            prescriptions,
            eq(prescriptions.id, prescriptionRequestItems.prescriptionId),
          )
          .where(eq(prescriptions.customerId, auth.session.userId))
          .orderBy(prescriptionRequestItems.id),
      ]);
    return json({
      orders: orderRows,
      catalog: images(catalog),
      prescriptions: prescriptionRows.map((request) => ({
        ...request,
        items: prescriptionItems
          .filter(
            (row) =>
              row.prescription_request_items.prescriptionId === request.id,
          )
          .map((row) => row.prescription_request_items),
      })),
    });
  }
  if (path === "account/payable-prescriptions") {
    // Approved prescriptions waiting to be paid for, in the shape the cart shows them: the
    // medicines the patient has chosen to buy now (all of them unless they trimmed the
    // list on the prescription page) and what that comes to.
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const db = getDb();
    const waiting = await db
      .select({ id: prescriptions.id, orderId: orders.id, orderNumber: orders.orderNumber })
      .from(prescriptions)
      .innerJoin(orders, eq(orders.id, prescriptions.orderId))
      .where(
        and(
          eq(prescriptions.customerId, auth.session.userId),
          eq(prescriptions.status, "APPROVED"),
          eq(orders.status, "AWAITING_PAYMENT"),
          ne(orders.paymentStatus, "PAID"),
        ),
      )
      .orderBy(desc(prescriptions.createdAt));
    // A prescription whose payment has been started or is awaiting confirmation is no longer
    // "ready to pay": showing it again would invite a second payment for the same order.
    const inProgress = waiting.length
      ? await db
          .select({ orderId: paymentTransactions.orderId })
          .from(paymentTransactions)
          .where(and(inArray(paymentTransactions.orderId, waiting.map((row) => row.orderId)), inArray(paymentTransactions.status, ["INITIATED", "PENDING", "REQUIRES_REVIEW"])))
      : [];
    const busy = new Set(inProgress.map((row) => row.orderId));
    waiting.splice(0, waiting.length, ...waiting.filter((row) => !busy.has(row.orderId)));
    const lines = waiting.length
      ? await db
          .select()
          .from(prescriptionRequestItems)
          .where(inArray(prescriptionRequestItems.prescriptionId, waiting.map((row) => row.id)))
          .orderBy(prescriptionRequestItems.id)
      : [];
    return json({
      prescriptions: waiting.map((row) => {
        const proposal = lines.filter(
          (line) =>
            line.prescriptionId === row.id &&
            line.availability !== "UNAVAILABLE" &&
            Boolean(line.approvedQuantity) &&
            Boolean(line.unitPrice),
        );
        const chosen = proposal
          .filter((line) => !line.deferred)
          .map((line) => ({
            name: line.productName,
            quantity: line.selectedQuantity ?? (line.approvedQuantity as number),
            unitPrice: Number(line.unitPrice),
            // What the customer may do with this line: a full-course line is locked at the
            // pharmacist's quantity, a divisible one can come down to the minimum.
            locked: line.dispenseRule === "COURSE_BOUND",
            approvedQuantity: line.approvedQuantity as number,
            minimumQuantity: line.dispenseRule === "DIVISIBLE" ? (line.minimumQuantity ?? 1) : null,
            note: line.pharmacistNote,
          }));
        return {
          id: row.id,
          orderNumber: row.orderNumber,
          // The medicines alone, before VAT and delivery. Anything the customer has added
          // to this order on an earlier payment attempt is deliberately not in it.
          total: chosen.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0),
          lines: chosen,
          // True when the patient has left something for later, so the cart can say so.
          partial: proposal.some(
            (line) => line.deferred || (line.selectedQuantity ?? line.approvedQuantity) !== line.approvedQuantity,
          ),
        };
      }),
    });
  }
  const customerPrescriptionMatch = path.match(
    /^account\/prescriptions\/(\d+)$/,
  );
  if (customerPrescriptionMatch) {
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const id = Number(customerPrescriptionMatch[1]);
    const db = getDb();
    const [prescription] = await db
      .select()
      .from(prescriptions)
      .where(
        and(
          eq(prescriptions.id, id),
          eq(prescriptions.customerId, auth.session.userId),
        ),
      )
      .limit(1);
    if (!prescription)
      return json(
        { error: "Prescription request not found." },
        { status: 404 },
      );
    const [items, orderRows, customerRows, settingsRows] = await Promise.all([
      db
        .select()
        .from(prescriptionRequestItems)
        .where(eq(prescriptionRequestItems.prescriptionId, id))
        .orderBy(prescriptionRequestItems.id),
      prescription.orderId
        ? db
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.id, prescription.orderId),
                eq(orders.customerId, auth.session.userId),
              ),
            )
            .limit(1)
        : Promise.resolve([]),
      db
        .select({
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          phone: users.phone,
        })
        .from(users)
        .where(eq(users.id, auth.session.userId))
        .limit(1),
      db
        .select({
          onlineMpesaEnabled: siteSettings.onlineMpesaEnabled,
          onlineManualEnabled: siteSettings.onlineManualEnabled,
          onlineCodEnabled: siteSettings.onlineCodEnabled,
          mpesaTillNumber: siteSettings.mpesaTillNumber,
          mpesaAccountName: siteSettings.mpesaAccountName,
          vatEnabled: siteSettings.vatEnabled,
          vatRate: siteSettings.vatRate,
        })
        .from(siteSettings)
        .limit(1),
    ]);
    const settings = settingsRows[0];
    // Lines the customer added from their own cart ride on the same order as the
    // pharmacist's. The prescription page speaks only for the pharmacist's part, so until
    // a payment goes through it reports that part's total, and lists the extras apart.
    let order = orderRows[0] || null;
    let addedItems: Array<{ productName: string; quantity: number; lineTotal: number }> = [];
    if (order) {
      const orderLines = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
      addedItems = orderLines
        .filter((line) => line.addedByCustomer)
        .map((line) => ({ productName: line.productName, quantity: line.quantity, lineTotal: Number(line.lineTotal) }));
      if (addedItems.length && order.paymentStatus !== "PAID") {
        const goods = orderLines.filter((line) => !line.addedByCustomer).reduce((sum, line) => sum + Number(line.lineTotal), 0);
        const rate = settings?.vatEnabled ? parseVatRate(settings.vatRate) : 0;
        const vat = rate ? vatOnNet(goods, rate) ?? 0 : 0;
        order = { ...order, subtotal: goods.toFixed(2), vat: vat.toFixed(2), deliveryFee: "0.00", total: (goods + vat).toFixed(2) };
        addedItems = [];
      }
    }
    return json({
      request: prescription,
      items,
      order,
      addedItems,
      customer: customerRows[0],
      // Shelf prices are net of VAT, so the form has to add the tax to the amount it
      // asks for rather than describing it as already inside the total.
      vat: { enabled: Boolean(settings?.vatEnabled), rate: Number(settings?.vatRate ?? 0) },
      payment: {
        onlineMpesaEnabled: Boolean(
          settings?.onlineMpesaEnabled &&
          paymentConfigurationSummary().mpesaConfigured,
        ),
        onlineManualEnabled: Boolean(
          settings?.onlineManualEnabled && settings.mpesaTillNumber,
        ),
        // Cash on delivery has no provider to be configured, but it only makes sense
        // for an order someone can actually be handed, so delivery gates it downstream.
        onlineCodEnabled: Boolean(settings?.onlineCodEnabled),
        tillNumber: settings?.mpesaTillNumber || null,
        accountName: settings?.mpesaAccountName || null,
      },
    });
  }
  const customerOrderMatch = path.match(/^account\/orders\/(\d+)$/);
  if (customerOrderMatch) {
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const id = Number(customerOrderMatch[1]);
    const db = getDb();
    const [order] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, id), eq(orders.customerId, auth.session.userId)))
      .limit(1);
    if (!order) return json({ error: "Order not found." }, { status: 404 });
    const [items, settingsRows] = await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, id)),
      db
        .select({ onlineMpesaEnabled: siteSettings.onlineMpesaEnabled })
        .from(siteSettings)
        .limit(1),
    ]);
    return json({
      order,
      items,
      payment: {
        mpesaEnabled: Boolean(
          settingsRows[0]?.onlineMpesaEnabled &&
          paymentConfigurationSummary().mpesaConfigured,
        ),
      },
    });
  }
  if (path === "consultations") {
    const auth = await requireSession(request, ["CUSTOMER"]);
    if ("response" in auth) return auth.response;
    const rows = await getDb()
      .select({
        id: consultations.id,
        reference: consultations.reference,
        status: consultations.status,
        outcome: consultations.outcome,
        concern: consultations.concern,
        callbackRequested: consultations.callbackRequested,
        prescriptionId: consultations.prescriptionId,
        lastMessageAt: consultations.lastMessageAt,
        createdAt: consultations.createdAt,
      })
      .from(consultations)
      .where(eq(consultations.customerId, auth.session.userId))
      .orderBy(desc(consultations.createdAt));
    return json({ consultations: rows });
  }
  const consultationDetail = path.match(/^consultation\/(\d+)$/);
  if (consultationDetail) return handleConsultationThread(request, Number(consultationDetail[1]));
  if (path === "checkout") {
    const ids = idsFrom(url);
    const auth = await requireSession(request);
    const session = "session" in auth ? auth.session : null;
    const db = getDb();
    const catalog = ids.length
      ? await db
          .select(productCard)
          .from(products)
          .where(inArray(products.id, ids))
      : [];
    const [customer] =
      session?.role === "CUSTOMER"
        ? await db
            .select({
              firstName: users.firstName,
              lastName: users.lastName,
              email: users.email,
              phone: users.phone,
            })
            .from(users)
            .where(eq(users.id, session.userId))
            .limit(1)
        : [null];
    const [settings] = await db
      .select({
        onlineMpesaEnabled: siteSettings.onlineMpesaEnabled,
        onlineManualEnabled: siteSettings.onlineManualEnabled,
        onlineCodEnabled: siteSettings.onlineCodEnabled,
        mpesaTillNumber: siteSettings.mpesaTillNumber,
        mpesaAccountName: siteSettings.mpesaAccountName,
        vatEnabled: siteSettings.vatEnabled,
        vatRate: siteSettings.vatRate,
      })
      .from(siteSettings)
      .limit(1);
    // Bundles are resolved server-side so checkout prices what is live right now
    // rather than whatever the basket cookie remembers.
    const liveOffers = (await loadLiveOffers())
      .filter(isBundle)
      .map(offerPayload);
    const deliveryConfiguration = await loadDeliveryConfiguration();
    return json({
      catalog: images(catalog),
      offers: liveOffers,
      customer: customer ?? null,
      // The customer must pin a location before a delivery fee exists at all, so the
      // form needs to know whether distance pricing is live before it renders.
      delivery: {
        // Sent with the page so the address search works the moment the key exists on
        // the API host, with no frontend rebuild.
        mapsApiKey: googleMapsBrowserKey(),
        distancePricing: deliveryConfiguration.settings.enabled,
        flatFee: deliveryConfiguration.settings.fallbackFee,
        freeDeliveryThreshold: deliveryConfiguration.settings.freeDeliveryThreshold,
      },
      // Shelf prices are net of VAT, so the form has to add the tax to the amount it
      // asks for rather than describing it as already inside the total.
      vat: { enabled: Boolean(settings?.vatEnabled), rate: Number(settings?.vatRate ?? 0) },
      payment: {
        onlineMpesaEnabled: Boolean(
          settings?.onlineMpesaEnabled &&
          paymentConfigurationSummary().mpesaConfigured,
        ),
        onlineManualEnabled: Boolean(
          settings?.onlineManualEnabled && settings.mpesaTillNumber,
        ),
        // Read from the database above but never sent, so the checkout form saw
        // `undefined` and hid the option however the switch was set in admin. Cash on
        // delivery has no provider to configure; the form gates it on delivery, and
        // POST /v1/orders refuses it for a pickup order.
        onlineCodEnabled: Boolean(settings?.onlineCodEnabled),
        tillNumber: settings?.mpesaTillNumber || null,
        accountName: settings?.mpesaAccountName || null,
      },
    });
  }
  if (path === "sitemap") {
    const productRows = await getDb()
      .select({ id: products.id, updatedAt: products.updatedAt })
      .from(products)
      // Search engines are an audience too: what is not advertised here is not listed
      // for them either.
      .where(and(eq(products.isActive, true), listable));
    return json(
      { products: productRows },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  }
  if (path === "merchant") {
    const [rows, liveOffers] = await Promise.all([
      getDb()
        .select({
          id: products.id,
          sku: products.sku,
          name: products.name,
          description: products.description,
          imageUrl: products.imageUrl,
          price: products.price,
          discountPrice: products.discountPrice,
          brand: products.brand,
          barcode: products.barcode,
          packSize: products.packSize,
          category: categories.name,
          prescriptionRequired: products.prescriptionRequired,
          // Options are submitted as their own items and tied together by item_group_id,
          // so a three-colour product does not compete with itself in search results.
          variantOf: products.variantOf,
          variantLabel: products.variantLabel,
          rating: sql<
            string | null
          >`avg(case when ${productReviews.isApproved}=true then ${productReviews.rating} end)`,
          reviewCount: sql<number>`count(case when ${productReviews.isApproved}=true then 1 end)`,
        })
        .from(products)
        .innerJoin(categories, eq(categories.id, products.categoryId))
        .leftJoin(productReviews, eq(productReviews.productId, products.id))
        // Google Shopping is advertising: nothing prescription-only or search-only goes in.
        .where(and(eq(products.isActive, true), listable))
        .groupBy(products.id, categories.name),
      loadLiveOffers(),
    ]);
    const liveOfferPrices = offerPriceMap(liveOffers);
    return json(
      {
        products: rows.map((row) => ({
          ...row,
          imageUrl: publicImageUrl(row.imageUrl),
          discountPrice: liveOfferPrices.get(row.id) ?? row.discountPrice,
        })),
      },
      { headers: { "Cache-Control": "public, max-age=300" } },
    );
  }

  if (path.startsWith("admin/")) {
    const auth = await requireAdmin(request);
    if ("response" in auth) return auth.response;
    const db = getDb();
    const view = path.slice(6);
    if (view === "navigation") {
      return json(await cachedCounts("admin", async () => {
      const [
        [{ newOrders }],
        [{ newChats }],
        [{ unmatchedPayments }],
        [{ pendingPrescriptions }],
        [{ pendingConsultations }],
      ] = await Promise.all([
          db
            .select({ newOrders: count() })
            .from(orders)
            .where(eq(orders.status, "NEW")),
          db
            .select({
              newChats: sql<number>`count(distinct ${chatMessages.conversationId})`,
            })
            .from(chatMessages)
            .innerJoin(users, eq(users.id, chatMessages.senderId))
            .where(
              and(eq(users.role, "CUSTOMER"), isNull(chatMessages.readAt)),
            ),
          db
            .select({ unmatchedPayments: count() })
            .from(mpesaIncomingPayments)
            .where(isNull(mpesaIncomingPayments.matchedTransactionId)),
          db
            .select({ pendingPrescriptions: count() })
            .from(prescriptions)
            .where(
              inArray(prescriptions.status, [
                "RECEIVED",
                "UNDER_REVIEW",
                "MORE_INFORMATION_REQUIRED",
              ]),
            ),
          db
            .select({ pendingConsultations: count() })
            .from(consultations)
            .where(ne(consultations.status, "CLOSED")),
        ]);
      return {
        newOrders: Number(newOrders),
        newChats: Number(newChats),
        unmatchedPayments: Number(unmatchedPayments),
        pendingPrescriptions: Number(pendingPrescriptions),
        pendingConsultations: Number(pendingConsultations),
      };
      }));
    }
    if (view === "dashboard") {
      const since = new Date(Date.now() - 92 * 24 * 60 * 60 * 1000);
      const [
        [{ newOrders }],
        [{ pendingPrescriptions }],
        [{ activeProducts }],
        [{ lowStock }],
        [{ customers }],
        [{ newChats }],
        recentOrders,
        analytics,
        deliveries,
        bandRows,
        vatRows,
        vatOwed,
      ] = await Promise.all([
        db
          .select({ newOrders: count() })
          .from(orders)
          .where(eq(orders.status, "NEW")),
        db
          .select({ pendingPrescriptions: count() })
          .from(prescriptions)
          .where(
            inArray(prescriptions.status, [
              "RECEIVED",
              "UNDER_REVIEW",
              "MORE_INFORMATION_REQUIRED",
            ]),
          ),
        db
          .select({ activeProducts: count() })
          .from(products)
          .where(eq(products.isActive, true)),
        db
          .select({ lowStock: count() })
          .from(branchInventory)
          .where(
            sql`greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0) <= ${branchInventory.reorderLevel}`,
          ),
        db
          .select({ customers: count() })
          .from(users)
          .where(eq(users.role, "CUSTOMER")),
        db
          .select({
            newChats: sql<number>`count(distinct ${chatMessages.conversationId})`,
          })
          .from(chatMessages)
          .innerJoin(users, eq(users.id, chatMessages.senderId))
          .where(and(eq(users.role, "CUSTOMER"), isNull(chatMessages.readAt))),
        db.select().from(orders).orderBy(desc(orders.createdAt)).limit(8),
        db
          .select({
            orderId: orders.id,
            itemId: orderItems.id,
            createdAt: saleDay,
            status: orders.status,
            total: orders.total,
            branch: branches.name,
            productName: orderItems.productName,
            quantity: orderItems.quantity,
            lineTotal: orderItems.lineTotal,
            // The cost the line sold at, falling back to what the product costs now for
            // lines that predate cost tracking. The dashboard reports the difference.
            unitCost: orderItems.unitCost,
            productCost: products.costPrice,
            category: categories.name,
          })
          .from(orders)
          .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
          .leftJoin(products, eq(products.id, orderItems.productId))
          .leftJoin(categories, eq(categories.id, products.categoryId))
          .leftJoin(branches, eq(branches.id, orders.suggestedBranchId))
          .where(
            and(gte(saleDay, since), ne(orders.status, "CANCELLED")),
          ),
        db
          .select({
            orderId: orders.id,
            createdAt: orders.createdAt,
            deliveryFee: orders.deliveryFee,
            distanceKm: orders.deliveryDistanceKm,
            bandId: orders.deliveryBandId,
            bandLabel: deliveryBands.label,
            bandMinKm: deliveryBands.minKm,
          })
          .from(orders)
          .leftJoin(deliveryBands, eq(deliveryBands.id, orders.deliveryBandId))
          .where(and(
            eq(orders.fulfilmentMethod, "DELIVERY"),
            gte(orders.createdAt, since),
            ne(orders.status, "CANCELLED"),
          )),
        db
          .select({ id: deliveryBands.id, label: deliveryBands.label, minKm: deliveryBands.minKm })
          .from(deliveryBands)
          .where(eq(deliveryBands.isActive, true))
          .orderBy(asc(deliveryBands.displayOrder), asc(deliveryBands.minKm)),
        db
          .select({ vatEnabled: siteSettings.vatEnabled, vatRate: siteSettings.vatRate })
          .from(siteSettings)
          .limit(1),
        vatBalance(),
      ]);
      return json({
        newOrders,
        pendingPrescriptions,
        activeProducts,
        lowStock,
        customers,
        newChats: Number(newChats),
        recentOrders,
        analytics: await withoutReturned(analytics),
        sms: await smsDashboardSummary(),
        deliveries,
        // Every active band, so the card can show a band that earned nothing rather
        // than hiding it — a zero is a finding, not an absence.
        deliveryBands: bandRows,
        // Shelf prices already include VAT, so the dashboard discloses the tax sitting
        // inside sales rather than adding anything to them.
        vat: { enabled: Boolean(vatRows[0]?.vatEnabled), rate: Number(vatRows[0]?.vatRate ?? 0), ...vatOwed },
      });
    }
    if (view === "orders") return json({ orders: await orderListRows() });
    const orderMatch = view.match(/^orders\/(\d+)$/);
    if (orderMatch) {
      const id = Number(orderMatch[1]);
      const [order] = await db
        .select()
        .from(orders)
        .where(eq(orders.id, id))
        .limit(1);
      if (!order) return json({ error: "Order not found." }, { status: 404 });
      const items = await db
        .select()
        .from(orderItems)
        .where(eq(orderItems.orderId, id));
      const [fulfilments, stores, stock, payments] = await Promise.all([
        items.length
          ? db
              .select()
              .from(orderItemFulfilments)
              .where(
                inArray(
                  orderItemFulfilments.orderItemId,
                  items.map((item) => item.id),
                ),
              )
          : [],
        db
          .select({ id: branches.id, name: branches.name, code: branches.code, phone: branches.phone, address: branches.address })
          .from(branches)
          .where(eq(branches.isActive, true)),
        items.some((item) => item.productId !== null)
          ? db
              .select({
                productId: branchInventory.productId,
                branchId: branchInventory.branchId,
                available: sql<number>`${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}`,
              })
              .from(branchInventory)
              .where(
                inArray(
                  branchInventory.productId,
                  items.flatMap((item) =>
                    item.productId === null ? [] : [item.productId],
                  ),
                ),
              )
          : [],
        db
          .select()
          .from(paymentTransactions)
          .where(eq(paymentTransactions.orderId, id))
          .orderBy(desc(paymentTransactions.createdAt)),
      ]);
      const receipt = await orderReceiptContext(payments);
      return json({ order, items, fulfilments, stores, stock, payments, receipt, returned: await returnedTotal(id) });
    }
    if (view === "customers")
      return json({
        // A customer added without an email shows none, not the stand-in address.
        customers: (await db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
            email: users.email,
            phone: users.phone,
            isActive: users.isActive,
            createdAt: users.createdAt,
          })
          .from(users)
          .where(eq(users.role, "CUSTOMER"))
          .orderBy(desc(users.createdAt))).map((row) => ({ ...row, email: realEmail(row.email) })),
      });
    if (view === "customers/from-sales") {
      // Everyone who has bought, one row per phone number, with the customer account it belongs to if any.
      const [rows, accounts] = await Promise.all([
        loadSaleContactRows(),
        db.select({ id: users.id, phone: users.phone }).from(users).where(and(eq(users.role, "CUSTOMER"), isNotNull(users.phone))),
      ]);
      const accountByPhone = new Map<string, number>();
      for (const account of accounts) {
        const phone = account.phone ? localKenyanPhone(account.phone) : null;
        if (phone && !accountByPhone.has(phone)) accountByPhone.set(phone, account.id);
      }
      return json({ contacts: salesContacts(rows).map((contact) => ({ ...contact, customerId: accountByPhone.get(contact.phone) ?? null })) });
    }
    const customerMatch = view.match(/^customers\/(\d+)$/);
    if (customerMatch) {
      const customerId = Number(customerMatch[1]);
      const [customer] = await db
        .select({
          id: users.id,
          firstName: users.firstName,
          lastName: users.lastName,
          email: users.email,
          phone: users.phone,
          isActive: users.isActive,
          emailVerifiedAt: users.emailVerifiedAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(and(eq(users.id, customerId), eq(users.role, "CUSTOMER")))
        .limit(1);
      if (!customer)
        return json({ error: "Customer not found." }, { status: 404 });
      const [customerOrders, customerPrescriptions] = await Promise.all([
        db
          .select({
            id: orders.id,
            orderNumber: orders.orderNumber,
            status: orders.status,
            paymentStatus: orders.paymentStatus,
            paymentMethod: orders.paymentMethod,
            total: orders.total,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .where(eq(orders.customerId, customerId))
          .orderBy(desc(orders.createdAt)),
        db
          .select({
            id: prescriptions.id,
            orderId: prescriptions.orderId,
            originalFilename: prescriptions.originalFilename,
            status: prescriptions.status,
            pharmacistNotes: prescriptions.pharmacistNotes,
            createdAt: prescriptions.createdAt,
          })
          .from(prescriptions)
          .where(eq(prescriptions.customerId, customerId))
          .orderBy(desc(prescriptions.createdAt)),
      ]);
      return json({
        customer: { ...customer, email: realEmail(customer.email) },
        orders: customerOrders,
        prescriptions: customerPrescriptions,
      });
    }
    if (view === "chats") {
      const [chats, unread] = await Promise.all([
        db
          .select({
            id: chatConversations.id,
            status: chatConversations.status,
            lastMessageAt: chatConversations.lastMessageAt,
            firstName: users.firstName,
            lastName: users.lastName,
            email: users.email,
          })
          .from(chatConversations)
          .innerJoin(users, eq(users.id, chatConversations.customerId))
          .orderBy(desc(chatConversations.lastMessageAt)),
        db
          .select({
            conversationId: chatMessages.conversationId,
            total: count(),
          })
          .from(chatMessages)
          .innerJoin(users, eq(users.id, chatMessages.senderId))
          .where(and(eq(users.role, "CUSTOMER"), isNull(chatMessages.readAt)))
          .groupBy(chatMessages.conversationId),
      ]);
      return json({
        chats: chats.map((chat) => ({
          ...chat,
          unread: Number(
            unread.find((row) => row.conversationId === chat.id)?.total || 0,
          ),
        })),
      });
    }
    if (view === "prescriptions") return json(await prescriptionQueue());
    if (view === "consultations") return json(await consultationQueue());
    if (view === "campaigns") return json(await campaignComposerView());
    if (view === "stores")
      return json({
        stores: await db
          .select()
          .from(branches)
          .orderBy(desc(branches.createdAt)),
      });
    if (view === "staff") {
      const [staff, stores, permissionRows] = await Promise.all([
        db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
            email: users.email,
            phone: users.phone,
            role: users.role,
            homeBranchId: users.homeBranchId,
            isActive: users.isActive,
            twoFactorEnabled: users.twoFactorEnabled,
          })
          .from(users)
          .where(and(ne(users.role, "CUSTOMER"), isNull(users.deletedAt)))
          .orderBy(desc(users.createdAt)),
        db.select({ id: branches.id, name: branches.name }).from(branches),
        db
          .select({
            userId: staffPermissions.userId,
            permission: staffPermissions.permission,
          })
          .from(staffPermissions)
          .orderBy(staffPermissions.permission),
      ]);
      return json({
        staff: staff.map((member) => ({
          ...member,
          permissions: permissionRows
            .filter((row) => row.userId === member.id)
            .map((row) => row.permission),
        })),
        stores,
      });
    }
    if (view === "activity") {
      const logs = await db
        .select()
        .from(activityLogs)
        .orderBy(desc(activityLogs.createdAt))
        .limit(500);
      const actorIds = [
        ...new Set(
          logs.flatMap((entry) =>
            entry.actorId === null ? [] : [entry.actorId],
          ),
        ),
      ];
      const actors = actorIds.length
        ? await db
            .select({
              id: users.id,
              firstName: users.firstName,
              lastName: users.lastName,
              email: users.email,
            })
            .from(users)
            .where(inArray(users.id, actorIds))
        : [];
      return json({
        activities: logs.map((entry) => ({
          ...entry,
          actor: actors.find((actor) => actor.id === entry.actorId) || null,
        })),
      });
    }
    if (view === "unmatched-payments") {
      // Every unmatched receipt up to a generous cap (the screen pages through them 50 at a time), with
      // only the columns it shows: Safaricom's raw payload stays on the server.
      const [incoming, candidates, exceptions, [{ unmatchedTotal }]] = await Promise.all([
        db
          .select({
            id: mpesaIncomingPayments.id,
            receiptNumber: mpesaIncomingPayments.receiptNumber,
            amount: mpesaIncomingPayments.amount,
            phone: mpesaIncomingPayments.phone,
            payerName: mpesaIncomingPayments.payerName,
            accountReference: mpesaIncomingPayments.accountReference,
            transactionTime: mpesaIncomingPayments.transactionTime,
            createdAt: mpesaIncomingPayments.createdAt,
          })
          .from(mpesaIncomingPayments)
          .where(isNull(mpesaIncomingPayments.matchedTransactionId))
          .orderBy(desc(mpesaIncomingPayments.createdAt))
          .limit(UNMATCHED_PAYMENTS_LIMIT),
        db
          .select({
            orderId: orders.id,
            orderNumber: orders.orderNumber,
            customerName: orders.customerName,
            phone: orders.phone,
            total: orders.total,
            orderStatus: orders.status,
            paymentStatus: orders.paymentStatus,
            paymentId: paymentTransactions.id,
            paymentMethod: paymentTransactions.method,
            paymentAttemptStatus: paymentTransactions.status,
            createdAt: paymentTransactions.createdAt,
          })
          .from(paymentTransactions)
          .innerJoin(orders, eq(orders.id, paymentTransactions.orderId))
          .where(
            and(
              inArray(paymentTransactions.status, [
                "PENDING",
                "CANCEL_REQUESTED",
                "REQUIRES_REVIEW",
                "FAILED",
                "CANCELLED",
              ]),
              gte(
                paymentTransactions.createdAt,
                new Date(Date.now() - 24 * 60 * 60_000),
              ),
            ),
          )
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(300),
        db
          .select({
            paymentId: paymentTransactions.id,
            orderId: orders.id,
            orderNumber: orders.orderNumber,
            customerName: orders.customerName,
            amount: paymentTransactions.amount,
            phone: paymentTransactions.phone,
            method: paymentTransactions.method,
            status: paymentTransactions.status,
            resultCode: paymentTransactions.resultCode,
            resultDescription: paymentTransactions.resultDescription,
            createdAt: paymentTransactions.createdAt,
          })
          .from(paymentTransactions)
          .innerJoin(orders, eq(orders.id, paymentTransactions.orderId))
          .where(
            inArray(paymentTransactions.status, [
              "CANCEL_REQUESTED",
              "REQUIRES_REVIEW",
            ]),
          )
          .orderBy(desc(paymentTransactions.createdAt))
          .limit(200),
        db.select({ unmatchedTotal: count() }).from(mpesaIncomingPayments).where(isNull(mpesaIncomingPayments.matchedTransactionId)),
      ]);
      const payments = incoming.map((item) => {
        const sameAmountReceiptCount = incoming.filter(
          (other) => Math.abs(Number(other.amount) - Number(item.amount)) <= 0.001,
        ).length;
        const amountMatches = candidates.filter(
          (candidate) =>
            Math.abs(Number(candidate.total) - Number(item.amount)) <= 0.001,
        );
        const reference = normalizePaymentReference(item.accountReference);
        const referenceMatches = reference
          ? amountMatches.filter((candidate) => {
              const order = normalizePaymentReference(candidate.orderNumber);
              return reference === order || reference === order.slice(0, 12);
            })
          : [];
        const suggestion =
          referenceMatches.length === 1
            ? referenceMatches[0]
            : amountMatches.length === 1 && sameAmountReceiptCount === 1
              ? amountMatches[0]
              : null;
        return { ...item, suggestion, candidates: amountMatches, sameAmountReceiptCount };
      });
      // Sent with the page so the screen where missing payments are chased can say why
      // they are missing, rather than leaving "M-Pesa is configured" to imply delivery.
      return json({ payments, total: Number(unmatchedTotal), exceptions, till: await c2bRegistrationState() });
    }
    if (view === "settings") {
      // Explicit columns rather than select(): the row still carries unused
      // email_api_key / email_api_url columns, and a blanket select shipped that
      // credential to the admin browser for no reason. Only what the form edits leaves
      // the server.
      const [settings] = await db.select({
        pharmacyName: siteSettings.pharmacyName, phone: siteSettings.phone, whatsapp: siteSettings.whatsapp,
        supportEmail: siteSettings.supportEmail, address: siteSettings.address, openingHours: siteSettings.openingHours,
        deliveryMessage: siteSettings.deliveryMessage, freeDeliveryThreshold: siteSettings.freeDeliveryThreshold,
        facebookUrl: siteSettings.facebookUrl, instagramUrl: siteSettings.instagramUrl,
        xUrl: siteSettings.xUrl, tiktokUrl: siteSettings.tiktokUrl,
        licenceTitle: siteSettings.licenceTitle, licenceNumber: siteSettings.licenceNumber,
        licenceImageUrl: siteSettings.licenceImageUrl, requireTeamTwoFactor: siteSettings.requireTeamTwoFactor,
        onlineMpesaEnabled: siteSettings.onlineMpesaEnabled, onlineManualEnabled: siteSettings.onlineManualEnabled,
        onlineCodEnabled: siteSettings.onlineCodEnabled, posCashEnabled: siteSettings.posCashEnabled,
        taxNumber: siteSettings.taxNumber, vatEnabled: siteSettings.vatEnabled, vatRate: siteSettings.vatRate,
        posMpesaEnabled: siteSettings.posMpesaEnabled, posManualEnabled: siteSettings.posManualEnabled,
        mpesaTillNumber: siteSettings.mpesaTillNumber, mpesaAccountName: siteSettings.mpesaAccountName,
        notifyNewOrder: siteSettings.notifyNewOrder, notifyOrderStatusChange: siteSettings.notifyOrderStatusChange,
        notifyCustomerReceivedOrder: siteSettings.notifyCustomerReceivedOrder, notifyNewPrescription: siteSettings.notifyNewPrescription,
        notifyNewConsultation: siteSettings.notifyNewConsultation, notifyNewCustomer: siteSettings.notifyNewCustomer,
        notifyTillPayment: siteSettings.notifyTillPayment,
        customerNotifications: siteSettings.customerNotifications,
      }).from(siteSettings).limit(1);
      return json({
        settings: settings ? { ...settings, customerNotifications: parseNotificationPreferences(settings.customerNotifications) } : null,
        paymentRuntime: paymentConfigurationSummary(),
        // Lets the notifications screen say so when SMS switches would currently do nothing.
        smsConfigured: smsConfigurationSummary().configured,
      });
    }
    if (view === "sms") return json(await smsReportView());
    if (view === "delivery") {
      // Branches are returned whether or not they carry a pin: an unpinned branch is
      // the single most common reason distance pricing silently falls back to a flat
      // fee, so the screen has to show it rather than hide it.
      const [{ settings, bands }, branchRows] = await Promise.all([
        loadDeliveryConfiguration(),
        db
          .select({
            id: branches.id,
            name: branches.name,
            code: branches.code,
            address: branches.address,
            latitude: branches.latitude,
            longitude: branches.longitude,
            isActive: branches.isActive,
          })
          .from(branches)
          .orderBy(asc(branches.name)),
      ]);
      return json({
        settings,
        bands,
        branches: branchRows,
        routing: { googleConfigured: googleMapsConfigured() },
      });
    }
    if (view === "offers") {
      // Every offer regardless of state, so an administrator can revive an expired one.
      const [offerRows, memberRows, catalogue] = await Promise.all([
        db
          .select()
          .from(offers)
          .orderBy(asc(offers.displayOrder), desc(offers.id)),
        db
          .select()
          .from(offerItems)
          .orderBy(asc(offerItems.displayOrder), asc(offerItems.id)),
        db
          .select({
            id: products.id,
            name: products.name,
            imageUrl: products.imageUrl,
            price: products.price,
            discountPrice: products.discountPrice,
          })
          .from(products)
          .where(eq(products.isActive, true))
          .orderBy(asc(products.name)),
      ]);
      return json({
        offers: offerRows.map((offer) => ({
          ...offer,
          items: memberRows
            .filter((member) => member.offerId === offer.id)
            .map((member) => ({
              productId: member.productId,
              offerPrice: member.offerPrice,
              quantity: member.quantity,
            })),
        })),
        products: catalogue.map((row) => ({
          ...row,
          imageUrl: publicImageUrl(row.imageUrl),
        })),
      });
    }
    if (view === "blogs") {
      const [posts, links, catalogue] = await Promise.all([
        db.select().from(blogPosts).orderBy(desc(blogPosts.createdAt)),
        db
          .select({
            postId: blogPostProducts.postId,
            productId: blogPostProducts.productId,
          })
          .from(blogPostProducts)
          .orderBy(asc(blogPostProducts.displayOrder)),
        db
          .select({
            id: products.id,
            name: products.name,
            imageUrl: products.imageUrl,
            price: products.price,
            discountPrice: products.discountPrice,
          })
          .from(products)
          .where(eq(products.isActive, true))
          .orderBy(asc(products.name)),
      ]);
      return json({
        posts: posts.map((post) => ({
          ...post,
          productIds: links
            .filter((link) => link.postId === post.id)
            .map((link) => link.productId),
        })),
        products: catalogue.map((row) => ({
          ...row,
          imageUrl: publicImageUrl(row.imageUrl),
        })),
      });
    }
    if (view === "promotional-banners") {
      const [banners, catalogue, offerRows, links] = await Promise.all([
        db
          .select()
          .from(promotionalBanners)
          .orderBy(
            asc(promotionalBanners.displayOrder),
            desc(promotionalBanners.createdAt),
          ),
        db
          .select({
            id: products.id,
            name: products.name,
            imageUrl: products.imageUrl,
            price: products.price,
            discountPrice: products.discountPrice,
          })
          .from(products)
          .where(eq(products.isActive, true))
          .orderBy(asc(products.name)),
        // Offers an advert can open: switched-on ones, newest first.
        db
          .select({ id: offers.id, title: offers.title, slug: offers.slug, endsAt: offers.endsAt })
          .from(offers)
          .where(eq(offers.isActive, true))
          .orderBy(desc(offers.createdAt)),
        db
          .select({ bannerId: promotionalBannerOffers.bannerId, offerId: promotionalBannerOffers.offerId })
          .from(promotionalBannerOffers)
          .orderBy(asc(promotionalBannerOffers.displayOrder), asc(promotionalBannerOffers.id)),
      ]);
      return json({
        offers: offerRows,
        banners: banners.map((banner) => {
          const offerIds = links.filter((link) => link.bannerId === banner.id).map((link) => link.offerId);
          return {
            ...banner,
            offerIds: offerIds.length ? offerIds : banner.offerId ? [banner.offerId] : [],
            imageUrl: publicImageUrl(banner.imageUrl),
          };
        }),
        products: catalogue.map((row) => ({
          ...row,
          imageUrl: publicImageUrl(row.imageUrl),
        })),
      });
    }
    if (view === "products") {
      // Buying prices leave the server only for the owner.
      return json(await productEditorView({ showsCost: auth.session.role === "SUPER_ADMIN", withStock: true }));
    }
    if (view === "inventory") {
      const [catalog, stock, sales] = await Promise.all([
        db
          .select({
            id: products.id,
            name: products.name,
            imageUrl: products.imageUrl,
            brand: products.brand,
            packSize: products.packSize,
            isActive: products.isActive,
          })
          .from(products)
          .orderBy(asc(products.name)),
        db
          .select({
            id: branchInventory.id,
            productId: branchInventory.productId,
            branchId: branches.id,
            branch: branches.name,
            available: branchInventory.quantityAvailable,
            reserved: branchInventory.quantityReserved,
            reorder: branchInventory.reorderLevel,
          })
          .from(branchInventory)
          .innerJoin(branches, eq(branchInventory.branchId, branches.id)),
        db
          .select({
            productId: orderItems.productId,
            sold: sql<number>`coalesce(sum(${orderItems.quantity}),0)`,
          })
          .from(orderItems)
          .groupBy(orderItems.productId),
      ]);
      return json({
        products: images(catalog).map((product) => ({
          ...product,
          stores: stock.filter((row) => row.productId === product.id),
          sold: Number(
            sales.find((row) => row.productId === product.id)?.sold || 0,
          ),
        })),
      });
    }
    return json({ error: "Admin view not found." }, { status: 404 });
  }

  if (path === "staff/navigation") {
    const auth = await requireTeamBranch(request);
    if ("response" in auth) return auth.response;
    const canViewOrders = sessionHasPermission(auth.session, "ORDERS_VIEW");
    const canViewPrescriptions = sessionHasPermission(
      auth.session,
      "PRESCRIPTIONS_VIEW",
    );
    // Consultations are counted only for people allowed to open them, so a badge
    // never hints at work a staff member cannot see.
    const canViewConsultations = sessionHasPermission(
      auth.session,
      "CONSULTATIONS_VIEW",
    );
    // Keyed by which counts this person may see, since those are all that differs between them.
    const counts = await cachedCounts(`staff:${Number(canViewOrders)}${Number(canViewPrescriptions)}${Number(canViewConsultations)}`, async () => {
    const [[{ newOrders }], [{ pendingPrescriptions }], [{ pendingConsultations }]] = await Promise.all([
      canViewOrders
        ? getDb()
            .select({ newOrders: count() })
            .from(orders)
            .where(eq(orders.status, "NEW"))
        : Promise.resolve([{ newOrders: 0 }]),
      canViewPrescriptions
        ? getDb()
            .select({ pendingPrescriptions: count() })
            .from(prescriptions)
            .where(
              inArray(prescriptions.status, [
                "RECEIVED",
                "UNDER_REVIEW",
                "MORE_INFORMATION_REQUIRED",
              ]),
            )
        : Promise.resolve([{ pendingPrescriptions: 0 }]),
      canViewConsultations
        ? getDb()
            .select({ pendingConsultations: count() })
            .from(consultations)
            .where(ne(consultations.status, "CLOSED"))
        : Promise.resolve([{ pendingConsultations: 0 }]),
    ]);
    return {
      newOrders: Number(newOrders),
      pendingPrescriptions: Number(pendingPrescriptions),
      pendingConsultations: Number(pendingConsultations),
    };
    });
    return json({ ...counts, branch: auth.branch, permissions: auth.session.permissions });
  }
  if (path === "staff/dashboard") {
    const auth = await requireTeamBranch(request, "DASHBOARD_VIEW");
    if ("response" in auth) return auth.response;
    const db = getDb(),
      branchId = auth.branch.id;
    const since = new Date(Date.now() - 92 * 24 * 60 * 60 * 1000);
    const [
      [{ newOrders }],
      [{ pendingPrescriptions }],
      [{ activeProducts }],
      [{ lowStock }],
      recentOrders,
      analytics,
    ] = await Promise.all([
      db
        .select({ newOrders: count() })
        .from(orders)
        .where(eq(orders.status, "NEW")),
      db
        .select({ pendingPrescriptions: count() })
        .from(prescriptions)
        .where(
          inArray(prescriptions.status, [
            "RECEIVED",
            "UNDER_REVIEW",
            "MORE_INFORMATION_REQUIRED",
          ]),
        ),
      db
        .select({ activeProducts: count() })
        .from(branchInventory)
        .innerJoin(products, eq(products.id, branchInventory.productId))
        .where(
          and(
            eq(branchInventory.branchId, branchId),
            eq(products.isActive, true),
          ),
        ),
      db
        .select({ lowStock: count() })
        .from(branchInventory)
        .where(
          and(
            eq(branchInventory.branchId, branchId),
            sql`greatest(${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}, 0) <= ${branchInventory.reorderLevel}`,
          ),
        ),
      db.select().from(orders).orderBy(desc(orders.createdAt)).limit(8),
      db
        .select({
          orderId: orders.id,
          itemId: orderItems.id,
          createdAt: saleDay,
          status: orders.status,
          total: orders.total,
          branch: branches.name,
          productName: orderItems.productName,
          quantity: orderItems.quantity,
          lineTotal: orderItems.lineTotal,
          category: categories.name,
        })
        .from(orderItemFulfilments)
        .innerJoin(
          orderItems,
          eq(orderItems.id, orderItemFulfilments.orderItemId),
        )
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .innerJoin(branches, eq(branches.id, orderItemFulfilments.branchId))
        .leftJoin(products, eq(products.id, orderItems.productId))
        .leftJoin(categories, eq(categories.id, products.categoryId))
        .where(
          and(
            eq(orderItemFulfilments.branchId, branchId),
            gte(saleDay, since),
            ne(orders.status, "CANCELLED"),
          ),
        ),
    ]);
    return json({
      newOrders: Number(newOrders),
      pendingPrescriptions: Number(pendingPrescriptions),
      activeProducts: Number(activeProducts),
      lowStock: Number(lowStock),
      customers: 0,
      recentOrders,
      analytics: await withoutReturned(analytics),
      branch: auth.branch,
    });
  }
  if (path === "staff/orders") {
    const auth = await requireTeamPermission(request, "ORDERS_VIEW");
    if ("response" in auth) return auth.response;
    return json({ orders: await orderListRows() });
  }
  if (path === "staff/past-orders") {
    const auth = await requireTeamPermission(request, "PAST_ORDERS_VIEW");
    if ("response" in auth) return auth.response;
    return json({ orders: await orderListRows() });
  }
  const staffOrderMatch = path.match(/^staff\/orders\/(\d+)$/);
  if (staffOrderMatch) {
    const auth = await requireTeamPermission(request, "ORDERS_VIEW");
    if ("response" in auth) return auth.response;
    const data = await teamOrder(Number(staffOrderMatch[1]));
    return data
      ? json(data)
      : json({ error: "Order not found." }, { status: 404 });
  }
  const staffReceiptMatch = path.match(/^staff\/receipts\/orders\/(\d+)$/);
  if (staffReceiptMatch) {
    const auth = await requireTeamPermission(request, "RECEIPTS_VIEW");
    if ("response" in auth) return auth.response;
    const data = await teamOrder(Number(staffReceiptMatch[1]));
    if (!data) return json({ error: "Order not found." }, { status: 404 });
    await getDb()
      .insert(activityLogs)
      .values({
        actorId: auth.session.userId,
        action: "RECEIPT_VIEWED",
        entityType: "order",
        entityId: String(data.order.id),
        metadata: {
          orderNumber: data.order.orderNumber,
          actorRole: auth.session.role,
        },
      });
    return json(data);
  }
  if (path === "staff/inventory") {
    const auth = await requireTeamBranch(request, "INVENTORY_VIEW");
    if ("response" in auth) return auth.response;
    const db = getDb(),
      branchId = auth.branch.id;
    const [catalog, stock, sales] = await Promise.all([
      db
        .select({
          id: products.id,
          name: products.name,
          imageUrl: products.imageUrl,
          brand: products.brand,
          packSize: products.packSize,
          isActive: products.isActive,
        })
        .from(products)
        .innerJoin(branchInventory, eq(branchInventory.productId, products.id))
        .where(eq(branchInventory.branchId, branchId))
        .orderBy(asc(products.name)),
      db
        .select({
          id: branchInventory.id,
          productId: branchInventory.productId,
          branchId: branches.id,
          branch: branches.name,
          available: branchInventory.quantityAvailable,
          reserved: branchInventory.quantityReserved,
          reorder: branchInventory.reorderLevel,
        })
        .from(branchInventory)
        .innerJoin(branches, eq(branchInventory.branchId, branches.id))
        .where(eq(branchInventory.branchId, branchId)),
      db
        .select({
          productId: orderItems.productId,
          sold: sql<number>`coalesce(sum(${orderItems.quantity}),0)`,
        })
        .from(orderItemFulfilments)
        .innerJoin(
          orderItems,
          eq(orderItems.id, orderItemFulfilments.orderItemId),
        )
        .where(eq(orderItemFulfilments.branchId, branchId))
        .groupBy(orderItems.productId),
    ]);
    return json({
      branch: auth.branch,
      products: images(catalog).map((product) => ({
        ...product,
        stores: stock.filter((row) => row.productId === product.id),
        sold: Number(
          sales.find((row) => row.productId === product.id)?.sold || 0,
        ),
      })),
    });
  }
  if (path === "staff/prescriptions") {
    const auth = await requireTeamPermission(request, "PRESCRIPTIONS_VIEW");
    if ("response" in auth) return auth.response;
    return json(await prescriptionQueue());
  }
  if (path === "staff/consultations") {
    const auth = await requireTeamPermission(request, "CONSULTATIONS_VIEW");
    if ("response" in auth) return auth.response;
    return json(await consultationQueue());
  }
  if (path === "walk-in-sale") {
    const auth = await requireTeamPermission(request, "POS_USE");
    if ("response" in auth) return auth.response;
    if (auth.session.role === "STAFF" && !auth.session.homeBranchId)
      return json(
        {
          error:
            "This staff account is not assigned to a shop. Ask an administrator to assign one before using POS.",
        },
        { status: 409 },
      );
    const branchFilter =
      auth.session.role === "STAFF"
        ? eq(branches.id, auth.session.homeBranchId!)
        : undefined;
    const stockFilter =
      auth.session.role === "STAFF"
        ? eq(branchInventory.branchId, auth.session.homeBranchId!)
        : undefined;
    const [branchRows, productRows, stockRows, paymentRows] = await Promise.all(
      [
        getDb()
          .select({ id: branches.id, name: branches.name })
          .from(branches)
          .where(
            branchFilter
              ? and(eq(branches.isActive, true), branchFilter)
              : eq(branches.isActive, true),
          )
          .orderBy(asc(branches.name)),
        getDb()
          .select({
            id: products.id,
            name: products.name,
            sku: products.sku,
            price: products.price,
            discountPrice: products.discountPrice,
          })
          .from(products)
          .where(eq(products.isActive, true))
          .orderBy(asc(products.name)),
        getDb()
          .select({
            branchId: branchInventory.branchId,
            productId: branchInventory.productId,
            available: sql<number>`${branchInventory.quantityAvailable} - ${branchInventory.quantityReserved}`,
          })
          .from(branchInventory)
          .where(stockFilter),
        getDb()
          .select({
            posCashEnabled: siteSettings.posCashEnabled,
            posMpesaEnabled: siteSettings.posMpesaEnabled,
            posManualEnabled: siteSettings.posManualEnabled,
            mpesaTillNumber: siteSettings.mpesaTillNumber,
            mpesaAccountName: siteSettings.mpesaAccountName,
          })
          .from(siteSettings)
          .limit(1),
      ],
    );
    return json({
      branches: branchRows,
      products: productRows.map((product) => ({
        ...product,
        price: Number(product.price),
        discountPrice:
          product.discountPrice === null ? null : Number(product.discountPrice),
      })),
      stock: stockRows,
      payment: {
        cashEnabled: paymentRows[0]?.posCashEnabled ?? true,
        mpesaEnabled: Boolean(
          paymentRows[0]?.posMpesaEnabled &&
          paymentConfigurationSummary().mpesaConfigured,
        ),
        manualEnabled: Boolean(
          paymentRows[0]?.posManualEnabled && paymentRows[0]?.mpesaTillNumber,
        ),
        // Read from the API environment now, not from settings: nobody in the admin
        // holds SMS credentials any more.
        smsEnabled: smsConfigurationSummary().configured,
        tillNumber: paymentRows[0]?.mpesaTillNumber || null,
        accountName: paymentRows[0]?.mpesaAccountName || null,
      },
    });
  }
  if (path === "staff/offers") {
    const auth = await requireTeamPermission(request, "OFFERS_MANAGE");
    if ("response" in auth) return auth.response;
    return json(await contentOfferView());
  }
  if (path === "staff/blogs") {
    const auth = await requireTeamPermission(request, "BLOGS_MANAGE");
    if ("response" in auth) return auth.response;
    return json(await contentBlogView());
  }
  if (path === "staff/product-editor") {
    const auth = await requireTeamPermission(request, "PRODUCTS_MANAGE");
    if ("response" in auth) return auth.response;
    // The admin product screen's data, without buying prices (the owner's) and without shops and
    // stock: a staff product manager changes stock from Inventory, for their own shop only.
    return json(await productEditorView({ showsCost: false, withStock: false }));
  }
  if (path === "staff/sms") {
    const auth = await requireTeamPermission(request, "SMS_VIEW");
    if ("response" in auth) return auth.response;
    return json(await smsReportView());
  }
  if (path === "staff/campaigns") {
    const auth = await requireTeamPermission(request, "CAMPAIGNS_MANAGE");
    if ("response" in auth) return auth.response;
    return json(await campaignComposerView());
  }
  if (path === "staff/products") {
    const auth = await requireTeamPermission(request, "PRODUCTS_VIEW");
    if ("response" in auth) return auth.response;
    const rows = await getDb()
      .select({
        id: products.id,
        name: products.name,
        sku: products.sku,
        brand: products.brand,
        packSize: products.packSize,
        imageUrl: products.imageUrl,
        price: products.price,
        discountPrice: products.discountPrice,
        prescriptionRequired: products.prescriptionRequired,
        isActive: products.isActive,
      })
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(asc(products.name));
    return json({
      products: images(rows).map((product) => ({
        ...product,
        price: Number(product.price),
        discountPrice:
          product.discountPrice === null ? null : Number(product.discountPrice),
      })),
    });
  }
  return json({ error: "View not found." }, { status: 404 });
}
