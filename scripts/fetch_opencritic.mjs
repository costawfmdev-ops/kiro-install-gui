// Coleta educada das notas do OpenCritic (ver cabeçalho de scripts/opencritic.mjs). Incremental e retomável.
// Variáveis: BUDGET (páginas por execução, padrão 250), MIN_RATINGS (mínimo de avaliações no Xbox, padrão 30),
//            DELAY_MS (intervalo entre páginas, padrão 1500), OPENCRITIC_DIRECT=0 (desliga), DRY_RUN=1 (só mostra o plano).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { core } from "./lib.mjs";
import { OC_BASE, OC_UA, parseRobots, robotsAllows, parseSitemapIndex, parseGameSitemap, crawlPages } from "./opencritic.mjs";
import { buildOcLookup, ocCandidateIds } from "./critics.mjs";

if (process.env.OPENCRITIC_DIRECT === "0") { console.log("OpenCritic direto desligado (OPENCRITIC_DIRECT=0)"); process.exit(0); }
const BUDGET = process.env.BUDGET != null ? +process.env.BUDGET : 250, MIN_RATINGS = +process.env.MIN_RATINGS || 30, DELAY = +process.env.DELAY_MS || 1500;
const today = new Date().toISOString().slice(0, 10), DAY = 864e5;
const OUT = new URL("../data/opencritic.json", import.meta.url), IDX = new URL("../data/opencritic-index.json", import.meta.url);
const readJSON = async (u, fb) => { try { return JSON.parse(await readFile(u, "utf8")); } catch { return fb; } };
const save = async () => { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(OUT, JSON.stringify(db)); };
const get = async url => { const r = await fetch(url, { headers: { "user-agent": OC_UA } }); if ([403, 429, 503].includes(r.status)) throw new Error("bloqueado: HTTP " + r.status); if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`); return r.text(); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1. robots.txt
const rules = parseRobots(await get(`${OC_BASE}/robots.txt`).catch(() => ""));
if (!robotsAllows(rules, "/game/") || !robotsAllows(rules, "/sitemap")) { console.log("robots.txt do OpenCritic proíbe a coleta; abortando:", rules); process.exit(0); }

// 2. índice (id -> slug) pelo sitemap oficial; só rebaixa os arquivos cujo lastmod mudou
let index = await readJSON(IDX, { version: 1, sitemaps: {}, games: {} });
try {
  const sitemaps = parseSitemapIndex(await get(`${OC_BASE}/sitemap.xml`));
  for (const sm of sitemaps) {
    if (index.sitemaps[sm.loc] === sm.lastmod && Object.keys(index.games).length) continue;
    await sleep(DELAY);
    Object.assign(index.games, parseGameSitemap(await get(sm.loc)));
    index.sitemaps[sm.loc] = sm.lastmod;
    console.log(`sitemap ${sm.loc.split("/").pop()}: ${Object.keys(index.games).length} jogos no índice`);
  }
  index.updated = new Date().toISOString();
  await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(IDX, JSON.stringify(index));
} catch (e) { console.log("índice não atualizado:", e.message); }
if (!Object.keys(index.games).length) { console.log("sem índice; nada a fazer"); process.exit(0); }

// 3. jogos do Xbox a procurar
const db = await readJSON(OUT, { version: 1, items: {} });
const deals = (await readJSON(new URL("../deals.json", import.meta.url), { items: [] })).items.filter(g => !g.pack);
const steam = (await readJSON(new URL("../data/steam.json", import.meta.url), { items: {} })).items;
const steamByK = new Map(Object.entries(steam).filter(([, e]) => e.app && e.k).map(([, e]) => [e.k, e]));
const lookup = buildOcLookup(index.games, db.items);
const groups = new Map();
for (const g of deals) { if (g.ratings < MIN_RATINGS) continue; const c = groups.get(g.k); if (!c || g.ratings > c.ratings) groups.set(g.k, g); }
const fresh = e => e && (Date.now() - Date.parse(e.u)) < ((e.y >= new Date().getFullYear() - 1 ? 14 : 45) * DAY);   // lançamentos recentes mudam mais
const todo = []; let covered = 0, noCand = 0;
for (const g of [...groups.values()].sort((a, b) => b.ratings - a.ratings)) {
  const ids = ocCandidateIds(g, steamByK.get(g.k), lookup);
  if (!ids.length) { noCand++; continue; } covered++;
  for (const id of ids) if (!fresh(db.items[id]) && !todo.includes(id)) todo.push(id);
}
console.log(`${groups.size} jogos com ${MIN_RATINGS}+ avaliações: ${covered} têm página candidata no OpenCritic, ${noCand} não; ${todo.length} páginas a buscar (orçamento ${BUDGET})`);
if (process.env.DRY_RUN === "1") process.exit(0);

// 4. páginas (uma por vez, com intervalo; para se o site bloquear)
let n = 0;
const { done, blocked } = await crawlPages(todo.slice(0, BUDGET), {
  delayMs: DELAY, slugOf: id => index.games[id] || "x",
  onPage: (id, p, r) => {
    db.items[id] = p ? { n: p.name, y: p.year, s: p.score, c: p.count, r: p.rec, t: p.tier, p: p.platforms.some(x => /xbox|pc/i.test(x)) ? 1 : 0, u: today } : { s: null, u: today, gone: r.status === 404 ? 1 : 0 };
    if (++n % 25 === 0) { save(); console.log(`… ${n} páginas`); }
  },
});
db.generatedAt = new Date().toISOString();
if (done > 0) db.lastPageAt = db.generatedAt;          // última vez que uma página foi lida de verdade (detecta bloqueio prolongado)
await save();
console.log(`${done} páginas lidas${blocked ? " — o site bloqueou; parei para não insistir" : ""}; ${Object.values(db.items).filter(e => e.s != null).length} jogos com nota no cache`);
if (blocked) process.exitCode = 0;
