const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // The POS and the product manager scan barcodes with the device camera, so it is allowed for
  // this origin only — never for embedded third parties. Microphone stays fully disabled.
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self)" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

// LOW_RESOURCE_BUILD=1 (set by scripts/deploy.sh) is for building on the shared cPanel account,
// which refuses to start more processes than its limit (spawn EAGAIN). It keeps the webpack build
// in the main process instead of a separate worker, runs the page-generation workers as threads
// instead of child processes, and skips Next's own type check. Vercel and CI do not set it and build as before.
const lowResourceBuild = process.env.LOW_RESOURCE_BUILD === "1";

// Plain .mjs on purpose: Next compiles a next.config.ts with its Rust compiler (@next/swc) each time the
// server starts, and that binary starts one thread per CPU of the host (64 here). The hosting account
// counts every thread against its 100-process limit, and TOKIO_WORKER_THREADS does not reach it.
/** @type {import("next").NextConfig} */
const nextConfig = {
  // The type check holds the whole program in memory next to the webpack build, which together
  // pass the account's 2 GB when the build runs in one process. It is skipped only in that mode;
  // types are checked with `tsc --noEmit` before pushing.
  ...(lowResourceBuild ? { typescript: { ignoreBuildErrors: true } } : {}),
  experimental: {
    ...(lowResourceBuild ? { webpackBuildWorker: false, workerThreads: true } : {}),
    cpus: 1,
    staticGenerationRetryCount: 1,
    staticGenerationMaxConcurrency: 1,
    staticGenerationMinPagesPerWorker: 1000,
  },
  allowedDevOrigins: ["192.168.100.3"],
  poweredByHeader: false,
  compress: true,
  images: {
    // Product media is optimized when it is uploaded to the API/storage host. The API
    // host's firewall blocks ordinary browsers, so app/uploads/products passes each file
    // through once and the CDN caches it. Nothing is resized or re-encoded through
    // /_next/image.
    unoptimized: true,
  },
  async redirects() {
    // Order SMS is billed per character, so the message points at the shortest link that
    // can carry the meaning. There is no /orders page — the customer's orders are the
    // first section of the account page — and every message sent so far has pointed at a
    // 404. Redirecting keeps the short link in the SMS and heals the ones already sent.
    return [
      { source: "/orders", destination: "/account#orders", permanent: false },
      { source: "/account/orders", destination: "/account#orders", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Phones must always be offered the newest worker, or an old one would keep running.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
      // The till checks this page for a new version of itself, so no copy on the way may answer for it.
      { source: "/pos", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
      { source: "/offline.html", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      { source: "/pos.webmanifest", headers: [{ key: "Content-Type", value: "application/manifest+json" }, { key: "Cache-Control", value: "no-cache" }] },
      // The till prints a receipt from a hidden frame, which the rule for every page above would leave empty.
      { source: "/:area(admin|staff)/receipts/orders/:id", headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }, { key: "Content-Security-Policy", value: "frame-ancestors 'self'" }] },
      { source: "/manifest.webmanifest", headers: [{ key: "Content-Type", value: "application/manifest+json" }, { key: "Cache-Control", value: "no-cache" }] },
      { source: "/.well-known/assetlinks.json", headers: [{ key: "Content-Type", value: "application/json" }, { key: "Cache-Control", value: "no-cache" }] },
      {
        source: "/api/prescriptions/:id/download",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
