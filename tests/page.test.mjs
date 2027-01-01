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
  assert.equal(d.getElementById("pexp").value, "0");       // preço e promoção não pontuam por padrão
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
  for (const s of ["SteamSpy", "OpenCritic", "Wikipédia", "Game Pass"]) assert.match(t, new RegExp(s));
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
  const { w, fire } = await openPage({ items: gamesQ() });
  fire("dexp", "1");       // por padrão a promoção não pontua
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
  const { w, fire } = await openPage({ items: it });
  fire("dexp", "1");
  const g = w.XO.all().find(x => x.id === "D60"), h = w.XO.all().find(x => x.id === "D90");
  assert.equal(h.atLow, false);
  assert.ok(Math.abs(g.dfac / h.dfac - 1.1) < 1e-9);
});

/* ---- pacotes, faixas, preço cheio cruzado, críticas de reserva ---- */
const mk = (id, title, o = {}) => ({ id, k: title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), title, price: 30, msrp: 100, rating: 4.7, ratings: 5000, genre: "Ação", released: "2019-05-01", platforms: ["PC"], hours: 20, hsrc: "c", hc: "m", ...o });

test("pacotes ficam numa lista própria, com score e posição só entre pacotes", async () => {
  const items = [mk("G1", "Jogo Um"), mk("G2", "Jogo Dois", { rating: 4.0 }), mk("P1", "Coleção Tripla", { pack: 1 }), mk("P2", "Bundle Duplo", { pack: 1, rating: 3.9 })];
  const { d, fire, titles, card, w } = await openPage({ items });
  assert.deepEqual(titles().sort(), ["Jogo Dois", "Jogo Um"]);
  fire("kind", "packs");
  assert.deepEqual(titles().sort(), ["Bundle Duplo", "Coleção Tripla"]);
  assert.match(card("Coleção Tripla").textContent, /#1 entre pacotes/);
  assert.equal(w.XO.all().find(g => g.id === "P1").score, 100);        // melhor pacote = 100, mesmo que perca dos jogos
  fire("kind", "all");
  assert.equal(titles().length, 4);
  assert.match(w.location.hash, /kind=all/);
});

test("filtro de faixa mínima usa critérios absolutos", async () => {
  const items = [mk("A", "Imperdível", { rating: 4.9, price: 30 }), mk("B", "Bom", { rating: 4.1, price: 65, msrp: 100 }), mk("C", "Fraco", { rating: 2.9, price: 10 })];
  const { fire, titles, card } = await openPage({ items });
  assert.match(card("Imperdível").textContent, /Imperdível/);
  fire("tiermin", "imperdivel"); assert.deepEqual(titles(), ["Imperdível"]);
  fire("tiermin", "bom"); assert.deepEqual(titles().sort(), ["Bom", "Imperdível"]);
  fire("tiermin", ""); assert.equal(titles().length, 3);
});

test("preço cheio menor na Steam reduz o desconto e mostra a tag", async () => {
  const items = [mk("S", "Com Steam Barata", { price: 60, msrp: 200, sm: 120, sp: 90 })];
  const { card, w } = await openPage({ items });
  const g = w.XO.all()[0];
  assert.equal(g.msrp, 120); assert.equal(g.disc, 50);                  // 50% sobre R$ 120, e não 70% sobre R$ 200
  assert.match(card("Com Steam Barata").textContent, /preço cheio menor na Steam/);
});

test("Metascore da Steam aparece como reserva da crítica", async () => {
  const { card } = await openPage({ items: [mk("M", "Só Metascore Steam", { critic: 88, src: "sm" })] });
  assert.match(card("Só Metascore Steam").textContent, /Metacritic \(Steam\): 88/);
});

/* ---- parecidos com o que curti ---- */
const tagged = () => [
  mk("T1", "Souls Um", { tags: ["Souls-like", "Action RPG", "Dark Fantasy", "Difficult"] }),
  mk("T2", "Souls Dois", { tags: ["Souls-like", "Dark Fantasy", "Difficult", "Atmospheric"], rating: 4.5 }),
  mk("T3", "Fazenda Feliz", { tags: ["Farming Sim", "Relaxing", "Cute", "Casual"], rating: 4.75 }),
  mk("T4", "Sem Tags", { rating: 4.7 }),
];

test("♡ Curti: ordenação 'Para mim' favorece jogos com tags parecidas", async () => {
  const { d, fire, titles, card, w } = await openPage({ items: tagged() });
  fire("sort", "forme");
  assert.match(d.getElementById("hint").textContent, /marque jogos com ♡ Curti/);      // sem curtidos, volta ao score
  card("Souls Um").querySelector("[data-like]").click();
  assert.equal(d.getElementById("likedn").textContent, "1");
  fire("sort", "forme");
  const t = titles();
  assert.ok(t.indexOf("Souls Dois") < t.indexOf("Fazenda Feliz"), "parecido deve ficar na frente: " + t);
  const sim = id => w.XO.all().find(g => g.id === id).sim;
  assert.ok(sim("T2") > 0.3); assert.ok(sim("T3") === 0); assert.equal(sim("T4"), null);
  assert.match(card("Souls Dois").textContent, /parecido \d+%/);
  d.getElementById("clearliked").click();
  assert.equal(d.getElementById("likedn").textContent, "0");
});

test("curtidos persistem e voltam depois de recarregar", async () => {
  const p1 = await openPage({ items: tagged() });
  p1.card("Souls Um").querySelector("[data-like]").click();
  const prefs = p1.w.localStorage.getItem("xbox-prefs-v1");
  assert.ok(JSON.parse(prefs).liked["souls um"].includes("Souls-like"));
});

/* ---- vale esperar? ---- */
test("veredito 'vale esperar?' depende do histórico e exige 14 dias", async () => {
  const items = [
    mk("W1", "Já Foi Mais Barato", { price: 50, low: 30, ph: [[0, 50], [3, null], [8, 30], [12, null], [18, 50]] }),
    mk("W2", "No Mínimo", { price: 30, ph: [[0, 40], [5, null], [15, 30]] }),
  ];
  const { card, w } = await openPage({ items });          // 20 dias de coleta
  assert.match(card("Já Foi Mais Barato").textContent, /Já esteve a R\$\s*30,00/);
  assert.match(card("Já Foi Mais Barato").textContent, /pode valer esperar/);
  assert.match(card("Já Foi Mais Barato").textContent, /Promoções vistas: 3 em 20 dias/);
  assert.match(card("No Mínimo").textContent, /menor preço visto no período/);
  const novo = await openPage({ items, trackingSince: new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10) });
  assert.equal(novo.w.XO.waitVerdict(novo.w.XO.all()[0]), "");
});

