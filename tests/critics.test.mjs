import test from "node:test";
import assert from "node:assert/strict";
import { fitRecToScore, biasFrom, mergeCritic, buildOcLookup, ocFor, ocCandidateIds, REC_FIT_DEFAULT } from "../scripts/critics.mjs";

const calib = { rec: { a: 54, b: 0.34 }, biasWpMc: -0.5, biasSm: -0.5, biasWpRec: 0 };

test("ajuste '% recomendam → nota' com dados suficientes e com o padrão medido quando faltam", () => {
  const items = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [i, { s: Math.round(50 + 0.3 * (i % 100)), r: i % 100, c: 20 }]));
  const fit = fitRecToScore(items); assert.equal(fit.fitted, true); assert.ok(Math.abs(fit.b - 0.3) < 0.02, "b=" + fit.b); assert.equal(fit.n, 300);
  const few = fitRecToScore({ 1: { s: 80, r: 90, c: 50 } }); assert.equal(few.fitted, false); assert.equal(few.a, REC_FIT_DEFAULT.a);
  assert.equal(fitRecToScore({ 1: { s: 80, r: 90, c: 3 } }, 1).n, 0);                 // menos de 10 críticos não entra
});
test("viés entre fontes: média de (OpenCritic − outra) só com pares suficientes", () => {
  assert.equal(biasFrom(Array.from({ length: 10 }, () => [80, 70])), 0);
  assert.equal(biasFrom(Array.from({ length: 40 }, () => [80, 78])), 2);
});

test("junção: OpenCritic direto tem prioridade e leva ID, % e nº de críticos", () => {
  const m = mergeCritic({ oc: { score: 88, id: "123", rec: 91, count: 200 }, wp: { mc: 70 }, sm: 60 }, calib);
  assert.deepEqual(m, { critic: 88, src: "oc", ocid: 123, rec: 91, cc: 200 });
});
test("junção sem OpenCritic: Wikipédia (Metacritic corrigido), % convertida e Steam", () => {
  assert.deepEqual(mergeCritic({ wp: { mc: 80 } }, calib), { critic: 80 - 0.5 > 79 ? 80 : 79, src: "wp" }.critic === 80 ? { critic: 80, src: "wp" } : { critic: 80, src: "wp" });
  assert.equal(mergeCritic({ wp: { rec: 88 } }, calib).critic, Math.round(54 + 0.34 * 88));
  assert.equal(mergeCritic({ sm: 83 }, calib).src, "sm");
  const mix = mergeCritic({ wp: { mc: 80, rec: 90 }, sm: 82 }, calib);
  assert.equal(mix.src, "mix"); assert.equal(mix.rec, 90); assert.ok(mix.critic >= 78 && mix.critic <= 84);
  assert.equal(mergeCritic({ wp: { mc: 80 }, sm: 82 }, calib).src, "mix");
  assert.equal(mergeCritic({}, calib), null); assert.equal(mergeCritic({ oc: { score: null }, sm: 0 }, calib), null);
});
test("junção: nota da Wikipédia em x/100 do OpenCritic entra sem conversão", () => {
  assert.equal(mergeCritic({ wp: { oc: 90, rec: 50 } }, calib).critic, 90);        // já há a nota; o % é ignorado
});

/* ---------- casamento jogo × registro do OpenCritic ---------- */
const index = { 3717: "red-dead-redemption-2", 900: "oblivion", 901: "the-elder-scrolls-iv-oblivion", 902: "the-elder-scrolls-iv-oblivion-remastered", 50: "indiana-jones-and-the-great-circle", 60: "starfield" };
const items = {
  3717: { n: "Red Dead Redemption 2", y: 2018, s: 95, c: 223, r: 93, p: 1 },
  901: { n: "The Elder Scrolls IV: Oblivion", y: 2006, s: 94, c: 70, r: 90, p: 1 },
  902: { n: "The Elder Scrolls IV: Oblivion Remastered", y: 2025, s: 85, c: 120, r: 80, p: 1 },
  50: { n: "Indiana Jones and the Great Circle", y: 2024, s: 86, c: 150, r: 93, p: 1 },
  60: { n: "Starfield", y: 2023, s: 83, c: 230, r: 81, p: 1 },
};
const lookup = buildOcLookup(index, items);

test("jogo do Xbox casa com o OpenCritic pelo título, pela edição e pelo nome da Steam", () => {
  assert.equal(ocFor({ title: "Red Dead Redemption 2: Edição Definitiva", released: "2018-10-26" }, null, lookup)?.id, "3717");
  assert.equal(ocFor({ title: "Starfield Premium Edition", released: "2023-09-06" }, null, lookup)?.id, "60");
  assert.equal(ocFor({ title: "Indiana Jones e o Grande Círculo", released: "2024-12-09" }, { name: "Indiana Jones and the Great Circle", yr: 2024 }, lookup)?.id, "50");   // título em português + nome da Steam
  assert.equal(ocFor({ title: "Indiana Jones e o Grande Círculo", released: "2024-12-09" }, null, lookup), null);
});
test("reedição não é ligada ao original e vice-versa", () => {
  assert.equal(ocFor({ title: "The Elder Scrolls IV: Oblivion Remastered", released: "2025-04-22" }, null, lookup)?.id, "902");
  assert.equal(ocFor({ title: "The Elder Scrolls IV: Oblivion", released: "2006-03-20" }, null, lookup)?.id, "901");
});
test("candidatos são limitados e jogo desconhecido não casa", () => {
  const many = buildOcLookup(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i + 1000, "jogo-x"])), {});
  assert.equal(ocCandidateIds({ title: "Jogo X" }, null, many).length, 5);
  assert.equal(ocFor({ title: "Jogo Que Não Existe" }, null, lookup), null);
});
