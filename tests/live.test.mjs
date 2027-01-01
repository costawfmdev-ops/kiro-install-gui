import test from "node:test";
import assert from "node:assert/strict";
import { parseBrowsePage, parseSigls, applySpy, parsePrices, parseReleaseYear, buildCriticsMap } from "../scripts/parsers.mjs";
import { sameGameBase, core } from "../scripts/lib.mjs";

// Teste "canário": consulta as APIs de verdade, uma vez cada, e confere se o formato ainda é o que os parsers esperam.
// Só roda com LIVE=1 (npm run test:live); o workflow semanal "Canário das APIs" abre uma issue se falhar.
const LIVE = process.env.LIVE === "1";
const UA = { "User-Agent": "xbox-ofertas/1.0 (https://github.com/costawfmdev-ops/kiro-install-gui)" };
const getJSON = async (url, init = {}) => { const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(60000) }); assert.ok(r.ok, `${url} -> HTTP ${r.status}`); return r.json(); };

test("API do Xbox (emerald/browse) ainda devolve ofertas no formato esperado", { skip: !LIVE }, async () => {
  const filters = Buffer.from(JSON.stringify({ orderby: { id: "orderby", choices: [{ id: "DiscountPercentage desc" }] } })).toString("base64");
  const res = await getJSON("https://emerald.xboxservices.com/xboxcomfd/browse?locale=pt-BR", { method: "POST", headers: { "content-type": "application/json", "ms-cv": "DGU1mcuYo0WMMp+F.1", "x-ms-api-version": "1.1" }, body: JSON.stringify({ Filters: filters, ReturnFilters: false, ChannelKeyToBeUsedInResponse: "BROWSE" }) });
  const pg = parseBrowsePage(res);
  assert.ok(pg.items.length >= 10, "menos de 10 ofertas na primeira página: formato mudou?");
  assert.ok(pg.hasMore && pg.ct, "token de paginação sumiu");
  for (const g of pg.items) { assert.ok(g.id && g.title && g.price > 0 && g.msrp > g.price); assert.equal(typeof g.ratings, "number"); }
  assert.ok(pg.items.some(g => g.img), "nenhuma capa: o campo images.boxArt mudou?");
  assert.ok(pg.items.some(g => g.released), "datas de lançamento sumiram");
});

test("catálogo do Game Pass (saindo em breve) responde", { skip: !LIVE }, async () => {
  const ids = parseSigls(await getJSON("https://catalog.gamepass.com/sigls/v2?id=393f05bf-e596-4ef6-9487-6d4fa0eab987&language=pt-BR&market=BR"));
  for (const id of ids) assert.match(id, /^[A-Z0-9]{12}$/);
});

test("busca da loja da Steam devolve app com id, nome e preço", { skip: !LIVE }, async () => {
  const s = await getJSON("https://store.steampowered.com/api/storesearch/?term=hades&cc=br&l=portuguese");
  const hit = (s.items || []).find(i => i.type === "app" && sameGameBase(core("Hades"), i.name));
  assert.ok(hit && hit.id, "não achou o Hades: formato da busca mudou?");
});

test("Steam: preços em lote e data de lançamento", { skip: !LIVE }, async () => {
  const p = parsePrices(await getJSON("https://store.steampowered.com/api/appdetails?appids=292030,1145360&filters=price_overview&cc=br"));
  assert.ok(Object.keys(p).length >= 1, "price_overview sumiu");
  assert.equal(parseReleaseYear(await getJSON("https://store.steampowered.com/api/appdetails?appids=292030&filters=release_date&cc=br&l=english"), 292030), 2015);
});

test("SteamSpy devolve avaliações, tempo de jogo e tags", { skip: !LIVE }, async () => {
  const e = applySpy({}, await getJSON("https://steamspy.com/api.php?request=appdetails&appid=292030"), "hoje");
  assert.ok(e.pos > 1000 && e.med > 0 && e.tags.length > 0, JSON.stringify(e).slice(0, 200));
});

test("Wikidata (SPARQL) ainda traz notas e IDs do OpenCritic", { skip: !LIVE }, async () => {
  const q = `SELECT ?item ?label ?score ?by ?ocid (MIN(YEAR(?pub)) AS ?year) WHERE {
    VALUES ?label { "Red Dead Redemption 2"@en } ?item rdfs:label ?label ; wdt:P31/wdt:P279* wd:Q7889 ; p:P444 ?st . ?st ps:P444 ?score ; pq:P447 ?by .
    OPTIONAL { ?item wdt:P577 ?pub } OPTIONAL { ?item wdt:P2864 ?ocid } } GROUP BY ?item ?label ?score ?by ?ocid`;
  const res = await getJSON("https://query.wikidata.org/sparql?" + new URLSearchParams({ query: q }), { headers: { Accept: "application/sparql-results+json" } });
  const map = buildCriticsMap(res.results.bindings);
  const e = (map[core("Red Dead Redemption 2")] || [])[0];
  assert.ok(e && e.oc > 50 && e.id, "RDR2 sem nota do OpenCritic no Wikidata: modelo de dados mudou?");
});
