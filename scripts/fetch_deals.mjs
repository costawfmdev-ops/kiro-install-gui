// Coleta as promoções do Xbox (mercado BR), cruza com as bases em data/ e grava deals.json.
// Também mantém history.json (série de preços). Roda no servidor (Node 18+): sem CORS.
import { readFile, writeFile } from "node:fs/promises";
import { core, lookupHours, lookupCritic, pushSeries, pricePercentile, isPack, doubtfulSteamMatch } from "./lib.mjs";

const MARKET = "BR", LOCALE = "pt-BR", MAX_PAGES = 600, MAX_SERIES = 60;
const URL_ = `https://emerald.xboxservices.com/xboxcomfd/browse?locale=${LOCALE}`;
const filters = Buffer.from(JSON.stringify({
  // Ordenado por desconto (maior primeiro): as promoções vêm antes dos itens sem desconto.
  orderby: { id: "orderby", choices: [{ id: "DiscountPercentage desc" }] },
})).toString("base64");

// Planos de assinatura (IDs resolvidos pelo catálogo da loja). Ids desconhecidos viram "x".
const PASS = {
  CFQ7TTC0KHS0: "ult",  // Game Pass Ultimate
  CFQ7TTC0P85B: "prem", // Game Pass Premium
  CFQ7TTC0K5DJ: "ess",  // Game Pass Essential
  CFQ7TTC0K6L8: "con",  // Game Pass para Console
  CFQ7TTC0KGQ8: "pc",   // PC Game Pass
  CFQ7TTC0K5DH: "ea",   // EA Play
  CFQ7TTC0QH5H: "ubi",  // Ubisoft+ Premium
};
const LEAVING_SIGL = "393f05bf-e596-4ef6-9487-6d4fa0eab987"; // "Saindo de cena em breve" (catálogo público do Game Pass)

