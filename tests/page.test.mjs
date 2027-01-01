import test from "node:test";
import assert from "node:assert/strict";
import { openPage, fixture, wait } from "./helpers.mjs";

test("carrega, mostra os jogos e sem erro de script", async () => {
  const { d, titles } = await openPage();
  assert.ok(titles().length >= 8);
  assert.match(d.getElementById("status").textContent, /Xbox Store/);
});

test("agrupa edições do mesmo jogo na mais barata e lista as outras", async () => {
  const { d, fire, titles, card } = await openPage();
  assert.equal(titles().filter(t => t === "Jogo Otimo").length, 1);
  assert.match(card("Jogo Otimo").textContent, /\+1 outra edição/);
  fire("ungroup", true);
  assert.equal(titles().filter(t => t === "Jogo Otimo").length, 2);
});

test("ranking: mais barato e melhor avaliado ganha de pior avaliado e de mais caro", async () => {
  const { d, titles } = await openPage();
  const t = titles();
  assert.ok(t.indexOf("Jogo Otimo") < t.indexOf("Jogo Ruim"), "nota baixa não pode ganhar");
  assert.ok(t.indexOf("Jogo Otimo") < t.indexOf("Jogo Caro"), "preço alto não pode ganhar");
});

test("rigor com a nota alto afasta o jogo mal avaliado ainda mais", async () => {
  const a = await openPage(); const b = await openPage();
  const rank = p => p.titles().indexOf("Jogo Ruim");
  b.fire("qexp", "4");
  assert.ok(rank(b) >= rank(a));
});

test("plano de assinatura oculta o que já está incluído", async () => {
  const { fire, titles } = await openPage();
  assert.ok(titles().includes("No Game Pass"));
  fire("gp", "ult");
  assert.ok(!titles().includes("No Game Pass"));
  fire("gp", "pc");                       // outro plano não oculta
  assert.ok(titles().includes("No Game Pass"));
});

test("filtros de duração e co-op", async () => {
  const { fire, titles } = await openPage();
  fire("dur", "short");
  assert.deepEqual(titles(), ["Jogo Curto"]);
  fire("dur", ""); fire("coop", true);
  assert.deepEqual(titles(), ["Jogo Curto"]);
  fire("coop", false); fire("dur", "long");
  assert.deepEqual(titles(), ["Jogo Longo"]);
});

test("comparação com a Steam: tag e filtro", async () => {
  const { fire, titles, card } = await openPage();
  assert.match(card("Com Steam").textContent, /mais barato na Steam/);
  fire("nosteam", true);
  assert.ok(!titles().includes("Com Steam"));
});

test("OpenCritic aparece com link e % que recomendam", async () => {
  const { card } = await openPage();
  const c = card("Com Critica");
  assert.match(c.textContent, /OpenCritic: 90/); assert.match(c.textContent, /91% recomendam/);
  assert.equal(c.querySelector('a[href*="opencritic.com/game/99"]').textContent, "90");
});

test("'Por que esse score?' traz a conta com os números", async () => {
  const { card } = await openPage();
  const t = card("Jogo Otimo").textContent;
  assert.match(t, /Por que esse score\?/); assert.match(t, /Qualidade:/); assert.match(t, /Confiança:/); assert.match(t, /Valor/);
});

test("filtros vão para a URL e voltam ao abrir o link", async () => {
  const p1 = await openPage();
  p1.fire("dur", "mid"); p1.fire("nobundle", true); p1.fire("gp", "ult"); p1.fire("qexp", "4");
  const hash = p1.w.location.hash;
  assert.match(hash, /dur=mid/); assert.match(hash, /nobundle=1/); assert.match(hash, /gp=ult/); assert.match(hash, /qexp=4/);
  const p2 = await openPage({ hash });
  assert.equal(p2.d.getElementById("dur").value, "mid");
  assert.equal(p2.d.getElementById("nobundle").checked, true);
  assert.equal(p2.d.getElementById("gp").value, "ult");
  assert.equal(p2.d.getElementById("qexp").value, "4");
});

test("sem filtros a URL fica limpa", async () => {
  const { w } = await openPage();
  assert.equal(w.location.hash, "");
});

