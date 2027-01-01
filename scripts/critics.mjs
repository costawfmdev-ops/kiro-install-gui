// Junta as fontes de crítica de cada jogo: OpenCritic (páginas públicas), Wikipédia (Metacritic e % do OpenCritic) e Metascore da Steam.
import { buildKeyIndex, titleKeys, pickCandidate } from "./opencritic.mjs";

/** Prepara a busca no índice do OpenCritic. index: { id: slug }; items: { id: {n,y,s,c,r,t,p,u} } */
export function buildOcLookup(index, items) { return { keyIdx: buildKeyIndex(index || {}), items: items || {} }; }

const toCand = (id, e) => ({ id, name: e.n, year: e.y, score: e.s, count: e.c || 0, rec: e.r, tier: e.t, platforms: e.p ? ["PC"] : [] });

/** Ids candidatos no índice (pelo título do Xbox e pelo nome da Steam). */
export function ocCandidateIds(game, steamEntry, lookup, max = 5) {
  const ids = new Set();
  for (const k of titleKeys(game.title, steamEntry?.name)) for (const id of lookup.keyIdx.get(k) || []) ids.add(id);
  return [...ids].slice(0, max);
}
/** Registro do OpenCritic para um jogo, ou null. */
export function ocFor(game, steamEntry, lookup) {
  const cands = ocCandidateIds(game, steamEntry, lookup).map(id => toCand(id, lookup.items[id] || {})).filter(c => c.score != null);
  return pickCandidate({
    title: game.title, steamName: steamEntry?.name,
    year: game.released ? +game.released.slice(0, 4) : null, steamYear: steamEntry?.yr || null,
  }, cands);
}

/* ---------- calibração e junção ---------- */
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
export const REC_FIT_DEFAULT = { a: 54.3, b: 0.34 };          // nota média do OpenCritic ≈ a + b × % que recomendam (medido: correlação 0,90, n=525)

/** Ajusta "nota média ≈ a + b × %recomendam" com os jogos do OpenCritic direto (mín. 10 críticos). */
export function fitRecToScore(ocItems, minN = 150) {
  const pts = Object.values(ocItems || {}).filter(e => e.s != null && e.r != null && e.c >= 10).map(e => [e.r, e.s]);
  if (pts.length < minN) return { ...REC_FIT_DEFAULT, n: pts.length, fitted: false };
  const mx = mean(pts.map(p => p[0])), my = mean(pts.map(p => p[1]));
  let sxy = 0, sxx = 0; for (const [x, y] of pts) { sxy += (x - mx) * (y - my); sxx += (x - mx) ** 2; }
  const b = sxy / sxx;
  return { a: my - b * mx, b, n: pts.length, fitted: true };
}
/** Viés médio (OpenCritic − outra fonte) sobre pares [oc, outra]; 0 se houver poucos pares. */
export function biasFrom(pairs, minN = 30) { return pairs.length >= minN ? mean(pairs.map(([oc, other]) => oc - other)) : 0; }

/**
 * Nota de crítica (0–100) de um jogo. Prioridade: OpenCritic direto. Sem ele, média das fontes disponíveis, cada uma corrigida pelo viés
 * em relação ao OpenCritic: Metacritic e OpenCritic(%) da Wikipédia e Metascore da Steam.
 * src: "oc" | "wp" | "sm" | "mix" (mais de uma fonte). Retorna null se não houver nada.
 */
export function mergeCritic({ oc, wp, sm }, calib) {
  if (oc && oc.score != null) return { critic: oc.score, src: "oc", ocid: +oc.id, rec: oc.rec ?? undefined, cc: oc.count || undefined };
  const parts = [], srcs = new Set();
  if (wp?.mc != null) { parts.push(wp.mc + (calib.biasWpMc || 0)); srcs.add("wp"); }
  if (wp?.oc != null) { parts.push(wp.oc); srcs.add("wp"); }
  else if (wp?.rec != null) { parts.push(calib.rec.a + calib.rec.b * wp.rec + (calib.biasWpRec || 0)); srcs.add("wp"); }
  if (sm != null && sm > 0) { parts.push(sm + (calib.biasSm || 0)); srcs.add("sm"); }
  if (!parts.length) return null;
  const out = { critic: Math.max(1, Math.min(100, Math.round(mean(parts)))), src: srcs.size > 1 ? "mix" : [...srcs][0] };
  if (wp?.rec != null) out.rec = wp.rec;
  return out;
}
