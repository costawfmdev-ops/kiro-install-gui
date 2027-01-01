// Avisa quando um jogo da lista de desejos (data/watchlist.json) chega ao preço-alvo. Canais (podem valer os dois):
//  - issue do GitHub: não precisa de segredo nenhum; o GitHub manda o e-mail para quem acompanha o repositório (usa GH_TOKEN + GITHUB_REPOSITORY);
//  - Telegram: precisa dos segredos TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID.
// Sem nenhum canal, só mostra o que enviaria. Evita repetir o aviso: só reenvia se o preço caiu de novo ou passaram 7 dias (data/notified.json).
import { readFile, writeFile, mkdir } from "node:fs/promises";

const DAY = 864e5;
const readJSON = async (path, fallback) => { try { return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")); } catch { return fallback; } };

/** Decide quais avisos enviar. watch: [{id,title,target}], deals: itens do deals.json, notified: {id:{price,at}}. */
export function pickAlerts(watch, deals, notified = {}, now = Date.now()) {
  const byId = new Map(deals.map(g => [g.id, g]));
  const out = [];
  for (const w of watch) {
    const g = byId.get(w.id);
    if (!g || !(w.target > 0) || g.price > w.target) continue;
    const prev = notified[w.id];
    if (prev && g.price >= prev.price && now - Date.parse(prev.at) < 7 * DAY) continue;
    out.push({ id: w.id, title: g.title, price: g.price, target: w.target, msrp: g.msrp });
  }
  return out;
}

/** Canais disponíveis conforme o ambiente. NOTIFY_ISSUE=0 desliga a issue. */
export function notifyChannels(env) {
  const ch = [];
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) ch.push("telegram");
  if (env.NOTIFY_ISSUE !== "0" && env.GH_TOKEN && env.GITHUB_REPOSITORY) ch.push("issue");
  return ch;
}

export const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export function formatMessage(a) {
  const off = a.msrp > a.price ? ` (-${Math.round(100 * (1 - a.price / a.msrp))}%)` : "";
  return `🎮 ${a.title}\n${brl(a.price)}${off} — abaixo do seu alvo de ${brl(a.target)}\nhttps://www.xbox.com/pt-BR/games/store/-/${a.id}`;
}

export function issueContent(alerts) {
  const title = `🎯 ${alerts.length} jogo${alerts.length > 1 ? "s" : ""} da sua lista de desejos no preço-alvo`;
  const body = alerts.map(a => {
    const off = a.msrp > a.price ? ` (-${Math.round(100 * (1 - a.price / a.msrp))}%)` : "";
    return `- **${a.title}**: ${brl(a.price)}${off}, alvo ${brl(a.target)} · [loja](https://www.xbox.com/pt-BR/games/store/-/${a.id})`;
  }).join("\n") + "\n\n_Gerado automaticamente pelo workflow. Para parar de receber, remova o jogo de `data/watchlist.json`._";
  return { title, body };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const watch = await readJSON("../data/watchlist.json", []);
  const deals = (await readJSON("../deals.json", { items: [] })).items;
  const notified = await readJSON("../data/notified.json", {});
  const alerts = pickAlerts(Array.isArray(watch) ? watch : [], deals, notified);
  const channels = notifyChannels(process.env);
  console.log(`${watch.length} jogos na lista; ${alerts.length} aviso(s) a enviar; canais: ${channels.join(", ") || "nenhum (apenas simulação)"}`);
  let sent = false;
  if (alerts.length && !channels.length) for (const a of alerts) console.log("---\n" + formatMessage(a));
  if (alerts.length && channels.includes("telegram")) {
    for (const a of alerts) {
      const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: formatMessage(a), disable_web_page_preview: false }),
        signal: AbortSignal.timeout(20000),
      });
      if (r.ok) sent = true; else console.log(`falha ao enviar "${a.title}" no Telegram: HTTP ${r.status}`);
    }
  }
  if (alerts.length && channels.includes("issue")) {
    const { title, body } = issueContent(alerts);
    const r = await fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/issues`, {
      method: "POST", headers: { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "xbox-ofertas" },
      body: JSON.stringify({ title, body, labels: ["alerta-preco"] }), signal: AbortSignal.timeout(20000),
    });
    if (r.ok) { sent = true; console.log("issue criada"); } else console.log(`falha ao criar a issue: HTTP ${r.status}`);
  }
  if (sent) {
    for (const a of alerts) notified[a.id] = { price: a.price, at: new Date().toISOString() };
    await mkdir(new URL("../data/", import.meta.url), { recursive: true });
    await writeFile(new URL("../data/notified.json", import.meta.url), JSON.stringify(notified));
  }
}