test("perfis aplicam filtros e pesos", async () => {
  const { d, fire, titles } = await openPage();
  fire("preset", "short");
  assert.equal(d.getElementById("dur").value, "short");
  assert.equal(d.getElementById("hexp").value, "0.25");
  assert.equal(d.getElementById("pexp").value, "0.5");
  fire("preset", "master");
  assert.equal(d.getElementById("qexp").value, "4");
  assert.ok(!titles().includes("Jogo Ruim"));         // nota mínima 4,2
  fire("preset", "");
  assert.equal(d.getElementById("qexp").value, "3");       // volta ao padrão
  assert.equal(d.getElementById("pexp").value, "0.1");
});

test("modo orçamento respeita custo e nº de jogos e é ótimo (comparado com força bruta)", async () => {
  const { w } = await openPage();
  const { knapsack } = w.XO;
  for (let t = 0; t < 200; t++) {
    const items = Array.from({ length: 8 }, () => ({ w: 1 + Math.floor(Math.random() * 30), v: Math.random() * 100 }));
    const cap = 10 + Math.floor(Math.random() * 60);
    const maxItems = 1 + Math.floor(Math.random() * 5);
    const pick = knapsack(items, cap, maxItems);
    const cost = pick.reduce((a, i) => a + items[i].w, 0), val = pick.reduce((a, i) => a + items[i].v, 0);
    let best = 0;
    for (let m = 0; m < 256; m++) {
      let c = 0, v = 0, n = 0;
      for (let i = 0; i < 8; i++) if (m & (1 << i)) { c += items[i].w; v += items[i].v; n++; }
      if (c <= cap && n <= maxItems && v > best) best = v;
    }
    assert.ok(cost <= cap); assert.ok(pick.length <= maxItems); assert.ok(Math.abs(val - best) < 1e-9);
  }
});

test("botão de orçamento monta o combo na tela", async () => {
  const { d, fire } = await openPage();
  d.getElementById("budget").value = "100";
  d.getElementById("mkbudget").click();
  const out = d.getElementById("budgetOut");
  assert.equal(out.style.display, "block");
  assert.match(out.textContent, /Melhor combinação para/);
  assert.match(out.textContent, /Total/);
});

test("lista de desejos: salva alvo, mostra tag e banner", async () => {
  const { d, card, w } = await openPage({ prompt: () => "25" });
  card("Jogo Curto").querySelector("[data-watch]").click();
  assert.deepEqual(JSON.parse(w.localStorage.getItem("xbox-prefs-v1")).watch, { D: 25 });
  assert.match(card("Jogo Curto").textContent, /no preço-alvo!/);
  assert.match(d.getElementById("banner").textContent, /preço-alvo/);
  d.getElementById("watchonly").checked = true; d.getElementById("watchonly").dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.equal(d.querySelectorAll("article").length, 1);
});

test("aviso quando os dados têm mais de 24 h", async () => {
  const velho = new Date(Date.now() - 48 * 36e5).toISOString();
  const { d } = await openPage({ generatedAt: velho });
  assert.match(d.getElementById("banner").textContent, /48 h/);
  const novo = await openPage();
  assert.equal(novo.d.getElementById("banner").style.display, "none");
});

test("rodapé cita as fontes com datas", async () => {
  const { d } = await openPage();
  const t = d.getElementById("credits").textContent;
  for (const s of ["SteamSpy", "OpenCritic", "Wikidata", "Game Pass"]) assert.match(t, new RegExp(s));
});

test("histórico de preço: percentil e gráfico", async () => {
  const items = fixture(); items[0].pp = 96; items[0].ph = [[0, 50], [5, null], [10, 20]];
  const { card } = await openPage({ items });
  const c = card("Jogo Otimo");
  assert.match(c.textContent, /mais baixo que 96%/); assert.ok(c.querySelector("svg path"));
  assert.match(c.textContent, /preço na melhor faixa/);
});

test("link 'corrigir dados' abre o formulário com o jogo preenchido", async () => {
  const { card } = await openPage();
  const href = [...card("Jogo Caro").querySelectorAll("a")].find(a => /corrigir/.test(a.textContent)).href;
  assert.match(href, /issues\/new\?template=corrigir-dados\.yml/); assert.match(href, /jogo=Jogo%20Caro/);
});

