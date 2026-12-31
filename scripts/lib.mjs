// Normalização de títulos e cruzamento com as bases em data/.
export const norm = s => (s || "").toLowerCase().replace(/[™®©]/g, "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

const EDITION = /\b(edicao|edition|standard|padrao|digital|deluxe|ultimate|complete|completa|definitive|definitiva|goty|game of the year|remastered|remasterizado|xbox one|xbox series x s|windows|pc|bundle|pacote|anniversary|aniversario)\b/g;
export const core = s => norm(s).replace(EDITION, " ").replace(/\s+/g, " ").trim();

// Sufixos que indicam só outra edição do mesmo jogo (não um pacote com outros jogos).
const SAME_GAME_REST = new Set(["premium", "gold", "ouro", "elite", "suprema", "de luxo", "ed lancamento", "versao", "jogo do ano", "para launcher"]);

/** Horas curadas (data/hours.json: { "titulo-base": horas }). */
export function lookupHours(title, hours) {
  const c = core(title);
  if (hours[c] != null) return hours[c];
  for (const k of Object.keys(hours)) {
    if (c.startsWith(k + " ") && SAME_GAME_REST.has(c.slice(k.length + 1))) return hours[k];
  }
  return null;
}

/** Nota da crítica (0–100) a partir de data/critics.json, escolhendo o jogo de ano mais próximo. */
export function lookupCritic(title, releasedYear, critics) {
  const cands = critics[core(title)] || critics[norm(title)];
  if (!cands?.length) return null;
  if (!releasedYear) return cands.length === 1 ? cands[0].s : null;
  const best = [...cands].sort((a, b) => Math.abs(a.y - releasedYear) - Math.abs(b.y - releasedYear))[0];
  return Math.abs(best.y - releasedYear) <= 8 ? best.s : null;
}
