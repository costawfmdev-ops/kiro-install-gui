// Lógica de score compartilhada pelos scripts (feed, saúde dos dados) e usada como referência nos testes.
// A página (xbox-ofertas.html) tem a mesma conta embutida, para funcionar offline; tests/consistency.test.mjs garante que não divergem.
export const PRIOR_MEAN = 3.5, PRIOR_N = 50, MIN_PRICE = 5, FAV_BOOST = 1.3;
// Pesos e correção de viés calibrados com os jogos que têm as três fontes (npm run calibrate; ver docs/xbox-ofertas.md):
// peso ótimo estimado Xbox 36% / Steam 39% / crítica 25%; a Steam dá notas ~0,28★ acima da crítica, o que favorecia jogos com dados da Steam.
export const W_XBOX = 0.35, W_STEAM = 0.40, W_CRITIC = 0.25;
export const BIAS = { xbox: 0.04, steam: -0.17, critic: 0.12 };   // alinha as três fontes à média comum (soma ≈ 0)
export const HOURS_CAP = 60, PRIOR_HOURS_CAP = 40, LOW_CONF_HOURS = 0.6;
export const HOURS_REF = 20, PRICE_REF = 50, DISC_SAT = 60, DEAL_MIN = 0.8, DEAL_MAX = 1.2, LOW_BONUS = 1.1;
// O objetivo é comprar bons jogos, não economizar: preço e promoção ficam fora do score por padrão (os controles continuam disponíveis).
export const DEFAULT_PREFS = { qexp: 3, hexp: 0.5, pexp: 0, dexp: 0 };
export const BUNDLE_RE = /bundle|pacote|conjunto|cole[cç][aã]o|collection|trilog|saga\b|deluxe|ultimate|complete|completa|definitive|definitiva|goty|premium|gold\b|edi[cç][aã]o (digital )?(especial|de luxo)/i;
export const TIERS = ["poucos-dados", "fraco", "regular", "bom", "muito-bom", "imperdivel"];
export const TIER_LABEL = { "poucos-dados": "Poucos dados", fraco: "Fraco", regular: "Regular", bom: "Bom", "muito-bom": "Muito bom", imperdivel: "Imperdível" };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Menor preço cheio conhecido que ainda é maior que o preço atual: Xbox atual, Xbox original (msrp0) e Steam (sm). */
export function refPrice(g) {
  const price = Number(g.price), now = Number(g.msrp) || price;
  const c = [now];
  if (g.msrp0 && g.msrp0 < now) c.push(Number(g.msrp0));
  if (g.sm && g.sm > price) c.push(Number(g.sm));
  return Math.min(...c.filter(v => v >= price));
}

/** Notas de cada fonte na escala 0–5, sem correção de viés (usado pela calibração). */
export function components(g) {
  const n = Number(g.ratings) || 0, r = Number(g.rating) || 0;
  const bayes = r > 0 ? (r * n + PRIOR_MEAN * PRIOR_N) / (n + PRIOR_N) : PRIOR_MEAN;
  const critic = Number(g.critic) > 0 ? Number(g.critic) : null;
  const sn = Number(g.sn) || 0, sr = Number(g.sr);
  const steam5 = sn > 0 && isFinite(sr) ? (sr / 20 * sn + PRIOR_MEAN * PRIOR_N) / (sn + PRIOR_N) : null;
  return { bayes, steam5, critic, n, sn };
}

/** Peso da nota da crítica: uma média de poucos críticos vale menos (10+ críticos = peso cheio). Sem contagem, peso cheio. */
export const criticWeight = cc => (Number(cc) > 0 ? Math.min(1, Number(cc) / 10) : 1);

/** Nota combinada 0–5 (com correção de viés) e confiança 0–1. */
export function quality(g) {
  const { bayes, steam5, critic, n, sn } = components(g);
  const adj = (v, b) => clamp(v + b, 0, 5);
  const cw = criticWeight(g.cc);
  const comps = [[adj(bayes, BIAS.xbox), W_XBOX]];
  if (steam5 != null) comps.push([adj(steam5, BIAS.steam), W_STEAM]);
  if (critic) comps.push([adj(critic / 20, BIAS.critic), W_CRITIC * cw]);
  const wsum = comps.reduce((a, c) => a + c[1], 0);
  const blended = comps.reduce((a, c) => a + c[0] * c[1], 0) / wsum;
  const conf = Math.min(1, Math.log10(1 + n + sn) / Math.log10(1 + 1000) + (critic ? 0.3 * cw : 0));
  return { bayes, steam5, critic, blended, conf };
}

/** Quantas fontes de nota o jogo tem (Xbox sempre; Steam e crítica quando existem). */
export function sourceCount(g) {
  const { steam5, critic } = components(g);
  return 1 + (steam5 != null ? 1 : 0) + (critic ? 1 : 0);
}

export function effectiveHours(g, ref) {
  const known = Number(g.hours) > 0;
  const hours = known ? Number(g.hours) : clamp(ref / 8, 2, BUNDLE_RE.test(g.title || "") ? 30 : 60);
  const h = Math.round(hours * 10) / 10;
  if (g.hc === "p") return Math.min(h, PRIOR_HOURS_CAP);     // estimativa por regressão: teto menor, sem o desconto de confiança baixa
  return Math.min(h, HOURS_CAP) * (g.hc === "b" ? LOW_CONF_HOURS : 1);
}

/** Valor bruto do jogo (antes de virar percentil). `atLow`: está no mínimo histórico (decidido por quem chama). */
export function rawScore(g, prefs = DEFAULT_PREFS, { atLow = false, isFav = false } = {}) {
  const price = Number(g.price), ref = refPrice(g);
  const q = quality(g);
  const q0 = clamp((q.blended - 2.5) / 2.5, 0, 1);
  const disc = ref > 0 ? Math.max(0, Math.round((1 - price / ref) * 100)) : 0;
  const base = DEAL_MIN + (DEAL_MAX - DEAL_MIN) * Math.min(disc, DISC_SAT) / DISC_SAT;
  const bonus = (atLow || (g.pp != null && g.pp >= 90)) ? LOW_BONUS : 1;
  const he = effectiveHours(g, ref);
  return Math.pow(q0, prefs.qexp) * q.conf * Math.pow(he / HOURS_REF, prefs.hexp) * Math.pow(base * bonus, prefs.dexp)
    * Math.pow(Math.max(price, MIN_PRICE) / PRICE_REF, -prefs.pexp) * (isFav ? FAV_BOOST : 1);
}

/** Faixa de compra com critérios ABSOLUTOS (não muda quando a lista de ofertas muda). Só qualidade e confiança: o desconto não entra. */
export function tierOf(g) {
  const q = quality(g);
  if (q.conf < 0.4) return "poucos-dados";
  if (q.blended >= 4.5 && q.conf >= 0.8) return "imperdivel";
  if (q.blended >= 4.3) return "muito-bom";
  if (q.blended >= 4.0) return "bom";
  if (q.blended >= 3.5) return "regular";
  return "fraco";
}
export const tierRank = t => TIERS.indexOf(t);
