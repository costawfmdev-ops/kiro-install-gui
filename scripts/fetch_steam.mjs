// Cruza as ofertas do Xbox com a Steam, sem chave de API, e mantém data/steam.json (incremental e retomável):
//  - store.steampowered.com/api/storesearch  -> appid do jogo e metascore
//  - steamspy.com/api.php?request=appdetails -> avaliações positivas/negativas, tempo médio/mediano de jogo, donos
//  - store.steampowered.com/api/appdetails   -> preço em R$ (em lote, atualizado a cada execução) e ano de lançamento (1 por vez)
// Variáveis: BUDGET (jogos novos por execução, padrão 250), TAGS_BUDGET (renovações por execução, padrão 150),
// REL_BUDGET (anos de lançamento por execução, padrão 100), MIN_RATINGS (padrão 200), SLEEP_MS (padrão 1100),
// DET_BUDGET (idioma, compras no jogo e acesso antecipado, padrão 120), REC_BUDGET (avaliações dos últimos 30 dias, padrão 150),
// RETRY_MISSES=1 (refaz buscas que falharam).
// A busca da loja é a única forma de casar: a 2ª tentativa pelo Wikidata foi removida (o projeto não depende mais dele).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { core, sameGameBase, sameGameLoose, looseCores } from "./lib.mjs";
import { applySpy as applySpyData, parsePrices, parseReleaseYear, parseRecentReviews, parseStoreDetails } from "./parsers.mjs";

const BUDGET = process.env.BUDGET != null ? +process.env.BUDGET : 250, TAGS_BUDGET = process.env.TAGS_BUDGET != null ? +process.env.TAGS_BUDGET : 150, REL_BUDGET = process.env.REL_BUDGET != null ? +process.env.REL_BUDGET : 100, MIN_RATINGS = +process.env.MIN_RATINGS || 200, SLEEP = +process.env.SLEEP_MS || 1100;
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

const applySpy = (e, sp) => applySpyData(e, sp, today);
let db = { version: 1, items: {} };
try { db = JSON.parse(await readFile(OUT, "utf8")); } catch { /* primeira execução */ }
const deals = JSON.parse(await readFile(new URL("../deals.json", import.meta.url), "utf8")).items;

// Candidatos: jogos populares, sem pacotes, ainda não consultados (ou consultas antigas).
const BUNDLE = /bundle|pacote|conjunto|cole[cç][aã]o|collection|trilog|anthology|antologia|pack\b|edi[cç][aã]o do pacote/i;
const titleById = new Map(deals.map(g => [g.id, g.title]));
// Buscas que falharam antes do casamento tolerante (sem e.mv) são refeitas, mas só se o título tem uma forma nova para tentar.
const hasNewForm = id => { const t = titleById.get(id); return !!t && looseCores(t).some(v => v !== core(t)); };
function stale(e, id) { return !e || Date.parse(e.upd) < Date.now() - (e.app ? 45 : process.env.RETRY_MISSES ? 0 : 14) * DAY || (!e.app && !e.mv && id != null && hasNewForm(id)); }
// Títulos-base já resolvidos (qualquer edição conta), para não repetir consultas entre execuções.
const idCore = new Map(deals.map(g => [g.id, core(g.title)]));
const seenCore = new Set();
for (const [id, e] of Object.entries(db.items)) { const k = e.k || idCore.get(id); if (k && !stale(e, id)) seenCore.add(k); }
// Um representante por título-base: a edição de nome mais curto (a busca da Steam acerta melhor com o nome simples).
const groups = new Map();
for (const g of deals) {
  if (g.ratings < MIN_RATINGS || BUNDLE.test(g.title)) continue;
  const k = core(g.title), cur = groups.get(k);
  if (!cur) groups.set(k, { rep: g, max: g.ratings, anyStale: stale(db.items[g.id], g.id) });
  else {
    cur.max = Math.max(cur.max, g.ratings); cur.anyStale ||= stale(db.items[g.id], g.id);
    if (g.title.length < cur.rep.title.length) cur.rep = g;
  }
}
const todo = [...groups.entries()]
  .filter(([k, v]) => !seenCore.has(k) && (stale(db.items[v.rep.id], v.rep.id) || v.anyStale))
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
    const loose = looseCores(g.title).slice(1, 3);                // formas sem rótulo de edição (no máximo 2 buscas extras)
    for (const term of new Set([clean, want, base, ...loose])) {          // 1º título completo, 2º título-base (sem palavras de edição)
      let s = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=br&l=portuguese`);
      if (!(s.items || []).length) { await sleep(3000); s = await get(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&cc=br&l=portuguese`); } // vazio pode ser limite de ritmo
      await sleep(SLEEP / 2);
      hit = (s.items || []).find(i => i.type === "app" && sameGameBase(want, i.name) || sameGameLoose(g.title, i.name));
      if (hit) break;
    }
    if (!hit) { db.items[g.id] = { upd: today, k: want, mv: 2 }; missed++; continue; }
    const e = { app: hit.id, name: hit.name, upd: today, k: want, mv: 2 };
    if (hit.metascore) e.meta = +hit.metascore;
    const sp = await get(`https://steamspy.com/api.php?request=appdetails&appid=${hit.id}`);
    await sleep(SLEEP);
    if (sp && sp.name) applySpy(e, sp);
    db.items[g.id] = e; found++;
    if ((found + missed) % 25 === 0) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); console.log(`… ${found + missed}/${todo.length} (casados ${found})`); }
  } catch (err) { errors++; console.log("erro:", g.title, "-", err.message); if (errors >= 8) { console.log("muitos erros; encerrando esta execução"); break; } }
}

