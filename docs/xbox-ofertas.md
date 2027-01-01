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
