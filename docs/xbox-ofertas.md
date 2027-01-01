# Ofertas Xbox · como funciona

Página única `xbox-ofertas.html` (publicada pelo GitHub Pages) que ranqueia as promoções do Xbox (mercado BR) por custo-benefício.

## Arquitetura

| Parte | Onde | Observação |
|---|---|---|
| Página | `xbox-ofertas.html` | Funciona offline (cache no navegador). Lê `deals.json` do branch `data`. |
| Coletores | `scripts/fetch_*.mjs` | Node 18+, sem chaves de API. |
| Dados gerados | branch **`data`** | `deals.json`, `history.json`, `health.json`, `feed.xml`, `data/steam.json`, `data/critics.json`, `data/notified.json`. Um único commit, substituído a cada execução (não acumula histórico no Git). |
| Dados curados à mão | `data/hours.json`, `data/watchlist.json` | Ficam neste branch. |
| Atualização | `.github/workflows/update-deals.yml` | A cada 6 h. |
| Testes | `tests/` | `npm ci && npm test`; rodam em PRs. |

O branch `data` é recriado a cada execução com `git push --force`, de propósito: só ele é sobrescrito, e é isso que impede o repositório de crescer 1 MB a cada 6 horas.

## Avisos da lista de desejos

Dois canais, que podem funcionar juntos:

- **Issue do GitHub (sem segredo nenhum):** quando um jogo de `data/watchlist.json` chega ao preço-alvo, o workflow abre uma issue com o rótulo `alerta-preco`. O GitHub manda o e-mail para quem acompanha o repositório (*Watch → All activity*, ou *Custom → Issues*). Desligue com a variável `NOTIFY_ISSUE=0`.
- **Telegram (opcional):** veja abaixo.

## Aviso por Telegram (opcional)

1. Na página, use "☆ Acompanhar" nos jogos e "Exportar lista de desejos".
2. Salve o arquivo como `data/watchlist.json` neste repositório.
3. Crie um bot com o @BotFather e descubra o seu `chat_id`.
4. Em *Settings → Secrets and variables → Actions*, crie `TELEGRAM_BOT_TOKEN` e `TELEGRAM_CHAT_ID`.

O workflow envia uma mensagem quando o preço chega ao alvo e não repete o aviso por 7 dias, a menos que o preço caia de novo. Sem os segredos, o passo só simula.

## Corrigir um dado

Use o link "corrigir dados" do card (abre um formulário de issue já preenchido). Horas curadas ficam em `data/hours.json` no formato `"título-base": [horas, confiança]`, com confiança `a` (alta), `m` (média) ou `b` (baixa).

## Rodar localmente

```
node scripts/fetch_critics.mjs      # Wikidata (no máx. 1x por semana; FORCE=1 ignora)
BUDGET=100 node scripts/fetch_steam.mjs
node scripts/fetch_deals.mjs
```

## Feed RSS

`feed.xml` (Atom) lista as 30 melhores ofertas (faixa "Muito bom" ou melhor, sem pacotes, uma edição por jogo) e os jogos da sua lista de desejos que chegaram ao preço-alvo. Assine no seu leitor:

```
https://cdn.jsdelivr.net/gh/costawfmdev-ops/kiro-install-gui@data/feed.xml
```

O workflow limpa o cache do jsDelivr a cada execução. Não precisa de nenhum segredo.

## Saúde dos dados

Cada execução grava `health.json` no branch `data` (contagens, cobertura, idade das bases, associações com a Steam descartadas) e um resumo na aba da execução no GitHub Actions. A página mostra um aviso quando os dados têm mais de 24 h ou quando a cobertura cai em relação à execução anterior (ofertas, Steam, OpenCritic, durações, crítica).

## Como o ranking é protegido

- `tests/golden.test.mjs` roda sobre um instantâneo real (`tests/fixtures/golden-snapshot.json`) e exige que jogos como The Witcher 3, Red Dead Redemption 2 ou Lies of P fiquem entre os 15% melhores, e que Fallout 76 ou Redfall fiquem fora do topo.
- `tests/consistency.test.mjs` garante que a conta embutida na página e `scripts/score.mjs` (usado pelo feed) dão o mesmo resultado.
- Para atualizar o instantâneo, gere outro a partir de `deals.json` (jogos com 300+ avaliações).

## Decisões de dados

- **Pacotes** (`pack`) ficam numa lista própria, com score só entre pacotes.
- **Preço cheio de referência** é o menor entre o do Xbox hoje, o do Xbox na primeira vez que vimos e o da Steam.
- **Associação com a Steam** por nome; reedições (remaster, remake) nunca são ligadas ao original mais antigo (ano de lançamento na Steam).
- **Crítica**: OpenCritic (Wikidata), depois Metacritic (Wikidata), depois o Metascore devolvido pela busca da Steam.

## Decisões medidas com dados (e o que não valeu a pena)

- **Pesos das fontes de nota** (`npm run calibrate`): com os ~400 jogos que têm as três fontes, o modelo de três indicadores estima o peso ótimo em Xbox 36% / Steam 38% / OpenCritic 25% (intervalos de 90%: 24–50%, 26–54%, 19–31%). Os pesos em uso são 35/40/25. A Steam dá notas cerca de 0,28★ acima da crítica; cada fonte é corrigida pelo seu viés (`BIAS` em `scripts/score.mjs`), para não favorecer jogos só por terem dados da Steam. Rode de novo quando a amostra crescer e atualize as constantes na página junto (`tests/consistency.test.mjs` avisa se divergirem).
- **Duração estimada** (`scripts/hours_prior.mjs`): regressão em preço cheio, avaliações, ano e gênero, treinada nos jogos de duração conhecida. Validação cruzada (733 jogos): erro mediano ×1,55 contra ×1,65 de "preço ÷ 8", com viés ×1,0 contra ×1,18. O ganho é pequeno; o que mais melhora o ranking é ter dado real, por isso a cobertura da Steam foi ampliada (limite de 30 avaliações) e a curadoria estendida. Tags da Steam não entram no prior: só existem para jogos casados com a Steam, que já têm duração.
- **jsDelivr não virou fonte principal:** o `deals.json` do branch `data` já sai comprimido (339 KB), o jsDelivr comprime só 11% a mais (300 KB) e tem cache de até 7 dias no navegador e 12 h na CDN, contra 5 min do endereço direto. Fica como reserva.
- **CriticDB** como último recurso de nota cobre só ~50 jogos a mais.

## Segurança e acessibilidade

- **CSP restritiva** na própria página: scripts só com o hash do script atual (sem `unsafe-inline`), sem objetos, sem formulários, imagens só da CDN da loja e requisições só para as origens de dados. **Depois de editar o `<script>` da página, rode `node scripts/update_csp.mjs`**; o teste `tests/csp.test.mjs` falha se o hash estiver desatualizado.
- **Acessibilidade:** `tests/a11y.test.mjs` roda o axe-core (rótulos, nomes de botões, ARIA, tabelas, regiões) e mede o contraste da paleta (WCAG AA, 4,5:1). Há link para pular para a lista, foco visível e estados `aria-pressed`.

## Monitoramento

- **Coleta:** se o workflow falhar duas vezes seguidas, abre uma issue (`coleta-falhou`); falhas seguintes comentam nela.
- **Canário semanal** (`.github/workflows/canary.yml`): consulta uma vez cada API (Xbox, Steam, SteamSpy, Wikidata, Game Pass) com `npm run test:live` e abre uma issue (`canario-api`) se o formato mudou. Os parsers (`scripts/parsers.mjs`) também são testados com respostas reais gravadas em `tests/fixtures/api/`.
