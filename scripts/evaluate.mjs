// Mede se o ranking cumpre o que prometemos: ajudar a decidir quais BONS jogos vale comprar agora, e não só os mais baratos ou com mais desconto.
// 1) Compara o topo do nosso ranking com as ordenações ingênuas (maior desconto, menor preço) usando a nota média dos críticos do OpenCritic,
//    uma medida externa (ela também é um dos componentes da qualidade, por isso só vale para jogos com nota do OpenCritic).
// 2) Se existir data/labels.json (jogos que VOCÊ marcou na página: "compraria", "não compraria", "valeu a pena"), mede quanto o ranking concorda com você.
// Grava evaluation.json e acrescenta avisos ao health.json. Uso: node scripts/evaluate.mjs
import { readFile, writeFile } from "node:fs/promises";
import { rawScore, refPrice, sourceCount } from "./score.mjs";

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

/** Um jogo por título-base (a edição mais barata), sem pacotes. */
export function cheapestPerGame(items) {
  const best = new Map();
  for (const g of items) { if (g.pack) continue; const c = best.get(g.k); if (!c || g.price < c.price) best.set(g.k, g); }
  return [...best.values()];
}
const discount = g => { const r = refPrice(g); return r > g.price ? 1 - g.price / r : 0; };
export const ORDERINGS = {
  "maior desconto": (a, b) => discount(b) - discount(a),
  "menor preço": (a, b) => a.price - b.price,
  "nosso score": (a, b) => rawScore(b) - rawScore(a),
};

/** Métricas do topo N de cada ordenação. */
export function baselineReport(items, Ns = [20, 100]) {
  const games = cheapestPerGame(items), out = {};
  const great = new Set(games.filter(g => g.src === "oc" && g.critic >= 85).map(g => g.k));   // jogos que a crítica considera ótimos
  for (const N of Ns) {
    out[N] = {};
    for (const [name, cmp] of Object.entries(ORDERINGS)) {
      const top = [...games].sort(cmp).slice(0, N), oc = top.filter(g => g.src === "oc" && g.critic);
      out[N][name] = {
        n: top.length, withOpenCritic: oc.length,
        ocMean: oc.length ? mean(oc.map(g => g.critic)) : null, ocMedian: oc.length ? median(oc.map(g => g.critic)) : null,
        share80: oc.length ? oc.filter(g => g.critic >= 80).length / oc.length : null,
        shareBelow60: oc.length ? oc.filter(g => g.critic < 60).length / oc.length : null,
        recall85: great.size ? top.filter(g => great.has(g.k)).length / great.size : null,     // dos jogos com nota 85+, quantos o topo N pegou
        priceMean: mean(top.map(g => g.price)), discountMean: mean(top.map(discount)),
      };
    }
  }
  return out;
}

/** Probabilidade de um jogo "positivo" ter valor maior que um "negativo" (AUC aos pares; empate vale 0,5). */
export function pairwiseAuc(scored) {
  const pos = scored.filter(s => s.positive), neg = scored.filter(s => !s.positive);
  if (!pos.length || !neg.length) return null;
  let ok = 0;
  for (const p of pos) for (const n of neg) ok += p.value > n.value ? 1 : p.value === n.value ? 0.5 : 0;
  return ok / (pos.length * neg.length);
}
export const POSITIVE = new Set(["compraria", "valeu"]), NEGATIVE = new Set(["nao", "nao-valeu"]);

/** Concordância do ranking com os rótulos do usuário. labels: [{k, label}]. */
export function evaluateLabels(items, labels) {
  const byK = new Map(cheapestPerGame(items).map(g => [g.k, g]));
  const scored = [];
  for (const l of Array.isArray(labels) ? labels : []) {
    const g = byK.get(l.k); if (!g) continue;
    if (POSITIVE.has(l.label)) scored.push({ k: l.k, positive: true, value: rawScore(g) });
    else if (NEGATIVE.has(l.label)) scored.push({ k: l.k, positive: false, value: rawScore(g) });
  }
  const pos = scored.filter(s => s.positive).length, neg = scored.length - pos;
  const top = [...scored].sort((a, b) => b.value - a.value).slice(0, Math.min(10, scored.length));
  return { n: scored.length, positives: pos, negatives: neg, auc: pairwiseAuc(scored), precisionAt10: top.length ? top.filter(s => s.positive).length / top.length : null };
}

/** Dos bons jogos do Xbox (4,2★+ e 100+ avaliações), quantos têm 2 ou mais fontes de nota (o mínimo para "Comprar agora"). */
export function coverageReport(items) {
  const good = cheapestPerGame(items).filter(g => g.rating >= 4.2 && g.ratings >= 100);
  const two = good.filter(g => sourceCount(g) >= 2).length;
  return { good: good.length, twoSources: two, share: good.length ? two / good.length : null, withSteam: good.filter(g => g.sid).length, withCritic: good.filter(g => g.critic).length };
}