// ---- renovação: entradas sem marcas de modo (tags) ou antigas ----
let refreshed = 0;
const stale2 = Object.entries(db.items).filter(([, e]) => e.app && (!e.tg || !e.tags || Date.parse(e.upd) < Date.now() - 45 * DAY))
  .sort((a, b) => (b[1].pos + b[1].neg || 0) - (a[1].pos + a[1].neg || 0)).slice(0, TAGS_BUDGET);
for (const [id, e] of stale2) {
  try {
    const sp = await get(`https://steamspy.com/api.php?request=appdetails&appid=${e.app}`); await sleep(SLEEP);
    if (sp?.name) { applySpy(e, sp); refreshed++; }
    if (refreshed % 25 === 0) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); console.log(`… renovados ${refreshed}/${stale2.length}`); }
  } catch (err) { errors++; console.log("erro (renovação):", e.name, "-", err.message); if (errors >= 8) break; }
}

// ---- ano de lançamento na Steam (para conferir o casamento com o Xbox) ----
let dated = 0;
const undated = Object.entries(db.items).filter(([, e]) => e.app && e.yr == null)
  .sort((a, b) => (b[1].pos + b[1].neg || 0) - (a[1].pos + a[1].neg || 0)).slice(0, REL_BUDGET);
for (const [, e] of undated) {
  try {
    const p = await get(`https://store.steampowered.com/api/appdetails?appids=${e.app}&filters=release_date&cc=br&l=english`);
    e.yr = parseReleaseYear(p, e.app); dated++;          // 0 = sem data (não tenta de novo)
    await sleep(1500);
    if (dated % 25 === 0) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); console.log(`… anos de lançamento ${dated}/${undated.length}`); }
  } catch (err) { errors++; console.log("erro (ano):", e.name, "-", err.message); if (errors >= 8) break; }
}

// ---- idioma (português do Brasil), compras no jogo e acesso antecipado: 1 chamada por jogo, renovada a cada 90 dias ----
const DET_BUDGET = process.env.DET_BUDGET != null ? +process.env.DET_BUDGET : 120, REC_BUDGET = process.env.REC_BUDGET != null ? +process.env.REC_BUDGET : 150;
let detailed = 0;
const byPop = ([, a], [, b]) => (b.pos + b.neg || 0) - (a.pos + a.neg || 0);
const needDet = Object.entries(db.items).filter(([, e]) => e.app && (!e.det || Date.parse(e.det) < Date.now() - 90 * DAY)).sort(byPop).slice(0, DET_BUDGET);
for (const [, e] of needDet) {
  try {
    const p = await get(`https://store.steampowered.com/api/appdetails?appids=${e.app}&filters=basic,categories,genres&cc=br&l=english`);
    const d = parseStoreDetails(p, e.app);
    e.det = today; if (d) { if (d.pt != null) e.pt = d.pt; e.iap = d.iap ? 1 : 0; e.ea = d.ea ? 1 : 0; detailed++; }
    await sleep(1500);
    if (detailed % 25 === 0) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); }
  } catch (err) { errors++; console.log("erro (detalhes):", e.name, "-", err.message); if (errors >= 8) break; }
}
console.log(`detalhes da loja (idioma, compras, acesso antecipado): ${detailed} de ${needDet.length}`);

// ---- avaliações dos últimos 30 dias (estado atual do jogo). O endpoint pode redirecionar para a loja em alguns ambientes: se os 3 primeiros falharem, para ----
async function getRecent(app) {
  const r = await fetch(`https://store.steampowered.com/appreviews/${app}?json=1&filter=all&day_range=30&language=all&purchase_type=all&num_per_page=0`, { headers: UA, redirect: "manual", signal: AbortSignal.timeout(20000) });
  if (r.status === 429) throw new Error("429 limite de requisições");
  if (!r.ok) return null;                       // 3xx (redirecionamento) ou erro: indisponível
  try { return parseRecentReviews(await r.json()); } catch { return null; }
}
let recent = 0, recentFail = 0;
const needRec = Object.entries(db.items).filter(([, e]) => e.app && (!e.rd || Date.parse(e.rd) < Date.now() - 14 * DAY)).sort(byPop).slice(0, REC_BUDGET);
for (const [, e] of needRec) {
  try {
    const r = await getRecent(e.app);
    if (r) { e.rn = r.rn; e.rr = r.rr; e.rd = today; recent++; recentFail = 0; } else if (++recentFail >= 3 && !recent) { console.log("avaliações recentes indisponíveis neste ambiente; pulando"); break; }
    await sleep(SLEEP);
  } catch (err) { errors++; console.log("erro (recentes):", e.name, "-", err.message); if (errors >= 8) break; }
}
console.log(`avaliações dos últimos 30 dias: ${recent} de ${needRec.length}`);

// Preços atuais na Steam (BRL), em lotes — só dos jogos casados.
const apps = [...new Set(Object.values(db.items).map(e => e.app).filter(Boolean))];
db.prices = {};
for (let i = 0; i < apps.length; i += 50) {
  try {
    const p = await get(`https://store.steampowered.com/api/appdetails?appids=${apps.slice(i, i + 50).join(",")}&filters=price_overview&cc=br`);
    Object.assign(db.prices, parsePrices(p));
  } catch (err) { console.log("preços (lote falhou):", err.message); }
  await sleep(1500);
}
db.updated = new Date().toISOString();
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify(db));
console.log(`casados ${found}, sem correspondência ${missed}, renovados ${refreshed}, anos ${dated}, erros ${errors}; ${apps.length} apps; ${Object.keys(db.prices).length} com preço`);
