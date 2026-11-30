import assert from "node:assert/strict";
import test from "node:test";
import { articleStructuredData, serialiseStructuredData } from "./article-structured-data.ts";

const origin = "https://www.healthfieldpharmacy.co.ke";
const post = {
  title: "Tinea Versicolor: Causes, Symptoms, Treatment and How to Prevent It From Coming Back",
  excerpt: "Learn what causes tinea versicolor and how to treat it.",
  imageUrl: "https://www.healthfieldpharmacy.co.ke/uploads/products/abc.jpg",
  publishedAt: "2026-11-30T06:00:00.000Z",
  updatedAt: "2026-11-30T09:15:00.000Z",
  category: "Health Tips",
};

test("an article is described as a BlogPosting at its own address, published by the pharmacy", () => {
  const data = articleStructuredData({ origin, slug: "tinea-versicolor-mx2tr0dz", post });
  assert.equal(data["@type"], "BlogPosting");
  assert.equal(data.url, `${origin}/blog/tinea-versicolor-mx2tr0dz`);
  assert.deepEqual(data.mainEntityOfPage, { "@type": "WebPage", "@id": `${origin}/blog/tinea-versicolor-mx2tr0dz` });
  assert.equal(data.headline, post.title);
  assert.equal(data.description, post.excerpt);
  assert.deepEqual(data.image, [post.imageUrl]);
  assert.equal(data.datePublished, "2026-11-30T06:00:00.000Z");
  assert.equal(data.dateModified, "2026-11-30T09:15:00.000Z");
  assert.equal(data.articleSection, "Health Tips");
  assert.deepEqual(data.author, { "@type": "Organization", name: "Healthfield Pharmacy", url: origin });
  assert.equal(data.publisher.logo.url, `${origin}/healthfield-logo-clean.png`);
});

test("a stored path becomes a full address, and an article without a picture uses the site's", () => {
  assert.deepEqual(articleStructuredData({ origin, slug: "a", post: { ...post, imageUrl: "/uploads/products/x.jpg" } }).image, [`${origin}/uploads/products/x.jpg`]);
  assert.deepEqual(articleStructuredData({ origin, slug: "a", post: { ...post, imageUrl: null } }).image, [`${origin}/healthfield-hero-pharmacist.png`]);
});

test("missing or zero dates are left out rather than sent wrong, and the updated date falls back to published", () => {
  const noUpdate = articleStructuredData({ origin, slug: "a", post: { ...post, updatedAt: null } });
  assert.equal(noUpdate.dateModified, "2026-11-30T06:00:00.000Z");
  const noDates = articleStructuredData({ origin, slug: "a", post: { ...post, publishedAt: null, updatedAt: "0000-00-00 00:00:00" } });
  assert.equal("datePublished" in noDates, false);
  assert.equal("dateModified" in noDates, false);
  assert.equal("articleSection" in articleStructuredData({ origin, slug: "a", post: { ...post, category: null } }), false);
});

test("a long headline is cut to Google's 110 characters and a trailing slash on the site is ignored", () => {
  const data = articleStructuredData({ origin: `${origin}/`, slug: "a", post: { ...post, title: "x".repeat(150) } });
  assert.equal(data.headline.length, 110);
  assert.equal(data.url, `${origin}/blog/a`);
});

test("text that tries to close the script tag cannot", () => {
  const serialised = serialiseStructuredData(articleStructuredData({ origin, slug: "a", post: { ...post, excerpt: "</script><script>alert(1)</script>" } }));
  assert.equal(serialised.includes("</script>"), false);
  assert.equal(JSON.parse(serialised).description, "</script><script>alert(1)</script>");
});