/* ---- capas, tabela, celular, saúde dos dados ---- */
test("capas usam a CDN da loja, lazy e somem se falharem", async () => {
  const { card } = await openPage({ items: [mk("I", "Com Capa", { img: "apps.1.2.3.4" })] });
  const img = card("Com Capa").querySelector("img.cover");
  assert.match(img.getAttribute("src"), /^https:\/\/store-images\.s-microsoft\.com\/image\/apps\.1\.2\.3\.4\?w=128/);
  assert.equal(img.getAttribute("loading"), "lazy"); assert.equal(img.getAttribute("onerror"), null);       // CSP proíbe handler inline
  img.dispatchEvent(new (card("Com Capa").ownerDocument.defaultView.Event)("error"));                       // capa que falha some (listener delegado)
  assert.equal(img.style.display, "none");
  assert.equal((await openPage({ items: [mk("J", "Sem Capa")] })).card("Sem Capa").querySelector("img"), null);
});

test("visual em tabela mostra as mesmas ações e vai para a URL", async () => {
  const { d, fire, titles, w } = await openPage();
  fire("view", "table");
  assert.ok(d.querySelector("table.tb")); assert.equal(d.querySelectorAll("article").length, 0);
  assert.ok(d.querySelectorAll("table.tb tbody tr").length >= 8);
  assert.ok(d.querySelector("table.tb [data-own]") && d.querySelector("table.tb [data-watch]") && d.querySelector("table.tb [data-like]"));
  assert.match(w.location.hash, /view=table/);
  d.querySelector("table.tb [data-own]").click();                     // as ações continuam funcionando na tabela
  assert.equal(d.getElementById("ownn").textContent, "1");
  fire("view", "cards"); assert.ok(d.querySelectorAll("article").length > 0);
});

