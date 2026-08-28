#!/usr/bin/env bash
# ============================================================
# restaurar.sh — restaura um backup
#
# Uso:
#   ./scripts/restaurar.sh backups/diario/2026-08-28_0300
#   ./scripts/restaurar.sh backups/mensal/... --testar
#
# O modo --testar restaura num banco descartável e confere que os
# dados estão lá. É a linha do cron que costuma faltar:
# backup que nunca foi restaurado não é backup, é uma suposição.
# ============================================================
set -euo pipefail

PASTA="${1:?informe a pasta do backup}"
MODO="${2:-}"
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"
[ -f .env ] && set -a && . ./.env && set +a

DUMP="$PASTA/banco.sql.gz"
[ -f "$DUMP" ] || { echo "não achei $DUMP"; exit 1; }
gzip -t "$DUMP" || { echo "dump corrompido"; exit 1; }

USUARIO="${POSTGRES_USER:-stryker_owner}"
log() { echo "[$(date '+%H:%M:%S')] $*"; }

if [ "$MODO" = "--testar" ]; then
  BANCO="teste_restauracao_$(date +%s)"
  log "restaurando em $BANCO (descartável)"
  docker compose exec -T postgres createdb -U "$USUARIO" "$BANCO"
  gunzip -c "$DUMP" | docker compose exec -T postgres psql -q -U "$USUARIO" -d "$BANCO" >/dev/null

  CONTA=$(docker compose exec -T postgres psql -tAU "$USUARIO" -d "$BANCO" \
    -c "SELECT count(*) FROM site_settings")
  VERSAO=$(docker compose exec -T postgres psql -tAU "$USUARIO" -d "$BANCO" \
    -c "SELECT coalesce(max(versao),0) FROM site_publications")
  docker compose exec -T postgres dropdb -U "$USUARIO" "$BANCO"

  if [ "${CONTA//[!0-9]/}" -gt 0 ]; then
    log "restauração testada: $CONTA campos de conteúdo, publicação v$VERSAO."
    exit 0
  fi
  echo "ATENÇÃO: o backup restaurou vazio. Investigue hoje."
  exit 1
fi

echo "Isto substitui o banco de PRODUÇÃO pelo conteúdo de $PASTA."
read -rp "Digite RESTAURAR para confirmar: " C
[ "$C" = "RESTAURAR" ] || { echo "cancelado."; exit 1; }

log "parando a aplicação (ninguém escreve durante a restauração)"
docker compose stop app
gunzip -c "$DUMP" | docker compose exec -T postgres psql -q -U "$USUARIO" \
  -d "${POSTGRES_DB:-stryker}"
docker compose start app
log "restaurado. Confira o site e o painel agora."
