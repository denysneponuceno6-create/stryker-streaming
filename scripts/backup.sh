#!/usr/bin/env bash
# ============================================================
# backup.sh — cópia do banco e do que não está no repositório
#
# Uso: ./scripts/backup.sh [diario|semanal|mensal]
#
# O banco guarda o conteúdo do site e o histórico de publicações.
# Perder isso significa voltar a editar HTML na mão.
# ============================================================
set -euo pipefail

TIPO="${1:-diario}"
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"
[ -f .env ] && set -a && . ./.env && set +a

DESTINO="backups/$TIPO/$(date +%Y-%m-%d_%H%M)"
mkdir -p "$DESTINO"
log() { echo "[$(date '+%H:%M:%S')] $*"; }

log "banco → dump comprimido"
docker compose exec -T postgres pg_dump \
  -U "${POSTGRES_USER:-stryker_owner}" -d "${POSTGRES_DB:-stryker}" \
  --clean --if-exists \
  | gzip -9 > "$DESTINO/banco.sql.gz"

# Um dump que não abre não é backup. A conferência custa segundos
# e é a diferença entre ter cópia e achar que tem.
gzip -t "$DESTINO/banco.sql.gz" || { echo "dump corrompido"; exit 1; }
TAMANHO=$(stat -c%s "$DESTINO/banco.sql.gz")
[ "$TAMANHO" -gt 1000 ] || { echo "dump pequeno demais ($TAMANHO bytes)"; exit 1; }

log "cache da última publicação"
docker compose cp app:/app/.cache "$DESTINO/cache" 2>/dev/null || true

log "configuração (sem segredos)"
sed -E 's/^([A-Z_]*(PASSWORD|SECRET|TOKEN|PASS|KEY))=.*/\1=[oculto]/' .env \
  > "$DESTINO/env.conferencia" 2>/dev/null || true

cat > "$DESTINO/manifesto.txt" <<EOF
Backup Stryker Streaming
Tipo:  $TIPO
Data:  $(date -Iseconds)
Banco: $(du -h "$DESTINO/banco.sql.gz" | cut -f1)
Versão publicada: $(docker compose exec -T postgres psql -tAU "${POSTGRES_USER:-stryker_owner}" \
  -d "${POSTGRES_DB:-stryker}" -c "SELECT coalesce(max(versao),0) FROM site_publications" 2>/dev/null || echo "?")
EOF

# Retenção por tipo: diário 14, semanal 8, mensal 12.
case "$TIPO" in
  diario)  MANTER=14 ;;
  semanal) MANTER=8  ;;
  mensal)  MANTER=12 ;;
  *)       MANTER=14 ;;
esac
cd "backups/$TIPO"
ls -1dt */ 2>/dev/null | tail -n +$((MANTER + 1)) | xargs -r rm -rf

log "backup concluído em $DESTINO"
