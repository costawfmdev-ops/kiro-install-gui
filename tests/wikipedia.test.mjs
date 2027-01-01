import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseArticle, titleMatches, yearsCompatible, queryTitle, fetchExact, searchArticles, resolveGame } from "../scripts/wikipedia.mjs";

const fx = n => JSON.parse(readFileSync(new URL("./fixtures/api/" + n, import.meta.url), "utf8"));
const arts = fx("wikipedia-articles.json");
const noWait = { minIntervalMs: 0, sleep: async () => {} };

test("artigo: Metacritic e % do OpenCritic da tabela de recepção (texto real)", () => {
  const lies = parseArticle(arts["Lies of P"]);
  assert.ok(lies.mc >= 70 && lies.mc <= 95, "MC " + lies.mc); assert.ok(lies.rec >= 70 && lies.rec <= 100, "% " + lies.rec);
  assert.ok(lies.years.includes(2023));
  const fh5 = parseArticle(arts["Forza Horizon 5"]); assert.ok(fh5.mc >= 85 && fh5.mc <= 95);
  const mine = parseArticle(arts["Minecraft"]); assert.ok(mine.mc >= 70 && mine.mc <= 100, "mediana das plataformas " + mine.mc);
});
test("artigo: marcador 'wikidata' não é nota, e texto sem ficha de jogo é ignorado", () => {
  assert.equal(parseArticle(arts["Battlefield 1"]).mc, null);
  assert.equal(parseArticle("{{Infobox person|name=X}} texto"), null);
  assert.equal(parseArticle(""), null);
  const sem = parseArticle("{{Infobox video game\n| released = 2020\n}}\nsem tabela"); assert.deepEqual(sem, { years: [2020], mc: null, oc: null, rec: null });
});
test("artigo: OpenCritic em nota (x/100) e em % no mesmo bloco; referências não atrapalham", () => {
  const w = "{{Infobox video game\n| released = {{Video game release|WW|May 1, 2021}}\n}}\n{{Video game reviews\n| MC = PC: 80/100<ref>a 1/100 b</ref><br>PS5: 84/100\n| OC = 88/100<ref name=x>{{cite web|url=u}}</ref> (91% recommend)\n}}\n";
  const a = parseArticle(w); assert.equal(a.mc, 84); assert.equal(a.oc, 88); assert.equal(a.rec, 91); assert.deepEqual(a.years, [2021]);
});

test("título do artigo combina com o jogo; o artigo da série não", () => {
  assert.equal(titleMatches("Starfield (video game)", ["Starfield"]), true);
  assert.equal(titleMatches("Ryse: Son of Rome", ["Ryse: Edição Lendária", "Ryse"]), true);
  assert.equal(titleMatches("Mortal Kombat X", ["Mortal Kombat XL"]), true);
  assert.equal(titleMatches("PlayStation Network", ["Call of Duty: Black Ops II"]), false);
  assert.equal(titleMatches("Pokémon Gold and Silver", ["Gold Edition de Call of Duty"]), false);
  assert.equal(titleMatches("", ["X"]), false);
});
test("ano do artigo compatível (±8) com algum ano do jogo; sem dados, aceita", () => {
  assert.equal(yearsCompatible([2016], [2026, 2017]), false === (Math.abs(2016 - 2017) > 8));
  assert.equal(yearsCompatible([2006], [2025]), false);
  assert.equal(yearsCompatible([], [2020]), true); assert.equal(yearsCompatible([2020], []), true);
});
test("título de consulta: tira ™®, parênteses e sufixo de edição", () => {
  assert.equal(queryTitle("Assassin's Creed® Odyssey - Edição Gold"), "Assassin's Creed Odyssey");
  assert.equal(queryTitle("Forza Horizon 5 (Xbox One)"), "Forza Horizon 5");
  assert.equal(queryTitle("Dead by Daylight Deluxe Edition"), "Dead by Daylight");
});

/* ---------- chamadas com API simulada ---------- */
const jsonRes = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers });
const apiFor = articles => async url => {
  const q = new URL(url).searchParams;
  if (q.get("list") === "search") return jsonRes(fx("wikipedia-search.json"));
  const titles = q.get("titles").split("|");
  const pages = titles.map(t => articles[t] ? { title: t, revisions: [{ slots: { main: { content: articles[t] } } }] } : { title: t, missing: true });
  return jsonRes({ query: { pages } });
};

test("busca exata em lote e busca por texto (sem Wikidata)", async () => {
  const fetchFn = apiFor(arts);
  const r = await fetchExact(["Lies of P", "Jogo Que Não Existe"], { fetchFn, ...noWait });
  assert.deepEqual(Object.keys(r), ["Lies of P"]);
  const s = await searchArticles("Lies of P", { fetchFn, ...noWait });
  assert.ok(s.some(p => p.title === "Lies of P"));
});
test("resolve o jogo: título exato, cai para a busca e rejeita artigo errado", async () => {
  const fetchFn = apiFor(arts), opts = { fetchFn, ...noWait };
  const exact = await fetchExact(["Lies of P"], opts);
  const r = await resolveGame({ names: ["Lies of P"], years: [2023, null] }, opts, exact);
  assert.equal(r.page, "Lies of P"); assert.ok(r.mc > 70);
  const viaBusca = await resolveGame({ names: ["Lies of P"], years: [2023] }, opts, {});
  assert.equal(viaBusca?.page, "Lies of P");
  assert.equal(await resolveGame({ names: ["Lies of P"], years: [1995] }, opts, exact), null);          // ano incompatível
  assert.equal(await resolveGame({ names: ["Forza Motorsport"], years: [2023] }, opts, { "Forza Motorsport": { title: "Forza", text: arts["Forza"] } }), null);   // página da série: sem nota, não vale
});
test("limite de taxa: espera o Retry-After e tenta de novo; segunda vez seguida é erro", async () => {
  let n = 0; const sleeps = [];
  const ok = await fetchExact(["Lies of P"], { fetchFn: async () => (++n === 1 ? jsonRes({}, 429, { "retry-after": "7" }) : apiFor(arts)("?titles=Lies%20of%20P".replace("?", "https://x/?"))), minIntervalMs: 0, sleep: async ms => sleeps.push(ms) });
  assert.ok(sleeps.includes(7000)); assert.ok(ok["Lies of P"]);
  await assert.rejects(fetchExact(["A"], { fetchFn: async () => jsonRes({}, 429), ...noWait }), /limite da API/);
});
test("identifica-se e respeita o intervalo mínimo entre chamadas", async () => {
  const seen = [], t = [];
  const fetchFn = async (url, init) => { seen.push(init.headers["user-agent"]); t.push(Date.now()); return jsonRes({ query: { pages: [] } }); };
  await fetchExact(["A"], { fetchFn, minIntervalMs: 60, sleep: ms => new Promise(r => setTimeout(r, ms)) });
  await fetchExact(["B"], { fetchFn, minIntervalMs: 60, sleep: ms => new Promise(r => setTimeout(r, ms)) });
  assert.ok(seen.every(u => /xbox-ofertas/.test(u))); assert.ok(t[1] - t[0] >= 55, "intervalo " + (t[1] - t[0]));
});
