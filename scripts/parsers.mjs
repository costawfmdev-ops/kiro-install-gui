// Interpretação das respostas das APIs externas (Xbox, Steam, SteamSpy, catálogo do Game Pass).
// OpenCritic e Wikipédia têm os seus próprios módulos (opencritic.mjs, wikipedia.mjs).
// Fica separado dos coletores para poder ser testado com respostas gravadas (tests/fixtures/api) e com a API viva (npm run test:live).
import { core, isPack, steamYear } from "./lib.mjs";

/** Planos de assinatura (IDs resolvidos pelo catálogo da loja). Ids desconhecidos viram "x". */
export const PASS = {
  CFQ7TTC0KHS0: "ult",  // Game Pass Ultimate
  CFQ7TTC0P85B: "prem", // Game Pass Premium
  CFQ7TTC0K5DJ: "ess",  // Game Pass Essential
  CFQ7TTC0K6L8: "con",  // Game Pass para Console
  CFQ7TTC0KGQ8: "pc",   // PC Game Pass
  CFQ7TTC0K5DH: "ea",   // EA Play
  CFQ7TTC0QH5H: "ubi",  // Ubisoft+ Premium
};

/** Xbox (emerald/browse): resumo de produto -> item da oferta, ou null se não for um desconto real de jogo pago. */
export function parseDealSummary(s) {
  const p = s?.specificPrices?.purchaseable?.[0];
  if (!s?.productId || !p || !(p.listPrice > 0) || !(p.msrp > p.listPrice)) return null;
  if (s.productKind && s.productKind !== "Game") return null;
  const gp = [...new Set((s.includedWithPassesProductIds || []).map(id => PASS[id] || "x"))].sort();
  const g = {
    id: s.productId, k: core(s.title), title: s.title, price: p.listPrice, msrp: p.msrp,
    rating: s.averageRating || 0, ratings: s.ratingCount || 0,
    genre: (s.categories || [])[0] || "Outros", publisher: s.publisherName || "",
    released: (s.releaseDate || "").slice(0, 10) || null,
    platforms: (s.availableOn || []).filter(x => x !== "XCloud" && x !== "Handheld"),
    ends: /^\d{2}\/\d{2}\/9998/.test(p.endDateUtc || "") ? null : p.endDateUtc || null,
  };
  if (gp.length) g.gp = gp;
  if (isPack(s.title)) g.pack = 1;
  const box = s.images?.boxArt?.url;          // capa quadrada; só para jogos com 100+ avaliações (limita o tamanho do arquivo)
  if (box && (s.ratingCount || 0) >= 100) g.img = box.replace("https://store-images.s-microsoft.com/image/", "");
  return g;
}
/** Uma página de emerald/browse -> { items, hasMore, ct, reachedEnd }. */
export function parseBrowsePage(res) {
  const ch = res?.channels?.BROWSE;
  if (!ch?.products?.length) return { items: [], hasMore: false, ct: null, reachedEnd: true };
  let reachedEnd = false; const items = [];
  for (const s of Object.values(res.productSummaries || {})) {
    const p = s.specificPrices?.purchaseable?.[0];
    if (!p || !(p.discountPercentage > 0)) reachedEnd = true;     // ordenado por desconto: chegou nos itens sem promoção
    const g = parseDealSummary(s); if (g) items.push(g);
  }
  let hasMore = false;
  try { hasMore = !!ch.encodedCT && JSON.parse(Buffer.from(ch.encodedCT, "base64").toString()).HasMore; } catch { /* formato inesperado */ }
  return { items, hasMore, ct: ch.encodedCT || null, reachedEnd };
}

/** Catálogo público do Game Pass (sigls) -> Set de IDs de produto. */
export const parseSigls = json => new Set((Array.isArray(json) ? json : []).map(x => x?.id).filter(Boolean));

/** SteamSpy appdetails -> preenche a entrada: avaliações, tempo de jogo, donos, votos de tags e nomes das tags. */
export function applySpy(e, sp, today) {
  e.pos = sp.positive || 0; e.neg = sp.negative || 0;
  e.avg = Math.round((sp.average_forever || 0) / 6) / 10;   // minutos -> horas (1 casa)
  e.med = Math.round((sp.median_forever || 0) / 6) / 10;
  e.own = parseInt(String(sp.owners || "0").replace(/,/g, ""), 10) || 0;
  const t = Array.isArray(sp.tags) ? {} : (sp.tags || {});
  e.ts = t["Singleplayer"] || 0;
  e.tm = Math.max(t["Multiplayer"] || 0, t["PvP"] || 0, t["Online Co-Op"] || 0, t["Massively Multiplayer"] || 0);
  e.tc = (t["Co-op"] || 0) + (t["Online Co-Op"] || 0);
  e.tags = Object.entries(t).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([n]) => n);
  delete e.mp; delete e.co;
  e.tg = 1; e.upd = today;
  return e;
}

/** Steam appdetails (price_overview, em lote) -> { appid: [final, inicial] } em reais. */
export function parsePrices(json) {
  const out = {};
  for (const [id, v] of Object.entries(json || {})) { const po = v?.data?.price_overview; if (v?.success && po) out[id] = [po.final / 100, po.initial / 100]; }
  return out;
}
/** Steam appdetails (release_date) -> ano (0 se sem data). */
export const parseReleaseYear = (json, appid) => steamYear(json?.[appid]?.data?.release_date?.date);

/** Steam appreviews (filter=all&day_range=30&num_per_page=0) -> { rn: avaliações nos últimos 30 dias, rr: % positivas (1 casa) } ou null. */
export function parseRecentReviews(json) {
  const q = json?.query_summary;
  if (!json || json.success !== 1 || !q) return null;
  const n = (+q.total_positive || 0) + (+q.total_negative || 0);
  return { rn: n, rr: n > 0 ? Math.round(1000 * q.total_positive / n) / 10 : null };
}
/** Steam appdetails (basic, categories, genres) -> { pt: 0 sem português do Brasil, 1 legendado, 2 dublado (null se a Steam não informa idiomas),
 *  iap: tem compras no jogo, ea: acesso antecipado } ou null. */
export function parseStoreDetails(json, appid) {
  const d = json?.[appid]?.data;
  if (!d) return null;
  const lang = String(d.supported_languages || "");
  const m = /Portuguese - Brazil(<strong>\*<\/strong>)?/i.exec(lang);
  return {
    pt: lang ? (m ? (m[1] ? 2 : 1) : 0) : null,
    iap: (d.categories || []).some(c => +c.id === 35),
    ea: (d.genres || []).some(x => +x.id === 70),
  };
}
