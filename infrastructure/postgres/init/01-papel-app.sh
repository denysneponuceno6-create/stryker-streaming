#!/bin/sh
# ============================================================
# Roda uma vez, quando o volume do Postgres é criado do zero.
#
# Cria o papel que a aplicação usa: sem superusuário e sem poder
# de DDL. O motivo é direto — um bug de injeção no caminho de
# requisição não deve conseguir um DROP TABLE, e a aplicação não
# tem nenhum motivo legítimo para alterar schema fora das
# migrações, que rodam com o papel dono.
# ============================================================
set -e

if [ -z "$APP_DB_PASSWORD" ]; then
  echo "[init] APP_DB_PASSWORD não definido. A aplicação não vai conseguir conectar."
  exit 1
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stryker_app') THEN
    CREATE ROLE stryker_app LOGIN;
  END IF;
END \$\$;

ALTER ROLE stryker_app NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
ALTER ROLE stryker_app PASSWORD '$APP_DB_PASSWORD';
ALTER ROLE stryker_app SET statement_timeout = '15s';
ALTER ROLE stryker_app SET idle_in_transaction_session_timeout = '30s';

GRANT CONNECT ON DATABASE $POSTGRES_DB TO stryker_app;
GRANT USAGE ON SCHEMA public TO stryker_app;

-- As tabelas ainda não existem: as migrações rodam na partida da
-- aplicação, com o papel dono. Estes ALTER DEFAULT garantem que
-- tudo que o dono criar já nasça acessível ao papel restrito.
ALTER DEFAULT PRIVILEGES FOR ROLE $POSTGRES_USER IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stryker_app;
ALTER DEFAULT PRIVILEGES FOR ROLE $POSTGRES_USER IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO stryker_app;
ALTER DEFAULT PRIVILEGES FOR ROLE $POSTGRES_USER IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO stryker_app;
SQL

echo "[init] papel stryker_app criado sem superusuário e sem poder de DDL."
