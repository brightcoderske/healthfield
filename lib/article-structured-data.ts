/**
 * The structured data that tells search engines a blog page is an article: its headline, summary,
 * picture, dates, topic and who published it. Without it Google only saw the site-wide pharmacy entry
 * on these pages. Kept pure so it can be tested; the page serialises it into a JSON-LD script tag.
 *
 * The byline on the page is "Healthfield Pharmacy Team", so the author is the pharmacy itself, as an
 * organisation, rather than an invented person.
 */
export type ArticleSource = {
  title: string;
  excerpt: string;
  imageUrl: string | null;
  publishedAt: string | null;
  updatedAt?: string | null;
  category: string | null;
};

const PUBLISHER = "Healthfield Pharmacy";

/** An address made absolute against the site, so a stored "/uploads/…" path still works in the data. */
function absolute(origin: string, value: string) {
  return /^https?:\/\//i.test(value) ? value : `${origin}${value.startsWith("/") ? "" : "/"}${value}`;
}

/** A date as ISO 8601, or undefined when it is missing or not a real date. */
function isoDate(value: string | null | undefined) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? undefined : date.toISOString();
}

export function articleStructuredData(input: { origin: string; slug: string; post: ArticleSource }) {
  const origin = input.origin.replace(/\/$/, "");
  const url = `${origin}/blog/${encodeURIComponent(input.slug)}`;
  const published = isoDate(input.post.publishedAt);
  const modified = isoDate(input.post.updatedAt) ?? published;
  const organisation = { "@type": "Organization", name: PUBLISHER, url: origin };
  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: input.post.title.slice(0, 110),
    description: input.post.excerpt,
    url,
    mainEntityOfPage: { "@type": "WebPage", "@id": url },
    image: [absolute(origin, input.post.imageUrl || "/healthfield-hero-pharmacist.png")],
    ...(published ? { datePublished: published } : {}),
    ...(modified ? { dateModified: modified } : {}),
    ...(input.post.category ? { articleSection: input.post.category } : {}),
    inLanguage: "en-KE",
    author: organisation,
    publisher: { ...organisation, logo: { "@type": "ImageObject", url: `${origin}/healthfield-logo-clean.png` } },
  };
}

/** The data as script-tag content: "<" is escaped so article text can never close the tag early. */
export function serialiseStructuredData(data: unknown) {
  return JSON.stringify(data).replace(/</g, "\\u003c");
}
