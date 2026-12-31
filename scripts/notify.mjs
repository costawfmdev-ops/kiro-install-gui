// Avisa por Telegram quando um jogo da lista de desejos (data/watchlist.json) chega ao preço-alvo.
// Precisa dos segredos TELEGRAM_BOT_TOKEN e TELEGRAM_CHAT_ID; sem eles, só mostra o que enviaria.
// Evita repetir o aviso: só reenvia se o preço caiu de novo ou passaram 7 dias (data/notified.json).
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

export const brl = v => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export function formatMessage(a) {
  const off = a.msrp > a.price ? ` (-${Math.round(100 * (1 - a.price / a.msrp))}%)` : "";
  return `🎮 ${a.title}\n${brl(a.price)}${off} — abaixo do seu alvo de ${brl(a.target)}\nhttps://www.xbox.com/pt-BR/games/store/-/${a.id}`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const watch = await readJSON("../data/watchlist.json", []);
  const deals = (await readJSON("../deals.json", { items: [] })).items;
  const notified = await readJSON("../data/notified.json", {});
  const alerts = pickAlerts(Array.isArray(watch) ? watch : [], deals, notified);
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  console.log(`${watch.length} jogos na lista; ${alerts.length} aviso(s) a enviar${token && chat ? "" : " (sem TELEGRAM_BOT_TOKEN/TELEGRAM_CHAT_ID: apenas simulação)"}`);
  for (const a of alerts) {
    const text = formatMessage(a);
    if (!token || !chat) { console.log("---\n" + text); continue; }
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: false }),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) { console.log(`falha ao enviar "${a.title}": HTTP ${r.status}`); continue; }
    notified[a.id] = { price: a.price, at: new Date().toISOString() };
  }
  if (token && chat && alerts.length) { await mkdir(new URL("../data/", import.meta.url), { recursive: true }); await writeFile(new URL("../data/notified.json", import.meta.url), JSON.stringify(notified)); }
}
