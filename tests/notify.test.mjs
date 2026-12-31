import test from "node:test";
import assert from "node:assert/strict";
import { pickAlerts, formatMessage } from "../scripts/notify.mjs";

const deals = [{ id: "A", title: "Jogo A", price: 20, msrp: 100 }, { id: "B", title: "Jogo B", price: 80, msrp: 100 }];
const now = Date.parse("2026-01-10T00:00:00Z");

test("avisa só quando o preço está no alvo ou abaixo", () => {
  const out = pickAlerts([{ id: "A", target: 25 }, { id: "B", target: 50 }, { id: "Z", target: 10 }], deals, {}, now);
  assert.deepEqual(out.map(a => a.id), ["A"]);
});

test("não repete aviso em 7 dias, a menos que o preço caia de novo", () => {
  const w = [{ id: "A", target: 25 }];
  assert.equal(pickAlerts(w, deals, { A: { price: 20, at: "2026-01-08T00:00:00Z" } }, now).length, 0);
  assert.equal(pickAlerts(w, deals, { A: { price: 22, at: "2026-01-08T00:00:00Z" } }, now).length, 1);   // caiu de 22 para 20
  assert.equal(pickAlerts(w, deals, { A: { price: 20, at: "2026-01-01T00:00:00Z" } }, now).length, 1);   // passaram 9 dias
});

test("mensagem traz título, preço, desconto e link", () => {
  const m = formatMessage({ id: "A", title: "Jogo A", price: 20, target: 25, msrp: 100 });
  assert.match(m, /Jogo A/); assert.match(m, /-80%/); assert.match(m, /xbox\.com\/pt-BR\/games\/store\/-\/A/);
});
