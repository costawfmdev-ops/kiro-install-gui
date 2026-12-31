// Cruza as ofertas do Xbox com a Steam, sem chave de API, e mantém data/steam.json (incremental e retomável):
//  - store.steampowered.com/api/storesearch  -> appid do jogo e metascore
//  - steamspy.com/api.php?request=appdetails -> avaliações positivas/negativas, tempo médio/mediano de jogo, donos
//  - store.steampowered.com/api/appdetails   -> preço em R$ (em lote, atualizado a cada execução)
// Variáveis: BUDGET (jogos novos por execução, padrão 250), MIN_RATINGS (padrão 200), SLEEP_MS (padrão 1100).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { core, sameGameBase } from "./lib.mjs";

const BUDGET = +process.env.BUDGET || 250, MIN_RATINGS = +process.env.MIN_RATINGS || 200, SLEEP = +process.env.SLEEP_MS || 1100;
const OUT = new URL("../data/steam.json", import.meta.url);
const DAY = 864e5, today = new Date().toISOString().slice(0, 10);
const UA = { "User-Agent": "xbox-ofertas/1.0 (https://github.com/costawfmdev-ops/kiro-install-gui)" };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async (url, tries = 2) => {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (r.status === 429) throw new Error("429 limite de requisições");
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) { if (i >= tries) throw e; await sleep(3000 * i); }
  }
};

let db = { version: 1, items: {} };
try { db = JSON.parse(await readFile(OUT, "utf8")); } catch { /* primeira execução */ }
const deals = JSON.parse(await readFile(new URL("../deals.json", import.meta.url), "utf8")).items;

// Candidatos: jogos populares, sem pacotes, ainda não consultados (ou consultas antigas).
const BUNDLE = /bundle|pacote|conjunto|cole[cç][aã]o|collection|trilog|anthology|antologia|pack\b|edi[cç][aã]o do pacote/i;
function stale(e) { return !e || Date.parse(e.upd) < Date.now() - (e.app ? 45 : process.env.RETRY_MISSES ? 0 : 14) * DAY; }
// Títulos-base já resolvidos (qualquer edição conta), para não repetir consultas entre execuções.
const idCore = new Map(deals.map(g => [g.id, core(g.title)]));
const seenCore = new Set();
for (const [id, e] of Object.entries(db.items)) { const k = e.k || idCore.get(id); if (k && !stale(e)) seenCore.add(k); }
// Um representante por título-base: a edição de nome mais curto (a busca da Steam acerta melhor com o nome simples).
const groups = new Map();
for (const g of deals) {
  if (g.ratings < MIN_RATINGS || BUNDLE.test(g.title)) continue;
  const k = core(g.title), cur = groups.get(k);
  if (!cur) groups.set(k, { rep: g, max: g.ratings, anyStale: stale(db.items[g.id]) });
  else {
    cur.max = Math.max(cur.max, g.ratings); cur.anyStale ||= stale(db.items[g.id]);
    if (g.title.length < cur.rep.title.length) cur.rep = g;
  }
}
const todo = [...groups.entries()]
  .filter(([k, v]) => !seenCore.has(k) && (stale(db.items[v.rep.id]) || v.anyStale))
  .sort((a, b) => b[1].max - a[1].max)
  .map(([, v]) => v.rep)
  .slice(0, BUDGET);
console.log(`${todo.length} jogos a consultar (já no cache: ${Object.keys(db.items).length})`);

let found = 0, missed = 0, errors = 0;
for (const g of todo) {
  try {
    const clean = g.title.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
    const want = core(g.title);
    let hit;
    const base = want.replace(/ (premium|gold|ouro|elite|suprema|de luxo|ed lancamento|versao|jogo do ano)$/, "");
    for (const term of new Set([clean, want, base])) {          // 1º título completo, 2º título-base (sem palavras de edição)
      let s = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=br&l=portuguese`);
      if (!(s.items || []).length) { await sleep(3000); s = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=br&l=portuguese`); } // vazio pode ser limite de ritmo
      await sleep(SLEEP / 2);
      hit = (s.items || []).find(i => i.type === "app" && sameGameBase(want, i.name));
      if (hit) break;
    }
    if (!hit) { db.items[g.id] = { upd: today, k: want }; missed++; continue; }
    const e = { app: hit.id, name: hit.name, upd: today, k: want };
    if (hit.metascore) e.meta = +hit.metascore;
    const sp = await get(`https://steamspy.com/api.php?request=appdetails&appid=${hit.id}`);
    await sleep(SLEEP);
    if (sp && sp.name) {
      e.pos = sp.positive || 0; e.neg = sp.negative || 0;
      e.avg = Math.round((sp.average_forever || 0) / 6) / 10;   // minutos -> horas (1 casa)
      e.med = Math.round((sp.median_forever || 0) / 6) / 10;
      e.own = parseInt(String(sp.owners || "0").replace(/,/g, ""), 10) || 0; // limite inferior da faixa de donos
    }
    db.items[g.id] = e; found++;
    if ((found + missed) % 25 === 0) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); console.log(`… ${found + missed}/${todo.length} (casados ${found})`); }
  } catch (err) { errors++; console.log("erro:", g.title, "-", err.message); if (errors >= 8) { console.log("muitos erros; encerrando esta execução"); break; } }
}

// Preços atuais na Steam (BRL), em lotes — só dos jogos casados.
const apps = [...new Set(Object.values(db.items).map(e => e.app).filter(Boolean))];
db.prices = {};
for (let i = 0; i < apps.length; i += 50) {
  try {
    const p = await get(`https://store.steampowered.com/api/appdetails?appids=${apps.slice(i, i + 50).join(",")}&filters=price_overview&cc=br`);
    for (const [id, v] of Object.entries(p)) { const po = v?.data?.price_overview; if (v?.success && po) db.prices[id] = [po.final / 100, po.initial / 100]; }
  } catch (err) { console.log("preços (lote falhou):", err.message); }
  await sleep(1500);
}
db.updated = new Date().toISOString();
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(db));
console.log(`casados ${found}, sem correspondência ${missed}, erros ${errors}; ${apps.length} apps; ${Object.keys(db.prices).length} com preço`);
