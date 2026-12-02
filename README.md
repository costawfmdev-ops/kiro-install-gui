# kiro-install-gui

Instalador do Kiro IDE com janela própria, em Zig 0.17.1. Projeto novo, ao lado do `kiro-install` (CLI), que continua como está.

A janela segue a filosofia do `chess-studio`: SDL3 abre a janela e lê a entrada, SDL_GPU desenha retângulos e glifos em poucas chamadas, FreeType rasteriza o texto. Não há árvore DOM, CSS de navegador, Skia nem Cairo. A tela é uma função que, a cada quadro, diz onde pôr retângulos e texto (`src/ui/draw.zig`).

## Requisitos
Zig 0.17.1, SDL3, FreeType, `glslc`. O `tar` só é preciso no modo `--dev`/`--sandbox` e nos testes, que o usam para montar o pacote falso. A instalação extrai o `.tar.gz` em Zig puro (`std.tar`), sem chamar `tar` nem `sh`.

Para instalar fora da sua pasta (`/opt/kiro`, `/usr/local/bin`) é preciso `pkexec` (polkit) ou `sudo` com um Askpass (`SUDO_ASKPASS` ou um auxiliar como `ssh-askpass`).

Para instalar o programa no sistema, use `bash instalar.sh` (da pasta da release) e `bash remover.sh` para remover; os scripts pedem a senha sozinhos e `sudo bash instalar.sh` também funciona. Ambos também removem a instalação antiga por usuário (`~/.local/bin/kiro-install-gui`, atalho e ícones em `~/.local/share`), cujo atalho esconderia o do sistema. O script instala também a política do polkit (`release/kiro-install-gui.policy`), que faz a janela de senha mostrar uma mensagem clara. Rodando o binário de outro lugar, a senha é pedida com a mensagem genérica do pkexec, pois a política só casa com `/usr/local/bin/kiro-install-gui`. O helper de escrita não usa `env` nem recebe variáveis de ambiente (veja abaixo).

## Comandos
```
zig build                      # compila
zig build test                 # testes do motor (16) e da interface
zig build test-core            # só o motor, sem SDL nem GPU
scripts/e2e.sh                 # ponta a ponta com o binário, na sandbox (sai com 77 sem GPU)
zig build run -- --dev         # abre a janela na sandbox
zig build run                  # abre a janela no sistema real (/opt/kiro; só o passo final de escrita pede senha, via pkexec ou sudo -A)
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
- A janela é sempre sem privilégio e é a única janela. "Instalar" consulta a versão, baixa e extrai como o seu usuário, em `tmp_base`. Só o passo final de escrita (copiar para `<destino>.novo`, trocar, criar o comando, descartar a pasta antiga e, se a pasta dele também for protegida, o atalho `.desktop`) roda num helper sem janela, iniciado só quando o destino não é gravável, o processo não é root e não está na sandbox: `pkexec /caminho/kiro-install-gui --apply <origem> --bin-rel <exe> --install-dir <d> --bin-link <l> [--desktop-file <f>]` (ou `sudo -A` com Askpass no lugar de `pkexec`). Não há relançamento nem segunda janela. O helper não inicia SDL, escreve no stdout `LOG <texto>`, `OK` ou `ERR <erro>` e sai com 0 (sucesso), 1 (falha) ou 2 (argumentos inválidos). A janela lê essas linhas pelo pipe (sem shell) e as mostra no registro. Senha cancelada (pkexec 126/127) mostra a mensagem na janela, que continua aberta. Como roda como root com argumentos do usuário, o helper recusa caminhos não canônicos, origem que não seja uma pasta (ou seja um link) e sobreposição entre origem, destino, comando e atalho. Na sandbox, ou com destino gravável, o passo roda no próprio processo.
- Nenhum `sh` nem script é usado para escrever no destino. A cópia, a troca de diretório e o link são feitos em Zig puro.
- A cópia vai para `<destino>.novo`. A troca é `<destino>` → `<destino>.antigo`, `<destino>.novo` → `<destino>` e, por fim, a remoção de `.antigo`, tudo com `rename` no mesmo diretório. Falha em qualquer etapa desfaz o que foi feito e deixa a instalação atual como estava. Se só a remoção de `.antigo` falhar, a instalação vale e um aviso é registrado. Sobras de `.novo` e `.antigo` de execuções anteriores são removidas antes de começar.
- O link do comando é criado como `<link>.novo` e então renomeado sobre o link final, de forma atômica. O diretório do link é criado se faltar.
- Cancelar vale até a etapa "Instalar". Depois disso o botão mostra "Finalizando…".
