// Baixa do Wikidata (aberto, sem chave) os dados do OpenCritic e do Metacritic e grava data/critics.json:
// { titles: { "titulo-base": [{ y: ano, oc: notaOpenCritic0a100, rec: %recomendam, id: idOpenCritic, mc: notaMetacritic }] } }
// Não acessa opencritic.com nem metacritic.com. Pula se o arquivo tem menos de 7 dias (FORCE=1 ignora).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { buildCriticsMap, WD } from "./parsers.mjs";

const OUT = new URL("../data/critics.json", import.meta.url);
try {
  const old = JSON.parse(await readFile(OUT, "utf8"));
  if (!process.env.FORCE && old.version === 3 && Date.now() - Date.parse(old.generatedAt) < 7 * 864e5) { console.log("critics.json recente; nada a fazer"); process.exit(0); }
} catch { /* não existe ainda */ }

const query = `
SELECT ?item ?label ?score ?by ?ocid (MIN(YEAR(?pub)) AS ?year) WHERE {
  ?item wdt:P31/wdt:P279* wd:Q7889 ; p:P444 ?st ; rdfs:label ?label .
  ?st ps:P444 ?score ; pq:P447 ?by .
  FILTER(LANG(?label)="en" && REGEX(STR(?score),"^[0-9]{1,3}(/100|%)$"))
  FILTER(?by IN (wd:${WD.OPENCRITIC}, wd:${WD.METACRITIC}, wd:${WD.CRITICDB}))
  OPTIONAL { ?item wdt:P577 ?pub }
  OPTIONAL { ?item wdt:P2864 ?ocid }
} GROUP BY ?item ?label ?score ?by ?ocid`;

const r = await fetch("https://query.wikidata.org/sparql?" + new URLSearchParams({ query }), {
  headers: { Accept: "application/sparql-results+json", "User-Agent": "xbox-ofertas/1.0 (https://github.com/costawfmdev-ops/kiro-install-gui)" },
  signal: AbortSignal.timeout(170000),
});
if (!r.ok) throw new Error("Wikidata HTTP " + r.status);
const rows = (await r.json()).results.bindings;

const map = buildCriticsMap(rows);
if (Object.keys(map).length < 1000) throw new Error("Poucos títulos retornados; abortando");
await mkdir(new URL("../data/", import.meta.url), { recursive: true });
await writeFile(OUT, JSON.stringify({ version: 3, generatedAt: new Date().toISOString(), source: "Wikidata (P444, P2864)", titles: map }));
const all = Object.values(map).flat();
console.log(Object.keys(map).length, "títulos |", "com OpenCritic:", all.filter(e => e.oc != null).length, "| com id:", all.filter(e => e.id).length, "| só Metacritic:", all.filter(e => e.oc == null && e.mc != null).length, "| só CriticDB:", all.filter(e => e.oc == null && e.mc == null).length);
