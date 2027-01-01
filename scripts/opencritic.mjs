// Coleta das notas do OpenCritic a partir das páginas PÚBLICAS de cada jogo (sem a API interna e sem contornar chave).
// Cuidados, todos testados em tests/opencritic.test.mjs:
//  - identifica-se com um User-Agent honesto; respeita o robots.txt (aborta se /game/ ou o sitemap forem proibidos);
//  - descobre os jogos pelo sitemap oficial (feito para robôs) e lê só o começo de cada página (~50 KB de ~360 KB);
//  - 1 pedido por vez, com intervalo; cache longo; para de vez se o site bloquear (403/429/503 ou desafio anti-robô);
//  - guarda só o necessário (nota média, nº de críticos, % que recomendam, ano) e NÃO republica o conteúdo do site.
// Desligue com OPENCRITIC_DIRECT=0. Termos do site: https://opencritic.com/terms (veja docs/xbox-ofertas.md sobre o risco).
import { core, norm, SAME_GAME_REST, looseCores, numerals } from "./lib.mjs";

export const OC_BASE = "https://opencritic.com";
export const OC_UA = "xbox-ofertas/1.0 (+https://github.com/costawfmdev-ops/kiro-install-gui; notas de críticas para uso pessoal)";

/* ---------- robots.txt ---------- */
/** Regras "Disallow" do grupo `User-agent: *`. */
export function parseRobots(txt) {
  const rules = []; let inStar = false, seenAgent = false;
  for (const raw of String(txt || "").split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") { if (seenAgent && !inStar) {/* novo grupo */} inStar = val === "*"; seenAgent = true; }
    else if (key === "disallow" && inStar && val) rules.push(val);
  }
  return rules;
}
export const robotsAllows = (rules, path) => !rules.some(r => path.startsWith(r));

/* ---------- sitemap ---------- */
export function parseSitemapIndex(xml) {
  return [...String(xml).matchAll(/<sitemap>\s*<loc>([^<]+)<\/loc>(?:\s*<lastmod>([^<]+)<\/lastmod>)?/g)]
    .map(m => ({ loc: m[1], lastmod: m[2] || null })).filter(s => /sitemap_games_\d+\.xml$/.test(s.loc));
}
/** /game/{id}/{slug} (ignora /media e /reviews) -> { id: slug } */
export function parseGameSitemap(xml) {
  const out = {};
  for (const m of String(xml).matchAll(/<loc>https:\/\/opencritic\.com\/game\/(\d+)\/([a-z0-9-]+)<\/loc>/gi)) out[m[1]] = m[2];
  return out;
}

/* ---------- chaves de casamento título × slug ---------- */
const squash = s => s.replace(/[^a-z0-9]+/g, "");
export const slugKey = slug => squash(numerals(core(String(slug).replace(/-/g, " "))));
/** Chaves para procurar um jogo no índice: título-base e nome da Steam, com e sem sufixo de edição ("premium", "gold"…). */
export function titleKeys(...names) {
  const keys = new Set();
  for (const n of names.filter(Boolean)) {
    for (const v of looseCores(n)) keys.add(squash(v));          // formas tolerantes: sem rótulo de edição, com numerais em dígitos
    const c = numerals(core(n)); if (!c) continue;
    keys.add(squash(c));
    const parts = c.split(" ");
    for (let drop = 1; drop <= 2 && parts.length - drop >= 1; drop++) {
      const tail = parts.slice(parts.length - drop).join(" ");
      if (SAME_GAME_REST.has(tail)) keys.add(squash(parts.slice(0, parts.length - drop).join(" ")));
    }
  }
  keys.delete("");
  return [...keys];
}
/** Índice { chave: [ids] } a partir de { id: slug }. */
export function buildKeyIndex(games) {
  const idx = new Map();
  for (const [id, slug] of Object.entries(games)) { const k = slugKey(slug); if (!k) continue; (idx.get(k) || idx.set(k, []).get(k)).push(id); }
  return idx;
}

