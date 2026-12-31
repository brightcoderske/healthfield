export const dynamic = "force-dynamic";

/** Tells the till that it can really reach this website, not only a router or a Wi-Fi login page. */
export function GET() { return Response.json({ till: "ok" }, { headers: { "Cache-Control": "no-store" } }); }
