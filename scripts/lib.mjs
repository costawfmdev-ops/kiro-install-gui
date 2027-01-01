// Normalização de títulos e cruzamento com as bases em data/.
export const norm = s => (s || "").toLowerCase().replace(/[™®©]/g, "").normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

const EDITION = /\b(edicao|edition|standard|padrao|digital|deluxe|ultimate|complete|completa|definitive|definitiva|goty|game of the year|remastered|remasterizado|xbox one|xbox series x s|windows|pc|bundle|pacote|anniversary|aniversario)\b/g;
export const core = s => norm(s).replace(EDITION, " ").replace(/\s+/g, " ").trim();

// Sufixos que indicam só outra edição do mesmo jogo (não um pacote com outros jogos).
export const SAME_GAME_REST = new Set(["premium", "gold", "ouro", "elite", "suprema", "de luxo", "ed lancamento", "versao", "jogo do ano", "para launcher"]);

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

/** Pacote com vários jogos (bundle, coleção, trilogia, "A + B"…). Edições especiais (deluxe, gold…) NÃO são pacotes. */
const PACK_RE = /bundle|pacote|conjunto|cole[cç][aã]o|collection|trilog|anthology|antologia|\bpack\b|tripla|two-pack|double pack|\s\+\s|edi[cç][aã]o do pacote/i;
export const isPack = title => PACK_RE.test(title || "");

/** Ano a partir de "18 May, 2015" (Steam, l=english). 0 se não houver data. */
export function steamYear(dateStr) {
  const m = /(\d{4})/.exec(dateStr || "");
  return m ? +m[1] : 0;
}

/** Associação Steam duvidosa: o título do Xbox é uma reedição (remaster, remake…), o jogo da Steam NÃO se diz reedição
 *  e é bem mais antigo, ou seja, provavelmente é o original. Edições como "Definitive" ou "Anniversary" são o mesmo jogo.
 *  A data de lançamento do Xbox sozinha não vale: portes e republicações trazem datas recentes. */
const REISSUE_RE = /remaster|remake|reimagin|recriad|redux|\bhd\b/i;
export function doubtfulSteamMatch(xboxYear, steamYr, title = "", steamName = "", maxDiff = 6) {
  return !!(xboxYear && steamYr && REISSUE_RE.test(title) && !REISSUE_RE.test(steamName) && xboxYear - steamYr > maxDiff);
}

/* ---------- casamento tolerante de títulos (edições, numerais, plataforma) ---------- */
const ROMAN = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", zero: "0" };
/** Numerais romanos (II…IX) e "zero" viram dígitos, para "Final Fantasy VII" casar com "Final Fantasy 7". Sobre texto já normalizado. */
export const numerals = s => s.split(" ").map(t => ROMAN[t] ?? t).join(" ");
const LEAD_EDITION = /^(?:[a-z0-9]+ ){0,3}?(?:edition|edicao)(?: [a-z0-9]+){0,2} de /;           // "Edição Digital Pro de X", "Gold Edition de X"
const QUALIFIER = "apex|master|digital|deluxe|ultimate|gold|premium|special|especial|lendaria|lendario|anniversary|aniversario|definitive|complete|collector|collectors|standard|goty|limited|launch|enhanced|royal|legacy|platinum|expanded|extended|remastered|revolution|day one|game of the year|de luxo|de lancamento|do ano|pro|plus|supreme|elite|ouro";
const TAIL_EDITION = new RegExp(`(?: (?:${QUALIFIER}))* (?:edition|edicao)(?: [a-z0-9]+)?$`);                    // "X Apex Edition", "X Edição Lendária", "X Premium Edition 2"
const PLATFORM_NOISE = /\b(?:game preview|for windows 10|windows 10|console)\b/g;
/** Formas de um título para comparar com outra base (Steam, OpenCritic), da mais específica para a mais genérica.
 *  Só tira rótulos de edição e de plataforma; nunca corta subtítulos, para não ligar um jogo a outro da mesma série. */
export function looseCores(title) {
  const out = [], push = s => { s = numerals(core(s)); if (s.replace(/ /g, "").length >= 2 && !out.includes(s)) out.push(s); };
  let n = norm(title);
  push(n);
  n = n.replace(LEAD_EDITION, ""); push(n);
  n = n.replace(TAIL_EDITION, ""); push(n);
  n = n.replace(PLATFORM_NOISE, " ").replace(/\s+/g, " ").trim(); push(n);
  return out.flatMap(v => { const w = v.split(" "), t = w.slice(-1)[0]; return w.length > 1 && SAME_GAME_REST.has(t) ? [v, w.slice(0, -1).join(" ")] : [v]; })
    .filter((v, i, a) => a.indexOf(v) === i);
}
const sq = s => s.replace(/[^a-z0-9]/g, "");
/** Dois títulos são o mesmo jogo se alguma forma tolerante de um é igual (sem espaços) a alguma do outro. */
export function sameGameLoose(a, b) {
  const kb = new Set(looseCores(b).map(sq));
  return looseCores(a).some(v => kb.has(sq(v)));
}
