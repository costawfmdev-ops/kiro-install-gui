import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

const HTML = readFileSync(new URL("../xbox-ofertas.html", import.meta.url), "utf8");
export const wait = ms => new Promise(r => setTimeout(r, ms));

const base = (id, title, over = {}) => ({
  id, k: title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), title, price: 30, msrp: 100,
  rating: 4.5, ratings: 3000, genre: "Ação", released: "2019-05-01", platforms: ["XboxSeriesX", "PC"],
  hours: 20, hsrc: "c", hc: "m", ...over,
});

/** Conjunto pequeno de ofertas para os testes. */
export function fixture() {
  const soon = new Date(Date.now() + 36 * 36e5);
  const pad = n => String(n).padStart(2, "0");
  const ends = `${pad(soon.getUTCMonth() + 1)}/${pad(soon.getUTCDate())}/${soon.getUTCFullYear()} 12:00:00`;
  return [
    base("A1", "Jogo Otimo", { price: 20, msrp: 100, rating: 4.8, ratings: 5000, genre: "RPG", hours: 30 }),
    base("A2", "Jogo Otimo", { k: "jogo otimo", price: 35, msrp: 150, rating: 4.8, ratings: 5000, genre: "RPG", hours: 30 }),
    base("B", "Jogo Ruim", { price: 20, msrp: 100, rating: 2.8, ratings: 5000, hours: 30 }),
    base("C", "Jogo Caro", { price: 200, msrp: 300, rating: 4.8, ratings: 5000, hours: 30 }),
    base("D", "Jogo Curto", { price: 10, msrp: 40, rating: 4.5, ratings: 800, hours: 3, genre: "Plataforma", co: 1 }),
    base("E", "Jogo Longo", { price: 60, msrp: 200, rating: 4.6, ratings: 4000, hours: 80, genre: "RPG" }),
    base("F", "No Game Pass", { price: 30, rating: 4.6, ratings: 3000, hours: 15, gp: ["ult"], gpl: 1 }),
    base("G", "Com Steam", { price: 40, sid: 123, sp: 25, sr: 95, sn: 20000, hours: 12, hsrc: "s", hc: "m" }),
    base("H", "Com Critica", { price: 50, critic: 90, src: "oc", ocid: 99, rec: 91 }),
    base("I", "Fim Logo", { price: 45, ends }),
    base("J", "Sem Dados", { price: 25, rating: 0, ratings: 0, hours: undefined, hsrc: undefined, hc: undefined }),
  ];
}

/** Abre a página no jsdom com `fetch` simulado. Retorna { w, d, fire, titles, ... }. */
export async function openPage({ items = fixture(), hash = "", generatedAt = new Date().toISOString(), prompt = () => null, trackingSince, sources, health = null, mobile = false, prefs = null, failUrls = null } = {}) {
  const alerts = [], urls = [];
  const data = { generatedAt, market: "BR", currency: "BRL", trackingSince: trackingSince || new Date(Date.parse(generatedAt) - 20 * 864e5).toISOString().slice(0, 10), sources: sources || { steam: generatedAt, opencritic: generatedAt, wikipedia: generatedAt, curatedHours: 357 }, items };
  const dom = new JSDOM(HTML, {
    url: "http://localhost/xbox-ofertas.html" + hash, runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w) {
      w.fetch = async u => { urls.push(String(u)); if (failUrls && failUrls.test(String(u))) return { ok: false, status: 503, json: async () => ({}) }; return { ok: true, json: async () => JSON.parse(JSON.stringify(health && /health\.json/.test(String(u)) ? health : data)) }; };
      w.alert = m => alerts.push(m); w.prompt = prompt;
      w.localStorage.setItem("xbox-prefs-v1", JSON.stringify({ mode: "all", profile: { done: true }, ...(prefs || {}) }));   // testes antigos esperam a lista completa e sem onboarding
      if (mobile) w.matchMedia = q => ({ matches: /max-width:700px/.test(q), media: q, addEventListener() {}, removeEventListener() {} });
    },
  });
  const w = dom.window, d = w.document;
  await wait(120);
  const fire = (id, v) => {
    const el = d.getElementById(id);
    if (el.type === "checkbox") el.checked = v; else el.value = v;
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
  };
  const titles = () => [...d.querySelectorAll("article h2")].map(h => h.textContent.trim());
  const card = title => [...d.querySelectorAll("article")].find(a => a.querySelector("h2").textContent.trim() === title);
  return { w, d, fire, titles, card, alerts, urls, dom };
}
