# Ofertas Xbox · como funciona

Página única `xbox-ofertas.html` (publicada pelo GitHub Pages) que ranqueia as promoções do Xbox (mercado BR) por custo-benefício.

## Arquitetura

| Parte | Onde | Observação |
|---|---|---|
| Página | `xbox-ofertas.html` | Funciona offline (cache no navegador). Lê `deals.json` do branch `data`. |
| Coletores | `scripts/fetch_*.mjs` | Node 18+, sem chaves de API. |
| Dados gerados | branch **`data`** | `deals.json`, `history.json`, `data/steam.json`, `data/critics.json`, `data/notified.json`. Um único commit, substituído a cada execução (não acumula histórico no Git). |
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
