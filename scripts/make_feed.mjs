// Gera feed.xml (Atom) com as melhores ofertas e os jogos da lista de desejos que chegaram ao preço-alvo.
// Não precisa de segredo nenhum: assine o endereço do feed no seu leitor de RSS.
import { readFile, writeFile } from "node:fs/promises";
import { rawScore, tierOf, tierRank, quality, refPrice, effectiveHours, TIER_LABEL } from "./score.mjs";

const readJSON = async (path, fallback) => { try { return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")); } catch { return fallback; } };
export const xmlEsc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const storeUrl = id => `https://www.xbox.com/pt-BR/games/store/-/${encodeURIComponent(id)}`;

/** Escolhe as entradas: metas da lista de desejos atingidas + melhores ofertas (faixa "Muito bom" ou melhor), uma edição por jogo. */
export function pickFeedItems(items, watch = [], limit = 30) {
  const byId = new Map(items.map(g => [g.id, g]));
  const hits = watch.map(w => ({ w, g: byId.get(w.id) })).filter(x => x.g && x.w.target > 0 && x.g.price <= x.w.target)
    .map(({ w, g }) => ({ g, kind: "alvo", target: w.target }));
  const best = new Map();
  for (const g of items) {
    if (g.pack || tierRank(tierOf(g)) < tierRank("muito-bom")) continue;
    const cur = best.get(g.k || g.id);
    if (!cur || g.price < cur.price) best.set(g.k || g.id, g);
  }
  const top = [...best.values()].map(g => ({ g, raw: rawScore(g) })).sort((a, b) => b.raw - a.raw).slice(0, limit)
    .map(({ g }) => ({ g, kind: "oferta" }));
  const seen = new Set(hits.map(h => h.g.id));
  return [...hits, ...top.filter(t => !seen.has(t.g.id))];
}

export function buildFeed({ items, watch, generatedAt, pageUrl, feedUrl }) {
  const picked = pickFeedItems(items, watch);
  const entries = picked.map(({ g, kind, target }) => {
    const q = quality(g), ref = refPrice(g), disc = ref > g.price ? Math.round(100 * (1 - g.price / ref)) : 0;
    const title = `${kind === "alvo" ? "🎯 " : ""}${g.title} — ${brl(g.price)}${disc ? ` (-${disc}%)` : ""}`;
    const lines = [
      kind === "alvo" ? `Chegou ao seu preço-alvo de ${brl(target)}.` : null,
      `Faixa: ${TIER_LABEL[tierOf(g)]} · nota combinada ${q.blended.toFixed(2).replace(".", ",")}★`,
      g.critic ? `${g.src === "mc" || g.src === "sm" ? "Metacritic" : "OpenCritic"}: ${g.critic}` : null,
      `Duração: ${g.hours ? (g.hsrc === "s" ? "≈" : "") + g.hours + " h" : "não informada"}`,
      g.sp ? `Steam: ${brl(g.sp)}` : null,
      g.ends ? `Termina em ${g.ends.slice(0, 10)}` : null,
    ].filter(Boolean);
    return `  <entry>
    <id>tag:xbox-ofertas,2026:${xmlEsc(g.id)}:${g.price}</id>
    <title>${xmlEsc(title)}</title>
    <link href="${xmlEsc(storeUrl(g.id))}"/>
    <updated>${generatedAt}</updated>
    <summary type="text">${xmlEsc(lines.join("\n"))}</summary>
  </entry>`;
  });
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:xbox-ofertas,2026:feed</id>
  <title>Ofertas Xbox · bons jogos em promoção</title>
  <subtitle>As melhores ofertas da loja do Xbox (Brasil) e os jogos da sua lista de desejos no preço-alvo.</subtitle>
  <updated>${generatedAt}</updated>
  <link rel="alternate" href="${xmlEsc(pageUrl)}"/>
  <link rel="self" href="${xmlEsc(feedUrl)}"/>
${entries.join("\n")}
</feed>
`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const deals = await readJSON("../deals.json", null);
  if (!deals?.items?.length) throw new Error("deals.json ausente ou vazio");
  const watch = await readJSON("../data/watchlist.json", []);
  const xml = buildFeed({
    items: deals.items, watch: Array.isArray(watch) ? watch : [], generatedAt: deals.generatedAt,
    pageUrl: "https://costawfmdev-ops.github.io/kiro-install-gui/xbox-ofertas.html",
    feedUrl: "https://cdn.jsdelivr.net/gh/costawfmdev-ops/kiro-install-gui@data/feed.xml",
  });
  await writeFile(new URL("../feed.xml", import.meta.url), xml);
  console.log(`feed.xml: ${(xml.match(/<entry>/g) || []).length} entradas`);
}
