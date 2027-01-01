// Notas da Wikipédia para os jogos sem nota do OpenCritic (e uma amostra dos que têm, para calibrar o viés entre fontes).
// Incremental e retomável: data/wikipedia.json. Variáveis: BUDGET (jogos por execução, padrão 400), MIN_RATINGS (padrão 30).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { queryTitle, fetchExact, resolveGame } from "./wikipedia.mjs";
import { buildOcLookup, ocFor } from "./critics.mjs";

const BUDGET = process.env.BUDGET != null ? +process.env.BUDGET : 400, MIN_RATINGS = +process.env.MIN_RATINGS || 30;
const today = new Date().toISOString().slice(0, 10), DAY = 864e5, sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = new URL("../data/wikipedia.json", import.meta.url);
const readJSON = async (u, fb) => { try { return JSON.parse(await readFile(u, "utf8")); } catch { return fb; } };

const db = await readJSON(OUT, { version: 1, items: {} });
const deals = (await readJSON(new URL("../deals.json", import.meta.url), { items: [] })).items.filter(g => !g.pack);
const steam = (await readJSON(new URL("../data/steam.json", import.meta.url), { items: {} })).items;
const steamByK = new Map(Object.values(steam).filter(e => e.app && e.k).map(e => [e.k, e]));
const oc = await readJSON(new URL("../data/opencritic.json", import.meta.url), { items: {} });
const ocIdx = await readJSON(new URL("../data/opencritic-index.json", import.meta.url), { games: {} });
const lookup = buildOcLookup(ocIdx.games, oc.items);

const groups = new Map();
for (const g of deals) { if (g.ratings < MIN_RATINGS) continue; const c = groups.get(g.k); if (!c || g.ratings > c.ratings) groups.set(g.k, g); }
const stale = e => !e || (Date.now() - Date.parse(e.u)) > (e.page ? 60 : 30) * DAY;
const all = [...groups.values()].sort((a, b) => b.ratings - a.ratings);
const lacking = all.filter(g => !ocFor(g, steamByK.get(g.k), lookup) && stale(db.items[g.k]));
const sample = all.filter(g => ocFor(g, steamByK.get(g.k), lookup) && stale(db.items[g.k])).slice(0, 120);     // com OpenCritic: só para calibrar
const todo = [...lacking, ...sample].slice(0, BUDGET);
console.log(`${groups.size} jogos; sem OpenCritic e sem Wikipédia no cache: ${lacking.length}; amostra de calibração: ${sample.length}; a consultar agora: ${todo.length}`);

const gameOf = g => { const st = steamByK.get(g.k); return { names: [...new Set([st?.name, queryTitle(g.title)].filter(Boolean).map(queryTitle))], years: [g.released ? +g.released.slice(0, 4) : null, st?.yr || null] }; };
let found = 0, none = 0;
try {
  for (let i = 0; i < todo.length; i += 40) {
    const batch = todo.slice(i, i + 40), infos = batch.map(gameOf);
    const exact = await fetchExact([...new Set(infos.flatMap(x => x.names))].slice(0, 50).concat([]).filter(Boolean)).catch(() => ({}));
    for (let j = 0; j < batch.length; j++) {
      const g = batch[j], r = await resolveGame(infos[j], undefined, exact).catch(e => { if (/limite/.test(e.message)) throw e; return null; });
      await sleep(200);
      if (r) { db.items[g.k] = { page: r.page, mc: r.mc, oc: r.oc, rec: r.rec, u: today }; found++; } else { db.items[g.k] = { u: today }; none++; }
    }
    await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db));
    console.log(`… ${Math.min(i + 40, todo.length)}/${todo.length} (artigos achados ${found})`);
  }
} catch (e) { console.log("parei:", e.message); }
db.generatedAt = new Date().toISOString();
await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db));
const v = Object.values(db.items);
console.log(`achados ${found}, sem artigo ${none}; no cache: ${v.filter(e => e.page).length} artigos, ${v.filter(e => e.mc != null).length} com Metacritic, ${v.filter(e => e.rec != null).length} com % OpenCritic`);
