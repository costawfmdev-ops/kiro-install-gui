import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openPage } from "./helpers.mjs";

// Lista de referência: jogos que um revisor humano esperaria ver bem colocados (ou não) entre as ofertas.
// Roda sobre um instantâneo real dos dados (tests/fixtures/golden-snapshot.json), então detecta regressões
// na fórmula, como a que deixava o Lies of P na posição #477 de 3.500.
const snap = JSON.parse(readFileSync(new URL("./fixtures/golden-snapshot.json", import.meta.url), "utf8"));
const TOP = ["The Witcher 3", "Red Dead Redemption 2", "Persona 5 Royal", "Persona 3 Reload", "Baldur's Gate 3", "ELDEN RING", "Resident Evil 4", "Sekiro", "Clair Obscur", "Lies of P", "Kingdom Come: Deliverance II", "It Takes Two", "DOOM"];
const FORA_DO_TOPO = ["Fallout 76", "Redfall", "PAYDAY 3", "Forza Motorsport", "Gotham Knights"];

const carrega = async () => {
  const { w } = await openPage({ items: snap.items, trackingSince: snap.trackingSince });
  const jogos = w.XO.all().filter(g => !g.pack);
  const acha = nome => jogos.filter(g => g.title.includes(nome)).sort((a, b) => a.rank - b.rank)[0];
  return { jogos, acha, pos: g => g.rank / g.clsN };
};

test("bons jogos em promoção ficam entre os 20% melhores (preço e desconto não pontuam)", async () => {
  const { acha, pos } = await carrega();
  const ruins = [];
  for (const nome of TOP) { const g = acha(nome); assert.ok(g, `${nome} sumiu do instantâneo`); if (pos(g) > 0.2) ruins.push(`${g.title} #${g.rank} (${(pos(g) * 100).toFixed(0)}%)`); }
  assert.deepEqual(ruins, []);
});

test("jogos mal avaliados não ficam no topo 40%", async () => {
  const { acha, pos } = await carrega();
  const ruins = [];
  for (const nome of FORA_DO_TOPO) { const g = acha(nome); assert.ok(g, `${nome} sumiu do instantâneo`); if (pos(g) < 0.4) ruins.push(`${g.title} #${g.rank}`); }
  assert.deepEqual(ruins, []);
});

test("o topo 25 tem qualidade alta e os jogos baratos e medianos não dominam", async () => {
  const { jogos } = await carrega();
  const top = [...jogos].sort((a, b) => a.rank - b.rank).slice(0, 25);
  const mediaQ = top.reduce((a, g) => a + g.blended, 0) / top.length;
  assert.ok(mediaQ >= 4.5, `qualidade média do top 25: ${mediaQ.toFixed(2)}`);
  assert.ok(top.every(g => g.blended >= 4.2), "algum jogo abaixo de 4,2★ no top 25: " + top.filter(g => g.blended < 4.2).map(g => g.title));
  assert.ok(top.filter(g => g.price < 15).length <= 8, "baratos demais no topo");
});

test("faixas: obras-primas em grande desconto são 'Imperdível' e jogos fracos não passam de 'Regular'", async () => {
  const { acha } = await carrega();
  assert.equal(acha("The Witcher 3").tier, "imperdivel");
  assert.equal(acha("Red Dead Redemption 2").tier, "imperdivel");
  for (const n of ["Fallout 76", "Redfall", "PAYDAY 3"]) assert.ok(["fraco", "poucos-dados", "regular"].includes(acha(n).tier), n);
});