/* ---------- página do jogo ---------- */
/** JSON-LD (estável) + og:description (só para % que recomendam). Retorna null se a página não for de jogo. */
export function parseGamePage(html) {
  const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html || "")?.[1];
  let j; try { j = ld ? JSON.parse(ld) : null; } catch { j = null; }
  if (!j || !/VideoGame/.test(j["@type"] || "")) return null;
  const ar = j.aggregateRating || {};
  const score = Number(ar.ratingValue), count = Number(ar.reviewCount || ar.ratingCount);
  const desc = /og:description" content="([^"]*)/.exec(html)?.[1] || "";
  const rec = /recommended by (\d{1,3})% of critics/.exec(desc)?.[1];
  const tier = /is rated '([A-Za-z]+)'/.exec(desc)?.[1] || null;
  const year = /^(\d{4})/.exec(j.datePublished || "")?.[1];
  return {
    name: j.name || null, year: year ? +year : null,
    score: Number.isFinite(score) && score > 0 ? Math.round(score) : null, count: Number.isFinite(count) ? count : 0,
    rec: rec != null ? +rec : null, tier,
    platforms: Array.isArray(j.gamePlatform) ? j.gamePlatform : [],
  };
}

const REISSUE = /remaster|remake|reimagin|redux|\bhd\b/i;
/** Escolhe o registro certo entre candidatos com o mesmo nome-base: reedição combina com reedição, depois o ano mais próximo. */
export function pickCandidate(game, cands) {
  const list = cands.filter(c => c && c.score != null && c.count >= 1);
  if (!list.length) return null;
  const wantRe = REISSUE.test(game.title || "") || REISSUE.test(game.steamName || "");
  const years = [game.year, game.steamYear].filter(Boolean);
  const scored = list.map(c => {
    let pts = 0;
    if (REISSUE.test(c.name || "") === wantRe) pts += 100; else pts -= 100;
    if (years.length && c.year) pts -= Math.min(...years.map(y => Math.abs(y - c.year)));
    if (c.platforms?.some(p => /xbox|pc/i.test(p))) pts += 5;
    return { c, pts };
  }).sort((a, b) => b.pts - a.pts);
  const best = scored[0];
  if (years.length && best.c.year && Math.min(...years.map(y => Math.abs(y - best.c.year))) > 8 && list.length === 1 && !REISSUE.test(game.title || "")) {
    // um único candidato com ano muito diferente só vale se o Xbox for uma republicação (ano recente) — senão é outro jogo
    if (!years.some(y => y >= 2024)) return null;
  }
  return best.pts < -60 ? null : best.c;
}

/* ---------- leitura parcial e coleta educada ---------- */
export class BlockedError extends Error {}

/** Lê o começo da página e fecha a conexão assim que o JSON-LD e o og:description chegaram. */
export async function readPageHead(url, { fetchFn = fetch, maxBytes = 90000 } = {}) {
  const res = await fetchFn(url, { headers: { "user-agent": OC_UA, accept: "text/html" }, signal: AbortSignal.timeout(30000) });
  if ([403, 429, 503].includes(res.status)) throw new BlockedError(`HTTP ${res.status}`);
  if (res.status === 404 || res.status === 410) return { status: res.status, html: "", bytes: 0 };
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", bytes = 0;
  while (bytes < maxBytes) {
    const { done, value } = await reader.read(); if (done) break;
    bytes += value.length; buf += dec.decode(value, { stream: true });
    if (buf.includes("og:description") && /application\/ld\+json">[\s\S]*?<\/script>/.test(buf)) break;
    if (bytes > 2000 && /just a moment|cf-challenge|captcha/i.test(buf.slice(0, 4000)) && !buf.includes("og:description")) { await reader.cancel(); throw new BlockedError("desafio anti-robô"); }
  }
  await reader.cancel();
  return { status: res.status, html: buf, bytes };
}

/** Busca as páginas de `ids` uma a uma. Para se houver `maxBlocks` bloqueios seguidos. Retorna { done, blocked }. */
export async function crawlPages(ids, { fetchFn = fetch, sleep = ms => new Promise(r => setTimeout(r, ms)), delayMs = 1500, maxBlocks = 2, maxErrors = 8, onPage = () => {}, slugOf = id => "x" } = {}) {
  let blocks = 0, errors = 0, done = 0, blocked = false;
  for (const id of ids) {
    try {
      const r = await readPageHead(`${OC_BASE}/game/${id}/${slugOf(id)}`, { fetchFn });
      blocks = 0; done++;
      onPage(id, r.html ? parseGamePage(r.html) : null, r);
    } catch (e) {
      if (e instanceof BlockedError) { if (++blocks >= maxBlocks) { blocked = true; break; } }
      else if (++errors >= maxErrors) break;
    }
    await sleep(delayMs);
  }
  return { done, blocked };
}
