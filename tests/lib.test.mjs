import test from "node:test";
import assert from "node:assert/strict";
import { norm, core, lookupHours, sameGameBase, pushSeries, pricePercentile } from "../scripts/lib.mjs";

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

import { looseCores, sameGameLoose, numerals } from "../scripts/lib.mjs";
import { titleKeys, slugKey } from "../scripts/opencritic.mjs";

test("casamento tolerante: rótulos de edição e plataforma saem, subtítulos ficam", () => {
  const same = [
    ["Far Cry Primal - Apex Edition", "Far Cry® Primal"],
    ["The Elder Scrolls V: Skyrim Anniversary Edition", "The Elder Scrolls V: Skyrim Special Edition"],
    ["A Plague Tale: Innocence - Windows 10", "A Plague Tale: Innocence"],
    ["Edição Digital Pro de Call of Duty®: Advanced Warfare", "Call of Duty®: Advanced Warfare"],
    ["Monster Hunter World: Iceborne Master Edition", "Monster Hunter World: Iceborne"],
    ["FARCRY 4 Edição Gold", "Far Cry 4"],
    ["Final Fantasy VII", "Final Fantasy 7"],
    ["Cities: Skylines - Premium Edition 2", "Cities: Skylines"],
  ];
  for (const [a, b] of same) assert.ok(sameGameLoose(a, b), `${a} = ${b}`);
  const diff = [
    ["Assassin's Creed Odyssey - Edição Gold", "Assassin's Creed"],
    ["Cities: Skylines II", "Cities: Skylines"],
    ["Far Cry 4", "Far Cry 3"],
    ["Resident Evil 7", "Resident Evil 7 Biohazard"],
    ["Monster Hunter World", "Monster Hunter Rise"],
    ["Hades II", "Hades"],
  ];
  for (const [a, b] of diff) assert.ok(!sameGameLoose(a, b), `${a} != ${b}`);
});
test("numerais e chaves do OpenCritic", () => {
  assert.equal(numerals("final fantasy vii"), "final fantasy 7");
  assert.ok(looseCores("Hades").length === 1);
  assert.ok(titleKeys("Far Cry Primal - Apex Edition").includes(slugKey("far-cry-primal")));
  assert.ok(titleKeys("Final Fantasy VII Remake").includes(slugKey("final-fantasy-7-remake")));
});
