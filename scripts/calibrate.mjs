// Estima quanto confiar em cada fonte de nota (usuários Xbox, usuários Steam, OpenCritic) e o viés de cada uma.
// Modelo de três indicadores: cada fonte = qualidade real + ruído próprio. Com três fontes medindo o mesmo jogo,
// a variância do ruído de cada uma sai das covariâncias entre elas, e o peso ótimo é proporcional a λ/σ² (λ = quanto da qualidade real a fonte capta).
// Uso: npm run calibrate  (lê deals.json; imprime pesos, viés e intervalos de confiança por bootstrap)
import { readFile } from "node:fs/promises";
import { components } from "./score.mjs";

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const variance = a => { const m = mean(a); return mean(a.map(v => (v - m) ** 2)); };
const cov = (x, y) => { const mx = mean(x), my = mean(y); return mean(x.map((v, i) => (v - mx) * (y[i] - my))); };

/** rows: [{A, B, C}] (Xbox, Steam, crítica, todas 0–5). Retorna pesos (somam 1), confiabilidade e viés em relação à média comum. */
export function estimateWeights(rows) {
  const A = rows.map(r => r.A), B = rows.map(r => r.B), C = rows.map(r => r.C);
  const ab = cov(A, B), ac = cov(A, C), bc = cov(B, C);
  const sig = { A: Math.max(ab * ac / bc, 1e-6), B: Math.max(ab * bc / ac, 1e-6), C: Math.max(ac * bc / ab, 1e-6) };   // variância da qualidade real captada
  const vr = { A: variance(A), B: variance(B), C: variance(C) };
  const w = {}; let sum = 0;
  for (const k of ["A", "B", "C"]) { const noise = Math.max(vr[k] - sig[k], 1e-4); w[k] = Math.sqrt(sig[k]) / noise; sum += w[k]; }
  const m = { A: mean(A), B: mean(B), C: mean(C) }, common = (m.A + m.B + m.C) / 3;
  return {
    weights: { xbox: w.A / sum, steam: w.B / sum, critic: w.C / sum },
    reliability: { xbox: sig.A / vr.A, steam: sig.B / vr.B, critic: sig.C / vr.C },
    bias: { xbox: common - m.A, steam: common - m.B, critic: common - m.C },     // valor a SOMAR a cada fonte para alinhar as médias
  };
}

export function bootstrap(rows, times = 300) {
  const n = rows.length, out = [];
  for (let t = 0; t < times; t++) out.push(estimateWeights(Array.from({ length: n }, () => rows[Math.floor(Math.random() * n)])).weights);
  const ci = k => { const s = out.map(x => x[k]).sort((a, b) => a - b); return [s[Math.floor(times * 0.05)], s[Math.floor(times * 0.95)]]; };
  return { xbox: ci("xbox"), steam: ci("steam"), critic: ci("critic") };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const items = JSON.parse(await readFile(new URL("../deals.json", import.meta.url), "utf8")).items;
  const rows = [];
  for (const g of items) {
    if (g.pack || !(g.ratings >= 100 && g.sn >= 500 && g.critic && g.src === "oc")) continue;
    const c = components(g); rows.push({ A: c.bayes, B: c.steam5, C: g.critic / 20 });
  }
  if (rows.length < 100) throw new Error(`Só ${rows.length} jogos com as três fontes; amostra pequena demais`);
  const r = estimateWeights(rows), ci = bootstrap(rows), pct = v => (100 * v).toFixed(0) + "%";
  console.log(`Jogos com as três fontes: ${rows.length}\n`);
  for (const [k, nome] of [["xbox", "Usuários Xbox"], ["steam", "Usuários Steam"], ["critic", "OpenCritic"]])
    console.log(`${nome.padEnd(16)} peso ótimo ${pct(r.weights[k])} (IC 90%: ${pct(ci[k][0])}–${pct(ci[k][1])}) · confiabilidade ${r.reliability[k].toFixed(2)} · viés a somar ${r.bias[k] >= 0 ? "+" : ""}${r.bias[k].toFixed(2)}`);
  console.log("\nConstantes atuais em scripts/score.mjs: W_XBOX/W_STEAM/W_CRITIC e BIAS. Atualize a página junto (tests/consistency.test.mjs avisa se divergirem).");
}
