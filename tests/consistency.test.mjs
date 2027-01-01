import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openPage, fixture } from "./helpers.mjs";
import { quality, tierOf, rawScore, refPrice, DEFAULT_PREFS } from "../scripts/score.mjs";

const snap = JSON.parse(readFileSync(new URL("./fixtures/golden-snapshot.json", import.meta.url), "utf8"));

// A página tem a conta embutida (funciona offline); estes testes garantem que ela não diverge de scripts/score.mjs.
for (const [nome, items, tracking] of [["fixture", fixture(), undefined], ["instantâneo real", snap.items, snap.trackingSince]]) {
  test(`página e score.mjs calculam o mesmo (${nome})`, async () => {
    const { w } = await openPage({ items, trackingSince: tracking });
    let checked = 0;
    for (const g of w.XO.all()) {
      const src = items.find(i => i.id === g.id);
      const q = quality(src);
      assert.ok(Math.abs(q.blended - g.blended) < 1e-9, `nota combinada de ${g.title}`);
      assert.ok(Math.abs(q.conf - g.conf) < 1e-9, `confiança de ${g.title}`);
      assert.equal(tierOf(src), g.tier, `faixa de ${g.title}`);
      assert.ok(Math.abs(refPrice(src) - g.msrp) < 1e-9, `preço cheio de referência de ${g.title}`);
      const raw = rawScore(src, DEFAULT_PREFS, { atLow: g.atLow });
      assert.ok(Math.abs(raw - g.raw) <= 1e-9 * Math.max(1, raw), `valor bruto de ${g.title}: ${raw} x ${g.raw}`);
      checked++;
    }
    assert.ok(checked >= items.length * 0.99);
  });
}

test("coreTitle da página é idêntico ao core() dos scripts para todos os títulos reais", async () => {
  const { core } = await import("../scripts/lib.mjs");
  const { w } = await openPage({ items: snap.items.slice(0, 3), trackingSince: snap.trackingSince });
  const bad = snap.items.filter(g => w.XO.coreTitle(g.title) !== core(g.title)).map(g => g.title);
  assert.deepEqual(bad, []);
});
