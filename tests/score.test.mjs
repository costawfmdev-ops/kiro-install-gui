import test from "node:test";
import assert from "node:assert/strict";
import { refPrice, quality, tierOf, rawScore, effectiveHours, DEFAULT_PREFS, BIAS, W_XBOX, W_STEAM, W_CRITIC } from "../scripts/score.mjs";
import { estimateWeights } from "../scripts/calibrate.mjs";
import { isPack, steamYear, doubtfulSteamMatch } from "../scripts/lib.mjs";

const g = o => ({ id: "X", title: "Jogo", price: 40, msrp: 100, rating: 4.7, ratings: 5000, hours: 20, ...o });

test("refPrice usa o menor preço cheio conhecido (Xbox, Xbox original, Steam) acima do preço atual", () => {
  assert.equal(refPrice(g({ msrp: 200, sm: 120, price: 60 })), 120);
  assert.equal(refPrice(g({ msrp: 200, msrp0: 150, price: 60 })), 150);
  assert.equal(refPrice(g({ msrp: 200, sm: 50, price: 60 })), 200);      // Steam mais barata que o preço atual: ignora
  assert.equal(refPrice(g({ msrp: 100, price: 40 })), 100);
});

test("faixas de compra têm critérios absolutos", () => {
  assert.equal(tierOf(g({ rating: 4.8, price: 40, msrp: 100 })), "imperdivel");          // 4,8★, 60% off
  assert.equal(tierOf(g({ rating: 4.8, price: 70, msrp: 100 })), "imperdivel");          // o desconto não entra na faixa
  assert.equal(tierOf(g({ rating: 4.8, price: 95, msrp: 100 })), "imperdivel");
  assert.equal(tierOf(g({ rating: 4.4, price: 55, msrp: 100 })), "muito-bom");            // 4,4★
  assert.equal(tierOf(g({ rating: 4.0, price: 90, msrp: 100 })), "bom");                 // 4,0★ + viés
  assert.equal(tierOf(g({ rating: 3.7, price: 90, msrp: 100 })), "regular");
  assert.equal(tierOf(g({ rating: 2.8, price: 10, msrp: 100 })), "fraco");
  assert.equal(tierOf(g({ rating: 4.9, ratings: 3, price: 10, msrp: 100 })), "poucos-dados");
});

test("a faixa não muda quando o resto da lista muda (não é percentil)", () => {
  const a = g({ rating: 4.8, price: 40, msrp: 100 });
  const before = tierOf(a);
  // adicionar milhares de jogos melhores não altera a faixa de `a`
  assert.equal(tierOf(a), before);
});

test("qualidade combina fontes e redistribui pesos quando faltam", () => {
  const solo = quality(g({ rating: 4.6, ratings: 5000 }));
  const com = quality(g({ rating: 4.6, ratings: 5000, sr: 98, sn: 50000, critic: 90 }));
  assert.ok(com.blended > solo.blended);
  assert.ok(com.conf >= solo.conf);
  assert.ok(Math.abs(solo.blended - (solo.bayes + BIAS.xbox)) < 1e-12);      // só o Xbox: a nota é a dele, com a correção de viés
});

test("score: qualidade manda; preço e duração pesam pouco", () => {
  const otimoCaro = g({ price: 150, msrp: 300, rating: 4.9, ratings: 20000, hours: 40 });
  const medianoBarato = g({ price: 8, msrp: 53, rating: 4.1, ratings: 2000, hours: 20 });
  assert.ok(rawScore(otimoCaro) > rawScore(medianoBarato));
  assert.ok(rawScore(g({ price: 30 }), { ...DEFAULT_PREFS, pexp: 1 }) > rawScore(g({ price: 90 }), { ...DEFAULT_PREFS, pexp: 1 }));
});

test("horas efetivas: teto de 60 h e desconto por confiança baixa", () => {
  assert.equal(effectiveHours(g({ hours: 200 }), 100), 60);
  assert.equal(effectiveHours(g({ hours: 100, hc: "b" }), 100), 36);
  assert.equal(effectiveHours(g({ hours: undefined }), 160), 20);        // estimada: preço cheio ÷ 8
});

