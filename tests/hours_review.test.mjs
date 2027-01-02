import test from "node:test";
import assert from "node:assert/strict";
import { hoursToReview, hoursKey, toMarkdown } from "../scripts/hours_review.mjs";

const g = (title, o = {}) => ({ id: title, k: title.toLowerCase(), title, price: 30, msrp: 100, rating: 4.7, ratings: 5000, hours: 20, hsrc: "s", hc: "m", ...o });

test("hoursKey tira sufixo de edição para bater com data/hours.json", () => {
  assert.equal(hoursKey("Like a Dragon: Pirate Yakuza in Hawaii Edição de Luxo"), "like a dragon pirate yakuza in hawaii");
  assert.equal(hoursKey("Forza Horizon 6 Premium Edition"), "forza horizon 6");
  assert.equal(hoursKey("Hades"), "hades");
});
test("lista só jogos sem duração curada, uma vez por título-base, pelo valor bruto", () => {
  const rows = hoursToReview([
    g("Curado", { hsrc: "c" }), g("Bom"), g("Bom Edição de Luxo", { price: 25 }), g("Fraco", { rating: 3.0 }),
    g("Pacote Bundle", { pack: true }), g("Sem Horas", { hours: undefined, hsrc: undefined }), g("Poucas", { ratings: 10 }),
  ], 10);
  const t = rows.map(r => r.title);
  assert.ok(!t.includes("Curado") && !t.includes("Pacote Bundle") && !t.includes("Poucas"));
  assert.equal(t.filter(x => x.startsWith("Bom")).length, 1);
  assert.equal(rows.find(r => r.title === "Sem Horas").origem, "sem estimativa");
  assert.match(toMarkdown(rows), /\| 1 \|/);
});
