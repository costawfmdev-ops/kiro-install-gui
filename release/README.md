# kiro-install-gui

Instalador do Kiro IDE para Linux x64, com janela. Mostra a versão instalada e a mais recente, baixa e instala em `/opt/kiro`.

## Instalar no seu usuário
```
bash instalar.sh
```
Copia o binário para `~/.local/bin`, o ícone para `~/.local/share/icons` e cria o atalho "Instalador do Kiro" no launcher. Não precisa de root. Para desfazer: `bash remover.sh`.

## Usar
```
./kiro-install-gui
```
Feche o Kiro antes de instalar: o instalador recusa continuar com ele em execução. Como `/opt/kiro` pertence ao root, o sistema pede a senha uma vez (pkexec).

Para instalar um pacote que você já baixou, arraste o `.tar.gz` para a janela.

## Testar sem mexer no sistema
```
./kiro-install-gui --dev
```
Usa uma pasta de testes (`~/.cache/kiro-install-gui/sandbox`) com um servidor de versões e um pacote falsos. Nada em `/opt/kiro` nem na rede é tocado. Para apagar: `rm -rf ~/.cache/kiro-install-gui`.

## Requisitos
SDL3, FreeType, uma GPU com Vulkan, `tar`, e `pkexec` (polkit) para instalar fora da sua pasta. As bibliotecas que o binário usa estão em `DEPENDENCIAS.txt`.

## Opções
`./kiro-install-gui --help` lista tudo: `--install-dir`, `--bin-link`, `--desktop-file`, `--size`, `--scale` e as de sandbox.

## Verificar os arquivos
```
sha256sum -c SHA256SUMS
```
