import test from "node:test";
import assert from "node:assert/strict";
import { norm, core, lookupHours, lookupCritic, sameGameBase, pushSeries, pricePercentile } from "../scripts/lib.mjs";

test("norm remove marcas, acentos e pontuação", () => {
  assert.equal(norm("Assassin’s Creed® Origins"), "assassin s creed origins");
  assert.equal(norm("Pokémon & Café™"), "pokemon and cafe");
});

test("core remove palavras de edição mas mantém o nome do jogo", () => {
  assert.equal(core("Forza Horizon 5 Edição Padrão"), "forza horizon 5");
  assert.equal(core("Cyberpunk 2077: Ultimate Edition"), "cyberpunk 2077");
  assert.equal(core("Red Dead Redemption 2: Edição Definitiva"), "red dead redemption 2");
});

test("lookupHours: exato, sufixo de edição e formato com confiança", () => {
  const db = { "forza horizon 5": [13, "m"], "dead space": 12 };
  assert.deepEqual(lookupHours("Forza Horizon 5 Edição Suprema", db), { h: 13, c: "m" });
  assert.deepEqual(lookupHours("Dead Space Edição Digital Deluxe", db), { h: 12, c: "m" });   // formato antigo
  assert.equal(lookupHours("Forza Horizon 5 + Forza Horizon 4 Bundle", db), null);              // pacote não herda horas
  assert.equal(lookupHours("Outro Jogo", db), null);
});

test("sameGameBase aceita sufixo de edição, recusa DLC e outro jogo", () => {
  assert.equal(sameGameBase("metro exodus gold", "Metro Exodus"), "metro exodus");
  assert.equal(sameGameBase("assassin s creed origins", "Assassin's Creed® Origins - Season Pass"), null);
  assert.equal(sameGameBase("tomb raider", "Shadow of the Tomb Raider"), null);
});

test("lookupCritic prioriza OpenCritic, escolhe o ano mais próximo e recusa anos distantes", () => {
  const crit = { doom: [{ y: 1993, oc: 70, id: 1 }, { y: 2016, oc: 85, mc: 80, rec: 90, id: 2 }], solo: [{ y: 2010, mc: 77 }], velho: [{ y: 1995, oc: 60 }] };
  assert.deepEqual(lookupCritic("DOOM", 2016, crit), { critic: 85, src: "oc", rec: 90, ocid: 2 });
  assert.deepEqual(lookupCritic("DOOM", 1994, crit), { critic: 70, src: "oc", ocid: 1 });
  assert.deepEqual(lookupCritic("Solo", 2011, crit), { critic: 77, src: "mc" });                // Metacritic só como reserva
  assert.equal(lookupCritic("Velho", 2024, crit), null);                                        // 29 anos de diferença
  assert.equal(lookupCritic("Inexistente", 2020, crit), null);
});

test("pushSeries só acrescenta quando o preço muda e respeita o limite", () => {
  let s = [];
  s = pushSeries(s, 0, 50); s = pushSeries(s, 1, 50); s = pushSeries(s, 2, 40);
  assert.deepEqual(s, [[0, 50], [2, 40]]);
  for (let i = 3; i < 10; i++) s = pushSeries(s, i, 100 + i, 4);
  assert.equal(s.length, 4);
});

test("pricePercentile: exige 14 dias e conta dias sem promoção como preço cheio", () => {
  assert.equal(pricePercentile([[0, 50]], 10, 40, 100), null);
  // dia 0–9 a 50, dia 10–19 sem promoção (preço cheio 100), dia 20 a 30: preço atual 30 é menor que todos os outros dias
  const s = [[0, 50], [10, null], [20, 30]];
  assert.equal(pricePercentile(s, 20, 30, 100), Math.round(100 * 20 / 21));
  assert.equal(pricePercentile(s, 20, 120, 100), 0);        // nada é mais caro que 120
});
