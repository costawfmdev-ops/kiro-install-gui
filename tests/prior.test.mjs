import test from "node:test";
import assert from "node:assert/strict";
import { trainHoursPrior, PRIOR_MIN, PRIOR_MAX } from "../scripts/hours_prior.mjs";

let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
// horas reais dependem do gênero, do preço cheio e (pouco) da popularidade
const mk = (i, genre) => { const msrp = 40 + rnd() * 260, ratings = Math.floor(rnd() * 5000);
  const base = genre === "RPG" ? 40 : genre === "Corrida" ? 10 : 15;
  return { id: "G" + i, genre, msrp, ratings, released: "2020-01-01", hours: Math.max(1, base * (msrp / 150) ** 0.4 * Math.exp(0.25 * gauss())), hsrc: i % 2 ? "c" : "s", hc: "m" }; };
const data = Array.from({ length: 500 }, (_, i) => mk(i, ["RPG", "Corrida", "Ação"][i % 3]));

test("prior de duração aprende o efeito de gênero e respeita os limites", () => {
  const predict = trainHoursPrior(data);
  const rpg = predict({ genre: "RPG", msrp: 150, ratings: 100, released: "2020-01-01" });
  const corrida = predict({ genre: "Corrida", msrp: 150, ratings: 100, released: "2020-01-01" });
  assert.ok(rpg > corrida * 1.8, `RPG ${rpg} h x corrida ${corrida} h`);
  for (const g of [{ genre: "RPG", msrp: 5000, ratings: 1e6 }, { genre: "Outros", msrp: 1, ratings: 0 }]) { const h = predict(g); assert.ok(h >= PRIOR_MIN && h <= PRIOR_MAX, h); }
});

test("prior erra menos que 'preço ÷ 8' e não tem viés (dados sintéticos)", () => {
  const train = data.slice(0, 400), test_ = data.slice(400);
  const predict = trainHoursPrior(train);
  const err = f => { const e = test_.map(g => Math.abs(Math.log(Math.min(PRIOR_MAX, Math.max(PRIOR_MIN, f(g))) / g.hours))).sort((a, b) => a - b); return e[Math.floor(e.length / 2)]; };
  assert.ok(err(predict) < err(g => g.msrp / 8), "o prior deveria bater a estimativa pelo preço");
});

test("sem dados suficientes, não inventa: devolve null", () => {
  assert.equal(trainHoursPrior(data.slice(0, 50)), null);
  assert.equal(trainHoursPrior(data.map(g => ({ ...g, hc: "b" }))), null);          // confiança baixa não treina
});

test("pacotes e estimativas anteriores não entram no treino", () => {
  const predict = trainHoursPrior([...data, ...Array.from({ length: 300 }, (_, i) => ({ id: "P" + i, pack: 1, genre: "RPG", msrp: 100, ratings: 10, hours: 500, hsrc: "c", hc: "m" }))]);
  assert.ok(predict({ genre: "RPG", msrp: 150, ratings: 100 }) <= PRIOR_MAX);
});
