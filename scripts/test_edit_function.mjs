// Tests functions/api/edit.js + health.js and the generated cloudflare/_worker.js against a mock D1 binding (node:sqlite).
// Nothing touches the real database.
import { DatabaseSync } from "node:sqlite";
import * as editFn from "../functions/api/edit.js";
import * as healthFn from "../functions/api/health.js";
import worker from "../cloudflare/_worker.js";

let failures = 0;
const check = (label, cond, extra = "") => { console.log((cond ? "ok   " : "FAIL ") + label + (extra ? " | " + extra : "")); if (!cond) failures++; };

function mockD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE edits (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL,
    editor TEXT NOT NULL, type TEXT NOT NULL, project_key TEXT NOT NULL, fields_json TEXT NOT NULL)`);
  db.exec(`CREATE TRIGGER edits_no_update BEFORE UPDATE ON edits BEGIN SELECT RAISE(ABORT, 'edits are append-only'); END`);
  db.exec(`CREATE TRIGGER edits_no_delete BEFORE DELETE ON edits BEGIN SELECT RAISE(ABORT, 'edits are append-only'); END`);
  return {
    db,
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a; return st; },
        async run() { db.prepare(sql).run(...args); return { success: true }; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
      };
      return st;
    },
  };
}

const EDITS_DB = mockD1();
const env = { EDITS_DB, ASSETS: { fetch: async () => new Response("asset") } };
const req = (method, path, body, email) => new Request("https://x" + path, {
  method, headers: Object.assign({ "content-type": "application/json" }, email ? { "Cf-Access-Authenticated-User-Email": email } : {}),
  body: body === undefined ? undefined : JSON.stringify(body),
});
const call = async (method, path, body, email, e = env) => {
  const res = await worker.fetch(req(method, path, body, email), e);
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
};
const MARK = "mark.reed@happecommercial.com", SCOTT = "scott.swacker@happecommercial.com", TIM = "tim.mcdonald@happecommercial.com";

// health
let r = await call("GET", "/api/health");
check("health with D1 reports storage ready", r.status === 200 && r.json.ok && r.json.storage === "ready", r.text);
r = await call("GET", "/api/health", undefined, undefined, { ASSETS: env.ASSETS });
check("health without D1 reports storage missing", r.status === 200 && r.json.storage === "missing", r.text);

// auth + validation
r = await call("POST", "/api/edit", { type: "interest", project_key: "A", fields: { interest: "Pass" } });
check("POST without Access header -> 401", r.status === 401);
r = await call("POST", "/api/edit", { type: "interest", project_key: "A", fields: { interest: "Maybe" } }, MARK);
check("invalid interest -> 400", r.status === 400);
r = await call("POST", "/api/edit", { type: "milestone", project_key: "A", fields: { label: "x", date: "2026-12-18", price: 1 } }, MARK);
check("unexpected field -> 400", r.status === 400);
r = await call("POST", "/api/edit", { type: "add_job", project_key: "New", fields: { title: "New", source: "Organic", link: "javascript:alert(1)" } }, MARK);
check("bad link -> 400", r.status === 400);
r = await call("POST", "/api/edit", { type: "todo_add", project_key: "T", fields: { title: "T", assignee: "Jake" } }, MARK);
check("bad assignee -> 400", r.status === 400);
r = await call("POST", "/api/edit", { type: "todo_comment", project_key: "t-1", fields: { text: "x", author: "Mark" } }, SCOTT);
check("client-sent author rejected -> 400", r.status === 400);
r = await call("POST", "/api/edit", { type: "interest", project_key: "A", fields: { interest: "Pass" } }, MARK, { ASSETS: env.ASSETS });
check("no D1 binding -> 503", r.status === 503, r.text);
check("nothing stored by rejected requests", EDITS_DB.db.prepare("SELECT COUNT(*) n FROM edits").get().n === 0);

// valid inserts
const posts = [
  ["interest", "Vista Drive Quiznos TI", { interest: "Potential" }, MARK, "Mark"],
  ["milestone", "Arcadia Building Level 3 Tenant Improvement", { label: "Sub pricing due", date: "2026-12-20" }, SCOTT, "Scott"],
  ["add_job", "New Job", { title: "New Job", source: "Dodge Direct", bid_date: "2027-01-05" }, MARK, "Mark"],
  ["todo_add", "Call subs", { title: "Call subs", assignee: "Tim" }, MARK, "Mark"],
  ["todo_toggle", "t-2026-12-15-01", { done: true }, TIM, "Tim"],
  ["todo_comment", "t-2026-12-15-01", { text: "Reviewed." }, SCOTT, "Scott"],
];
for (const [type, key, fields, email, want] of posts) {
  r = await call("POST", "/api/edit", { type, project_key: key, fields }, email);
  check(`insert ${type} by ${want}`, r.status === 200 && r.json.ok && r.json.edit.editor === want && r.json.edit.type === type, JSON.stringify(r.json));
}
const n = EDITS_DB.db.prepare("SELECT COUNT(*) n FROM edits").get().n;
check("6 rows stored", n === 6, String(n));

// read back
r = await call("GET", "/api/edits", undefined, MARK);
check("GET /api/edits returns all rows oldest first", r.status === 200 && r.json.edits.length === 6 && r.json.edits.map(e => e.type).join() === posts.map(p => p[0]).join(), r.text.slice(0, 200));
check("stored fields parsed", r.json.edits[2].fields.bid_date === "2027-01-05");
r = await call("GET", "/api/edits");
check("GET /api/edits without Access header -> 401", r.status === 401);
r = await call("GET", "/api/edit", undefined, MARK);
check("GET /api/edit -> 405", r.status === 405);
r = await call("POST", "/api/edits", {}, MARK);
check("POST /api/edits -> 405", r.status === 405);
r = await call("GET", "/index.html");
check("other paths served from assets", r.text === "asset");

// append-only guards in the database
let blocked = 0;
try { EDITS_DB.db.exec("UPDATE edits SET editor = 'x'"); } catch { blocked++; }
try { EDITS_DB.db.exec("DELETE FROM edits"); } catch { blocked++; }
check("database rejects UPDATE and DELETE on edits", blocked === 2);

// direct function exports still behave (Pages file routing shape)
const res = await editFn.onRequestPost({ request: req("POST", "/api/edit", { type: "todo_comment", project_key: "t-1", fields: { text: "Hi" } }, "Scott.Swacker@happecommercial.com"), env });
check("edit.js export works directly", res.status === 200);
const h = await healthFn.onRequestGet({ env });
check("health.js export works directly", (await h.json()).storage === "ready");

console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
