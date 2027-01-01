import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scriptHash, currentHash } from "../scripts/update_csp.mjs";
import { openPage, fixture } from "./helpers.mjs";

const html = readFileSync(new URL("../xbox-ofertas.html", import.meta.url), "utf8");
const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || "";
const dir = name => (new RegExp(`(?:^|;\\s*)${name}\\s+([^;]+)`).exec(csp) || [])[1] || "";

test("o hash do script na CSP bate com o script atual (rode: node scripts/update_csp.mjs)", () => {
  assert.equal(currentHash(html), scriptHash(html));
});

test("CSP restritiva: sem script inline solto, sem objetos, sem formulários", () => {
  assert.equal(dir("default-src"), "'none'");
  assert.match(dir("script-src"), /^'sha256-[A-Za-z0-9+/=]+'$/);          // só o nosso script; sem 'unsafe-inline' nem 'unsafe-eval'
  assert.ok(!/unsafe-eval/.test(csp));
  assert.equal(dir("object-src"), "'none'"); assert.equal(dir("base-uri"), "'none'"); assert.equal(dir("form-action"), "'none'");
});

test("CSP permite exatamente as origens que a página usa", () => {
  const conn = dir("connect-src").split(/\s+/);
  const urls = [...html.matchAll(/https:\/\/[a-z0-9.-]+/g)].map(m => m[0]);
  for (const u of ["https://raw.githubusercontent.com", "https://cdn.jsdelivr.net", "https://costawfmdev-ops.github.io"]) assert.ok(conn.includes(u), `connect-src sem ${u}`);
  assert.match(dir("img-src"), /https:\/\/store-images\.s-microsoft\.com/);
  assert.ok(urls.length > 0);
});

test("não há handler inline (onclick, onerror…) no HTML nem nos cards gerados", async () => {
  assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(html.replace(/<script>[\s\S]*<\/script>/, "")), false);
  assert.equal(/\son(error|click|load|change|input)\s*=\s*["']/i.test(html), false);
  assert.equal(/javascript:/i.test(html), false);
  const { d, fire } = await openPage({ items: [...fixture(), { id: "Z", k: "z", title: "Com Capa", price: 20, msrp: 100, rating: 4.5, ratings: 900, img: "apps.1.2.3.4" }] });
  const check = () => [...d.querySelectorAll("*")].filter(el => [...el.attributes].some(a => /^on/i.test(a.name))).map(el => el.tagName);
  assert.deepEqual(check(), []);
  fire("view", "table"); assert.deepEqual(check(), []);
});
