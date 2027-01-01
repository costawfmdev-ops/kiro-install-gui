import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRobots, robotsAllows, parseSitemapIndex, parseGameSitemap, slugKey, titleKeys, buildKeyIndex, parseGamePage, pickCandidate, readPageHead, crawlPages, BlockedError, OC_UA } from "../scripts/opencritic.mjs";

const fx = n => readFileSync(new URL("./fixtures/api/" + n, import.meta.url), "utf8");
const enc = new TextEncoder();
/** Resposta que entrega `total` bytes em pedaços e registra quanto foi lido e se a conexão foi fechada. */
const fakeResponse = (html, { status = 200, chunk = 16384, pad = 400000 } = {}) => {
  const body = html + " ".repeat(Math.max(0, pad - html.length)), stats = { sent: 0, cancelled: false };
  const bytes = enc.encode(body); let off = 0;
  const stream = new ReadableStream({ pull(c) { if (off >= bytes.length) return c.close(); const part = bytes.slice(off, off + chunk); off += part.length; stats.sent += part.length; c.enqueue(part); }, cancel() { stats.cancelled = true; } });
  return { res: new Response(stream, { status }), stats };
};

/* ---------- robots.txt e sitemap ---------- */
test("robots.txt: só o grupo '*' vale, e /game/ e o sitemap estão liberados", () => {
  const rules = parseRobots(fx("opencritic-robots.txt"));
  assert.ok(rules.includes("/profile"));
  assert.equal(robotsAllows(rules, "/game/3717/red-dead-redemption-2"), true);
  assert.equal(robotsAllows(rules, "/sitemap_games_1.xml"), true);
  assert.equal(robotsAllows(rules, "/profile/alguem"), false);
  assert.deepEqual(parseRobots("User-agent: Googlebot\nDisallow: /\nUser-agent: *\nDisallow: /privado\n"), ["/privado"]);
  assert.equal(robotsAllows(parseRobots("User-agent: *\nDisallow: /game/\n"), "/game/1/x"), false);        // se proibirem, a coleta aborta
});

test("sitemap: só os arquivos de jogos entram no índice; ignora /media e /reviews", () => {
  const sm = parseSitemapIndex(fx("opencritic-sitemap-index.xml"));
  assert.equal(sm.length, 5); assert.ok(sm.every(s => /sitemap_games_\d\.xml$/.test(s.loc) && s.lastmod));
  const games = parseGameSitemap(fx("opencritic-sitemap-games.xml"));
  assert.equal(games["3717"], "red-dead-redemption-2");
  assert.ok(Object.values(games).every(s => !s.includes("/")));
  assert.ok(Object.keys(games).length >= 4);
});

/* ---------- casamento de títulos ---------- */
test("chaves de título: apóstrofos, edições e sufixos de edição", () => {
  assert.equal(slugKey("assassins-creed-odyssey"), titleKeys("Assassin’s Creed® Odyssey")[0]);
  assert.ok(titleKeys("Starfield Premium Edition", "Starfield").includes("starfield"));
  assert.ok(titleKeys("Forza Horizon 5 Edição Suprema").includes("forzahorizon5"));
  assert.ok(titleKeys("Cyberpunk 2077: Ultimate Edition").includes("cyberpunk2077"));
  const idx = buildKeyIndex({ 3717: "red-dead-redemption-2", 100: "red-dead-redemption", 7: "the-witcher-3-wild-hunt" });
  assert.deepEqual(idx.get("reddeadredemption2"), ["3717"]);
  assert.deepEqual(idx.get(titleKeys("The Witcher 3: Wild Hunt — Remastered")[0]) || idx.get("thewitcher3wildhunt"), ["7"]);
});

