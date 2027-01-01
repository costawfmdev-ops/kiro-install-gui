// Estimativa de duração para jogos sem dado: regressão ridge de log(horas) em preço cheio, popularidade, ano e gênero,
// treinada nos jogos de duração conhecida (curada ou da Steam, sem os de confiança baixa).
// Validação cruzada (10 partes, 733 jogos): erro mediano ×1,55 contra ×1,65 de "preço ÷ 8", e viés ×1,0 contra ×1,18.
// Ganho modesto: o que mais melhora o ranking é ter dado real (Steam, curadoria), não um modelo melhor.
export const PRIOR_MIN = 2, PRIOR_MAX = 40, MIN_TRAIN = 100;

const features = (g, genres) => {
  const year = g.released ? +g.released.slice(0, 4) : 2018;
  return [1, Math.log(Math.max(Number(g.msrp) || 0, 5)), Math.log(1 + (Number(g.ratings) || 0)), (year - 2018) / 5, ...genres.map(k => (g.genre === k ? 1 : 0))];
};

function solve(A, b) {                                   // eliminação de Gauss com pivô parcial
  const d = b.length;
  for (let i = 0; i < d; i++) {
    let p = i; for (let r = i + 1; r < d; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < d; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < d; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  const w = new Array(d).fill(0);
  for (let i = d - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < d; c++) s -= A[i][c] * w[c]; w[i] = s / A[i][i]; }
  return w;
}

/** Devolve predict(g) -> horas (2–40) ou null se houver poucos dados de treino. */
export function trainHoursPrior(items, lambda = 3) {
  const train = items.filter(g => !g.pack && g.hours > 0 && (g.hsrc === "c" || g.hsrc === "s") && g.hc !== "b");
  if (train.length < MIN_TRAIN) return null;
  const genres = [...new Set(train.map(g => g.genre))].sort();
  const F = train.map(g => features(g, genres)), y = train.map(g => Math.log(g.hours)), d = F[0].length;
  const A = Array.from({ length: d }, () => new Array(d).fill(0)), b = new Array(d).fill(0);
  F.forEach((f, i) => { for (let a = 0; a < d; a++) { b[a] += f[a] * y[i]; for (let c = 0; c < d; c++) A[a][c] += f[a] * f[c]; } });
  for (let a = 1; a < d; a++) A[a][a] += lambda;         // sem penalizar o intercepto
  const w = solve(A, b);
  return g => {
    const h = Math.exp(features(g, genres).reduce((s, v, i) => s + v * w[i], 0));
    return Math.round(Math.min(PRIOR_MAX, Math.max(PRIOR_MIN, h)) * 2) / 2;
  };
}
