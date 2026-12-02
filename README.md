# kiro-install-gui

Instalador do Kiro IDE com janela própria, em Zig 0.17.1. Projeto novo, ao lado do `kiro-install` (CLI), que continua como está.

A janela segue a filosofia do `chess-studio`: SDL3 abre a janela e lê a entrada, SDL_GPU desenha retângulos e glifos em poucas chamadas, FreeType rasteriza o texto. Não há árvore DOM, CSS de navegador, Skia nem Cairo. A tela é uma função que, a cada quadro, diz onde pôr retângulos e texto (`src/ui/draw.zig`).

## Requisitos
Zig 0.17.1, SDL3, FreeType, `glslc` e `tar`.

## Comandos
```
zig build                      # compila
zig build test                 # testes do motor (16) e da interface
zig build test-core            # só o motor, sem SDL nem GPU
scripts/e2e.sh                 # ponta a ponta com o binário, na sandbox (sai com 77 sem GPU)
zig build run -- --dev         # abre a janela na sandbox
zig build run                  # abre a janela no sistema real (/opt/kiro, pede senha via pkexec)
./zig-out/bin/kiro-install-gui --help
```

## Desenvolver sem apagar o Kiro em que você está trabalhando
Instalar de verdade troca `/opt/kiro`, que é onde o próprio Kiro (e o agente) roda. Por isso o motor aceita uma **sandbox**: uma pasta com um mundo inteiro de mentira.

```
<sandbox>/feed/        metadata.json + kiro-ide-<v>-stable-linux-x64.tar.gz falso (mesmo formato do servidor)
<sandbox>/opt/kiro     destino
<sandbox>/bin/kiro     comando
<sandbox>/applications/kiro.desktop
<sandbox>/tmp/         download e extração
```

O motor usa o mesmo código de leitura, download, extração e cópia nos dois mundos. Só mudam a `Source` (`file://` em vez de https) e os caminhos. A sandbox só é apagada se tiver o arquivo marcador criado pelo próprio programa, e `--reset-sandbox` recusa qualquer outra pasta.

```
--dev | --sandbox <pasta>    usa a sandbox (padrão: ~/.cache/kiro-install-gui/sandbox)
--reset-sandbox              recomeça do zero
--fake-latest 1.5.50         versão que o servidor falso anuncia
--fake-installed 1.5.49|none instala antes uma versão falsa, ou remove
--slow                       pausa por bloco, para ver a barra andar
```

Sem `--dev`, a janela só consulta a versão e compara. Ela instala apenas se você clicar. O instalador recusa instalar com o Kiro em execução (`/proc/*/exe` dentro da pasta de destino).

## Ver a interface sem abrir janela
`--headless` renderiza fora da tela e `--script` injeta passos como se fossem eventos do usuário. Cada passo é um id de botão, não uma coordenada.

```
./zig-out/bin/kiro-install-gui --dev --reset-sandbox --fake-installed 1.5.49 --slow --headless \
  --script "wait-idle; click install; wait 500; shot /tmp/baixando.png; wait-idle; shot /tmp/pronto.png"
```

Passos: `click <id>`, `drop <arquivo>`, `wait <ms>`, `wait-idle`, `shot <png>`, `quit`. Ids: `install`, `install-local`, `discard`, `recheck`, `cancel`.

## Estrutura
| Caminho | Conteúdo |
|---|---|
| `src/core/` | Motor sem janela: `feed` (versão e download), `install` (extrair, copiar, atalho), `sandbox`, `sink` (canal de avisos) |
| `src/app/` | `app` (estado e tela), `job` (thread de trabalho), `script` (roteiro de testes) |
| `src/ui/` | `platform`, `gpu`, `scene`, `text`, `png` copiados do `chess-studio`; `draw` é novo (botões, barra, passos) |
| `src/main.zig` | Argumentos, laço de quadros, captura |

## Decisões
- O motor não imprime: avisa pelo `Sink`. A thread de trabalho só escreve em átomos e buffers fixos, e acorda a janela com `Platform.wake`.
- Toda a escrita no destino roda num único `sh` (`pkexec sh -c ...`), com os caminhos como parâmetros posicionais. O `pkexec` pede a senha uma vez só, e nenhum caminho entra no texto do script.
- A cópia vai para `<destino>.novo` e só então substitui o destino. Falha na cópia não apaga a instalação atual.
- Cancelar vale até a etapa "Instalar". Depois disso o botão mostra "Finalizando…".