test("layout responsivo: há regras para telas estreitas", async () => {
  const { d } = await openPage();
  const css = d.querySelector("style").textContent;
  assert.match(css, /@media \(max-width:700px\)/);
  assert.match(d.querySelector('meta[name="viewport"]').content, /width=device-width/);
});

test("painel de saúde: avisos aparecem no banner", async () => {
  const { d } = await openPage({ health: { warnings: ["Jogos casados com a Steam caíram de 800 para 500"] } });
  await new Promise(r => setTimeout(r, 200));
  assert.match(d.getElementById("banner").textContent, /Saúde dos dados/);
  assert.match(d.getElementById("banner").textContent, /caíram de 800 para 500/);
  const ok = await openPage({ health: { warnings: [] } });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(ok.d.getElementById("banner").style.display, "none");
});

test("rodapé cita o feed RSS", async () => {
  const { d } = await openPage();
  assert.match(d.getElementById("credits").innerHTML, /feed\.xml/);
});

test("celular: filtros começam recolhidos, mas continuam funcionando; no desktop ficam abertos", async () => {
  const m = await openPage({ mobile: true });
  assert.equal(m.d.getElementById("filters").open, false);
  assert.ok(m.d.getElementById("hint").textContent.length > 0);      // contagem continua visível fora dos filtros
  m.fire("dur", "short");                                            // controles seguem ativos dentro do <details> fechado
  assert.deepEqual(m.titles(), ["Jogo Curto"]);
  const dsk = await openPage();
  assert.equal(dsk.d.getElementById("filters").open, true);
});

/* ---- colar lista de jogos que tenho ---- */
test("colar lista: marca por título-base (todas as edições), ignora numeração, colchetes e colunas", async () => {
  const items = [...fixture(), { id: "GOTY", k: "jogo caro", title: "Jogo Caro Edição Deluxe", price: 300, msrp: 400, rating: 4.8, ratings: 5000, hours: 30, genre: "Ação" }];
  const { d, titles, w } = await openPage({ items });
  d.getElementById("pastebtn").click();
  assert.equal(d.getElementById("pastebox").hidden, false);
  d.getElementById("pastetext").value = "1. Jogo Caro\nJogo Curto\t2020\n[PC] Jogo Otimo (Xbox One)\nNão Existe No Catálogo\n\n";
  d.getElementById("pasteok").click();
  const t = titles();
  for (const nome of ["Jogo Caro", "Jogo Caro Edição Deluxe", "Jogo Curto", "Jogo Otimo"]) assert.ok(!t.includes(nome), `${nome} deveria ter sumido`);
  assert.ok(t.includes("Jogo Ruim"));
  assert.match(d.getElementById("pasteout").textContent, /4 título\(s\) lido\(s\): 3 estão em promoção/);
  assert.match(d.getElementById("pasteout").textContent, /Não Existe No Catálogo/);
  assert.equal(d.getElementById("ownn").textContent, "4");
  assert.ok(JSON.parse(w.localStorage.getItem("xbox-prefs-v1")).ownedK.includes("jogo caro"));
});

test("lista colada vale para jogos que entrarem em promoção depois e pode ser esquecida", async () => {
  const novo = { id: "NOVO", k: "jogo futuro", title: "Jogo Futuro", price: 20, msrp: 100, rating: 4.7, ratings: 3000, hours: 20, genre: "Ação" };
  const a = await openPage({ items: [...fixture(), novo], prefs: { ownedK: ["jogo futuro"] } });
  assert.ok(!a.titles().includes("Jogo Futuro"));
  a.fire("showown", true); assert.ok(a.titles().includes("Jogo Futuro"));
  a.fire("showown", false);
  a.d.getElementById("pasteclear").click(); assert.ok(a.titles().includes("Jogo Futuro"));
});

test("colar lista vazia avisa e não altera nada", async () => {
  const { d } = await openPage();
  d.getElementById("pastetext").value = "   \n\n"; d.getElementById("pasteok").click();
  assert.match(d.getElementById("pasteout").textContent, /Nenhum título encontrado/);
  assert.equal(d.getElementById("ownn").textContent, "0");
});

