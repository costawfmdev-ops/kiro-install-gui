#!/usr/bin/env bash
# Gera a release em dist/kiro-install-gui: testa, compila em ReleaseSafe sem símbolos de depuração,
# roda o teste de ponta a ponta no binário final (na sandbox), monta a pasta e empacota em
# dist/kiro-install-gui.tar.gz.
# Uso: bash scripts/release.sh [--sem-e2e]
set -Eeuo pipefail
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="$PROJECT_DIR/dist/kiro-install-gui"
TARBALL="$PROJECT_DIR/dist/kiro-install-gui.tar.gz"
SEM_E2E=0
for arg in "$@"; do
  case "$arg" in
    --sem-e2e) SEM_E2E=1 ;;
    *) printf 'Opção desconhecida: %s\n' "$arg" >&2; exit 1 ;;
  esac
done
cd "$PROJECT_DIR"
fail() {
  printf 'Erro: %s\n' "$*" >&2
  exit 1
}
command -v zig >/dev/null || fail "zig não encontrado. Rode 'mise install' na raiz do repositório."
command -v glslc >/dev/null || fail "glslc não encontrado (necessário para compilar os shaders)."
command -v tar >/dev/null || fail "tar não encontrado (a sandbox e o e2e precisam dele)."

echo "==> Rodando testes (motor e interface)..."
zig build test || fail "zig build test falhou. Release cancelada."

echo "==> Compilando (ReleaseSafe, sem símbolos)..."
zig build -Drelease=true -Dstrip=true
BIN="$PROJECT_DIR/zig-out/bin/kiro-install-gui"
[[ -x "$BIN" ]] || fail "binário não foi gerado: $BIN"
"$BIN" --help >/dev/null 2>&1 || fail "o binário gerado não executa."

echo "==> Rodando o teste de ponta a ponta no binário final (sandbox, sem tocar no Kiro real)..."
e2e_rc=0
bash "$PROJECT_DIR/scripts/e2e.sh" "$BIN" || e2e_rc=$?
if [[ $e2e_rc -eq 77 ]]; then
  if [[ $SEM_E2E -eq 0 ]]; then
    fail "scripts/e2e.sh terminou com código 77 (ambiente sem GPU). Para continuar mesmo assim, passe --sem-e2e."
  fi
  printf 'Aviso: e2e pulado (código 77, ambiente sem GPU). Release continua por --sem-e2e.\n' >&2
elif [[ $e2e_rc -ne 0 ]]; then
  fail "scripts/e2e.sh falhou com código $e2e_rc. Release cancelada."
fi

echo "==> Montando $OUT_DIR..."
rm -rf "$OUT_DIR" "$TARBALL"
mkdir -p "$OUT_DIR"
install -m 0755 "$BIN" "$OUT_DIR/kiro-install-gui"
install -m 0644 release/README.md "$OUT_DIR/README.md"
install -m 0644 release/kiro-install-gui.svg "$OUT_DIR/kiro-install-gui.svg"
install -m 0644 release/kiro-install-gui.png "$OUT_DIR/kiro-install-gui.png"
install -m 0644 release/kiro-install-gui.policy "$OUT_DIR/kiro-install-gui.policy"
install -m 0755 release/instalar.sh "$OUT_DIR/instalar.sh"
install -m 0755 release/remover.sh "$OUT_DIR/remover.sh"

echo "==> Gerando DEPENDENCIAS.txt..."
{
  printf 'kiro-install-gui:\n'
  ldd "$OUT_DIR/kiro-install-gui" 2>&1 || true
} > "$OUT_DIR/DEPENDENCIAS.txt"
# Aviso para bibliotecas fora dos diretórios de sistema
grep -E '=>' "$OUT_DIR/DEPENDENCIAS.txt" \
  | grep -Ev '=> (/usr/lib|/lib)' \
  | while IFS= read -r linha; do
      printf 'Aviso: biblioteca fora do sistema: %s\n' "$linha" >&2
    done || true

echo "==> Gerando SHA256SUMS..."
(
  cd "$OUT_DIR"
  find . -type f ! -name 'SHA256SUMS' | sort | xargs sha256sum
) > "$OUT_DIR/SHA256SUMS"

echo "==> Empacotando $TARBALL..."
tar -C "$PROJECT_DIR/dist" -czf "$TARBALL" kiro-install-gui

echo "==> Verificando o tarball numa pasta temporária..."
CHECK_DIR="$(mktemp -d)"
trap 'rm -rf "$CHECK_DIR"' EXIT
tar -C "$CHECK_DIR" -xzf "$TARBALL"
(cd "$CHECK_DIR/kiro-install-gui" && sha256sum -c --quiet SHA256SUMS) \
  || fail "SHA256SUMS não confere após extrair o tarball."
"$CHECK_DIR/kiro-install-gui/kiro-install-gui" --help >/dev/null 2>&1 \
  || fail "kiro-install-gui --help falhou após extrair o tarball."
# Última prova: o binário extraído instala na sandbox.
bash "$PROJECT_DIR/scripts/e2e.sh" "$CHECK_DIR/kiro-install-gui/kiro-install-gui" >/dev/null 2>&1 || {
  rc=$?
  [[ $rc -eq 77 && $SEM_E2E -eq 1 ]] || fail "o binário extraído do tarball falhou no e2e (código $rc)."
}
echo "OK: o binário extraído do tarball passou no --help e no e2e."

echo
echo "Release gerada:"
ls -lh "$OUT_DIR" "$TARBALL"
