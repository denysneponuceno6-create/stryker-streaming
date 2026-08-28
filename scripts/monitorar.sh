#!/usr/bin/env bash
# ============================================================
# monitorar.sh — saúde da VPS
#
# Feito para o cron a cada 5 minutos. Silencioso quando está tudo
# bem: alerta que dispara sempre vira alerta que ninguém lê.
# ============================================================
set -uo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"
VERBOSO="${1:-}"
PROBLEMAS=0

falha() { echo "[ALERTA] $*"; PROBLEMAS=$((PROBLEMAS + 1)); }
ok()    { [ "$VERBOSO" = "--verboso" ] && echo "[ok] $*"; return 0; }

# ---------- containers ----------
for s in postgres app nginx; do
  ESTADO=$(docker compose ps --format '{{.Service}} {{.State}}' 2>/dev/null | awk -v s="$s" '$1==s{print $2}')
  [ "$ESTADO" = "running" ] && ok "container $s" || falha "container $s está '$ESTADO'"
done

# ---------- aplicação ----------
if curl -fsS --max-time 5 http://127.0.0.1/api/saude | grep -q '"ok":true'; then
  ok "aplicação responde"
else
  falha "a aplicação não respondeu ao health-check"
fi

# ---------- site publicado ----------
VERSAO=$(curl -fsS --max-time 5 http://127.0.0.1/api/publico/versao 2>/dev/null | grep -o '[0-9]*' | head -1)
if [ -n "$VERSAO" ] && [ "$VERSAO" -gt 0 ]; then
  ok "site publicado na versão $VERSAO"
else
  falha "nenhuma publicação ativa: o site está servindo só o conteúdo fixo do HTML"
fi

# ---------- disco ----------
USO=$(df -P / | awk 'NR==2{print $5}' | tr -d '%')
[ "$USO" -lt 85 ] && ok "disco em ${USO}%" || falha "disco em ${USO}% — limpe backups antigos"

# ---------- memória ----------
LIVRE=$(free -m | awk '/^Mem:/{print int($7*100/$2)}')
[ "$LIVRE" -gt 10 ] && ok "memória disponível ${LIVRE}%" || falha "memória disponível em ${LIVRE}%"

# ---------- certificado ----------
if [ -d infrastructure/ssl ] || docker compose exec -T nginx test -d /etc/letsencrypt/live 2>/dev/null; then
  DIAS=$(docker compose exec -T nginx sh -c \
    'for c in /etc/letsencrypt/live/*/cert.pem; do openssl x509 -enddate -noout -in "$c"; done' 2>/dev/null \
    | head -1 | cut -d= -f2 | xargs -I{} date -d {} +%s 2>/dev/null)
  if [ -n "${DIAS:-}" ]; then
    RESTAM=$(( (DIAS - $(date +%s)) / 86400 ))
    [ "$RESTAM" -gt 14 ] && ok "certificado vence em ${RESTAM}d" || falha "certificado vence em ${RESTAM}d"
  fi
fi

# ---------- backup recente ----------
ULTIMO=$(ls -1dt backups/diario/*/ 2>/dev/null | head -1)
if [ -n "$ULTIMO" ]; then
  IDADE=$(( ( $(date +%s) - $(stat -c %Y "$ULTIMO") ) / 3600 ))
  [ "$IDADE" -lt 30 ] && ok "último backup há ${IDADE}h" || falha "último backup há ${IDADE}h"
else
  falha "nenhum backup encontrado"
fi

[ "$PROBLEMAS" -eq 0 ] && { [ "$VERBOSO" = "--verboso" ] && echo "tudo certo."; exit 0; }
echo "$PROBLEMAS problema(s) encontrado(s)."
exit 1
