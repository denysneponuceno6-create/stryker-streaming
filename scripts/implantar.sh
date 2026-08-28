#!/usr/bin/env bash
# ============================================================
# implantar.sh — sobe uma versão nova
#
# A ordem importa: backup antes de tudo. Se a migração nova
# quebrar alguma coisa, o caminho de volta precisa existir antes
# de o problema acontecer, não depois.
# ============================================================
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"
log() { echo "[$(date '+%H:%M:%S')] $*"; }

log "1/5 — backup antes de mexer em qualquer coisa"
./scripts/backup.sh diario || { echo "Backup falhou. Implantação cancelada."; exit 1; }

log "2/5 — buscando a versão nova"
git pull --ff-only

log "3/5 — construindo e subindo (as migrações rodam na partida)"
docker compose build app
docker compose up -d app

log "4/5 — esperando a aplicação responder"
for i in $(seq 1 30); do
  if curl -fsS --max-time 3 http://127.0.0.1/api/saude >/dev/null 2>&1; then
    log "aplicação no ar."
    break
  fi
  [ "$i" -eq 30 ] && {
    echo "A aplicação não respondeu em 60s. Logs:"
    docker compose logs --tail=40 app
    exit 1
  }
  sleep 2
done

log "5/5 — verificação de saúde completa"
./scripts/monitorar.sh --verboso

log "implantação concluída."
