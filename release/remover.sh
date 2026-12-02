#!/usr/bin/env bash
# Remove tudo o que instalar.sh criou. Não mexe em /opt/kiro nem no Kiro instalado.
# Para apagar também os dados de teste (--dev): rm -rf ~/.cache/kiro-install-gui
# Uso: bash remover.sh
set -Eeuo pipefail
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
rm -f "$HOME/.local/bin/kiro-install-gui" \
  "$DATA/icons/hicolor/256x256/apps/kiro-install-gui.png" \
  "$DATA/icons/hicolor/scalable/apps/kiro-install-gui.svg" \
  "$DATA/applications/kiro-install-gui.desktop"
command -v update-desktop-database >/dev/null && update-desktop-database "$DATA/applications" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$DATA/icons/hicolor" >/dev/null 2>&1 || true
printf 'kiro-install-gui removido.\n'
