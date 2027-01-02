# Ofertas Xbox · como funciona

Página única `xbox-ofertas.html` (publicada pelo GitHub Pages) que ranqueia as promoções do Xbox (mercado BR) por custo-benefício.

## Arquitetura

| Parte | Onde | Observação |
|---|---|---|
| Página | `xbox-ofertas.html` | Funciona offline (cache no navegador). Lê `deals.json` do branch `data`. |
| Coletores | `scripts/fetch_*.mjs` | Node 18+, sem chaves de API. |
| Dados gerados | branch **`data`** | `deals.json`, `history.json`, `health.json`, `feed.xml`, `data/steam.json`, `data/opencritic.json`, `data/opencritic-index.json`, `data/wikipedia.json`, `data/notified.json`. Um único commit, substituído a cada execução (não acumula histórico no Git). |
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
node scripts/fetch_opencritic.mjs   # páginas públicas do OpenCritic (DRY_RUN=1 só mostra o plano)
node scripts/fetch_wikipedia.mjs    # Metacritic e % do OpenCritic nos artigos da Wikipédia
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
- **Crítica**: OpenCritic (páginas públicas); sem ele, a média do Metacritic e do "% que recomendam" da Wikipédia e do Metascore da Steam, cada um corrigido pelo viés medido contra o OpenCritic. Veja "Notas da crítica" abaixo.

## Decisões medidas com dados (e o que não valeu a pena)

- **Pesos das fontes de nota** (`npm run calibrate`): com os ~400 jogos que têm as três fontes, o modelo de três indicadores estima o peso ótimo em Xbox 36% / Steam 38% / OpenCritic 25% (intervalos de 90%: 24–50%, 26–54%, 19–31%). Os pesos em uso são 35/40/25. A Steam dá notas cerca de 0,28★ acima da crítica; cada fonte é corrigida pelo seu viés (`BIAS` em `scripts/score.mjs`), para não favorecer jogos só por terem dados da Steam. Reconferido depois de trocar a fonte do OpenCritic por coleta direta (573 jogos nas três fontes): 36% / 40% / 23%, viés +0,04 / −0,14 / +0,10, dentro da margem dos valores em uso, então as constantes foram mantidas. Rode de novo quando a amostra crescer e atualize as constantes na página junto (`tests/consistency.test.mjs` avisa se divergirem).
- **Duração estimada** (`scripts/hours_prior.mjs`): regressão em preço cheio, avaliações, ano e gênero, treinada nos jogos de duração conhecida. Validação cruzada (733 jogos): erro mediano ×1,55 contra ×1,65 de "preço ÷ 8", com viés ×1,0 contra ×1,18. O ganho é pequeno; o que mais melhora o ranking é ter dado real, por isso a cobertura da Steam foi ampliada (limite de 30 avaliações) e a curadoria estendida. Tags da Steam não entram no prior: só existem para jogos casados com a Steam, que já têm duração.
- **jsDelivr não virou fonte principal:** o `deals.json` do branch `data` já sai comprimido (339 KB), o jsDelivr comprime só 11% a mais (300 KB) e tem cache de até 7 dias no navegador e 12 h na CDN, contra 5 min do endereço direto. Fica como reserva.

## Segurança e acessibilidade

- **CSP restritiva** na própria página: scripts só com o hash do script atual (sem `unsafe-inline`), sem objetos, sem formulários, imagens só da CDN da loja e requisições só para as origens de dados. **Depois de editar o `<script>` da página, rode `node scripts/update_csp.mjs`**; o teste `tests/csp.test.mjs` falha se o hash estiver desatualizado.
- **Acessibilidade:** `tests/a11y.test.mjs` roda o axe-core (rótulos, nomes de botões, ARIA, tabelas, regiões) e mede o contraste da paleta (WCAG AA, 4,5:1). Há link para pular para a lista, foco visível e estados `aria-pressed`.

## Monitoramento

- **Coleta:** se o workflow falhar duas vezes seguidas, abre uma issue (`coleta-falhou`); falhas seguintes comentam nela.
- **Canário semanal** (`.github/workflows/canary.yml`): consulta uma vez cada API (Xbox, Steam, SteamSpy, OpenCritic, Wikipédia, Game Pass) com `npm run test:live` e abre uma issue (`canario-api`) se o formato mudou. Os parsers (`scripts/parsers.mjs`) também são testados com respostas reais gravadas em `tests/fixtures/api/`.

## Notas da crítica (sem Wikidata)

O projeto **não depende mais do Wikidata**. As notas vêm de três fontes, combinadas por `scripts/critics.mjs`:

