// Servidor local de pruebas: sirve public/ y ejecuta la función api.mjs contra un Blobs local.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { BlobsServer } from "@netlify/blobs/server";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PORT = +process.env.PORT || 8888, BPORT = PORT + 1;
const dir = process.env.BLOBS_DIR || path.join(root, ".blobs-local");
const token = "dev-token";
// El servidor local de Blobs no hace atómicas las escrituras condicionales (en Netlify sí lo son).
// Las serializamos acá para que las pruebas de concurrencia se comporten como en producción.
const origPut = BlobsServer.prototype.put;
let q = Promise.resolve();
BlobsServer.prototype.put = function (req) { const run = q.then(() => origPut.call(this, req)); q = run.catch(() => {}); return run; };
const bs = new BlobsServer({ directory: dir, port: BPORT, token });
await bs.start();
const edge = `http://localhost:${BPORT}`;
process.env.NETLIFY_BLOBS_CONTEXT = Buffer.from(JSON.stringify({ siteID: "local-site", token, edgeURL: edge, uncachedEdgeURL: edge })).toString("base64");
const api = (await import(path.join(root, "netlify/functions/api.mjs"))).default;
const backup = (await import(path.join(root, "netlify/functions/backup-diario.mjs"))).default;

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === "/__backup") { await backup(); res.end("ok"); return; }
  if (url.pathname.startsWith("/api/")) {
    if (process.env.OFFLINE_FILE && fs.existsSync(process.env.OFFLINE_FILE)) { req.socket.destroy(); return; }
    const chunks = []; for await (const c of req) chunks.push(c);
    const r = new Request(url, { method: req.method, headers: req.headers, body: req.method === "POST" ? Buffer.concat(chunks) : undefined });
    const out = await api(r);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
    return;
  }
  let f = path.join(root, "public", url.pathname === "/" ? "index.html" : url.pathname);
  if (!f.startsWith(path.join(root, "public")) || !fs.existsSync(f)) f = path.join(root, "public", "index.html");
  res.writeHead(200, { "content-type": f.endsWith(".html") ? "text/html; charset=utf-8" : f.endsWith(".json") || f.endsWith(".webmanifest") ? "application/json" : f.endsWith(".js") ? "text/javascript" : f.endsWith(".svg") ? "image/svg+xml" : "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, () => console.log(`Lote Premium local en http://localhost:${PORT}`));
