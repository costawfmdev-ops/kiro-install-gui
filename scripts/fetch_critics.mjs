// Baixa do Wikidata (aberto, sem chave) as notas da crítica em escala 0–100 e grava data/critics.json:
// { "titulo-base": [{ y: anoDeLancamento, s: notaMediana }] }. Pula se o arquivo tem menos de 7 dias (FORCE=1 ignora).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { norm, core } from "./lib.mjs";

const OUT = new URL("../data/critics.json", import.meta.url);
try {
  const old = JSON.parse(await readFile(OUT, "utf8"));
  if (!process.env.FORCE && Date.now() - Date.parse(old.generatedAt) < 7 * 864e5) { console.log("critics.json recente; nada a fazer"); process.exit(0); }
} catch { /* não existe ainda */ }

const query = `
SELECT ?item ?label ?score (MIN(YEAR(?pub)) AS ?year) WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7889 ; p:P444 ?st ; rdfs:label ?label .
  ?st ps:P444 ?score ; pq:P447 ?by .
  FILTER(LANG(?label)="en" && REGEX(STR(?score),"^[0-9]{2,3}/100$"))
  FILTER(?by IN (wd:Q21039459, wd:Q131917281, wd:Q117190337, wd:Q150248))
  OPTIONAL { ?item wdt:P577 ?pub }
} GROUP BY ?item ?label ?score`;

const r = await fetch("https://query.wikidata.org/sparql?" + new URLSearchParams({ query }), {
  headers: { Accept: "application/sparql-results+json", "User-Agent": "xbox-ofertas/1.0 (https://github.com/costawfmdev-ops/kiro-install-gui)" },
  signal: AbortSignal.timeout(170000),
});
if (!r.ok) throw new Error("Wikidata HTTP " + r.status);
const rows = (await r.json()).results.bindings;

const byItem = new Map();
for (const b of rows) {
  const s = parseInt(b.score.value, 10); if (!(s > 0 && s <= 100)) continue;
  const it = byItem.get(b.item.value) || { label: b.label.value, y: b.year ? +b.year.value : null, scores: [] };
  it.scores.push(s); byItem.set(b.item.value, it);
}
const med = a => { a = [...a].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
const map = {};
for (const it of byItem.values()) {
  if (!it.y) continue;                       // sem ano não dá para desambiguar
  for (const k of new Set([core(it.label), norm(it.label)])) (map[k] ||= []).push({ y: it.y, s: med(it.scores) });
}
if (Object.keys(map).length < 1000) throw new Error("Poucos títulos retornados; abortando");
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), source: "Wikidata (P444)", titles: map }));
console.log(Object.keys(map).length, "títulos com nota");
