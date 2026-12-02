#!/usr/bin/env bash
# Instala o kiro-install-gui para o usuário atual (sem root):
#   binário  -> ~/.local/bin/kiro-install-gui
#   ícones   -> ~/.local/share/icons/hicolor/{256x256,scalable}/apps/kiro-install-gui.{png,svg}
#   atalho   -> ~/.local/share/applications/kiro-install-gui.desktop
# Uso: bash instalar.sh
set -Eeuo pipefail
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
BIN_DIR="$HOME/.local/bin"
for f in kiro-install-gui kiro-install-gui.png kiro-install-gui.svg; do
  [[ -f "$AQUI/$f" ]] || { printf 'Erro: %s não encontrado ao lado de instalar.sh\n' "$f" >&2; exit 1; }
done
install -Dm0755 "$AQUI/kiro-install-gui" "$BIN_DIR/kiro-install-gui"
install -Dm0644 "$AQUI/kiro-install-gui.png" "$DATA/icons/hicolor/256x256/apps/kiro-install-gui.png"
install -Dm0644 "$AQUI/kiro-install-gui.svg" "$DATA/icons/hicolor/scalable/apps/kiro-install-gui.svg"
mkdir -p "$DATA/applications"
cat > "$DATA/applications/kiro-install-gui.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Instalador do Kiro
Comment=Instala e atualiza o Kiro IDE
Exec=$BIN_DIR/kiro-install-gui
Icon=kiro-install-gui
Terminal=false
Categories=Development;Utility;
StartupWMClass=kiro-install-gui
DESKTOP
command -v update-desktop-database >/dev/null && update-desktop-database "$DATA/applications" || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t "$DATA/icons/hicolor" >/dev/null 2>&1 || true
printf 'Instalado. Abra "Instalador do Kiro" no launcher ou rode: %s/kiro-install-gui\n' "$BIN_DIR"
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) printf 'Aviso: %s não está no PATH.\n' "$BIN_DIR" >&2 ;; esac
