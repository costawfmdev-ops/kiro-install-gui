#!/usr/bin/env bash
# Instala o kiro-install-gui para todo o sistema. Rode:  bash instalar.sh (pede a senha sozinho; com sudo também funciona)
#   binário  -> /usr/local/bin/kiro-install-gui
#   ícones   -> /usr/share/icons/hicolor/{256x256,scalable}/apps/kiro-install-gui.{png,svg}
#   atalho   -> /usr/share/applications/kiro-install-gui.desktop
#   (remove também a instalação antiga por usuário em ~/.local, que esconderia o atalho do sistema)
#   política -> /usr/share/polkit-1/actions/br.labzig.kiro-install-gui.policy
set -Eeuo pipefail
if [[ $EUID -ne 0 ]]; then
  SELF="$(readlink -f "${BASH_SOURCE[0]}")"
  if command -v sudo >/dev/null 2>&1; then
    printf 'Precisa de root para instalar em /usr; pedindo a senha...\n'
    exec sudo -- bash "$SELF" "$@"
  elif command -v pkexec >/dev/null 2>&1; then
    printf 'Precisa de root para instalar em /usr; pedindo a senha...\n'
    exec pkexec bash "$SELF" "$@"
  fi
  printf 'Erro: precisa de root e não há sudo nem pkexec. Rode como root: bash %s\n' "$SELF" >&2
  exit 1
fi
AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
QUEM="${SUDO_USER:-root}"
for f in kiro-install-gui kiro-install-gui.png kiro-install-gui.svg kiro-install-gui.policy; do
  [[ -f "$AQUI/$f" ]] || { printf 'Erro: %s não encontrado ao lado de instalar.sh\n' "$f" >&2; exit 1; }
done
install -Dm0755 "$AQUI/kiro-install-gui" /usr/local/bin/kiro-install-gui
install -Dm0644 "$AQUI/kiro-install-gui.png" /usr/share/icons/hicolor/256x256/apps/kiro-install-gui.png
install -Dm0644 "$AQUI/kiro-install-gui.svg" /usr/share/icons/hicolor/scalable/apps/kiro-install-gui.svg
install -Dm0644 "$AQUI/kiro-install-gui.policy" /usr/share/polkit-1/actions/br.labzig.kiro-install-gui.policy
install -d /usr/share/applications
cat > /usr/share/applications/kiro-install-gui.desktop <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Instalador do Kiro
Comment=Instala e atualiza o Kiro IDE
Exec=/usr/local/bin/kiro-install-gui
Icon=kiro-install-gui
Terminal=false
Categories=Development;Utility;
StartupWMClass=kiro-install-gui
DESKTOP
chmod 0644 /usr/share/applications/kiro-install-gui.desktop
command -v update-desktop-database >/dev/null && update-desktop-database /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null && gtk-update-icon-cache -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
# Remove a instalação antiga por usuário (~/.local), que esconde o atalho do sistema. Só os arquivos exatos.
remover_instalacao_antiga() {
  local user="" entry="" home="" xdg f removed=0
  if [[ -n "${SUDO_USER:-}" && "$SUDO_USER" != root ]]; then
    user="$SUDO_USER"
  elif [[ -n "${PKEXEC_UID:-}" && "$PKEXEC_UID" =~ ^[0-9]+$ && "$PKEXEC_UID" != 0 ]]; then
    entry="$(getent passwd "$PKEXEC_UID" || true)"; user="$(printf '%s' "$entry" | cut -d: -f1)"
  fi
  [[ -n "$user" ]] || return 0
  home="$(getent passwd "$user" | cut -d: -f6 || true)"
  [[ -n "$home" && "$home" != / && -d "$home" ]] || return 0
  xdg="${XDG_DATA_HOME:-}"; [[ "$xdg" == "$home"/* ]] || xdg="$home/.local/share"
  for f in "$home/.local/bin/kiro-install-gui" \
    "$xdg/applications/kiro-install-gui.desktop" \
    "$xdg/icons/hicolor/256x256/apps/kiro-install-gui.png" \
    "$xdg/icons/hicolor/scalable/apps/kiro-install-gui.svg"; do
    if [[ -e "$f" || -L "$f" ]]; then
      rm -f "$f" && { printf 'Removida instalação antiga por usuário: %s\n' "$f"; removed=1; }
    fi
  done
  [[ $removed -eq 1 ]] || return 0
  if command -v runuser >/dev/null 2>&1; then
    runuser -u "$user" -- update-desktop-database "$xdg/applications" >/dev/null 2>&1 || true
    runuser -u "$user" -- gtk-update-icon-cache -f -t "$xdg/icons/hicolor" >/dev/null 2>&1 || true
  fi
}
remover_instalacao_antiga || true
printf 'Instalado para todo o sistema (pedido por %s). Abra "Instalador do Kiro" no launcher ou rode: kiro-install-gui\n' "$QUEM"
