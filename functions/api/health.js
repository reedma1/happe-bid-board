// GET /api/health -> {ok:true, edit:true, storage:"ready"|"missing"}. Only exists where Pages Functions run (Cloudflare, behind Access).
// On GitHub Pages this is a 404, and the board keeps its shared edit controls hidden (interest stays device-only).
export function onRequestGet({ env }) {
  const storage = env && env.EDITS_DB ? "ready" : "missing";
  return Response.json({ ok: true, edit: true, storage }, { headers: { "Cache-Control": "no-store" } });
}