/* ---------- página do jogo ---------- */
test("página: nota, críticos, % que recomendam, ano e plataformas (JSON-LD + og:description)", () => {
  const p = parseGamePage(fx("opencritic-page-rdr2.html"));
  assert.equal(p.name, "Red Dead Redemption 2"); assert.equal(p.year, 2018);
  assert.ok(p.score >= 90 && p.score <= 100); assert.ok(p.count > 150);
  assert.ok(p.rec >= 85 && p.rec <= 100); assert.match(p.tier, /Mighty/);
  assert.ok(p.platforms.some(x => /xbox/i.test(x)));
});
test("página: descrição com citação de review (sem % que recomendam) ainda dá a nota", () => {
  const p = parseGamePage(fx("opencritic-page-redfall.html"));
  assert.equal(p.name, "Redfall"); assert.ok(p.score >= 50 && p.score <= 70); assert.equal(p.rec, null); assert.ok(p.count > 100);
});
test("página: poucos críticos e jogo sem nota", () => {
  const few = parseGamePage(fx("opencritic-page-poucos.html"));
  assert.equal(few.count, 10); assert.ok(few.score > 0);
  const html = fx("opencritic-page-rdr2.html"), ld = JSON.parse(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)[1]);
  delete ld.aggregateRating;                                                   // jogo ainda sem análises
  const semNota = html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/, `<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
  const p = parseGamePage(semNota); assert.equal(p.score, null); assert.equal(p.count, 0);
  assert.equal(parseGamePage("<html><body>nada</body></html>"), null);
  assert.equal(parseGamePage('<script type="application/ld+json">{"@type":"Article"}</script>'), null);
});

test("escolha do candidato: reedição com reedição, ano mais próximo, recusa outro jogo", () => {
  const orig = { id: 1, name: "The Elder Scrolls IV: Oblivion", year: 2006, score: 94, count: 80, platforms: ["PC", "Xbox 360"] };
  const rema = { id: 2, name: "The Elder Scrolls IV: Oblivion Remastered", year: 2025, score: 85, count: 120, platforms: ["PC", "Xbox Series X/S"] };
  assert.equal(pickCandidate({ title: "The Elder Scrolls IV: Oblivion Remastered", year: 2025 }, [orig, rema]).id, 2);
  assert.equal(pickCandidate({ title: "The Elder Scrolls IV: Oblivion", year: 2006 }, [orig, rema]).id, 1);
  const a = { id: 3, name: "Doom", year: 1993, score: 80, count: 30, platforms: ["PC"] }, b = { id: 4, name: "Doom", year: 2016, score: 85, count: 100, platforms: ["PC", "Xbox One"] };
  assert.equal(pickCandidate({ title: "DOOM", year: 2016 }, [a, b]).id, 4);
  assert.equal(pickCandidate({ title: "Jogo", year: 2020 }, [{ id: 5, name: "Jogo", year: 1995, score: 70, count: 20, platforms: ["PC"] }]), null);     // outro jogo, 25 anos antes
  assert.equal(pickCandidate({ title: "Jogo", year: 2026, steamYear: 2017 }, [{ id: 6, name: "Jogo", year: 2017, score: 70, count: 20, platforms: ["PC"] }]).id, 6);   // Steam confirma o ano
  assert.equal(pickCandidate({ title: "Jogo" }, []), null);
  assert.equal(pickCandidate({ title: "Jogo" }, [{ id: 7, name: "Jogo", year: 2020, score: null, count: 0, platforms: [] }]), null);
});

/* ---------- boas maneiras: leitura parcial, ritmo, bloqueio ---------- */
test("lê só o começo da página e fecha a conexão (muito menos que os ~400 KB)", async () => {
  const page = fx("opencritic-page-rdr2.html");
  const { res, stats } = fakeResponse(page, { pad: 400000 });
  const r = await readPageHead("https://opencritic.com/game/3717/x", { fetchFn: async () => res });
  assert.ok(parseGamePage(r.html)?.score >= 90);
  assert.equal(stats.cancelled, true);
  assert.ok(stats.sent <= 40000, `enviou ${stats.sent} bytes`);
});

test("bloqueio: 403, 429, 503 e página de desafio anti-robô viram BlockedError; 404 é só 'não existe'", async () => {
  for (const status of [403, 429, 503]) await assert.rejects(readPageHead("u", { fetchFn: async () => new Response("x", { status }) }), BlockedError);
  const { res } = fakeResponse("<html><title>Just a moment...</title><div class='cf-challenge'></div>", { pad: 6000 });
  await assert.rejects(readPageHead("u", { fetchFn: async () => res }), BlockedError);
  const nf = await readPageHead("u", { fetchFn: async () => new Response("", { status: 404 }) });
  assert.equal(nf.status, 404); assert.equal(nf.html, "");
});

test("coleta educada: identifica-se, um pedido por vez, com intervalo entre páginas", async () => {
  const calls = [], sleeps = []; let active = 0, maxActive = 0;
  const fetchFn = async (url, init) => { active++; maxActive = Math.max(maxActive, active); calls.push({ url, ua: init.headers["user-agent"] });
    const { res } = fakeResponse(fx("opencritic-page-rdr2.html"), { pad: 20000 }); await new Promise(r => setTimeout(r, 2)); active--; return res; };
  const got = [];
  const r = await crawlPages(["1", "2", "3"], { fetchFn, sleep: async ms => { sleeps.push(ms); }, delayMs: 1500, slugOf: id => "jogo-" + id, onPage: (id, p) => got.push([id, p.score]) });
  assert.equal(r.done, 3); assert.equal(r.blocked, false); assert.equal(maxActive, 1);
  assert.deepEqual(sleeps, [1500, 1500, 1500]);
  assert.ok(calls.every(c => /xbox-ofertas/.test(c.ua) && /github\.com\/costawfmdev-ops/.test(c.ua)), "User-Agent deve identificar o projeto");
  assert.equal(calls[0].url, "https://opencritic.com/game/1/jogo-1"); assert.equal(got.length, 3);
  assert.equal(OC_UA.includes("Mozilla"), false);                       // sem fingir ser um navegador
});

test("coleta para de vez quando o site bloqueia (2 bloqueios seguidos) e não insiste", async () => {
  let n = 0;
  const fetchFn = async () => { n++; return n <= 2 ? new Response("", { status: 1 === 1 ? 429 : 200 }) : fakeResponse("x").res; };
  const r = await crawlPages(["1", "2", "3", "4", "5"], { fetchFn, sleep: async () => {}, maxBlocks: 2 });
  assert.equal(r.blocked, true); assert.equal(n, 2); assert.equal(r.done, 0);      // não tentou os outros 3
});

test("um bloqueio isolado não derruba a coleta; muitos erros comuns a encerram", async () => {
  let n = 0; const ok = () => fakeResponse(fx("opencritic-page-rdr2.html"), { pad: 20000 }).res;
  const r1 = await crawlPages(["1", "2", "3"], { fetchFn: async () => (++n === 2 ? new Response("", { status: 429 }) : ok()), sleep: async () => {}, maxBlocks: 2 });
  assert.equal(r1.blocked, false); assert.equal(r1.done, 2);
  const r2 = await crawlPages(Array.from({ length: 20 }, (_, i) => String(i)), { fetchFn: async () => new Response("", { status: 500 }), sleep: async () => {}, maxErrors: 3 });
  assert.equal(r2.done, 0);
});
