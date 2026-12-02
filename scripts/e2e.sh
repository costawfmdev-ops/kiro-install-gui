#!/usr/bin/env bash
# Teste de ponta a ponta com o binário real, 100% na sandbox: não toca no Kiro instalado e não usa a rede.
# Sai com 77 se não houver GPU/vídeo disponível.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# Uso: scripts/e2e.sh [binário]. Sem argumento, compila e testa zig-out/bin/kiro-install-gui.
if [ $# -ge 1 ]; then
  BIN="$(realpath "$1")"
else
  zig build
  BIN=./zig-out/bin/kiro-install-gui
fi
W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT
SB="$W/sb"
run() { "$BIN" --sandbox "$SB" --headless "$@"; }
fail() { echo "FALHOU: $*" >&2; exit 1; }
ver() { sed -n 's/.*"version":"\([^"]*\)".*/\1/p' "$SB/opt/kiro/resources/app/package.json"; }

run --reset-sandbox --fake-installed 1.5.49 --script "wait-idle; shot $W/a.png" >/dev/null 2>"$W/err" || { grep -qi "sdl\|gpu\|vulkan" "$W/err" && { echo "sem GPU, pulando"; exit 77; }; cat "$W/err"; exit 1; }
[ "$(ver)" = 1.5.49 ] || fail "versão inicial"

run --script "wait-idle; click install; wait-idle" >/dev/null
[ "$(ver)" = 1.5.50 ] || fail "atualização para 1.5.50 (veio $(ver))"
[ -L "$SB/bin/kiro" ] && [ -f "$SB/applications/kiro.desktop" ] || fail "comando e atalho"
[ -z "$(ls -A "$SB/tmp")" ] || fail "sobrou lixo em tmp"

run --reset-sandbox --fake-installed 1.5.49 --slow --script "wait-idle; click install; wait 400; click cancel; wait-idle" >/dev/null
[ "$(ver)" = 1.5.49 ] || fail "cancelar não pode alterar a instalação"

echo lixo > "$W/ruim.tar.gz"
run --script "wait-idle; drop $W/ruim.tar.gz; click install-local; wait-idle" >/dev/null
[ "$(ver)" = 1.5.49 ] || fail "pacote inválido não pode alterar a instalação"

run --reset-sandbox --fake-installed none --fake-latest 2.0.0 --script "wait-idle; click install; wait-idle" >/dev/null
[ "$(ver)" = 2.0.0 ] || fail "instalação do zero"
echo "e2e ok"
