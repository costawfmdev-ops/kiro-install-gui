import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import axe from "axe-core";
import { openPage, fixture, wait } from "./helpers.mjs";

const PICKS = { mode: "picks", profile: { done: true } };
const pad = n => String(n).padStart(2, "0");
const endsIn = days => { const d = new Date(Date.now() + days * 864e5); return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()} 12:00:00`; };
const mk = (id, title, over = {}) => ({ id, k: title.toLowerCase(), title, price: 30, msrp: 100, rating: 4.8, ratings: 5000, genre: "Ação", released: "2019-05-01", hours: 20, hsrc: "c", hc: "m", sid: 1, sn: 20000, sr: 96, critic: 90, cc: 40, src: "oc", ...over });
const picksTitles = d => [...d.querySelectorAll("article.pick h3")].map(h => h.textContent.trim());
const sectionTitles = d => [...d.querySelectorAll(".ps h2")].map(h => h.firstChild.textContent.trim());

test("veredito: comprar, game pass, poucos dados, evitar", async () => {
  const p = await openPage({ items: [mk("a", "Otimo"), mk("b", "Ruim", { rating: 2.5, sr: 40, critic: 50, sid: 1 })] });
  const { XO } = p.w;
  const e = over => XO.enrich({ ...mk("x", "Teste"), ...over });
  assert.equal(XO.verdictOf(e({})), "comprar");
  assert.equal(XO.verdictOf(e({ rating: 0, ratings: 0, sid: undefined, sn: 0, sr: undefined, critic: undefined, cc: 0 })), "poucos");
  assert.equal(XO.verdictOf(e({ gp: ["ult"] })), "gamepass");
  assert.equal(XO.verdictOf(e({ low: 20 })), "comprar");                 // já esteve mais barato: só avisa, não tira da lista
  assert.equal(XO.verdictOf(e({ rating: 2.5, ratings: 5000, sr: 40, critic: 50, price: 90 })), "evitar");
  // só uma fonte: nunca passa de "considerar" quando a faixa é muito-bom
  const one = e({ sid: undefined, sn: 0, sr: undefined, critic: undefined, cc: 0, rating: 4.4, price: 55 });
  assert.equal(one.confLevel, "baixa");
  assert.equal(one.tier, "muito-bom");
  assert.notEqual(XO.verdictOf(one), "comprar");
  const imp = e({ sid: undefined, sn: 0, sr: undefined, critic: undefined, cc: 0, rating: 4.8, price: 30 });   // imperdível, mas com uma fonte só
  assert.equal(imp.tier, "imperdivel");
  assert.notEqual(XO.verdictOf(imp), "comprar");
  assert.equal(e({}).confLevel, "alta");
});

test("modo 'Compre agora': seções, sem pacotes nem jogos que tenho, h3 em vez de h2", async () => {
  const items = [mk("a", "Otimo A"), mk("a2", "Otimo A", { price: 45 }), mk("p", "Pacote Bom", { pack: 1 }), mk("o", "Tenho Este"),
    mk("g", "No Pass", { gp: ["ult"] }), mk("r", "Ruim", { rating: 2.5, sr: 40, critic: 50 })];
  const p = await openPage({ items, prefs: { ...PICKS, owned: ["o"] } });
  const t = picksTitles(p.d);
  assert.ok(t.includes("Otimo A") && !t.includes("Pacote Bom") && !t.includes("Tenho Este") && !t.includes("Ruim"));
  assert.equal(t.filter(x => x === "Otimo A").length, 1, "uma edição por jogo");
  assert.equal(p.d.querySelectorAll("article h2").length, 0);
  assert.ok(sectionTitles(p.d).includes("Compre agora"));
  assert.ok(sectionTitles(p.d).includes("Incluídos no Game Pass"));
  assert.ok(p.d.getElementById("filters").hidden);
  assert.equal(p.d.getElementById("modepicks").getAttribute("aria-pressed"), "true");
  assert.match(p.d.querySelector("article.pick .why").textContent, /nota .*★ .*-\d+%/);
});

test("minha assinatura tira o jogo de 'comprar' e o põe em 'já incluídos'", async () => {
  const p = await openPage({ items: [mk("g", "No Pass", { gp: ["ult"] }), mk("a", "Otimo")], prefs: { ...PICKS, gp: "ult" } });
  const sec = [...p.d.querySelectorAll(".ps")].find(s => s.querySelector("h2").textContent.startsWith("Compre"));
  assert.ok(!sec.textContent.includes("No Pass"));
  assert.ok(p.d.body.textContent.includes("Já na sua assinatura"));
});

test("aviso de evento quando metade das ofertas termina no mesmo dia", async () => {
  const e = endsIn(5);
  const items = Array.from({ length: 12 }, (_, i) => mk("e" + i, "Jogo " + i, { ends: e }));
  const p = await openPage({ items, prefs: PICKS });
  assert.match(p.d.querySelector(".event").textContent, /termina em \d+ dias?/);
  assert.equal(p.w.XO.event().count, 12);
  assert.ok(!/acaba em/.test(p.d.querySelector("article.pick .why").textContent));
  const few = await openPage({ items: [mk("a", "A", { ends: e }), mk("b", "B")], prefs: PICKS });
  assert.equal(few.d.querySelector(".event"), null);
});

test("link com filtros abre a lista completa", async () => {
  const p = await openPage({ hash: "#dmin=50", prefs: PICKS });
  assert.equal(p.d.getElementById("modeall").getAttribute("aria-pressed"), "true");
  assert.ok(p.titles().length > 0);
  p.d.getElementById("modepicks").click();
  assert.equal(p.titles().length, 0);
  assert.equal(p.w.location.hash, "");
});

test("onboarding: aparece na primeira visita, salva respostas, pode pular", async () => {
  const p = await openPage({ prefs: { mode: "picks", profile: { done: false } } });
  const ob = p.d.getElementById("onboard");
  assert.equal(ob.hidden, false);
  p.d.getElementById("ob-gp").value = "ult"; p.d.getElementById("ob-price").value = "60"; p.d.getElementById("ob-dur").value = "short";
  p.d.querySelector("input[name=obg][value=RPG]").checked = true;
  p.d.getElementById("ob-save").click();
  const saved = JSON.parse(p.w.localStorage.getItem("xbox-prefs-v1"));
  assert.equal(saved.gp, "ult"); assert.equal(saved.maxPrice, 60); assert.equal(saved.durPref, "short"); assert.deepEqual(saved.fav, ["RPG"]); assert.equal(saved.profile.done, true);
  assert.equal(ob.hidden, true);
  p.d.getElementById("profilebtn").click();
  assert.equal(ob.hidden, false);
  assert.equal(p.d.getElementById("ob-gp").value, "ult");
  p.d.getElementById("ob-skip").click();
  assert.equal(ob.hidden, true);
  const skip = await openPage({ prefs: { mode: "picks", profile: { done: false } } });
  skip.d.getElementById("ob-skip").click();
  assert.equal(JSON.parse(skip.w.localStorage.getItem("xbox-prefs-v1")).profile.done, true);
  assert.equal(JSON.parse(skip.w.localStorage.getItem("xbox-prefs-v1")).maxPrice, 0);
});

test("preço máximo e duração do perfil filtram as recomendações", async () => {
  const items = [mk("a", "Barato Curto", { price: 20, hours: 5 }), mk("b", "Caro Longo", { price: 150, hours: 60 })];
  const p = await openPage({ items, prefs: { ...PICKS, maxPrice: 60 } });
  assert.deepEqual(picksTitles(p.d), ["Barato Curto"]);
  const q = await openPage({ items, prefs: { ...PICKS, durPref: "long" } });
  assert.deepEqual(picksTitles(q.d), ["Caro Longo"]);
});

test("'poucos dados' fica oculto, a não ser com a opção ou com busca", async () => {
  const p = await openPage();
  assert.ok(!p.titles().includes("Sem Dados"));
  assert.match(p.d.getElementById("hint").textContent, /poucos dados ocultos/);
  p.fire("showlow", true);
  assert.ok(p.titles().includes("Sem Dados"));
  assert.match(p.w.location.hash, /showlow=1/);
  p.fire("showlow", false); p.fire("q", "sem dados");
  assert.ok(p.titles().includes("Sem Dados"));
});

test("novidades: novo e caiu de, comparando com a visita anterior", async () => {
  const items = [mk("a", "Antigo"), mk("b", "Caiu", { price: 65, rating: 4.2, sr: 84, critic: 80 }), mk("c", "Recem Chegado", { price: 65, rating: 4.2, sr: 84, critic: 80 })];   // faixa "bom": veredito "considerar", entra em Novidades
  const at = Date.now() - 24 * 36e5;
  const prefs = { ...PICKS, base: { at, p: { a: 3000, b: 9000 } }, cur: { at: Date.now() - 1000, p: {} } };
  const p = await openPage({ items, prefs });
  const g = id => p.w.XO.all().find(x => x.id === id);
  assert.equal(g("c").isNew, true); assert.equal(g("a").isNew, false); assert.equal(g("a").dropFrom, null);
  assert.equal(g("b").dropFrom, 90);
  const sec = [...p.d.querySelectorAll(".ps")].find(s => s.querySelector("h2").textContent.startsWith("Novidades"));
  assert.ok(sec && sec.textContent.includes("Recem Chegado") && sec.textContent.includes("Caiu"));
  assert.match(p.d.body.textContent, /caiu de/);
});

test("novidades: a linha de base só gira depois de 6 h e a primeira visita não marca nada", async () => {
  const items = [mk("a", "A"), mk("b", "B")];
  const first = await openPage({ items, prefs: PICKS });
  assert.ok(first.w.XO.all().every(g => !g.isNew));
  const saved = JSON.parse(first.w.localStorage.getItem("xbox-prefs-v1"));
  assert.ok(saved.cur && saved.cur.p.a === 3000 && !saved.base);
  const old = await openPage({ items, prefs: { ...PICKS, cur: { at: Date.now() - 7 * 36e5, p: { a: 3000 } } } });
  const s2 = JSON.parse(old.w.localStorage.getItem("xbox-prefs-v1"));
  assert.deepEqual(s2.base.p, { a: 3000 });
  assert.equal(old.w.XO.all().find(g => g.id === "b").isNew, true);
});

test("avaliações: 👍/👎 e 'valeu a pena' ficam salvos e alternam", async () => {
  const p = await openPage({ prefs: { owned: ["A1"] } });
  const btn = (title, sel) => p.card(title).querySelector(sel);
  btn("Jogo Ruim", "[data-lab=compraria]").click();
  btn("Jogo Ruim", "[data-lab=nao]").click();
  let s = JSON.parse(p.w.localStorage.getItem("xbox-prefs-v1"));
  assert.equal(s.labels["jogo ruim"], "nao");
  btn("Jogo Ruim", "[data-lab=nao]").click();
  s = JSON.parse(p.w.localStorage.getItem("xbox-prefs-v1"));
  assert.equal(s.labels["jogo ruim"], undefined);
  p.fire("showown", true);
  btn("Jogo Otimo", "[data-worth=valeu]").click();
  s = JSON.parse(p.w.localStorage.getItem("xbox-prefs-v1"));
  assert.equal(s.worth["jogo otimo"], "valeu");
  assert.equal(p.card("Jogo Otimo").querySelector("[data-lab]"), null);
});

test("exportar avaliações sem nenhuma avisa o usuário", async () => {
  const p = await openPage();
  p.d.getElementById("explabels").click();
  assert.equal(p.alerts.length, 1);
});

test("axe: modo recomendações e onboarding aberto", async () => {
  const p = await openPage({ prefs: { mode: "picks", profile: { done: false } } });
  p.w.eval(axe.source);
  const r = await p.w.axe.run(p.d, { rules: { "color-contrast": { enabled: false } } });
  assert.deepEqual(Array.from(r.violations, v => `${v.id}: ${Array.from(v.nodes).slice(0, 2).map(n => Array.from(n.target).join(" ")).join("|")}`), []);
});

test("celular: recomendações com filtros recolhidos e sem erro", async () => {
  const p = await openPage({ mobile: true, prefs: PICKS });
  assert.ok(picksTitles(p.d).length > 0);
});

test("o desconto não tira um bom jogo de 'Compre agora' nem muda a ordem", async () => {
  const items = [mk("a", "Otimo Desconto Pequeno", { price: 85, msrp: 100 }), mk("b", "Otimo Descontao", { price: 30, msrp: 100 }), mk("c", "Sem Promocao Real", { price: 98, msrp: 100 })];
  const p = await openPage({ items, prefs: PICKS });
  const t = picksTitles(p.d);
  assert.ok(t.includes("Otimo Desconto Pequeno") && t.includes("Otimo Descontao"));
  assert.ok(!t.includes("Sem Promocao Real"), "promoção de menos de 10% não entra em Compre agora");
  const [g1, g2] = ["a", "b"].map(id => p.w.XO.all().find(x => x.id === id));
  assert.equal(g1.tier, g2.tier); assert.ok(Math.abs(g1.raw - g2.raw) < 1e-9);
  assert.match(p.d.body.textContent, /desconto pequeno/); assert.match(p.d.body.textContent, /boa oferta/);
});

test("sinais que só informam: Steam recente, divergência, português, compras e acesso antecipado", async () => {
  const items = [
    mk("a", "Em Queda", { rr: 60, rn: 300, sr: 90, pt: 2 }),
    mk("b", "Em Alta", { rr: 99, rn: 300, sr: 85, pt: 1 }),
    mk("c", "Sem Portugues", { pt: 0, iap: 1, ea: 1 }),
    mk("d", "Divergente", { critic: 60, sr: 95 }),
    mk("e", "Poucas Recentes", { rr: 20, rn: 10, sr: 90 }),
  ];
  const p = await openPage({ items, prefs: PICKS });
  const tags = title => [...p.d.querySelectorAll("article.pick")].find(a => a.querySelector("h3").textContent.trim() === title).querySelector(".tags").textContent;
  assert.match(tags("Em Queda"), /Steam recente 60% \(-30 pts\)/); assert.match(tags("Em Queda"), /PT-BR dublado/);
  assert.match(tags("Em Alta"), /Steam recente em alta/); assert.match(tags("Em Alta"), /PT-BR legendado/);
  assert.match(tags("Sem Portugues"), /sem português/); assert.match(tags("Sem Portugues"), /compras no jogo/); assert.match(tags("Sem Portugues"), /acesso antecipado/);
  assert.match(tags("Divergente"), /público acima da crítica/);
  assert.doesNotMatch(tags("Poucas Recentes"), /Steam recente/, "menos de 50 avaliações recentes não vale");
});

test("'só português' no perfil esconde só o que a Steam diz não ter", async () => {
  const items = [mk("a", "Com Pt", { pt: 1 }), mk("b", "Sem Pt", { pt: 0 }), mk("c", "Nao Sabemos")];
  const p = await openPage({ items, prefs: { ...PICKS, ptOnly: true } });
  const t = picksTitles(p.d);
  assert.ok(t.includes("Com Pt") && t.includes("Nao Sabemos") && !t.includes("Sem Pt"));
});

test("contador de avaliações no botão de exportar e no aviso", async () => {
  const p = await openPage({ prefs: { ...PICKS, labels: { a: "compraria", b: "nao" }, worth: { c: "valeu" } } });
  assert.equal(p.d.getElementById("labeln").textContent, "3");
  assert.match(p.d.getElementById("hint").textContent, /avaliações: 3\/30/);
});

test("filtro por ano de lançamento: anos e faixas, na lista completa e nas recomendações", async () => {
  const items = [mk("a", "De 2018", { released: "2018-03-01" }), mk("b", "De 2021", { released: "2021-06-01" }), mk("c", "De 2024", { released: "2024-02-01" }), mk("d", "Sem Data", { released: undefined })];
  const p = await openPage({ items });
  p.fire("years", "2021");
  assert.deepEqual(p.titles(), ["De 2021"]);
  p.fire("years", "2018, 2023-2025");
  assert.deepEqual(p.titles().sort(), ["De 2018", "De 2024"]);
  assert.match(p.w.location.hash, /years=/);
  p.fire("years", "2025 - 2021");                 // faixa invertida e com espaços
  assert.deepEqual(p.titles().sort(), ["De 2021", "De 2024"]);
  p.fire("years", "abc");
  assert.equal(p.titles().length, 4, "texto inválido não filtra");
  assert.match(p.d.getElementById("hint").textContent, /anos inválidos/);
  const q = await openPage({ items, prefs: { ...PICKS, years: "2018" } });
  assert.deepEqual(picksTitles(q.d), ["De 2018"]);
  const r = await openPage({ items, hash: "#years=2024" });
  assert.deepEqual(r.titles(), ["De 2024"]);
});
