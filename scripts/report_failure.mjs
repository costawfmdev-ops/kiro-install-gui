// Abre (ou comenta em) uma issue quando uma execução do GitHub Actions falha, sem servidor nem segredo.
// Uso:  node scripts/report_failure.mjs --label coleta-falhou --title "..." [--after-previous-failure] [--workflow update-deals.yml]
//  --after-previous-failure: só abre se a execução anterior desse workflow também falhou (evita ruído de uma falha isolada).
// Variáveis: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SERVER_URL, GITHUB_RUN_ID.
const api = (path, init = {}) => fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
  ...init, headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "xbox-ofertas", ...(init.headers || {}) },
  signal: AbortSignal.timeout(20000),
});

/** Decide o que fazer: "ignorar" (falha isolada), "abrir" ou "comentar" (já existe issue aberta). */
export function decideAction({ afterPreviousFailure, previousConclusion, openIssues }) {
  if (afterPreviousFailure && previousConclusion !== "failure") return "ignorar";
  return openIssues > 0 ? "comentar" : "abrir";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = n => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : null; };
  const label = arg("label") || "falha", title = arg("title") || "Falha em execução", workflow = arg("workflow");
  const after = process.argv.includes("--after-previous-failure");
  const runUrl = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`;
  let previousConclusion = null;
  if (after && workflow) {
    const r = await api(`/actions/workflows/${workflow}/runs?per_page=2&status=completed`);
    previousConclusion = r.ok ? (await r.json()).workflow_runs?.[0]?.conclusion : null;
  }
  const open = await (await api(`/issues?labels=${encodeURIComponent(label)}&state=open&per_page=1`)).json();
  const action = decideAction({ afterPreviousFailure: after, previousConclusion, openIssues: Array.isArray(open) ? open.length : 0 });
  console.log("ação:", action);
  if (action === "abrir") {
    const r = await api("/issues", { method: "POST", body: JSON.stringify({ title, labels: [label], body: `A execução falhou${after ? " duas vezes seguidas" : ""}.\n\n[Ver execução](${runUrl})\n\nO dado publicado continua sendo o da última execução que deu certo; a página avisa quando ele passa de 24 h.` }) });
    console.log(r.ok ? "issue criada" : `falha ao criar issue: HTTP ${r.status}`);
  } else if (action === "comentar") {
    const r = await api(`/issues/${open[0].number}/comments`, { method: "POST", body: JSON.stringify({ body: `Falhou de novo: [execução](${runUrl})` }) });
    console.log(r.ok ? "comentário criado" : `falha ao comentar: HTTP ${r.status}`);
  }
}
