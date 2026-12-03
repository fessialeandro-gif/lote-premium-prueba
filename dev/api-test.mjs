// Prueba directa de la API (sin navegador)
const B = process.env.BASE || "http://localhost:8888";
const call = async (p, body, tok) => {
  const r = await fetch(B + "/api/" + p, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(tok ? { authorization: "Bearer " + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json() };
};
const ok = (c, m) => { console.log((c ? "OK  " : "FAIL") + " " + m); if (!c) process.exitCode = 1; };

let r = await call("status"); ok(r.j.hasUsers === false, "status sin usuarios");
r = await call("setup", { nombre: "Marcos Pérez", usuario: "Marcos", password: "1234" }); ok(r.s === 200 && r.j.code && r.j.token, "setup admin");
const adm = r.j.token, code = r.j.code, epoch = r.j.epoch;
r = await call("setup", { nombre: "X", usuario: "x", password: "1234" }); ok(r.s === 409, "setup bloqueado si ya hay admin");
r = await call("login", { usuario: "marcos", password: "mal" }); ok(r.s === 401, "login con clave mala");
r = await call("login", { usuario: "marcos", password: "1234" }); ok(r.s === 200 && r.j.user.rol === "admin" && !r.j.user.hash, "login ok, sin hash");
r = await call("pull", { since: {}, epoch: null }, adm); ok(r.j.full && r.j.cols.users?.length === 1 && !r.j.cols.users[0].hash, "pull completo");
const since = r.j.revs;
r = await call("users", { nombre: "Ana Op", usuario: "ana", rol: "oper", password: "abcd" }, adm); ok(r.s === 200, "crear operador");
r = await call("users", { nombre: "Ana 2", usuario: "ANA", rol: "oper", password: "abcd" }, adm); ok(r.s === 409, "usuario duplicado rechazado");
r = await call("login", { usuario: "ana", password: "abcd" }); const op = r.j.token; ok(!!op, "login operador");
// dos equipos crean pedido #5 a la vez
r = await call("sync", { epoch, cols: { pedidos: { up: [{ id: "p1", nro: 5, kg: 10 }], del: [] } } }, adm); ok(r.s === 200 && r.j.cols.pedidos.rev === 1, "pedido 1");
r = await call("sync", { epoch, cols: { pedidos: { up: [{ id: "p2", nro: 5, kg: 20 }], del: [] } } }, op); ok(r.j.cols.pedidos.fixed[0]?.nro === 6, "pedido duplicado renumerado a 6");
r = await call("sync", { epoch, cols: { ajustes: { up: [{ id: "cfg", v: { iva: 99 } }], del: [] } } }, op); ok(r.j.cols.ajustes.fixed[0]?._del === 1, "operador no puede tocar ajustes");
r = await call("sync", { epoch, cols: { users: { up: [{ id: "zz", nombre: "hack", usuario: "hack", rol: "admin" }], del: [] } } }, op); ok(r.j.cols.users.fixed.length === 1, "operador no crea usuarios");
r = await call("pull", { since, epoch }, op); ok(r.j.cols.pedidos?.length === 2 && !r.j.cols.ajustes, "pull incremental");
const s2 = r.j.revs;
r = await call("sync", { epoch, cols: { pedidos: { up: [], del: ["p1"] } } }, adm);
r = await call("pull", { since: s2, epoch }, op); ok(r.j.cols.pedidos?.[0]?._del === 1, "borrado llega como tombstone");
r = await call("password", { current: "abcd", password: "nueva" }, op); ok(r.s === 200, "operador cambia su clave");
r = await call("login", { usuario: "ana", password: "nueva" }); ok(r.s === 200, "login con clave nueva");
r = await call("recover", { usuario: "marcos", code, password: "9999" }); ok(r.s === 200, "recuperación con código");
r = await call("pull", { since: {} }, "basura.token"); ok(r.s === 401, "token inválido rechazado");
// concurrencia: 15 escrituras en paralelo sobre la misma colección
await Promise.all(Array.from({ length: 15 }, (_, i) => call("sync", { epoch, cols: { movs: { up: [{ id: "m" + i, cant: i }], del: [] } } }, adm)));
r = await call("pull", { since: {}, epoch }, adm); ok(r.j.cols.movs?.length === 15, "15 escrituras simultáneas sin perder ninguna (" + r.j.cols.movs?.length + ")");
await fetch(B + "/__backup"); r = await call("backups", null, adm); ok(r.j.list?.length === 1, "backup diario");
r = await call("backup?key=" + encodeURIComponent(r.j.list[0]), null, adm); ok(r.j.datos?.movs?.length === 15 && !r.j.datos.users[0].hash, "descargar backup diario");