1. **OpenCritic, direto das páginas públicas** (`scripts/opencritic.mjs`, `scripts/fetch_opencritic.mjs`). O sitemap oficial (`/sitemap.xml`, feito para robôs) dá a lista de jogos (`/game/{id}/{slug}`); cada jogo do Xbox é casado pelo título (e pelo nome da Steam, para títulos em português) e a página é lida só até o JSON-LD (`ratingValue` = nota média, `reviewCount` = nº de críticos) e o `og:description` ("recomendado por N% dos críticos"): ~50 KB em vez dos ~360 KB da página. Reedições (remaster, remake) só casam com reedições, e o ano de lançamento desempata.
2. **Wikipédia** (`scripts/wikipedia.mjs`, `scripts/fetch_wikipedia.mjs`), para o que o OpenCritic não tem ou não conseguimos casar: o Metacritic e o "% que recomendam" da tabela de recepção dos artigos. O artigo é achado pelo título, por busca, e só vale se for ficha de jogo, com título parecido, ano compatível e alguma nota. Texto CC BY-SA; só extraímos números.
3. **Metascore que a busca da Steam devolve**.

Sem OpenCritic, a nota é a média das fontes disponíveis, cada uma corrigida pelo viés medido contra o OpenCritic (hoje menos de 1 ponto). O "% que recomendam" vira nota por `nota ≈ 54 + 0,34 × %` (correlação 0,90, ajustada a cada execução com as páginas do OpenCritic). O **peso da nota do OpenCritic** na nota combinada acompanha o número de críticos: 10 ou mais = peso cheio; menos, proporcional.

### Cuidados da coleta do OpenCritic (e o risco)