/* ---- dados: endereço principal e reserva ---- */
test("dados: tenta o branch data primeiro e cai para o jsDelivr se falhar", async () => {
  const ok = await openPage();
  assert.match(ok.urls[0], /^https:\/\/raw\.githubusercontent\.com\/.+\/data\/deals\.json/);
  const fb = await openPage({ failUrls: /raw\.githubusercontent\.com\/.+deals\.json/ });
  const deals = fb.urls.filter(u => /deals\.json/.test(u));
  assert.match(deals[0], /raw\.githubusercontent/); assert.match(deals[1], /cdn\.jsdelivr\.net\/gh\/.+@data\/deals\.json/);
  assert.match(fb.d.getElementById("status").textContent, /Xbox Store/);             // carregou mesmo assim
});

/* ---- estimativas e fontes de crítica ---- */
test("duração estimada por regressão: '~', tooltip, sem desconto e teto de 40 h", async () => {
  const { card, w } = await openPage({ items: [mk("E", "Só Estimativa", { hours: 55, hsrc: "p", hc: "p" }), mk("F", "Curada Longa", { hours: 55, hsrc: "c", hc: "m" })] });
  assert.match(card("Só Estimativa").textContent, /Duração: ~55 h/);
  const g = w.XO.all().find(x => x.id === "E"), f = w.XO.all().find(x => x.id === "F");
  assert.equal(g.hoursKnown, false); assert.equal(g.he, 40); assert.equal(f.he, 55);
  assert.match(card("Só Estimativa").querySelector("[title*='regressão']").getAttribute("title"), /teto de 40 h/);
});

test("origem da nota de crítica aparece no card: OpenCritic, Wikipédia, Steam e média de fontes", async () => {
  const { card } = await openPage({ items: [mk("A", "Nota OC", { critic: 90, src: "oc", ocid: 5, cc: 120 }), mk("B", "Nota WP", { critic: 80, src: "wp" }), mk("C", "Nota Steam", { critic: 77, src: "sm" }), mk("D", "Nota Mix", { critic: 82, src: "mix", rec: 88 })] });
  assert.match(card("Nota OC").textContent, /OpenCritic: 90/); assert.ok(card("Nota OC").querySelector('a[href="https://opencritic.com/game/5/x"]'));
  assert.match(card("Nota WP").textContent, /Metacritic \(Wikipédia\): 80/); assert.equal(card("Nota WP").querySelector('a[href*="opencritic"]'), null);
  assert.match(card("Nota Steam").textContent, /Metacritic \(Steam\): 77/);
  assert.match(card("Nota Mix").textContent, /Média de críticas: 82/); assert.match(card("Nota Mix").textContent, /88% recomendam/);
});

test("média de poucos críticos vale menos: o peso da nota do OpenCritic acompanha o nº de críticos", async () => {
  const items = [mk("P", "Poucos", { critic: 100, src: "oc", ocid: 1, cc: 3, rating: 3.5, ratings: 4000 }), mk("M", "Muitos", { critic: 100, src: "oc", ocid: 2, cc: 200, rating: 3.5, ratings: 4000 })];
  const { w } = await openPage({ items });
  const [p, m] = ["P", "M"].map(id => w.XO.all().find(g => g.id === id));
  assert.ok(m.blended > p.blended + 0.1, `poucos ${p.blended.toFixed(2)} x muitos ${m.blended.toFixed(2)}`);
  const wc = g => g.comps.find(c => /OpenCritic/.test(c[0]))[2]; assert.ok(Math.abs(wc(p) - 0.25 * 0.3) < 1e-9); assert.ok(Math.abs(wc(m) - 0.25) < 1e-9);
});

test("correção de viés e pesos calibrados: Steam não dá vantagem só por existir", async () => {
  // mesma avaliação dos usuários do Xbox; a Steam (mais generosa) não pode empurrar o jogo para cima sem a crítica concordar
  const items = [mk("S0", "Sem Steam", { rating: 4.2 }), mk("S1", "Com Steam Igual", { rating: 4.2, sr: 84, sn: 20000 })];      // 84% positivas = 4,2★ na escala
  const { w } = await openPage({ items });
  const [a, b] = ["S0", "S1"].map(id => w.XO.all().find(g => g.id === id).blended);
  assert.ok(Math.abs(a - b) < 0.15, `diferença de ${(b - a).toFixed(2)}★ por existir na Steam`);
});
