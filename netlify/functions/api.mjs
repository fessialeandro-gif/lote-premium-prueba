// Lote Premium · API en la nube (Netlify Functions + Netlify Blobs)
// Todo el estado vive en el store "lote". Cada colección es un blob con
// { rev, n, items:{ id:{...registro, _r, _c} } }. _r = revisión en la que cambió,
// _c = orden de creación. Los borrados quedan como { id, _del:1, _r, _c }.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const config = { path: "/api/*" };

const COLS = ["mps", "fos", "clientes", "proveedores", "pedidos", "cobros", "compras", "pagos", "movs", "envs", "users", "log", "ajustes"];
const LOG_MAX = 4000;
const TOKEN_DAYS = 30;
const PRIVATE_USER_FIELDS = ["hash", "salt"];

// Producción usa los datos reales ("lote"). Las versiones de prueba (branch deploy / deploy preview)
// usan otro lugar ("lote-prueba"), así probar cambios nunca toca los datos del cliente.
let STORE = "lote";
const store = () => getStore({ name: STORE, consistency: "strong" });
const bkStore = () => getStore({ name: STORE + "-backups", consistency: "strong" });

/* ---------- utilidades ---------- */
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const fail = (status, error) => json({ error }, status);
const sha256hex = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex");
// Mismo algoritmo que la versión local, así las contraseñas de un backup siguen sirviendo.
function hashPw(pw, salt) { let h = salt + "|" + pw; for (let i = 0; i < 1500; i++) h = sha256hex(h + salt); return h; }
const newSalt = () => crypto.randomBytes(12).toString("base64url");
const normU = (t) => String(t || "").trim().toLowerCase().replace(/\s+/g, "");
const normCode = (t) => String(t || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const nowISO = () => new Date().toISOString();
const newId = () => crypto.randomBytes(6).toString("base64url").replace(/[-_]/g, "x").slice(0, 7).toLowerCase();
function genCode() { const c = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let s = ""; for (let i = 0; i < 12; i++) { s += c[crypto.randomInt(c.length)]; if (i % 4 === 3 && i < 11) s += "-"; } return s; }
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const strip = (r) => { const o = { ...r }; delete o._r; delete o._c; return o; };
const publicUser = (u) => { const o = strip(u); PRIVATE_USER_FIELDS.forEach((k) => delete o[k]); return o; };

/* ---------- blobs ---------- */
async function readCol(st, c) {
  const r = await st.getWithMetadata("col/" + c, { type: "json" });
  return { data: r?.data || { rev: 0, n: 0, items: {} }, etag: r?.etag || null };
}
async function writeCas(st, key, data, etag) {
  const res = etag ? await st.setJSON(key, data, { onlyIfMatch: etag }) : await st.setJSON(key, data, { onlyIfNew: true });
  return res?.modified !== false;
}
async function readMeta(st) {
  const r = await st.getWithMetadata("meta", { type: "json" });
  return { data: r?.data || null, etag: r?.etag || null };
}
async function ensureMeta(st) {
  for (let i = 0; i < 6; i++) {
    const { data, etag } = await readMeta(st);
    if (data) return data;
    const m = { epoch: newId() + newId(), revs: {}, creado: nowISO() };
    if (await writeCas(st, "meta", m, null)) return m;
  }
  throw new Error("meta");
}
async function bumpMeta(st, revs) {
  for (let i = 0; i < 8; i++) {
    const { data, etag } = await readMeta(st);
    const m = data || { epoch: newId() + newId(), revs: {}, creado: nowISO() };
    let changed = !data;
    for (const [c, r] of Object.entries(revs)) if ((m.revs[c] || 0) < r) { m.revs[c] = r; changed = true; }
    if (!changed) return m;
    if (await writeCas(st, "meta", m, etag)) return m;
  }
}
async function secret(st) {
  if (process.env.LOTE_SECRET) return process.env.LOTE_SECRET;
  for (let i = 0; i < 4; i++) {
    const s = await st.get("secret", { type: "text" });
    if (s) return s;
    await st.set("secret", crypto.randomBytes(32).toString("hex"), { onlyIfNew: true });
  }
  return st.get("secret", { type: "text" });
}

/* ---------- tokens ---------- */
async function signToken(st, uid) {
  const body = Buffer.from(JSON.stringify({ u: uid, e: Date.now() + TOKEN_DAYS * 864e5 })).toString("base64url");
  const sig = crypto.createHmac("sha256", await secret(st)).update(body).digest("base64url");
  return body + "." + sig;
}
async function auth(st, req) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const [body, sig] = t.split(".");
  if (!body || !sig) return null;
  const good = crypto.createHmac("sha256", await secret(st)).update(body).digest("base64url");
  if (!safeEq(sig, good)) return null;
  let p; try { p = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
  if (!p || p.e < Date.now()) return null;
  const { data } = await readCol(st, "users");
  const u = data.items[p.u];
  if (!u || u._del || u.activo === false) return null;
  return u;
}

/* ---------- aplicar cambios a una colección (escritura condicional con reintento) ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n, l) => String(n).padStart(l, "0");
const numOf = (s) => { const m = String(s || "").match(/(\d+)\s*$/); return m ? +m[1] : 0; };

function fixUniques(c, items, touched, fixed) {
  const uniq = (field, fmt) => {
    const seen = new Map();
    let max = 0;
    for (const r of Object.values(items)) if (!r._del && r[field] != null && r[field] !== "") max = Math.max(max, numOf(r[field]));
    // primero los registros que no se tocaron conservan su número
    const order = Object.values(items).filter((r) => !r._del && r[field] != null && r[field] !== "")
      .sort((a, b) => (touched.has(a.id) - touched.has(b.id)) || (a._c - b._c));
    for (const r of order) {
      const k = String(r[field]);
      if (seen.has(k) && touched.has(r.id)) { r[field] = fmt(++max); fixed.add(r.id); }
      seen.set(String(r[field]), r.id);
    }
  };
  if (c === "pedidos") { uniq("nro", (n) => n); uniq("remitoNro", (n) => "0001-" + pad(n, 8)); uniq("facturaNro", (n) => "0001-" + pad(n, 8)); }
  if (c === "compras") uniq("nro", (n) => "C-" + pad(n, 5));
}

async function applyCol(st, c, up, del, user, extra = {}) {
  const isAdmin = user && user.rol === "admin";
  for (let attempt = 0; attempt < 30; attempt++) {
    if (attempt) await sleep(15 + Math.random() * 40 * Math.min(attempt, 6));
    const { data, etag } = await readCol(st, c);
    const prev = data.rev;
    const rev = prev + 1;
    const items = data.items;
    const touched = new Set(), fixed = new Set(), rejected = new Set();
    let changed = false;

    for (const id of del) {
      const cur = items[id];
      if (!cur || cur._del) continue;
      if (c === "ajustes" && !isAdmin) { rejected.add(id); continue; }
      if (c === "users" && !isAdmin && !extra.system) { rejected.add(id); continue; }
      items[id] = { id, _del: 1, _r: rev, _c: cur._c };
      changed = true;
    }
    for (const raw of up) {
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id || raw.id.length > 64) continue;
      const id = raw.id;
      const cur = items[id] && !items[id]._del ? items[id] : null;
      let rec = strip(raw);
      delete rec._del;
      if (c === "ajustes" && !isAdmin && id !== "seq") { rejected.add(id); continue; }
      if (c === "users") {
        if (!isAdmin && !extra.system) {
          // un operador solo puede tocar preferencias propias
          if (!cur || id !== user.id) { rejected.add(id); continue; }
          rec = { ...cur, hideHelp: !!raw.hideHelp };
        } else {
          rec.usuario = normU(rec.usuario);
          if (!(rec.hash && rec.salt)) { PRIVATE_USER_FIELDS.forEach((k) => { if (cur && cur[k]) rec[k] = cur[k]; else delete rec[k]; }); }
          if (cur && cur.ultimo && !extra.system) rec.ultimo = cur.ultimo;
        }
        rec = strip(rec);
      }
      const _c = items[id] ? items[id]._c : ++data.n;
      items[id] = { ...rec, _r: rev, _c };
      touched.add(id);
      changed = true;
    }

    if (c === "users") {
      const live = Object.values(items).filter((u) => !u._del);
      const seen = new Map();
      for (const u of live.sort((a, b) => touched.has(a.id) - touched.has(b.id))) {
        if (seen.has(u.usuario) && touched.has(u.id)) { return { error: `Ya existe el usuario "${u.usuario}".` }; }
        seen.set(u.usuario, u.id);
      }
      if (live.length && !live.some((u) => u.rol === "admin" && u.activo !== false)) return { error: "Tiene que quedar al menos un administrador activo." };
    }
    fixUniques(c, items, touched, fixed);
    if (c === "log") {
      const live = Object.values(items).filter((r) => !r._del);
      if (live.length > LOG_MAX) live.sort((a, b) => a._c - b._c).slice(0, live.length - LOG_MAX).forEach((r) => delete items[r.id]);
    }
    if (!changed) return { prev, rev: prev, fixed: [...rejected].map((id) => items[id] ? out(c, items[id]) : { id, _del: 1 }) };
    data.rev = rev;
    if (await writeCas(st, "col/" + c, data, etag)) {
      const back = [...new Set([...fixed, ...rejected])].map((id) => items[id] ? out(c, items[id]) : { id, _del: 1 });
      return { prev, rev, fixed: back };
    }
  }
  return { error: "Mucha actividad al mismo tiempo. Reintentá en unos segundos." };
}
const out = (c, r) => (r._del ? { id: r.id, _del: 1, _r: r._r, _c: r._c } : c === "users" ? { ...publicUser(r), _r: r._r, _c: r._c } : r);

/* ---------- handlers ---------- */
async function status(st) {
  const { data } = await readCol(st, "users");
  const has = Object.values(data.items).some((u) => !u._del);
  const { data: aj } = await readCol(st, "ajustes");
  const marca = aj.items.cfg?.v?.empresa?.marca || aj.items.cfg?.v?.empresa?.nombre || "";
  return json({ ok: true, hasUsers: has, marca });
}

async function setup(st, b) {
  const nombre = String(b.nombre || "").trim(), usuario = normU(b.usuario), pw = String(b.password || "");
  if (!nombre || !usuario || pw.length < 4) return fail(400, "Completá nombre, usuario y una contraseña de al menos 4 caracteres.");
  const { data } = await readCol(st, "users");
  if (Object.values(data.items).some((u) => !u._del)) return fail(409, "El sistema ya tiene un administrador. Ingresá con tu usuario.");
  const salt = newSalt();
  const u = { id: newId(), nombre, usuario, rol: "admin", activo: true, creado: nowISO(), ultimo: nowISO(), salt, hash: hashPw(pw, salt) };
  const r = await applyCol(st, "users", [u], [], null, { system: true });
  if (r.error) return fail(409, r.error);
  const code = genCode();
  const rs = newSalt();
  await st.setJSON("rec", { salt: rs, hash: hashPw(normCode(code), rs) });
  const meta = await bumpMeta(st, { users: r.rev });
  return json({ token: await signToken(st, u.id), user: publicUser(u), code, epoch: meta.epoch });
}

async function login(st, b) {
  const usuario = normU(b.usuario), pw = String(b.password || "");
  const lockKey = "lock/" + crypto.createHash("sha1").update(usuario).digest("hex");
  const lock = (await st.get(lockKey, { type: "json" })) || { n: 0, until: 0 };
  if (lock.until > Date.now()) return fail(429, `Demasiados intentos fallidos. Esperá ${Math.ceil((lock.until - Date.now()) / 1000)} segundos.`);
  const { data } = await readCol(st, "users");
  const u = Object.values(data.items).find((x) => !x._del && x.usuario === usuario);
  if (!u || !u.hash || !safeEq(u.hash, hashPw(pw, u.salt))) {
    lock.n++; if (lock.n >= 5) { lock.until = Date.now() + 30000; lock.n = 0; }
    await st.setJSON(lockKey, lock);
    return fail(401, "Usuario o contraseña incorrectos.");
  }
  if (u.activo === false) return fail(403, "Este usuario está desactivado. Hablá con el administrador.");
  if (lock.n) await st.delete(lockKey);
  const r = await applyCol(st, "users", [{ ...u, ultimo: nowISO() }], [], null, { system: true });
  const meta = await bumpMeta(st, { users: r.rev || 0 });
  return json({ token: await signToken(st, u.id), user: publicUser(u), epoch: meta.epoch });
}

async function recover(st, b) {
  const usuario = normU(b.usuario), code = normCode(b.code), pw = String(b.password || "");
  const { data } = await readCol(st, "users");
  const u = Object.values(data.items).find((x) => !x._del && x.usuario === usuario && x.rol === "admin");
  if (!u) return fail(404, "Ese usuario no existe o no es administrador.");
  const lockKey = "lock/rec";
  const lock = (await st.get(lockKey, { type: "json" })) || { n: 0, until: 0 };
  if (lock.until > Date.now()) return fail(429, `Demasiados intentos. Esperá ${Math.ceil((lock.until - Date.now()) / 1000)} segundos.`);
  const rec = await st.get("rec", { type: "json" });
  if (!rec || !safeEq(rec.hash, hashPw(code, rec.salt))) {
    lock.n++; if (lock.n >= 5) { lock.until = Date.now() + 60000; lock.n = 0; }
    await st.setJSON(lockKey, lock);
    return fail(401, "El código de recuperación no es correcto.");
  }
  if (pw.length < 4) return fail(400, "La contraseña nueva tiene que tener al menos 4 caracteres.");
  const salt = newSalt();
  const r = await applyCol(st, "users", [{ ...u, salt, hash: hashPw(pw, salt), activo: true, ultimo: nowISO() }], [], null, { system: true });
  if (r.error) return fail(409, r.error);
  const meta = await bumpMeta(st, { users: r.rev });
  return json({ token: await signToken(st, u.id), user: publicUser({ ...u, activo: true }), epoch: meta.epoch });
}

async function pull(st, b) {
  const meta = await ensureMeta(st);
  let since = b.since && typeof b.since === "object" ? b.since : {};
  const full = b.epoch !== meta.epoch;
  if (full) since = {};
  const cols = {}, revs = {};
  for (const c of COLS) {
    const s = +since[c] || 0;
    const known = meta.revs[c] || 0;
    if (!full && known <= s) { revs[c] = s; continue; }
    const { data } = await readCol(st, c);
    revs[c] = data.rev;
    if (data.rev <= s) continue;
    const list = Object.values(data.items).filter((r) => r._r > s && !(s === 0 && r._del)).sort((a, b) => a._c - b._c).map((r) => out(c, r));
    if (list.length) cols[c] = list;
  }
  return json({ epoch: meta.epoch, full, revs, cols });
}

async function sync(st, b, user) {
  const meta = await ensureMeta(st);
  if (b.epoch && b.epoch !== meta.epoch) return fail(409, "reset");
  const res = {}, revs = {};
  for (const [c, ch] of Object.entries(b.cols || {})) {
    if (!COLS.includes(c)) continue;
    const r = await applyCol(st, c, Array.isArray(ch.up) ? ch.up : [], Array.isArray(ch.del) ? ch.del : [], user);
    if (r.error) return fail(409, r.error);
    res[c] = { prev: r.prev, rev: r.rev, fixed: r.fixed };
    revs[c] = r.rev;
  }
  await bumpMeta(st, revs);
  return json({ ok: true, cols: res });
}

async function password(st, b, user) {
  const pw = String(b.password || "");
  const id = b.id || user.id;
  const own = id === user.id;
  if (!own && user.rol !== "admin") return fail(403, "Solo el administrador puede cambiar contraseñas de otros.");
  if (pw.length < 4) return fail(400, "La contraseña tiene que tener al menos 4 caracteres.");
  const { data } = await readCol(st, "users");
  const u = data.items[id];
  if (!u || u._del) return fail(404, "No existe ese usuario.");
  if (own && !safeEq(u.hash || "", hashPw(String(b.current || ""), u.salt || ""))) return fail(401, "La contraseña actual no es correcta.");
  const salt = newSalt();
  const r = await applyCol(st, "users", [{ ...u, salt, hash: hashPw(pw, salt) }], [], null, { system: true });
  if (r.error) return fail(409, r.error);
  await bumpMeta(st, { users: r.rev });
  return json({ ok: true });
}

async function newUser(st, b, user) {
  if (user.rol !== "admin") return fail(403, "Solo el administrador crea usuarios.");
  const nombre = String(b.nombre || "").trim(), usuario = normU(b.usuario), rol = b.rol === "admin" ? "admin" : "oper", pw = String(b.password || "");
  if (!nombre || !usuario) return fail(400, "Completá nombre y usuario.");
  if (pw.length < 4) return fail(400, "La contraseña tiene que tener al menos 4 caracteres.");
  const salt = newSalt();
  const u = { id: b.id && /^[a-z0-9]{4,20}$/i.test(b.id) ? b.id : newId(), nombre, usuario, rol, activo: true, creado: nowISO(), salt, hash: hashPw(pw, salt) };
  const r = await applyCol(st, "users", [u], [], user);
  if (r.error) return fail(409, r.error);
  await bumpMeta(st, { users: r.rev });
  return json({ ok: true, user: publicUser(u) });
}

async function recCode(st, user) {
  if (user.rol !== "admin") return fail(403, "Solo el administrador.");
  const code = genCode(), salt = newSalt();
  await st.setJSON("rec", { salt, hash: hashPw(normCode(code), salt) });
  return json({ code });
}

async function backups(st, user) {
  if (user.rol !== "admin") return fail(403, "Solo el administrador.");
  const bk = bkStore();
  const { blobs } = await bk.list();
  return json({ list: blobs.map((b) => b.key).filter((k) => k.startsWith("dia/")).sort().reverse() });
}

// Descarga una copia automática en el mismo formato que el botón "Descargar backup".
async function backupGet(st, user, key) {
  if (user.rol !== "admin") return fail(403, "Solo el administrador.");
  if (!/^dia\/\d{4}-\d{2}-\d{2}$/.test(key || "")) return fail(400, "Copia inválida.");
  const bk = bkStore();
  const d = await bk.get(key, { type: "json" });
  if (!d) return fail(404, "No existe esa copia.");
  const S = {};
  for (const [c, list] of Object.entries(d.datos)) {
    if (c === "ajustes") { for (const r of list) if (r.id === "cfg" || r.id === "seq") S[r.id] = r.v; continue; }
    const arr = list.map((r) => (c === "users" ? publicUser(r) : strip(r)));
    S[c] = c === "movs" || c === "log" ? arr.reverse() : arr;
  }
  return json({ app: "lote", version: 1, fecha: d.fecha, datos: S });
}

// Quién está trabajando en qué (pedido o fórmula). Cada equipo avisa cada ~20 s mientras tiene algo abierto.
const PRES_TTL = 45000;
async function presence(st, b, user) {
  const key = typeof b.key === "string" && /^[pf]:[\w-]{1,64}$/.test(b.key) ? b.key : null;
  const dev = /^[a-z0-9]{4,16}$/.test(b.dev || "") ? b.dev : "x";
  const mine = "pres/" + user.id + "." + dev;
  await st.setJSON(mine, { key, nombre: user.nombre, t: Date.now() });
  const { blobs } = await st.list({ prefix: "pres/" });
  const list = [];
  for (const bl of blobs) {
    if (bl.key === mine) continue;
    const d = await st.get(bl.key, { type: "json" }).catch(() => null);
    if (d && d.key && Date.now() - d.t < PRES_TTL) list.push({ nombre: d.nombre, key: d.key });
    else if (d && Date.now() - d.t > 864e5) await st.delete(bl.key).catch(() => {});
  }
  return json({ list });
}

export default async (req, context) => {
  try {
    const ctx = context?.deploy?.context;
    STORE = ctx === "deploy-preview" || ctx === "branch-deploy" ? "lote-prueba" : "lote";
    const st = store();
    const url = new URL(req.url);
    const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
    const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    if (route === "status") return await status(st);
    if (route === "setup" && req.method === "POST") return await setup(st, b);
    if (route === "login" && req.method === "POST") return await login(st, b);
    if (route === "recover" && req.method === "POST") return await recover(st, b);
    const user = await auth(st, req);
    if (!user) return fail(401, "sesion");
    if (route === "me") return json({ user: publicUser(user) });
    if (route === "pull" && req.method === "POST") return await pull(st, b);
    if (route === "sync" && req.method === "POST") return await sync(st, b, user);
    if (route === "password" && req.method === "POST") return await password(st, b, user);
    if (route === "users" && req.method === "POST") return await newUser(st, b, user);
    if (route === "reccode" && req.method === "POST") return await recCode(st, user);
    if (route === "presence" && req.method === "POST") return await presence(st, b, user);
    if (route === "backups") return await backups(st, user);
    if (route === "backup") return await backupGet(st, user, url.searchParams.get("key"));
    return fail(404, "No existe");
  } catch (e) {
    console.error(e);
    return fail(500, "Error del servidor. Probá de nuevo en un momento.");
  }
};
