// Atualiza o hash do <script> na Content-Security-Policy de xbox-ofertas.html. Rode depois de editar o script da página:
//   node scripts/update_csp.mjs          (grava)     node scripts/update_csp.mjs --check   (só confere; usado nos testes)
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export function scriptHash(html) {
  const m = /<script>([\s\S]*)<\/script>/.exec(html);
  if (!m) throw new Error("<script> não encontrado");
  return "sha256-" + createHash("sha256").update(m[1], "utf8").digest("base64");
}
export const currentHash = html => (/script-src '(sha256-[^']+)'/.exec(html) || [])[1] || null;

if (import.meta.url === `file://${process.argv[1]}`) {
  const path = new URL("../xbox-ofertas.html", import.meta.url);
  const html = await readFile(path, "utf8"), want = scriptHash(html), have = currentHash(html);
  if (process.argv.includes("--check")) { if (want !== have) { console.error(`hash da CSP desatualizado: tem ${have}, deveria ser ${want}. Rode: node scripts/update_csp.mjs`); process.exit(1); } console.log("CSP ok"); }
  else { await writeFile(path, html.replace(/script-src 'sha256-[^']+'/, `script-src '${want}'`)); console.log("CSP atualizada:", want); }
}