test("horas efetivas: teto de 60 h e desconto para duração de baixa confiança", async () => {
  const items = fixture();
  items.push({ ...items[0], id: "L1", title: "Maratona", k: "maratona", hours: 200, hc: "m" });
  items.push({ ...items[0], id: "L2", title: "Maratona Online", k: "maratona online", hours: 100, hc: "b" });
  const { w } = await openPage({ items });
  const e = id => w.XO.enrich(items.find(x => x.id === id));
  assert.equal(e("L1").he, 60);
  assert.equal(e("L2").he, 36);          // 60 (teto) × 0,6
  assert.equal(e("L1").hours, 200);       // a exibição mantém a duração informada
});

/* ---- modelo de score: qualidade manda, promoção é oportunidade, preço desempata ---- */
const gamesQ = () => {
  const b = { price: 30, msrp: 100, genre: "Ação", released: "2019-05-01", hsrc: "c", hc: "m" };
  return [
    { ...b, id: "EX", title: "Excelente Caro", k: "excelente caro", price: 150, msrp: 300, rating: 4.9, ratings: 20000, hours: 40 },
    { ...b, id: "MB", title: "Mediano Barato", k: "mediano barato", price: 8, msrp: 53, rating: 4.1, ratings: 2000, hours: 20 },
    { ...b, id: "D60", title: "Desconto 60", k: "desconto 60", price: 40, msrp: 100, rating: 4.5, ratings: 3000, hours: 20 },
    { ...b, id: "D90", title: "Desconto 90", k: "desconto 90", price: 40, msrp: 400, rating: 4.5, ratings: 3000, hours: 20 },
    { ...b, id: "D30", title: "Desconto 30", k: "desconto 30", price: 40, msrp: 57, rating: 4.5, ratings: 3000, hours: 20 },
  ];
};

test("qualidade manda: jogo excelente e caro ganha de jogo mediano e baratíssimo", async () => {
  const { titles } = await openPage({ items: gamesQ() });
  const t = titles();
  assert.ok(t.indexOf("Excelente Caro") < t.indexOf("Mediano Barato"));
});

test("desconto satura em 60%: 90% não pontua mais que 60%, mas ambos ganham de 30%", async () => {
  const { w } = await openPage({ items: gamesQ() });
  const f = id => w.XO.all().find(g => g.id === id).dfac;
  assert.ok(Math.abs(f("D60") - f("D90")) < 1e-9);
  assert.ok(f("D60") > f("D30"));
});

test("peso do preço no máximo favorece o barato; no zero ignora o preço", async () => {
  const a = await openPage({ items: gamesQ() });
  a.fire("pexp", "1"); a.fire("qexp", "1");
  const ta = a.titles();
  assert.ok(ta.indexOf("Mediano Barato") < ta.indexOf("Excelente Caro"));
  const b = await openPage({ items: gamesQ() });
  b.fire("pexp", "0");
  assert.ok(b.w.XO.all().every(g => g.pfac === 1));
});

test("pesos novos vão para a URL e voltam", async () => {
  const p1 = await openPage(); p1.fire("pexp", "0.5"); p1.fire("dexp", "1.5");
  assert.match(p1.w.location.hash, /pexp=0\.5/); assert.match(p1.w.location.hash, /dexp=1\.5/);
  const p2 = await openPage({ hash: p1.w.location.hash });
  assert.equal(p2.d.getElementById("pexp").value, "0.5"); assert.equal(p2.d.getElementById("dexp").value, "1.5");
});

test("bônus de melhor faixa do histórico (pp>=90) entra no fator de promoção", async () => {
  const it = gamesQ(); it[2].pp = 95; it[3].low = 20;   // D90 já esteve mais barato (não está no mínimo); D60 está na melhor faixa
  const { w } = await openPage({ items: it });
  const g = w.XO.all().find(x => x.id === "D60"), h = w.XO.all().find(x => x.id === "D90");
  assert.equal(h.atLow, false);
  assert.ok(Math.abs(g.dfac / h.dfac - 1.1) < 1e-9);
});
