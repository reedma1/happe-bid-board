#!/usr/bin/env python3
"""Regenerate cloudflare/_worker.js (wraps functions/api/*.js unchanged) and cloudflare/deploy_code.js
(the Cloudflare `execute` payload that uploads publish/ to Pages project happe-bid-board).
The payload refuses to upload unless the Access app 'Happe Bid Board' covers both pages.dev hosts."""
import base64, json, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE / "tools" / "py"))
import blake3

edit = (ROOT / "functions/api/edit.js").read_text()
health = (ROOT / "functions/api/health.js").read_text()
assert edit.count("export async function onRequestPost") == 1 and edit.count("export async function onRequestGet") == 1 and health.count("export function onRequestGet") == 1
worker = ("// GENERATED from functions/api/edit.js and functions/api/health.js (unchanged) for a Pages direct upload in advanced mode.\n"
          "// Do not edit by hand. Regenerate with cloudflare/make_deploy.py.\n\n"
          + edit.replace("export async function onRequestPost", "async function editOnRequestPost")
          .replace("export async function onRequestGet", "async function editOnRequestGet")
          + "\n" + health.replace("export function onRequestGet", "function healthOnRequestGet")
          + '''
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
''')
(HERE / "_worker.js").write_text(worker)

TYPES = {"html": "text/html", "js": "application/javascript", "css": "text/css", "json": "application/json", "png": "image/png"}
assets, manifest = [], {}
for f in ["index.html", "app.js", "styles.css", "data/board-data.json", "data/bid-packages.json", "assets/logo.png"]:
    b64 = base64.b64encode((ROOT / "publish" / f).read_bytes()).decode()
    ext = Path(f).suffix[1:]
    h = blake3.blake3((b64 + ext).encode()).hexdigest()[:32]  # same hash wrangler uses for Pages assets
    assets.append({"key": h, "value": b64, "metadata": {"contentType": TYPES[ext]}, "base64": True})
    manifest["/" + f] = h

code = ("async () => {\n"
        f"  const assets = {json.dumps(assets)};\n  const manifest = {json.dumps(manifest)};\n  const worker = {json.dumps(worker)};\n"
        + (HERE / "deploy_body.js").read_text() + "}\n")
(HERE / "deploy_code.js").write_text(code)
print("wrote _worker.js and deploy_code.js;", json.dumps(manifest))
