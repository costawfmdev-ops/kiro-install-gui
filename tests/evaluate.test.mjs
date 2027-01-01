import test from "node:test";
import assert from "node:assert/strict";
import { baselineReport, pairwiseAuc, evaluateLabels, warningsFor, cheapestPerGame, coverageReport } from "../scripts/evaluate.mjs";

const g = (k, over = {}) => ({ k, id: k, title: k, price: 30, msrp: 100, rating: 4.5, ratings: 3000, hours: 20, hsrc: "c", hc: "m", src: "oc", critic: 85, cc: 30, ...over });

test("cheapestPerGame: uma edição por jogo, sem pacotes", () => {
  const r = cheapestPerGame([g("a", { price: 50 }), g("a", { id: "a2", price: 20 }), g("p", { pack: true })]);
  assert.equal(r.length, 1); assert.equal(r[0].price, 20);
});
test("pairwiseAuc: separação perfeita, inversa, empate e sem classe", () => {
  assert.equal(pairwiseAuc([{ positive: true, value: 2 }, { positive: false, value: 1 }]), 1);
  assert.equal(pairwiseAuc([{ positive: true, value: 1 }, { positive: false, value: 2 }]), 0);
  assert.equal(pairwiseAuc([{ positive: true, value: 1 }, { positive: false, value: 1 }]), 0.5);
  assert.equal(pairwiseAuc([{ positive: true, value: 1 }]), null);
});
test("baselineReport: o topo por score tem crítica melhor que o topo por desconto", () => {
  const items = [];
  for (let i = 0; i < 30; i++) items.push(g("bom" + i, { price: 40, critic: 90 }));
  for (let i = 0; i < 30; i++) items.push(g("ruim" + i, { price: 5, msrp: 100, rating: 3.2, critic: 55 }));
  const r = baselineReport(items, [20]);
  assert.ok(r[20]["nosso score"].ocMean > r[20]["maior desconto"].ocMean);
  assert.equal(r[20]["nosso score"].shareBelow60, 0);
  assert.deepEqual(warningsFor(r, null), []);
});
test("evaluateLabels: concorda com rótulos coerentes", () => {
  const items = [g("bom", { critic: 92 }), g("ruim", { rating: 2.8, critic: 50 })];
  const e = evaluateLabels(items, [{ k: "bom", label: "compraria" }, { k: "ruim", label: "nao" }, { k: "x", label: "nao" }, { k: "bom", label: "outro" }]);
  assert.equal(e.n, 2); assert.equal(e.auc, 1);
});
test("warningsFor: avisa quando perde a vantagem ou o AUC é baixo", () => {
  const mkb = (ours, oth) => ({ 20: { "nosso score": { withOpenCritic: 20, share80: ours.s, ocMean: ours.m }, "maior desconto": { ocMean: oth }, "menor preço": { ocMean: oth } } });
  assert.equal(warningsFor(mkb({ s: 1, m: 90 }, 70), null).length, 0);
  assert.equal(warningsFor(mkb({ s: 0.5, m: 72 }, 70), null).length, 2);
  assert.equal(warningsFor(mkb({ s: 1, m: 90 }, 70), { n: 12, positives: 6, negatives: 6, auc: 0.5 }).length, 1);
});

test("baselineReport: recall de jogos ótimos (nota 85+) por ordenação", () => {
  const items = [];
  for (let i = 0; i < 10; i++) items.push(g("otimo" + i, { price: 70, critic: 92 }));       // ótimos com desconto pequeno
  for (let i = 0; i < 10; i++) items.push(g("raso" + i, { price: 5, rating: 3.3, critic: 60 }));   // descontão em jogo fraco
  const r = baselineReport(items, [10]);
  assert.equal(r[10]["nosso score"].recall85, 1);
  assert.equal(r[10]["maior desconto"].recall85, 0);
});
test("coverageReport e aviso de cobertura baixa", () => {
  const items = [];
  for (let i = 0; i < 120; i++) items.push(g("solo" + i, { src: undefined, critic: undefined, cc: undefined }));     // só a nota do Xbox
  for (let i = 0; i < 10; i++) items.push(g("duas" + i, { sid: 1, sn: 5000, sr: 90 }));
  const c = coverageReport(items);
  assert.equal(c.good, 130); assert.equal(c.twoSources, 10);
  assert.equal(warningsFor({ 20: { "nosso score": { withOpenCritic: 0 } } }, null, c).length, 1);
  assert.equal(warningsFor({ 20: { "nosso score": { withOpenCritic: 0 } } }, null, { good: 130, share: 0.8 }).length, 0);
});