A coleta segue o que o site permite tecnicamente: o `robots.txt` só proíbe `/profile`; não usamos a API interna nem tentamos contornar a exigência de chave dela. Mesmo assim, **os termos de uso do OpenCritic** (https://opencritic.com/terms) proíbem obter informações "por meios não disponibilizados intencionalmente" pelo site e reutilizar o conteúdo, e coletar as páginas por código pode ser considerado violação. O risco é de quem mantém o projeto (bloqueio do acesso, no pior caso). O que fazemos para reduzir o impacto:

- User-Agent que identifica o projeto e o repositório (nunca finge ser navegador) e checagem do `robots.txt` a cada execução: se `/game/` ou o sitemap forem proibidos, a coleta aborta;
- um pedido por vez, 1,5 s de intervalo, leitura parcial da página, cache de 14 dias (lançamentos recentes) a 45 dias, 200 páginas por execução no workflow;
- **para sozinha se o site bloquear** (HTTP 403/429/503 ou desafio anti-robô, 2 vezes seguidas) e não tenta de novo na mesma execução; o painel de saúde avisa se passar 10 dias sem ler nenhuma página;
- guardamos só a nota, o nº de críticos, o % e o ano, não o texto das análises; o card leva ao jogo no OpenCritic e o rodapé cita a fonte.

**Para desligar:** defina a variável de repositório `OPENCRITIC_DIRECT` como `0` (Settings → Secrets and variables → Actions → Variables) ou rode com `OPENCRITIC_DIRECT=0`. As notas continuam vindo da Wikipédia e da Steam. **Alternativa totalmente dentro das regras:** a API oficial do OpenCritic, via RapidAPI (plano gratuito de 200 consultas por dia), que exige uma chave guardada como segredo; não está implementada aqui porque exige uma conta sua.

### O que mudou ao tirar o Wikidata

- Saíram `scripts/fetch_critics.mjs` e `data/critics.json` (notas, IDs e os "só CriticDB" vinham de lá) e a 2ª tentativa de casar jogos com a Steam pelo ID do Wikidata, que resolvia poucas dezenas de títulos. A busca da loja da Steam é agora a única forma de casar.
- Em troca, a cobertura de nota da crítica subiu: 44% para 54% das ofertas, e de 61% para 83% dos jogos com 300+ avaliações; o OpenCritic direto passou de 1.315 para 1.680 jogos.

## Decisão de compra (tela "Compre agora")

O objetivo é **comprar bons jogos aproveitando a promoção**, e não economizar. A promoção diz *quando* comprar; a qualidade diz *o que* comprar.

- **A faixa não depende de preço.** Imperdível: nota combinada 4,5★+ com confiança alta. Muito bom: 4,3★+. Bom: 4,0★+. Regular: 3,5★+. Antes, a faixa exigia 30 a 50% de desconto, o que tirava da lista jogos excelentes com desconto pequeno (Baldur's Gate 3 com 16%, Elden Ring com 29%, Clair Obscur com 25%).
- **Preço e promoção não pontuam por padrão.** Os expoentes "Peso do preço" e "Peso da promoção" valem 0 e continuam ajustáveis na página. A promoção é só pré-requisito (10% ou mais para "Compre agora") e aparece como selo: "boa oferta" (40%+) ou "desconto pequeno" (menos de 20%).
- **Recomendações:** "Compre agora" (até 12 jogos, sem pacotes, na edição mais barata, sem os que você tem), "Novidades desde a última visita" e "Incluídos no Game Pass". A lista completa com filtros está em "Todas as ofertas". Um link com filtros (`#dmin=50`) abre direto a lista completa.
- **Veredito por jogo** (`verdictOf`): *Comprar agora* (faixa imperdível ou muito boa, com pelo menos 2 fontes de nota), *Está no Game Pass*, *Já na sua assinatura*, *Considerar*, *Evitar* e *Poucos dados*. "Já esteve a R$ X" (com 14+ dias de histórico) é só um aviso no motivo; não tira o jogo da lista.
- **Confiança:** alta com 3+ fontes e índice 0,8+; baixa com uma fonte só ou índice abaixo de 0,5. "Poucos dados" (índice abaixo de 0,4) fica oculto na lista completa.
- **Sinais que só informam** (não mudam o score até serem testados contra os seus rótulos):
  - *Steam recente:* % positivas nos últimos 30 dias (`appreviews`, exige 50+ avaliações) contra a média histórica. Queda de 10 pontos ou mais é um alerta; alta de 8 ou mais é um selo verde. **Status:** o endpoint `appreviews` redireciona para a página inicial da loja tanto no ambiente de desenvolvimento quanto no GitHub Actions (testado), então hoje não há dado de avaliações recentes. O coletor detecta o redirecionamento, faz 3 tentativas e pula, sem insistir nem tentar contornar. O card já sabe mostrar o sinal se um dia o campo vier; até lá, ele não aparece.
  - *Crítica e público divergem:* diferença de 0,7★ ou mais entre a nota da crítica e a da Steam, depois de corrigir o viés de cada uma.
  - *Português do Brasil:* legendado ou dublado, pela lista de idiomas da Steam (só para jogos casados). A opção "Só jogos com português" em "Meu perfil" esconde os que a Steam diz não ter.
  - *Compras no jogo* (categoria da Steam) e *acesso antecipado* (gênero da Steam ou "Game Preview" no título).
- **Evento de promoção:** quando mais da metade das ofertas termina no mesmo dia, a tela mostra um aviso único ("termina em N dias") e não repete "acaba em" em cada jogo.
- **Meu perfil:** 5 perguntas (assinatura, preço máximo por jogo, duração, português, gêneros), guardadas só no navegador e puláveis.
- **Novidades:** o navegador guarda os preços da visita anterior (renovados depois de 6 h) e marca "novo" e "caiu de R$ X".

### Como medimos se o ranking serve ao objetivo

`scripts/evaluate.mjs` roda no workflow depois da coleta, grava `evaluation.json` (no branch `data`) e avisos no `health.json`.

1. **Qualidade do topo.** Nota média do OpenCritic do topo 20 e 100 pelo nosso score, por maior desconto e por menor preço, e a parcela com nota 80+. O OpenCritic é um dos componentes da nota, então a medida só vale como checagem grosseira, e só para jogos que têm nota dele.
2. **Ótimos que o topo pega** (`recall85`): dos jogos com nota 85+ no OpenCritic, quantos entram no topo N. Mostra se estamos deixando bons jogos de fora por causa de desconto pequeno.
3. **Cobertura:** parcela dos bons jogos do Xbox (4,2★+ e 100+ avaliações) com 2 ou mais fontes de nota. Aviso se ficar abaixo de 60%.
4. **Seus rótulos.** Em cada card, 👍 Compraria / 👎 Não compraria (jogos que você não tem) e 👍 Valeu a pena / 👎 Não valeu (jogos que você tem). "Exportar avaliações" baixa um `labels.json` no formato `[{"k","title","label"}]` com `label` em `compraria`, `nao`, `valeu` ou `nao-valeu`. Salve em `data/labels.json`: o `evaluate.mjs` calcula o AUC aos pares e a precisão no topo 10. Com 10+ jogos (3+ de cada classe) e AUC abaixo de 0,7, entra um aviso no painel de saúde. É com esses rótulos que se decide se um sinal informativo (recente, divergência, português) passa a entrar no score.

### Duração: a revisão que mais rende

A duração entra no score (peso 0,5) e só 38% dos jogos têm horas conhecidas; o resto vem da mediana da Steam ou de uma regressão, com erro típico de 1,5x (um erro de ~22% no score, parecido com uma diferença de 0,2★ de nota). `node scripts/hours_review.mjs 30` (e o resumo de cada execução do workflow) lista os jogos do topo do ranking sem duração curada, já com a linha pronta para colar em `data/hours.json` (`"titulo-base": [horas, "a"|"m"|"b"]`). Use "a" quando tem certeza da campanha principal, "m" para estimativa razoável, "b" para chute. A mediana da Steam tende a superestimar jogos longos (inclui horas de pós-jogo).

### Filtro por ano de lançamento

O campo "Ano de lançamento" (lista completa) aceita anos e faixas separados por vírgula: `2024`, `2019-2021, 2025`. Jogos sem data de lançamento ficam de fora quando o filtro está ativo. O valor vai no link (`#years=2024`). Em "Meu perfil" a mesma pergunta filtra a tela "Compre agora".
