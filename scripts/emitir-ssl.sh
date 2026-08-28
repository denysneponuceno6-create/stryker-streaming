#!/usr/bin/env bash
# ============================================================
# emitir-ssl.sh — certificado Let's Encrypt para um domínio
#
# Uso: ./scripts/emitir-ssl.sh strykerstreaming.com.br
#      ./scripts/emitir-ssl.sh painel.strykerstreaming.com.br
#
# O DNS precisa estar apontando para esta VPS ANTES de rodar.
# Sem isso o desafio falha e a Let's Encrypt aplica limite de
# tentativas — que é o motivo de o script conferir o DNS primeiro.
# ============================================================
set -euo pipefail

DOMINIO="${1:?informe o domínio}"
EMAIL="${2:-}"
RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$RAIZ"

IP_VPS=$(curl -fsS --max-time 5 https://api.ipify.org || echo "")
IP_DNS=$(getent hosts "$DOMINIO" | awk '{print $1}' | head -1 || echo "")

if [ -n "$IP_VPS" ] && [ -n "$IP_DNS" ] && [ "$IP_VPS" != "$IP_DNS" ]; then
  echo "O DNS de $DOMINIO aponta para $IP_DNS, mas esta VPS é $IP_VPS."
  echo "Corrija o DNS e espere propagar antes de tentar de novo."
  exit 1
fi

ARGS="--webroot -w /var/www/certbot -d $DOMINIO --agree-tos --non-interactive"
[ -n "$EMAIL" ] && ARGS="$ARGS -m $EMAIL" || ARGS="$ARGS --register-unsafely-without-email"

docker compose run --rm certbot certonly $ARGS
docker compose exec nginx nginx -t
docker compose exec nginx nginx -s reload
echo "certificado emitido para $DOMINIO."
