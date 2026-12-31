// Coleta as promoções do Xbox (mercado BR) e grava deals.json na raiz.
// Roda no servidor (Node 18+), por isso não sofre bloqueio de CORS.
import { writeFile } from "node:fs/promises";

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
      ends: /^\d{2}\/\d{2}\/9998/.test(p.endDateUtc || "") ? null : p.endDateUtc || null,
    });
  }
  if (reachedEnd || !ch.encodedCT || !JSON.parse(Buffer.from(ch.encodedCT, "base64").toString()).HasMore) break;
  ct = ch.encodedCT;
}

if (items.size < 10) throw new Error(`Só ${items.size} ofertas coletadas; abortando para não sobrescrever deals.json`);
const out = { generatedAt: new Date().toISOString(), market: MARKET, currency: "BRL", items: [...items.values()] };
await writeFile(new URL("../deals.json", import.meta.url), JSON.stringify(out));
console.log(`${items.size} ofertas gravadas`);
