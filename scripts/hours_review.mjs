// Lista os jogos mais bem colocados no ranking cuja duração NÃO é curada à mão (vem da Steam ou de estimativa),
// para você conferir e acrescentar em data/hours.json: "titulo-base": [horas, "a"|"m"|"b"] (alta, média, baixa confiança).
// A duração entra no score (peso 0,5); o erro típico da estimativa é de 1,5x, então é aqui que a revisão mais rende.
// Uso: node scripts/hours_review.mjs [N=30]
import { readFile, writeFile } from "node:fs/promises";
import { core, SAME_GAME_REST } from "./lib.mjs";
import { rawScore } from "./score.mjs";

/** Título-base sem sufixo de edição ("premium", "de luxo"…), que é como data/hours.json encontra as edições. */
export const hoursKey = title => { const c = core(title); for (const r of SAME_GAME_REST) if (c.endsWith(" " + r)) return c.slice(0, -r.length - 1); return c; };
const ORIGEM = { s: "mediana da Steam", p: "estimativa por regressão" };
/** Jogos (uma edição por título-base, sem pacotes) de maior valor bruto sem duração curada. */
export function hoursToReview(items, n = 30) {
  const best = new Map();
  for (const g of items) { if (g.pack) continue; const k = hoursKey(g.title), c = best.get(k); if (!c || rawScore(g) > c.raw) best.set(k, { g, raw: rawScore(g) }); }
  return [...best.values()].filter(({ g }) => g.hsrc !== "c" && g.rating && g.ratings >= 100)
    .sort((a, b) => b.raw - a.raw).slice(0, n)
    .map(({ g }) => ({ title: g.title, key: hoursKey(g.title), hours: g.hours ?? null, origem: g.hours ? (ORIGEM[g.hsrc] || "estimada pelo preço") : "sem estimativa", conf: g.hc || null }));
}
export function toMarkdown(rows) {
  return ["| # | Jogo | Horas hoje | Origem | Linha para `data/hours.json` |", "|---|---|---|---|---|",
    ...rows.map((r, i) => `| ${i + 1} | ${r.title} | ${r.hours ?? "?"} | ${r.origem} | \`"${r.key}": [${r.hours ?? "?"}, "m"]\` |`)].join("\n");
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const items = JSON.parse(await readFile(new URL("../deals.json", import.meta.url), "utf8")).items;
  const rows = hoursToReview(items, +process.argv[2] || 30);
  const md = `## Durações a revisar (topo do ranking sem horas curadas)\n\n${toMarkdown(rows)}\n`;
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, md, { flag: "a" });
}