async function post(body, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(URL_, {
        method: "POST",
        headers: { "content-type": "application/json", "ms-cv": "DGU1mcuYo0WMMp+F.1", "x-ms-api-version": "1.1" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.json();
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise(r => setTimeout(r, 1500 * i));
    }
  }
}

const readJSON = async (path, fallback) => { try { return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")); } catch { return fallback; } };

// ---------- 1. ofertas ----------
const items = new Map();
let ct;
for (let page = 0; page < MAX_PAGES; page++) {
  const res = await post({
    Filters: filters, ReturnFilters: false, ChannelKeyToBeUsedInResponse: "BROWSE",
    ...(ct ? { ChannelKey: "BROWSE", EncodedCT: ct } : {}),
  });
  const ch = res.channels?.BROWSE;
  if (!ch?.products?.length) break;
  let reachedEnd = false;
  for (const s of Object.values(res.productSummaries || {})) {
    const p = s.specificPrices?.purchaseable?.[0];
    if (!p || !(p.discountPercentage > 0)) reachedEnd = true;
    if (!s.productId || !p || !(p.listPrice > 0) || !(p.msrp > p.listPrice)) continue; // só descontos reais, pagos
    if (s.productKind && s.productKind !== "Game") continue;
    const gp = [...new Set((s.includedWithPassesProductIds || []).map(id => PASS[id] || "x"))].sort();
    const g = {
      id: s.productId,
      k: core(s.title),
      title: s.title,
      price: p.listPrice,
      msrp: p.msrp,
      rating: s.averageRating || 0,
      ratings: s.ratingCount || 0,
      genre: (s.categories || [])[0] || "Outros",
      publisher: s.publisherName || "",
      released: (s.releaseDate || "").slice(0, 10) || null,
      platforms: (s.availableOn || []).filter(x => x !== "XCloud" && x !== "Handheld"),
      ends: /^\d{2}\/\d{2}\/9998/.test(p.endDateUtc || "") ? null : p.endDateUtc || null,
    };
    if (gp.length) g.gp = gp;
    if (isPack(s.title)) g.pack = 1;
    const box = s.images?.boxArt?.url;                      // capa quadrada; só para jogos com 100+ avaliações (limita o tamanho do arquivo)
    if (box && (s.ratingCount || 0) >= 100) g.img = box.replace("https://store-images.s-microsoft.com/image/", "");
    items.set(s.productId, g);
  }
  if (reachedEnd || !ch.encodedCT || !JSON.parse(Buffer.from(ch.encodedCT, "base64").toString()).HasMore) break;
  ct = ch.encodedCT;
}

// ---------- 2. verificações de saúde ----------
if (items.size < 10) throw new Error(`Só ${items.size} ofertas coletadas; abortando`);
const prev = await readJSON("../deals.json", null);
if (prev?.items?.length && items.size < prev.items.length * 0.5) {
  throw new Error(`Coleta suspeita: ${items.size} ofertas contra ${prev.items.length} na execução anterior; abortando para não publicar dados quebrados`);
}

// ---------- 3. Game Pass: jogos saindo em breve ----------
let leaving = new Set();
try {
  const r = await fetch(`https://catalog.gamepass.com/sigls/v2?id=${LEAVING_SIGL}&language=${LOCALE}&market=${MARKET}`, { signal: AbortSignal.timeout(20000) });
  if (r.ok) leaving = new Set((await r.json()).map(x => x.id).filter(Boolean));
} catch (e) { console.log("Game Pass (saindo em breve) indisponível:", e.message); }
for (const g of items.values()) if (leaving.has(g.id)) g.gpl = 1;
console.log(`Game Pass: ${[...items.values()].filter(g => g.gp).length} jogos incluídos, ${[...items.values()].filter(g => g.gpl).length} saindo em breve`);

// ---------- 4. histórico de preços (menor preço, preço cheio original e série) ----------
const HIST = new URL("../history.json", import.meta.url);
let hist = { since: new Date().toISOString().slice(0, 10), items: {} };
try { hist = JSON.parse(await readFile(HIST, "utf8")); } catch { /* primeira execução */ }
const today = new Date().toISOString().slice(0, 10);
const dayOf = d => Math.round((Date.parse(d) - Date.parse(hist.since)) / 864e5);
const day = dayOf(today);
for (const g of items.values()) {
  const h = hist.items[g.id] ||= { low: g.price, lowAt: today, msrp0: g.msrp };
  if (g.price < h.low) { h.low = g.price; h.lowAt = today; }
  h.s = pushSeries(h.s || [], day, g.price, MAX_SERIES);
  // deals.json só leva o que muda a interpretação
  if (h.low < g.price) g.low = h.low;
  if (h.msrp0 !== g.msrp) g.msrp0 = h.msrp0;
  // percentil: "o preço atual é mais baixo que X% dos dias observados" (dias fora de promoção contam como preço cheio)
  const pp = pricePercentile(h.s, day, g.price, Math.min(h.msrp0 || g.msrp, g.msrp));
  if (pp != null) g.pp = pp;
  if (h.s.length >= 2) g.ph = h.s;
}
for (const [id, h] of Object.entries(hist.items)) {      // jogos que saíram de promoção: registra "sem desconto"
  if (items.has(id)) continue;
  h.s = h.s?.length && h.s[h.s.length - 1][1] !== null ? pushSeries(h.s, day, null, MAX_SERIES) : (h.s || []);
}

// ---------- 5. bases curadas: horas e crítica ----------
const hoursDb = await readJSON("../data/hours.json", {});
const criticsFile = await readJSON("../data/critics.json", { titles: {} });
const criticsDb = criticsFile.titles;
let nHours = 0, nCritic = 0;
for (const g of items.values()) {
  const h = lookupHours(g.title, hoursDb); if (h) { g.hours = h.h; g.hsrc = "c"; g.hc = h.c; nHours++; }
  const c = lookupCritic(g.title, g.released ? +g.released.slice(0, 4) : null, criticsDb); if (c) { Object.assign(g, c); nCritic++; }
}
console.log(`horas curadas: ${nHours} · nota da crítica: ${nCritic} (OpenCritic: ${[...items.values()].filter(g => g.src === "oc").length}, com link: ${[...items.values()].filter(g => g.ocid).length})`);

// ---------- 6. Steam ----------
const steamDb = await readJSON("../data/steam.json", { items: {}, prices: {} });
const idCore = new Map([...items.values()].map(g => [g.id, g.k]));
const steamByCore = new Map();
for (const [id, e] of Object.entries(steamDb.items)) { if (!e.app) continue; const k = e.k || idCore.get(id); if (k) steamByCore.set(k, e); }
const doubtful = [];
for (const g of items.values()) {
  const e = steamByCore.get(g.k); if (!e) continue;
  const xy = g.released ? +g.released.slice(0, 4) : null;
  if (doubtfulSteamMatch(xy, e.yr, g.title, e.name)) { doubtful.push({ title: g.title, xbox: xy, steam: e.yr, steamName: e.name }); continue; }   // ex.: remaster 2025 x original 2006
  g.sid = e.app;
  const pr = steamDb.prices?.[e.app]; if (pr) { g.sp = pr[0]; g.sm = pr[1]; }
  const n = (e.pos || 0) + (e.neg || 0);
  if (n > 0) { g.sr = Math.round(100 * e.pos / n); g.sn = n; }
  if (e.med > 0) g.smd = e.med;
  if (e.tm > 0 && e.ts < 0.3 * e.tm) g.mp = 1;   // centrado em multiplayer: poucos votos de single-player diante dos de multiplayer
  if (e.tc >= 80) g.co = 1;
  if (e.tags?.length) g.tags = e.tags.slice(0, 10);
  if (!g.critic && e.meta > 0) { g.critic = e.meta; g.src = "sm"; }          // reserva: Metascore que a busca da Steam devolve
}
console.log(`Steam: ${[...items.values()].filter(g => g.sid).length} casados, ${doubtful.length} descartados por ano de lançamento incompatível`);
// Horas a partir da MEDIANA de tempo de jogo da Steam, calibrada contra as horas curadas à mão.
// Fatores separados para jogos de um jogador e para jogos online (onde a mediana mede tempo de jogo, não campanha).
const median = a => { a = [...a].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const calib = flag => {
  const r = [...items.values()].filter(g => g.hsrc === "c" && g.smd > 0 && g.sn >= 500 && !!g.mp === flag).map(g => g.hours / g.smd);
  return r.length >= 15 ? { k: median(r), n: r.length } : null;
};
const kSingle = calib(false), kMulti = calib(true);
let nSteamHours = 0, nGuarded = 0;
for (const g of items.values()) {
  if (g.hsrc === "c" || !(g.smd > 0) || !(g.sn >= 300)) continue;
  const cal = g.mp ? (kMulti || kSingle) : kSingle;
  if (!cal) continue;
  const cap = g.mp ? 40 : 120;                               // jogo online sem fim: não deixa a duração inflar o ranking
  let h = Math.min(cap, Math.max(2, g.smd * cal.k));
  // Trava: a mediana da Steam subestima jogos com outro launcher (Ubisoft, EA) ou muita gente que abandona.
  // Se ficar menos de 1/3 da estimativa pelo preço cheio, usa a média geométrica das duas e marca confiança baixa.
  const byPrice = Math.min(60, Math.max(2, Math.min(g.msrp, g.msrp0 || g.msrp) / 8));
  g.hc = "m";
  if (h < byPrice / 3) { h = Math.sqrt(h * byPrice); g.hc = "b"; nGuarded++; }
  g.hours = Math.round(h * 2) / 2; g.hsrc = "s"; nSteamHours++;
}
console.log(`Steam: ${[...items.values()].filter(g => g.sid).length} casados · horas pela Steam: ${nSteamHours}, ${nGuarded} com trava (fator 1 jogador ${kSingle ? kSingle.k.toFixed(2) + "/n=" + kSingle.n : "n/d"}, online ${kMulti ? kMulti.k.toFixed(2) + "/n=" + kMulti.n : "n/d"})`);

// ---------- 7. saída ----------
const out = {
  generatedAt: new Date().toISOString(), market: MARKET, currency: "BRL",
  trackingSince: hist.since,
  sources: { steam: steamDb.updated || null, critics: criticsFile.generatedAt || null, curatedHours: Object.keys(hoursDb).length },
  items: [...items.values()],
};
await writeFile(new URL("../deals.json", import.meta.url), JSON.stringify(out));
await writeFile(HIST, JSON.stringify(hist));

// ---------- 8. painel de saúde dos dados ----------
const all = [...items.values()];
const pct = n => Math.round(100 * n / Math.max(1, all.length));
const prevHealth = await readJSON("../health.json", null);
const hoursAge = iso => iso ? (Date.now() - Date.parse(iso)) / 36e5 : null;
const health = {
  generatedAt: out.generatedAt,
  counts: {
    deals: all.length, packs: all.filter(g => g.pack).length, gamePass: all.filter(g => g.gp).length, leavingGamePass: all.filter(g => g.gpl).length,
    steamMatched: all.filter(g => g.sid).length, steamDoubtful: doubtful.length,
    criticOpenCritic: all.filter(g => g.src === "oc").length, criticMetacritic: all.filter(g => g.src === "mc").length, criticSteamMeta: all.filter(g => g.src === "sm").length,
    hoursCurated: all.filter(g => g.hsrc === "c").length, hoursSteam: all.filter(g => g.hsrc === "s").length,
    hoursEstimated: all.filter(g => !g.hours).length, withTags: all.filter(g => g.tags).length, withImage: all.filter(g => g.img).length,
    priceHistoryDays: day,
  },
  coverage: { steam: pct(all.filter(g => g.sid).length), critic: pct(all.filter(g => g.critic).length), hoursKnown: pct(all.filter(g => g.hours).length) },
  ageHours: { steam: hoursAge(steamDb.updated), critics: hoursAge(criticsFile.generatedAt) },
  doubtfulSteam: doubtful.slice(0, 40),
  warnings: [],
};
const warn = m => health.warnings.push(m);
if (prevHealth?.counts) {
  const p = prevHealth.counts, c = health.counts;
  if (p.deals && c.deals < p.deals * 0.7) warn(`Ofertas caíram de ${p.deals} para ${c.deals}`);
  if (p.steamMatched && c.steamMatched < p.steamMatched * 0.85) warn(`Jogos casados com a Steam caíram de ${p.steamMatched} para ${c.steamMatched}`);
  if (p.criticOpenCritic && c.criticOpenCritic < p.criticOpenCritic * 0.85) warn(`Notas do OpenCritic caíram de ${p.criticOpenCritic} para ${c.criticOpenCritic}`);
}
if (health.ageHours.steam != null && health.ageHours.steam > 72) warn(`Dados da Steam com ${Math.round(health.ageHours.steam)} h (a etapa da Steam pode estar falhando)`);
if (health.ageHours.critics != null && health.ageHours.critics > 240) warn(`Notas da crítica com ${Math.round(health.ageHours.critics / 24)} dias (o Wikidata pode estar falhando)`);
if (prevHealth?.coverage && health.coverage.hoursKnown < prevHealth.coverage.hoursKnown - 5) warn(`Jogos com duração conhecida caíram de ${prevHealth.coverage.hoursKnown}% para ${health.coverage.hoursKnown}%`);
if (prevHealth?.coverage && health.coverage.critic < prevHealth.coverage.critic - 5) warn(`Jogos com nota da crítica caíram de ${prevHealth.coverage.critic}% para ${health.coverage.critic}%`);
await writeFile(new URL("../health.json", import.meta.url), JSON.stringify(health));
const summary = `## Saúde dos dados\n\n| Item | Valor |\n|---|---|\n` + Object.entries(health.counts).map(([k, v]) => `| ${k} | ${v} |`).join("\n")
  + `\n\nCobertura: Steam ${health.coverage.steam}% · crítica ${health.coverage.critic}% · duração conhecida ${health.coverage.hoursKnown}%\n`
  + (health.warnings.length ? `\n### Avisos\n${health.warnings.map(w => "- " + w).join("\n")}\n` : "\nSem avisos.\n")
  + (doubtful.length ? `\n<details><summary>${doubtful.length} associações Steam descartadas por ano</summary>\n\n${doubtful.slice(0, 40).map(d => `- ${d.title} (Xbox ${d.xbox}) × ${d.steamName} (Steam ${d.steam})`).join("\n")}\n</details>\n` : "");
if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, summary, { flag: "a" });
for (const w of health.warnings) console.log(`::warning::${w}`);
console.log(`${items.size} ofertas gravadas; histórico com ${Object.keys(hist.items).length} jogos desde ${hist.since}; avisos de saúde: ${health.warnings.length}`);
