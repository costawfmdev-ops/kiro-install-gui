// Normalização de títulos e cruzamento com as bases em data/.
export const norm = s => (s || "").toLowerCase().replace(/[™®©]/g, "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

const EDITION = /\b(edicao|edition|standard|padrao|digital|deluxe|ultimate|complete|completa|definitive|definitiva|goty|game of the year|remastered|remasterizado|xbox one|xbox series x s|windows|pc|bundle|pacote|anniversary|aniversario)\b/g;
export const core = s => norm(s).replace(EDITION, " ").replace(/\s+/g, " ").trim();

// Sufixos que indicam só outra edição do mesmo jogo (não um pacote com outros jogos).
const SAME_GAME_REST = new Set(["premium", "gold", "ouro", "elite", "suprema", "de luxo", "ed lancamento", "versao", "jogo do ano", "para launcher"]);

/** Se `want` é o mesmo jogo que `name` (iguais, ou só difere por sufixo de edição como "gold"/"premium"). Retorna o título-base ou null. */
export function sameGameBase(want, name) {
  const n = core(name);
  if (want === n) return n;
  if (want.startsWith(n + " ") && SAME_GAME_REST.has(want.slice(n.length + 1))) return n;
  return null;
}

/** Horas curadas (data/hours.json: { "titulo-base": [horas, confiança] }, confiança: "a" alta, "m" média, "b" baixa).
 *  Também aceita o formato antigo { "titulo-base": horas }. Retorna { h, c } ou null. */
export function lookupHours(title, hours) {
  const get = k => { const v = hours[k]; return v == null ? null : Array.isArray(v) ? { h: v[0], c: v[1] || "m" } : { h: v, c: "m" }; };
  const c = core(title);
  const exact = get(c);
  if (exact) return exact;
  for (const k of Object.keys(hours)) {
    if (c.startsWith(k + " ") && SAME_GAME_REST.has(c.slice(k.length + 1))) return get(k);
  }
  return null;
}

/** Dados de crítica de data/critics.json, escolhendo o jogo de ano mais próximo.
 *  Retorna { critic, src: "oc"|"mc", rec?, ocid? } ou null. OpenCritic tem prioridade sobre Metacritic. */
export function lookupCritic(title, releasedYear, critics) {
  const cands = critics[core(title)] || critics[norm(title)];
  if (!cands?.length) return null;
  let e;
  if (!releasedYear) e = cands.length === 1 ? cands[0] : null;
  else {
    const best = [...cands].sort((a, b) => Math.abs(a.y - releasedYear) - Math.abs(b.y - releasedYear))[0];
    e = Math.abs(best.y - releasedYear) <= 8 ? best : null;
  }
  if (!e) return null;
  const out = e.oc != null ? { critic: e.oc, src: "oc" } : e.mc != null ? { critic: e.mc, src: "mc" } : null;
  if (!out) return null;
  if (e.rec != null) out.rec = e.rec;
  if (e.id) out.ocid = +e.id;
  return out;
}

/** Acrescenta um ponto [dia, preço|null] à série se o preço mudou; mantém só os últimos `max` pontos. */
export function pushSeries(s, day, price, max = 60) {
  const last = s[s.length - 1];
  if (!last || last[1] !== price) s.push([day, price]);
  return s.length > max ? s.slice(-max) : s;
}

/** Percentil de preço: % dos dias observados em que o preço foi MAIS ALTO que `price`.
 *  Série = [[dia, preço|null]], com null = fora de promoção (conta como `msrp`). Exige `minDays` dias de observação. */
export function pricePercentile(s, day, price, msrp, minDays = 14) {
  if (!s?.length || day - s[0][0] < minDays) return null;
  let higher = 0, total = 0, idx = 0, cur = s[0][1];
  for (let d = s[0][0]; d <= day; d++) {
    while (idx + 1 < s.length && s[idx + 1][0] <= d) { idx++; cur = s[idx][1]; }
    if ((cur == null ? msrp : cur) > price) higher++;
    total++;
  }
  return Math.round(100 * higher / total);
}
