/**
 * Royan feedback short links - a Cloudflare Worker (free plan: 100,000 opens a day).
 *
 * Why: an SMS cannot hide a link behind words, so the link in the message is what the patient sees. Without this, an
 * SMS shows the long Google address (script.google.com/macros/s/...). With it, the SMS shows a short address such as
 *     https://royan-feedback.<your-name>.workers.dev/7.1.20823.j34PrcENGQJV-naSYojm4_
 * and the patient's phone is sent straight on to the Google form. Nothing is stored here; the link is checked by the
 * Google script exactly as before. This worker never sees or contacts the hospital system.
 *
 * Set up: deploy/feedback-relay/README.md, "Short SMS links".
 * Variable (Settings > Variables): RELAY_URL = the Google web app address ending in /exec
 */
const TOKEN_RE = /^\d{1,12}\.\d{1,9}\.\d{4,6}\.[A-Za-z0-9_-]{22}$/;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const token = decodeURIComponent(url.pathname.slice(1)).replace(/\/+$/, "");
    if (request.method === "GET" && TOKEN_RE.test(token) && env.RELAY_URL) {
      return Response.redirect(`${env.RELAY_URL}?t=${token}`, 302);
    }
    return new Response(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<body style="font-family:system-ui,sans-serif;text-align:center;padding:48px 16px;color:#171717">' +
        '<h2 style="color:#1957A3">Royan Hospital</h2><p>This link is not valid. Please open the whole link from your message.</p></body>',
      { status: 404, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
    );
  },
};
