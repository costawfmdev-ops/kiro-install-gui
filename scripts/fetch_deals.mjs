// Coleta as promoções do Xbox (mercado BR), mantém um histórico próprio de preços
// e grava deals.json + history.json na raiz. Roda no servidor (Node 18+): sem CORS.
import { readFile, writeFile } from "node:fs/promises";
import { core, lookupHours, lookupCritic } from "./lib.mjs";

const MARKET = "BR", LOCALE = "pt-BR", MAX_PAGES = 600;
const URL_ = `https://emerald.xboxservices.com/xboxcomfd/browse?locale=${LOCALE}`;
const filters = Buffer.from(JSON.stringify({
  // Ordenado por desconto (maior primeiro): as promoções vêm antes dos itens sem desconto.
  orderby: { id: "orderby", choices: [{ id: "DiscountPercentage desc" }] },
})).toString("base64");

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
    items.set(s.productId, {
      id: s.productId,
      title: s.title,
      price: p.listPrice,
      msrp: p.msrp,
      rating: s.averageRating || 0,
      ratings: s.ratingCount || 0,
      genre: (s.categories || [])[0] || "Outros",
      publisher: s.publisherName || "",
      gamepass: (s.includedWithPassesProductIds || []).length > 0,
      released: (s.releaseDate || "").slice(0, 10) || null,
      platforms: (s.availableOn || []).filter(x => x !== "XCloud" && x !== "Handheld"),
      ends: /^\d{2}\/\d{2}\/9998/.test(p.endDateUtc || "") ? null : p.endDateUtc || null,
    });
  }
  if (reachedEnd || !ch.encodedCT || !JSON.parse(Buffer.from(ch.encodedCT, "base64").toString()).HasMore) break;
  ct = ch.encodedCT;
}

if (items.size < 10) throw new Error(`Só ${items.size} ofertas coletadas; abortando para não sobrescrever deals.json`);

// ---- histórico de preços (menor preço visto e primeiro preço cheio visto) ----
const HIST = new URL("../history.json", import.meta.url);
let hist = { since: new Date().toISOString().slice(0, 10), items: {} };
try { hist = JSON.parse(await readFile(HIST, "utf8")); } catch { /* primeira execução */ }
const today = new Date().toISOString().slice(0, 10);
for (const g of items.values()) {
  const h = hist.items[g.id] ||= { low: g.price, lowAt: today, msrp0: g.msrp };
  if (g.price < h.low) { h.low = g.price; h.lowAt = today; }
  // deals.json só leva o que muda a interpretação: low (se menor que o preço atual) e msrp0 (se diferente)
  if (h.low < g.price) g.low = h.low;
  if (h.msrp0 !== g.msrp) g.msrp0 = h.msrp0;
}

// ---- bases curadas: horas (data/hours.json) e nota da crítica (data/critics.json) ----
const readJSON = async (name, fallback) => { try { return JSON.parse(await readFile(new URL("../data/" + name, import.meta.url), "utf8")); } catch { return fallback; } };
const hoursDb = await readJSON("hours.json", {});
const criticsDb = (await readJSON("critics.json", { titles: {} })).titles;
let nHours = 0, nCritic = 0;
for (const g of items.values()) {
  const h = lookupHours(g.title, hoursDb); if (h) { g.hours = h; g.hsrc = "c"; nHours++; }
  const c = lookupCritic(g.title, g.released ? +g.released.slice(0, 4) : null, criticsDb); if (c) { Object.assign(g, c); nCritic++; }
}
console.log(`horas curadas: ${nHours} · nota da crítica: ${nCritic} (OpenCritic: ${[...items.values()].filter(g => g.src === "oc").length}, com link: ${[...items.values()].filter(g => g.ocid).length})`);

// ---- Steam (data/steam.json, mantido por scripts/fetch_steam.mjs) ----
const steamDb = await readJSON("steam.json", { items: {}, prices: {} });
const idCore = new Map([...items.values()].map(g => [g.id, core(g.title)]));
const steamByCore = new Map();
for (const [id, e] of Object.entries(steamDb.items)) { if (!e.app) continue; const k = e.k || idCore.get(id); if (k) steamByCore.set(k, e); }
for (const g of items.values()) {
  const e = steamByCore.get(core(g.title)); if (!e) continue;
  g.sid = e.app;
  const pr = steamDb.prices?.[e.app]; if (pr) { g.sp = pr[0]; if (pr[1] > pr[0]) g.sm = pr[1]; }
  const n = (e.pos || 0) + (e.neg || 0);
  if (n > 0) { g.sr = Math.round(100 * e.pos / n); g.sn = n; }
  if (e.avg > 0) g.sav = e.avg;
  if (e.med > 0) g.smd = e.med;
}
// Horas a partir da MEDIANA de tempo de jogo da Steam (mais robusta que a média), calibrada contra as horas curadas à mão
// (fator = mediana de curada ÷ mediana da Steam; erro típico ~1,5x nos jogos de calibração).
const ratios = [...items.values()].filter(g => g.hsrc === "c" && g.smd > 0 && g.sn >= 500).map(g => g.hours / g.smd).sort((a, b) => a - b);
const K = ratios.length >= 20 ? ratios[Math.floor(ratios.length / 2)] : null;
let nSteamHours = 0;
if (K) for (const g of items.values()) {
  if (g.hsrc !== "c" && g.smd > 0 && g.sn >= 300) { g.hours = Math.min(120, Math.max(2, Math.round(g.smd * K * 2) / 2)); g.hsrc = "s"; nSteamHours++; }
}
console.log(`Steam: ${[...items.values()].filter(g => g.sid).length} jogos casados · horas pela Steam: ${nSteamHours} (fator ${K ? K.toFixed(2) : "n/d"}, base ${ratios.length})`);

const out = {
  generatedAt: new Date().toISOString(), market: MARKET, currency: "BRL",
  trackingSince: hist.since, items: [...items.values()],
};
await writeFile(new URL("../deals.json", import.meta.url), JSON.stringify(out));
await writeFile(HIST, JSON.stringify(hist));
console.log(`${items.size} ofertas gravadas; histórico com ${Object.keys(hist.items).length} jogos desde ${hist.since}`);
