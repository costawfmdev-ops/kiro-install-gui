import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import axe from "axe-core";
import { openPage, fixture } from "./helpers.mjs";

const html = readFileSync(new URL("../xbox-ofertas.html", import.meta.url), "utf8");

// axe-core no jsdom cobre regras estruturais (rótulos, nomes de botão e link, ARIA, tabela, landmarks).
// Contraste de cor não é calculado no jsdom; o teste "contraste" abaixo mede a paleta diretamente.
async function violations(page) {
  page.w.eval(axe.source);
  const r = await page.w.axe.run(page.d, { rules: { "color-contrast": { enabled: false } } });
  return Array.from(r.violations, v => `${v.id} (${v.impact}): ${Array.from(v.nodes).slice(0, 3).map(n => Array.from(n.target).join(" ")).join(" | ")}`);
}

test("axe: página em cartões sem violações", async () => {
  assert.deepEqual(await violations(await openPage()), []);
});
test("axe: tabela compacta sem violações", async () => {
  const p = await openPage(); p.fire("view", "table");
  assert.deepEqual(await violations(p), []);
});
test("axe: com banner, painel de compra colado e orçamento abertos", async () => {
  const p = await openPage({ generatedAt: new Date(Date.now() - 48 * 36e5).toISOString() });
  p.d.getElementById("pastebtn").click(); p.d.getElementById("budget").value = "100"; p.d.getElementById("mkbudget").click();
  assert.deepEqual(await violations(p), []);
});

test("teclado e leitor de tela: link de pular, estados e regiões", async () => {
  const { d, card } = await openPage();
  assert.equal(d.querySelector("a.skip").getAttribute("href"), "#list");
  assert.ok(d.getElementById("list").hasAttribute("tabindex"));
  assert.equal(d.getElementById("hint").getAttribute("role"), "status");
  assert.equal(d.getElementById("banner").getAttribute("role"), "status");
  assert.ok(d.getElementById("fav").getAttribute("aria-label"));
  const like = card("Jogo Otimo").querySelector("[data-like]");
  assert.equal(like.getAttribute("aria-pressed"), "false"); like.click();
  assert.equal(card("Jogo Otimo").querySelector("[data-like]").getAttribute("aria-pressed"), "true");
  assert.match(html, /:focus-visible\{/);
});

// ---------- contraste (WCAG AA: 4,5:1 para texto normal) ----------
const lum = hex => { const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("contraste: todas as etiquetas e faixas da paleta passam em 4,5:1", () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  const vars = Object.fromEntries([...css.matchAll(/--([a-z0-9]+):(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2]]));
  const resolve = v => (v.startsWith("var(") ? vars[v.slice(6, -1)] : v);
  const bad = [], seen = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {            // regras com cor e fundo ao mesmo tempo
    const bg = /background:\s*(#[0-9a-f]{6}|var\(--[a-z0-9]+\))/i.exec(m[2]), fg = /(?:^|;)\s*color:\s*(#[0-9a-f]{6}|var\(--[a-z0-9]+\))/i.exec(m[2]);
    if (!bg || !fg) continue;
    const r = ratio(resolve(fg[1]), resolve(bg[1])); seen.push(m[1].trim());
    if (r < 4.5) bad.push(`${m[1].trim()}: ${r.toFixed(2)}:1`);
  }
  assert.ok(seen.length >= 10, "poucas regras analisadas: " + seen.length);
  assert.deepEqual(bad, []);
});

test("contraste: texto principal e secundário sobre os fundos da página", () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)[1];
  const v = Object.fromEntries([...css.matchAll(/--([a-z0-9]+):(#[0-9a-f]{6})/gi)].map(m => [m[1], m[2]]));
  const pairs = [["tx", "bg"], ["tx", "card"], ["mu", "bg"], ["mu", "card"], ["ac2", "bg"], ["ac2", "card"], ["warn", "bg"]];
  for (const [f, b] of pairs) assert.ok(ratio(v[f], v[b]) >= 4.5, `${f} sobre ${b}: ${ratio(v[f], v[b]).toFixed(2)}`);
  assert.ok(ratio(v.mu, "#121720") >= 4.5, "texto secundário sobre a barra de ferramentas");
  assert.ok(ratio(v.tx, v.ac) >= 4.5, "texto claro sobre o verde dos botões e do selo de desconto");
});