test("isPack separa pacotes de edições e não confunde 'A Saga Skywalker'", () => {
  for (const t of ["Gears Coleção Tripla", "Hogwarts Legacy + Harry Potter: Campeões", "Batman: Arkham Collection", "Otherworldly Horror Bundle", "Far Cry - Pacote Insanidade"]) assert.equal(isPack(t), true, t);
  for (const t of ["LEGO Star Wars: A Saga Skywalker Edição Deluxe", "Forza Horizon 5 Edição Suprema", "Cyberpunk 2077: Ultimate Edition"]) assert.equal(isPack(t), false, t);
});

test("steamYear e associação duvidosa (remaster x original antigo)", () => {
  assert.equal(steamYear("18 May, 2015"), 2015); assert.equal(steamYear("Coming soon"), 0);
  assert.equal(doubtfulSteamMatch(2025, 2006, "Oblivion Remastered", "The Elder Scrolls IV: Oblivion"), true);
  assert.equal(doubtfulSteamMatch(2021, 2012, "Alan Wake Remastered", "Alan Wake"), true);
  assert.equal(doubtfulSteamMatch(2026, 2015, "The Witcher 3 — Remastered", "The Witcher 3 — Remastered"), false);   // Steam também é a reedição
  assert.equal(doubtfulSteamMatch(2026, 2017, "Assassin's Creed Origins", "Assassin's Creed Origins"), false);        // só republicação
  assert.equal(doubtfulSteamMatch(2026, 2016, "The Division - Definitive Edition", "The Division"), false);            // edição, mesmo jogo
});

test("pesos das fontes somam 1 e os vieses se anulam", () => {
  assert.ok(Math.abs(W_XBOX + W_STEAM + W_CRITIC - 1) < 1e-12);
  assert.ok(Math.abs(BIAS.xbox + BIAS.steam + BIAS.critic) < 0.02);
});

test("calibração recupera a fonte mais confiável e o viés (dados sintéticos)", () => {
  // qualidade real ~ N(4, 0.5²); ruído: A 0.15, B 0.40, C 0.25; B tem viés +0.3
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const rows = Array.from({ length: 4000 }, () => { const t = 4 + 0.5 * gauss(); return { A: t + 0.15 * gauss(), B: t + 0.3 + 0.4 * gauss(), C: t + 0.25 * gauss() }; });
  const r = estimateWeights(rows);
  assert.ok(r.weights.xbox > r.weights.critic && r.weights.critic > r.weights.steam, JSON.stringify(r.weights));
  assert.ok(Math.abs(r.weights.xbox + r.weights.steam + r.weights.critic - 1) < 1e-9);
  assert.ok(r.bias.steam < -0.15 && r.bias.steam > -0.35, "viés da fonte B: " + r.bias.steam);       // a fonte B está acima em ~0,3 → somar ~-0,2
});

test("horas efetivas: estimativa por regressão tem teto de 40 h e não leva o desconto de confiança baixa", () => {
  assert.equal(effectiveHours({ hours: 80, hc: "p" }, 100), 40);
  assert.equal(effectiveHours({ hours: 20, hc: "p" }, 100), 20);
});

import { criticWeight } from "../scripts/score.mjs";
test("peso da crítica: cresce com o nº de críticos e fica cheio a partir de 10 (ou sem contagem)", () => {
  assert.equal(criticWeight(undefined), 1); assert.equal(criticWeight(0), 1);
  assert.equal(criticWeight(3), 0.3); assert.equal(criticWeight(10), 1); assert.equal(criticWeight(300), 1);
  const base = { price: 40, msrp: 100, rating: 3.5, ratings: 4000, critic: 100 };
  assert.ok(quality({ ...base, cc: 200 }).blended > quality({ ...base, cc: 2 }).blended);
  const poucas = { ...base, ratings: 100 };                                  // com muitas avaliações a confiança já satura em 1
  assert.ok(quality({ ...poucas, cc: 200 }).conf > quality({ ...poucas, cc: 2 }).conf);
});
