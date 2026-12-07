// Copia de seguridad automática: todos los días guarda una foto completa de los datos
// en el store "lote-backups" (se conservan los últimos 30 días).
import { getStore } from "@netlify/blobs";

export const config = { schedule: "@daily" };

const COLS = ["mps", "fos", "clientes", "proveedores", "pedidos", "cobros", "compras", "pagos", "movs", "envs", "users", "log", "ajustes"];
const KEEP = 30;

export default async () => {
  const st = getStore({ name: "lote", consistency: "strong" });
  const bk = getStore({ name: "lote-backups", consistency: "strong" });
  const datos = {};
  for (const c of COLS) {
    const d = await st.get("col/" + c, { type: "json" });
    datos[c] = d ? Object.values(d.items).filter((r) => !r._del).sort((a, b) => a._c - b._c) : [];
  }
  const fecha = new Date().toISOString().slice(0, 10);
  await bk.setJSON("dia/" + fecha, { app: "lote-premium", fecha: new Date().toISOString(), datos });
  const { blobs } = await bk.list({ prefix: "dia/" });
  const viejos = blobs.map((b) => b.key).sort().reverse().slice(KEEP);
  for (const k of viejos) await bk.delete(k);
  console.log(`Backup ${fecha} guardado (${viejos.length} viejos borrados)`);
};
