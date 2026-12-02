# kiro-install-gui

Instalador do Kiro IDE para Linux x64, com janela. Mostra a versão instalada e a mais recente, baixa e instala em `/opt/kiro`.

## Instalar
```
bash instalar.sh
```
O script pede a senha sozinho e continua como root (`sudo bash instalar.sh` também funciona). A instalação vale para todo o sistema. Copia o binário para `/usr/local/bin/kiro-install-gui`, os ícones para `/usr/share/icons/hicolor`, cria o atalho "Instalador do Kiro" em `/usr/share/applications` e instala a política do polkit em `/usr/share/polkit-1/actions/br.labzig.kiro-install-gui.policy`. Com a política, a janela de senha mostra uma mensagem clara ("Instalar ou atualizar o Kiro IDE"). Para desfazer: `bash remover.sh` (não mexe em `/opt/kiro`). Ambos os scripts também apagam a instalação antiga por usuário feita pelo `instalar.sh` anterior (`~/.local/bin/kiro-install-gui`, o atalho e os ícones em `~/.local/share`), que esconderia o atalho do sistema e abriria o binário velho sem a política do polkit.

## Usar
```
./kiro-install-gui
```
Feche o Kiro antes de instalar: o instalador recusa continuar com ele em execução. A janela é sempre sem privilégio e é a única janela. Consulta, download e extração rodam como o seu usuário. Como `/opt/kiro` pertence ao root, só o passo final de escrita roda como root, num processo auxiliar sem janela iniciado com pkexec (ou sudo com Askpass), e o sistema pede a senha uma vez. Se você cancelar, a janela mostra o erro e continua aberta. Nada é relançado.

Rodar `./kiro-install-gui` direto desta pasta também funciona, mas a janela de senha do passo de escrita mostra a mensagem genérica do pkexec, porque a política só vale para `/usr/local/bin/kiro-install-gui`.

Para instalar um pacote que você já baixou, arraste o `.tar.gz` para a janela.

## Testar sem mexer no sistema
```
./kiro-install-gui --dev
```
Usa uma pasta de testes (`~/.cache/kiro-install-gui/sandbox`) com um servidor de versões e um pacote falsos. Nada em `/opt/kiro` nem na rede é tocado. Para apagar: `rm -rf ~/.cache/kiro-install-gui`.

## Requisitos
SDL3, FreeType, uma GPU com Vulkan, e `pkexec` (polkit) ou `sudo` com Askpass (`SUDO_ASKPASS` ou `ssh-askpass`) para instalar fora da sua pasta. A instalação não usa `sh` nem `tar`; o `tar` só é preciso no modo `--dev`. As bibliotecas que o binário usa estão em `DEPENDENCIAS.txt`.

## Opções
`./kiro-install-gui --help` lista tudo: `--install-dir`, `--bin-link`, `--desktop-file`, `--size`, `--scale` e as de sandbox.

## Verificar os arquivos
```
sha256sum -c SHA256SUMS
```
