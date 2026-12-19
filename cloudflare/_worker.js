// GENERATED from functions/api/edit.js and functions/api/health.js (unchanged) for a Pages direct upload in advanced mode.
// Do not edit by hand. Regenerate with cloudflare/make_deploy.py.

// POST /api/edit  body: {type, project_key, fields}
// Cloudflare Pages Function behind Cloudflare Access. The editor comes from the Access header,
// and the edit is INSERTed into the D1 database bound as EDITS_DB (table edits, insert-only).
// GET  /api/edits -> every stored edit, oldest first, in the data/edits.json record shape.
const TYPES = ["interest", "add_job", "milestone", "todo_add", "todo_toggle", "todo_comment"];
const ASSIGNEES = ["Mark", "Scott", "Tim", "Claude", "TBD"];
// Sign-in email -> name shown on to-do comments and check-offs.
const PEOPLE = { "mark.reed@happecommercial.com": "Mark", "scott.swacker@happecommercial.com": "Scott" };
const INTERESTS = ["Pursue", "Potential", "Pass"];
const SOURCES = ["Dodge Direct", "Construction Wire", "Organic"];
const LIMITS = { title: 200, description: 2000, label: 120, project_key: 200, project: 200, link: 500, text: 1000 };
const ALLOWED = { interest: ["interest"], add_job: ["title", "description", "bid_date", "link", "source"], milestone: ["label", "date"], todo_add: ["title", "assignee", "project"], todo_toggle: ["done"], todo_comment: ["text"] };

const bad = (msg, status = 400) => Response.json({ ok: false, error: msg }, { status });

function text(v, name, required) {
  if (v === undefined || v === null || v === "") { if (required) throw new Error(`${name} is required`); return undefined; }
  if (typeof v !== "string") throw new Error(`${name} must be text`);
  v = v.trim();
  if (required && !v) throw new Error(`${name} is required`);
  if (v.length > (LIMITS[name] || 2000)) throw new Error(`${name} is too long (max ${LIMITS[name] || 2000})`);
  return v || undefined;
}

function date(v, name, required) {
  v = text(v, name, required);
  if (v === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v + "T00:00:00Z"))) throw new Error(`${name} must be a date like 2026-12-22`);
  return v;
}

function cleanFields(type, f) {
  if (!f || typeof f !== "object" || Array.isArray(f)) throw new Error("fields must be an object");
  const extra = Object.keys(f).filter((k) => !ALLOWED[type].includes(k));
  if (extra.length) throw new Error(`unexpected fields: ${extra.join(", ")}`);
  if (type === "interest") {
    if (!INTERESTS.includes(f.interest)) throw new Error("interest must be Pursue, Potential or Pass");
    return { interest: f.interest };
  }
  if (type === "todo_add") {
    if (!ASSIGNEES.includes(f.assignee)) throw new Error("assignee must be Mark, Scott, Tim, Claude or TBD");
    const out = { title: text(f.title, "title", true), assignee: f.assignee };
    const proj = text(f.project, "project", false);
    if (proj) out.project = proj;
    return out;
  }
  if (type === "todo_toggle") {
    if (typeof f.done !== "boolean") throw new Error("done must be true or false");
    return { done: f.done };
  }
  if (type === "todo_comment") return { text: text(f.text, "text", true) };
  if (type === "milestone") return { label: text(f.label, "label", true), date: date(f.date, "date", true) };
  const out = { title: text(f.title, "title", true) };
  if (!SOURCES.includes(f.source)) throw new Error("source must be Dodge Direct, Construction Wire or Organic");
  out.source = f.source;
  const d = text(f.description, "description", false); if (d) out.description = d;
  const bd = date(f.bid_date, "bid_date", false); if (bd) out.bid_date = bd;
  const link = text(f.link, "link", false);
  if (link) { if (!/^https?:\/\/\S+$/.test(link)) throw new Error("link must start with http:// or https://"); out.link = link; }
  return out;
}

function person(email) {
  const e = email.trim().toLowerCase();
  if (PEOPLE[e]) return PEOPLE[e];
  const first = e.split("@")[0].split(/[._+-]/)[0];
  return ["mark", "scott", "tim"].includes(first) && e.includes("@") ? first[0].toUpperCase() + first.slice(1) : email;
}

async function editOnRequestPost({ request, env }) {
  let editor = request.headers.get("Cf-Access-Authenticated-User-Email");
  if (!editor) return bad("Not signed in", 401);
  if (!env.EDITS_DB) return bad("Edit storage not configured", 503);

  let body;
  try { body = await request.json(); } catch { return bad("Body must be JSON"); }
  const type = body && body.type;
  if (!TYPES.includes(type)) return bad("Unknown edit type");
  let project_key, fields;
  try {
    project_key = text(body.project_key, "project_key", true);
    fields = cleanFields(type, body.fields);
  } catch (e) { return bad(e.message); }
  if (type === "add_job" && project_key !== fields.title) return bad("project_key must equal the title");
  if (type === "todo_add" && project_key !== fields.title) return bad("project_key must equal the title");
  if (type === "todo_comment" || type === "todo_toggle") editor = person(editor);

  if (type !== "todo_comment" && type !== "todo_toggle") editor = person(editor);
  const id = crypto.randomUUID();
  const ts = new Date().toISOString();
  try {
    await env.EDITS_DB.prepare("INSERT INTO edits (id, ts, editor, type, project_key, fields_json) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, ts, editor, type, project_key, JSON.stringify(fields)).run();
  } catch (e) {
    return bad("Could not save the change", 502);
  }
  return Response.json({ ok: true, edit: { id, ts, editor, type, project_key, fields } });
}

async function editOnRequestGet({ request, env }) {
  if (!request.headers.get("Cf-Access-Authenticated-User-Email")) return bad("Not signed in", 401);
  if (!env.EDITS_DB) return bad("Edit storage not configured", 503);
  let rows;
  try {
    rows = (await env.EDITS_DB.prepare("SELECT id, ts, editor, type, project_key, fields_json FROM edits ORDER BY seq").all()).results;
  } catch (e) {
    return bad("Could not read the changes", 502);
  }
  const edits = rows.map((r) => ({ id: r.id, ts: r.ts, editor: r.editor, type: r.type, project_key: r.project_key, fields: JSON.parse(r.fields_json) }));
  return Response.json({ ok: true, edits }, { headers: { "Cache-Control": "no-store" } });
}

// GET /api/health -> {ok:true, edit:true, storage:"ready"|"missing"}. Only exists where Pages Functions run (Cloudflare, behind Access).
// On GitHub Pages this is a 404, and the board keeps its shared edit controls hidden (interest stays device-only).
function healthOnRequestGet({ env }) {
  const storage = env && env.EDITS_DB ? "ready" : "missing";
  return Response.json({ ok: true, edit: true, storage }, { headers: { "Cache-Control": "no-store" } });
}

const notAllowed = () => new Response("Method not allowed", { status: 405 });

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/health") return request.method === "GET" ? healthOnRequestGet({ env }) : notAllowed();
    if (pathname === "/api/edit") return request.method === "POST" ? editOnRequestPost({ request, env }) : notAllowed();
    if (pathname === "/api/edits") return request.method === "GET" ? editOnRequestGet({ request, env }) : notAllowed();
    return env.ASSETS.fetch(request);
  },
};
