import test from "node:test";
import assert from "node:assert/strict";
import { parseBrowsePage, parseSigls, applySpy, parsePrices, parseReleaseYear } from "../scripts/parsers.mjs";
import { sameGameBase, core } from "../scripts/lib.mjs";
import { OC_BASE, OC_UA, parseRobots, robotsAllows, parseSitemapIndex, parseGameSitemap, parseGamePage, readPageHead } from "../scripts/opencritic.mjs";
import { parseArticle, fetchExact } from "../scripts/wikipedia.mjs";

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

test("OpenCritic: robots.txt libera /game/, o sitemap lista jogos e a página ainda traz a nota no JSON-LD", { skip: !LIVE }, async () => {
  const get = async u => { const r = await fetch(u, { headers: { "user-agent": OC_UA } }); assert.ok(r.ok, `${u} -> HTTP ${r.status}`); return r.text(); };
  const rules = parseRobots(await get(OC_BASE + "/robots.txt"));
  assert.ok(robotsAllows(rules, "/game/3717/x") && robotsAllows(rules, "/sitemap.xml"), "o robots.txt passou a proibir a coleta: pare");
  const sm = parseSitemapIndex(await get(OC_BASE + "/sitemap.xml"));
  assert.ok(sm.length >= 3, "sitemap de jogos mudou de formato");
  assert.ok(Object.keys(parseGameSitemap(await get(sm[sm.length - 1].loc))).length > 500, "sitemap de jogos vazio");
  const page = parseGamePage((await readPageHead(OC_BASE + "/game/3717/red-dead-redemption-2")).html);
  assert.ok(page && page.score >= 85 && page.count > 100 && page.year === 2018, "a página do RDR2 mudou de formato: " + JSON.stringify(page));
});

test("Wikipédia: artigo de jogo traz Metacritic na tabela de recepção", { skip: !LIVE }, async () => {
  const r = await fetchExact(["Lies of P"]);
  const a = parseArticle(r["Lies of P"]?.text);
  assert.ok(a && a.mc > 60, "tabela de recepção mudou de formato: " + JSON.stringify(a));
});
