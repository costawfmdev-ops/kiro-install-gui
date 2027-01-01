import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBrowsePage, parseSigls, applySpy, parsePrices, parseReleaseYear, buildCriticsMap } from "../scripts/parsers.mjs";
import { sameGameBase, lookupCritic, core } from "../scripts/lib.mjs";

// Respostas reais gravadas em tests/fixtures/api. Se uma API mudar de formato, o teste semanal `npm run test:live`
// (workflow "Canário das APIs") falha e abre uma issue; estes testes garantem que os parsers continuam certos para o formato gravado.
const fx = n => JSON.parse(readFileSync(new URL("./fixtures/api/" + n, import.meta.url), "utf8"));

test("Xbox: página de ofertas vira itens; descarta sem desconto e o que não é jogo", () => {
  const pg = parseBrowsePage(fx("emerald-browse.json"));
  const ids = pg.items.map(i => i.id);
  assert.ok(!ids.includes("SEMDESCONTO") && !ids.includes("NAOJOGO"));
  assert.equal(pg.items.length, 5);
  assert.equal(pg.reachedEnd, true);                    // apareceu um item sem promoção: fim da lista ordenada por desconto
  for (const g of pg.items) {
    assert.ok(g.id && g.title && g.k === core(g.title));
    assert.ok(g.price > 0 && g.msrp > g.price, g.title);
    assert.equal(typeof g.rating, "number"); assert.equal(typeof g.ratings, "number");
    assert.ok(Array.isArray(g.platforms));
  }
});

test("Xbox: planos do Game Pass, pacote e capa", () => {
  const items = parseBrowsePage(fx("emerald-browse.json")).items;
  const skate = items.find(g => g.id === "BNKDKQXMXRR2");
  assert.ok(Array.isArray(skate.gp) && skate.gp.length >= 1);
  assert.equal(items.find(g => /Pacote Mortal Kombat/.test(g.title)).pack, 1);
  const comCapa = items.filter(g => g.img);
  assert.ok(comCapa.length >= 2);
  assert.ok(comCapa.every(g => /^apps\./.test(g.img) && !g.img.startsWith("http")));
  assert.ok(items.filter(g => g.ratings < 100).every(g => !g.img));         // capa só para 100+ avaliações
});

test("Xbox: token de paginação e resposta vazia", () => {
  const pg = parseBrowsePage(fx("emerald-browse.json"));
  assert.ok(pg.ct && typeof pg.hasMore === "boolean");
  assert.deepEqual(parseBrowsePage({}), { items: [], hasMore: false, ct: null, reachedEnd: true });
});

test("Game Pass: lista de IDs do catálogo público", () => {
  const ids = parseSigls(fx("gamepass-sigls.json"));
  assert.ok(ids.size >= 1);
  for (const id of ids) assert.match(id, /^[A-Z0-9]{12}$/);
  assert.equal(parseSigls(null).size, 0);
});

test("SteamSpy: avaliações, tempo de jogo, donos e tags", () => {
  const e = applySpy({}, fx("steamspy-appdetails.json"), "2026-01-01");
  assert.ok(e.pos > 100000 && e.neg > 0);
  assert.ok(e.med > 0 && e.avg >= e.med * 0.5);
  assert.ok(e.own >= 1e6);
  assert.ok(e.tags.length > 0 && e.tags.length <= 12 && e.tags.every(t => typeof t === "string"));
  assert.ok(e.ts > 0);                                    // The Witcher 3 tem muito voto em Singleplayer
  assert.equal(e.tg, 1); assert.equal(e.upd, "2026-01-01");
  assert.ok(!("mp" in e) && !("co" in e));                // flags derivadas ficam em fetch_deals
});

test("SteamSpy: resposta sem tags não quebra", () => {
  const e = applySpy({}, { positive: 10, negative: 2, average_forever: 600, median_forever: 300, owners: "1,000 .. 2,000", tags: [] }, "d");
  assert.deepEqual(e.tags, []); assert.equal(e.own, 1000); assert.equal(e.avg, 10); assert.equal(e.med, 5);
});

test("Steam: preços em lote e ano de lançamento", () => {
  const p = parsePrices(fx("steam-prices.json"));
  assert.ok(Object.keys(p).length >= 2);
  for (const [, [final, initial]] of Object.entries(p)) { assert.ok(final > 0 && initial >= final); }
  assert.equal(parseReleaseYear(fx("steam-release.json"), 292030), 2015);
  assert.equal(parseReleaseYear({}, 1), 0);
});

test("Steam: busca da loja casa o jogo certo e não o 'Hades II'", () => {
  const s = fx("steam-storesearch.json");
  const hit = s.items.find(i => i.type === "app" && sameGameBase(core("Hades"), i.name));
  assert.ok(hit); assert.equal(hit.name, "Hades");
});

test("Wikidata: mapa de notas com OpenCritic, %, ID, Metacritic e CriticDB", () => {
  const map = buildCriticsMap(fx("wikidata-critics.json").results.bindings);
  const rdr = map[core("Red Dead Redemption 2")];
  assert.ok(rdr && rdr.length >= 1);
  const e = rdr[0];
  assert.ok(e.oc >= 50 && e.oc <= 100, "nota OpenCritic"); assert.ok(e.y >= 2018);
  const all = Object.values(map).flat();
  assert.ok(all.some(x => x.id) && all.some(x => x.rec != null));
  const r = lookupCritic("Red Dead Redemption 2", 2018, map);
  assert.equal(r.src, "oc"); assert.ok(r.critic > 50);
});
