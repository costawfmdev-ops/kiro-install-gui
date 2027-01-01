// Notas agregadas (Metacritic e % de críticos que recomendam no OpenCritic) lidas da tabela de recepção dos artigos de jogos da Wikipédia.
// API aberta, sem chave (texto sob CC BY-SA; só extraímos números). O artigo é achado pelo título, por busca, e validado
// (ficha "Infobox video game", título parecido e ano compatível), sem depender do Wikidata.
import { core } from "./lib.mjs";

export const WP_API = "https://en.wikipedia.org/w/api.php";
export const WP_UA = "xbox-ofertas/1.0 (https://github.com/costawfmdev-ops/kiro-install-gui; notas de críticas para uso pessoal)";
const median = a => { if (!a.length) return null; a = [...a].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };

/** Valor de um parâmetro de template (pode continuar nas linhas seguintes até o próximo "|"). */
const param = (blk, name) => { const m = new RegExp("\\|\\s*" + name + "\\s*=([^\\n]*(?:\\n(?!\\s*\\|)[^\\n]*)*)", "i").exec(blk); return m ? m[1] : ""; };
const cleanRefs = s => s.replace(/<ref[^>]*\/>/g, " ").replace(/<ref[\s\S]*?<\/ref>/g, " ");

/** Lê um artigo: é ficha de jogo? anos de lançamento e notas. Retorna null se não for artigo de jogo. */
export function parseArticle(wikitext) {
  const txt = String(wikitext || "");
  if (!/\{\{\s*Infobox video game/i.test(txt)) return null;
  const years = [...(param(txt, "released").matchAll(/\b(19[89]\d|20\d\d)\b/g))].map(m => +m[1]);
  const blk = /\{\{\s*Video game reviews[\s\S]*?\n\}\}/i.exec(txt)?.[0] || "";
  const out = { years, mc: null, oc: null, rec: null };
  if (!blk) return out;
  const nums = s => [...cleanRefs(s).matchAll(/\b(\d{2,3})\s*\/\s*100\b/g)].map(m => +m[1]).filter(n => n > 0 && n <= 100);
  // Metacritic: MC e variantes por plataforma (MCPC, MCXONE…); "wikidata" é só um marcador, não uma nota
  const mcVals = [...blk.matchAll(/\|\s*(MC[A-Za-z0-9_]*)\s*=/g)].flatMap(m => nums(param(blk, m[1])));
  out.mc = median(mcVals);
  const oc = cleanRefs(param(blk, "OC"));
  out.oc = median(nums(oc));
  const rec = /\b(\d{1,3})\s*%\s*recommend/i.exec(oc); out.rec = rec ? +rec[1] : null;
  return out;
}

const squash = s => core(s).replace(/[^a-z0-9]+/g, "");
/** O título do artigo (sem "(video game)") combina com o jogo? igualdade ou prefixo de pelo menos 4 caracteres. */
export function titleMatches(pageTitle, names) {
  const p = squash(String(pageTitle).replace(/\s*\([^)]*\)\s*$/, ""));
  if (!p) return false;
  return names.filter(Boolean).some(n => { const q = squash(n); return q && (p === q || (Math.min(p.length, q.length) >= 4 && (p.startsWith(q) || q.startsWith(p)))); });
}
/** Ano compatível (±8) com algum dos anos conhecidos do jogo; sem dado de ano, aceita. */
export function yearsCompatible(articleYears, gameYears) {
  const g = gameYears.filter(Boolean);
  return !articleYears.length || !g.length || articleYears.some(a => g.some(y => Math.abs(a - y) <= 8));
}

/** Título de consulta: sem ™®, sem parênteses e sem o sufixo de edição ("- Edição Deluxe", "Gold Edition"). */
export function queryTitle(t) {
  return String(t || "").replace(/[™®©]/g, "").replace(/\([^)]*\)/g, "")
    .replace(/\s+[-–—:]\s+(?:edi[cç][aã]o|edition|deluxe|premium|gold|standard|ultimate|complete|definitive|game of the year|goty)\b.*/i, "")
    .replace(/\s+(?:edi[cç][aã]o|edition|deluxe|gold|ultimate|standard|premium)\b.*/i, "").replace(/\s+/g, " ").trim();
}

/* ---------- chamadas (com injeção de fetch para testes) ---------- */
let lastCall = 0;
/** Uma chamada por vez, com intervalo mínimo; em HTTP 429/503 espera o Retry-After (até 60 s) e tenta uma vez mais. */
const api = async (params, { fetchFn = fetch, minIntervalMs = 700, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) => {
  for (let attempt = 0; ; attempt++) {
    const wait = lastCall + minIntervalMs - Date.now(); if (wait > 0) await sleep(wait); lastCall = Date.now();
    const r = await fetchFn(WP_API + "?" + new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params }), { headers: { "user-agent": WP_UA }, signal: AbortSignal.timeout(30000) });
    if ((r.status === 429 || r.status === 503) && attempt === 0) { await sleep(Math.min(60, +r.headers?.get?.("retry-after") || 20) * 1000); continue; }
    if (r.status === 429 || r.status === 503) throw new Error("limite da API da Wikipédia (HTTP " + r.status + ")");
    if (!r.ok) throw new Error("Wikipédia HTTP " + r.status);
    return r.json();
  }
};
const pagesOf = res => (res?.query?.pages || []).filter(p => !p.missing && p.revisions).map(p => ({ title: p.title, text: p.revisions[0]?.slots?.main?.content || "" }));

/** Busca vários títulos de uma vez (até 50): devolve { título pedido: {title, text} } seguindo redirecionamentos. */
export async function fetchExact(titles, opts) {
  const res = await api({ action: "query", titles: titles.join("|"), redirects: "1", prop: "revisions", rvprop: "content", rvslots: "main" }, opts);
  const toFinal = new Map(titles.map(t => [t, t]));
  for (const n of res.query?.normalized || []) toFinal.set([...toFinal.entries()].find(([, v]) => v === n.from)?.[0] ?? n.from, n.to);
  for (const r of res.query?.redirects || []) for (const [k, v] of toFinal) if (v === r.from) toFinal.set(k, r.to);
  const byTitle = new Map(pagesOf(res).map(p => [p.title, p]));
  return Object.fromEntries(titles.map(t => [t, byTitle.get(toFinal.get(t))]).filter(([, p]) => p));
}
/** Busca por texto: primeiros artigos que parecem ser do jogo. */
export async function searchArticles(title, opts, limit = 2) {
  const s = await api({ action: "query", list: "search", srsearch: `"${title}" video game`, srlimit: String(limit) }, opts);
  const names = (s.query?.search || []).map(h => h.title);
  if (!names.length) return [];
  return Object.values(await fetchExact(names, opts));
}

/** Resolve um jogo: tenta o título exato e, se preciso, a busca. game: { names: [títulos a tentar], years: [anos] }. */
export async function resolveGame(game, opts, exactCache = {}) {
  // só vale artigo de jogo com título parecido, ano compatível E alguma nota (a página de uma série, por exemplo, não tem)
  const tryPage = p => { const a = parseArticle(p.text); return a && (a.mc != null || a.oc != null || a.rec != null) && titleMatches(p.title, game.names) && yearsCompatible(a.years, game.years) ? { page: p.title, ...a } : null; };
  for (const n of game.names) { const p = exactCache[n]; const r = p && tryPage(p); if (r) return r; }
  for (const n of game.names.slice(0, 2)) for (const p of await searchArticles(n, opts)) { const r = tryPage(p); if (r) return r; }
  return null;
}
