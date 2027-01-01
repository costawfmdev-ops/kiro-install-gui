import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { buildFeed, pickFeedItems, xmlEsc } from "../scripts/make_feed.mjs";

const g = o => ({ id: "X" + Math.random().toString(36).slice(2, 7), k: "jogo", title: "Jogo", price: 40, msrp: 100, rating: 4.7, ratings: 5000, hours: 20, ...o });
const parse = xml => new (new JSDOM("").window.DOMParser)().parseFromString(xml, "application/xml");

test("feed só inclui jogos 'Muito bom' ou melhor, sem pacotes, uma edição por jogo", () => {
  const items = [
    g({ id: "A", k: "a", title: "Ótimo A", price: 50 }), g({ id: "A2", k: "a", title: "Ótimo A Deluxe", price: 80 }),
    g({ id: "B", k: "b", title: "Ruim B", rating: 2.5, price: 10 }),
    g({ id: "P", k: "p", title: "Pacote P", pack: 1 }),
    g({ id: "C", k: "c", title: "Regular C", rating: 4.0, price: 95 }),
  ];
  const ids = pickFeedItems(items).map(x => x.g.id);
  assert.deepEqual(ids, ["A"]);
});

test("itens da lista de desejos no alvo vêm primeiro e são marcados", () => {
  const items = [g({ id: "A", k: "a", title: "Ótimo A", price: 50 }), g({ id: "W", k: "w", title: "Desejado", rating: 3.0, price: 20 })];
  const picked = pickFeedItems(items, [{ id: "W", target: 25 }, { id: "A", target: 10 }]);
  assert.equal(picked[0].g.id, "W"); assert.equal(picked[0].kind, "alvo");
  assert.ok(!picked.some(p => p.g.id === "A" && p.kind === "alvo"));     // A não chegou ao alvo de R$ 10
});

test("XML bem formado, com escape, links e ids que mudam com o preço", () => {
  const items = [g({ id: "A", k: "a", title: "Tom & Jerry <Edição> \"Especial\"", price: 50 })];
  const xml = buildFeed({ items, watch: [], generatedAt: "2026-01-01T00:00:00.000Z", pageUrl: "https://x/p.html", feedUrl: "https://x/feed.xml" });
  const doc = parse(xml);
  assert.equal(doc.getElementsByTagName("parsererror").length, 0);
  assert.equal(doc.getElementsByTagName("entry").length, 1);
  assert.match(doc.querySelector("entry title").textContent, /Tom & Jerry <Edição>/);
  assert.match(doc.querySelector("entry link").getAttribute("href"), /xbox\.com\/pt-BR\/games\/store\/-\/A/);
  const xml2 = buildFeed({ items: [{ ...items[0], price: 45 }], watch: [], generatedAt: "2026-01-02T00:00:00.000Z", pageUrl: "p", feedUrl: "f" });
  assert.notEqual(parse(xml).querySelector("entry id").textContent, parse(xml2).querySelector("entry id").textContent);
});

test("xmlEsc escapa os cinco caracteres", () => {
  assert.equal(xmlEsc(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&apos;&amp;&apos;&lt;/a&gt;");
});