export function warningsFor(baseline, labelEval, coverage = null) {
  const w0 = [];
  if (coverage && coverage.good >= 100 && coverage.share < 0.6) w0.push(`Só ${Math.round(coverage.share * 100)}% dos bons jogos têm 2 ou mais fontes de nota (esperado: 60% ou mais)`);
  const w = w0, b = baseline[20];
  if (b && b["nosso score"].withOpenCritic >= 8) {
    const ours = b["nosso score"], others = [b["maior desconto"], b["menor preço"]].filter(x => x.ocMean != null);
    if (ours.share80 < 0.9) w.push(`Só ${Math.round(ours.share80 * 100)}% do topo 20 tem nota 80+ no OpenCritic (esperado: 90% ou mais)`);
    if (others.length && ours.ocMean < Math.max(...others.map(x => x.ocMean)) + 8) w.push("O topo do ranking perdeu a vantagem de qualidade sobre as ordenações por desconto e por preço");
  }
  if (labelEval && labelEval.positives >= 3 && labelEval.negatives >= 3 && labelEval.n >= 10 && labelEval.auc != null && labelEval.auc < 0.7)
    w.push(`O ranking concorda pouco com os jogos que você marcou (AUC ${labelEval.auc.toFixed(2)} com ${labelEval.n} jogos)`);
  return w;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const readJSON = async (p, fb) => { try { return JSON.parse(await readFile(new URL(p, import.meta.url), "utf8")); } catch { return fb; } };
  const deals = (await readJSON("../deals.json", { items: [] })).items;
  if (!deals.length) throw new Error("deals.json ausente");
  const labels = await readJSON("../data/labels.json", []);
  const baseline = baselineReport(deals), labelEval = Array.isArray(labels) && labels.length ? evaluateLabels(deals, labels) : null;
  const coverage = coverageReport(deals), warnings = warningsFor(baseline, labelEval, coverage);
  const result = { generatedAt: new Date().toISOString(), baseline, coverage, labels: labelEval, warnings };
  await writeFile(new URL("../evaluation.json", import.meta.url), JSON.stringify(result));
  const health = await readJSON("../health.json", null);
  if (health) { health.warnings = [...new Set([...(health.warnings || []), ...warnings])]; health.evaluation = { top20OcMean: baseline[20]["nosso score"].ocMean, baselineBest: Math.max(...["maior desconto", "menor preço"].map(k => baseline[20][k].ocMean ?? 0)), labelsAuc: labelEval?.auc ?? null }; await writeFile(new URL("../health.json", import.meta.url), JSON.stringify(health)); }
  const f = v => (v == null ? "n/d" : v.toFixed(1)), pct = v => (v == null ? "n/d" : Math.round(v * 100) + "%");
  const lines = ["## O ranking cumpre o que promete?", "", "Topo 20, nota média dos críticos (OpenCritic):", "", "| Ordenação | Jogos com nota | Nota média | 80 ou mais | Abaixo de 60 | Ótimos (85+) no topo | Preço médio |", "|---|---|---|---|---|---|---|",
    ...Object.entries(baseline[20]).map(([k, m]) => `| ${k} | ${m.withOpenCritic}/${m.n} | ${f(m.ocMean)} | ${pct(m.share80)} | ${pct(m.shareBelow60)} | ${pct(m.recall85)} | R$ ${m.priceMean.toFixed(0)} |`), "", `Bons jogos do Xbox (4,2★+ e 100+ avaliações): ${coverage.good}; com 2 ou mais fontes de nota: ${pct(coverage.share)}; com Steam: ${coverage.withSteam}; com crítica: ${coverage.withCritic}.`, ""];
  if (labelEval) lines.push(`Seus rótulos: ${labelEval.n} jogos (${labelEval.positives} positivos, ${labelEval.negatives} negativos), AUC ${labelEval.auc == null ? "n/d" : labelEval.auc.toFixed(2)}, precisão no topo 10: ${pct(labelEval.precisionAt10)}.`, "");
  else lines.push("Sem rótulos ainda (`data/labels.json`): use 👍 e 👎 nos cards e exporte.", "");
  lines.push(warnings.length ? "### Avisos\n" + warnings.map(x => "- " + x).join("\n") : "Sem avisos.");
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", { flag: "a" });
  console.log(lines.join("\n"));
  for (const x of warnings) console.log(`::warning::${x}`);
}
