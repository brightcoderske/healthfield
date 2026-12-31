export const dynamic = "force-dynamic";

/**
 * Lets links to the website open in the iPhone app, and lets the app fill in passwords saved for the website.
 * Apple's servers read it. It is not there until APPLE_TEAM_ID is set, because it names the owner of the app.
 */
export function GET() {
  const team = process.env.APPLE_TEAM_ID?.trim();
  if (!team) return new Response("Not found.", { status: 404 });
  const app = `${team}.${process.env.APNS_TOPIC?.trim() || "ke.co.healthfieldpharmacy.app"}`;
  const outside = ["/admin", "/staff", "/pos", "/api", "/v1", "/uploads", "/_next"].flatMap((path) => [{ "/": path, exclude: true }, { "/": `${path}/*`, exclude: true }]);
  return Response.json({
    applinks: { details: [{ appIDs: [app], components: [...outside, { "/": "*" }] }] },
    webcredentials: { apps: [app] },
  }, { headers: { "Cache-Control": "no-cache" } });
}
