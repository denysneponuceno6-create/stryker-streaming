"use strict";
/* ============================================================
   MIGRAÇÕES
   Roda os .sql de migrations/ em ordem, uma vez cada.
   Usa advisory lock: se o Render subir duas instâncias ao mesmo
   tempo, só uma aplica — a outra espera e segue.
============================================================ */
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const config = require("../config");
const db = require("./pool");

/* As migrações usam uma conexão própria, com poder de alterar
   schema. A conexão da aplicação não tem esse poder de propósito:
   um bug de injeção no caminho de requisição não deve conseguir
   um DROP TABLE, e o papel da aplicação também não pode ignorar
   RLS. Quando as duas URLs são iguais (desenvolvimento), isto
   vira uma conexão a mais e nada muda. */
let poolAdmin = null;
function admin() {
  if (!config.databaseUrlAdmin || config.databaseUrlAdmin === config.databaseUrl) return null;
  if (!poolAdmin) {
    poolAdmin = new Pool({
      connectionString: config.databaseUrlAdmin,
      options: "-c search_path=" + config.dbSchema + ",public",
      max: 2,
      ssl: config.dbSsl ? { rejectUnauthorized: false } : false
    });
  }
  return poolAdmin;
}

/* Executa numa conexão administrativa quando existir; senão, na
   normal. Mantém a assinatura que o resto do arquivo já usava. */
const sql = {
  async query(texto, params) {
    const p = admin();
    return p ? p.query(texto, params) : db.query(texto, params);
  },
  async todos(texto, params) { return (await sql.query(texto, params)).rows; },
  async transacao(fn) {
    const p = admin();
    if (!p) return db.transacao(fn);
    const cliente = await p.connect();
    try {
      await cliente.query("BEGIN");
      const r = await fn(cliente);
      await cliente.query("COMMIT");
      return r;
    } catch (e) {
      try { await cliente.query("ROLLBACK"); } catch (_) { /* já morreu */ }
      throw e;
    } finally { cliente.release(); }
  },
  async fechar() { if (poolAdmin) { await poolAdmin.end(); poolAdmin = null; } }
};

const DIR = path.join(__dirname, "migrations");
const LOCK_ID = 728411; /* número arbitrário, só precisa ser estável */

/* A tabela de controle tem nome próprio, e não `schema_migrations`.
   Motivo concreto: `schema_migrations` é o nome que Rails, Knex,
   Flyway e vários outros usam — com colunas diferentes. Num banco
   compartilhado, o CREATE TABLE IF NOT EXISTS não faz nada (a
   tabela já existe), e o SELECT seguinte morre com "column
   versao does not exist", que não diz nada a quem está lendo o
   log do deploy às 5 da manhã. */
const TABELA_CONTROLE = "stryker_migrations";

async function garantirTabelaControle() {
  await sql.query('CREATE SCHEMA IF NOT EXISTS "' + config.dbSchema + '"');

  await sql.query(`
    CREATE TABLE IF NOT EXISTS ${TABELA_CONTROLE} (
      versao     text PRIMARY KEY,
      aplicada_em timestamptz NOT NULL DEFAULT now(),
      duracao_ms integer
    )`);

  /* Se a tabela já existia com outro formato, o CREATE acima não
     fez nada e o erro só apareceria três linhas adiante, sem
     contexto. Melhor conferir aqui e dizer o que houve. */
  const col = await sql.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = $1 AND table_name = $2 AND column_name = 'versao'`,
    [config.dbSchema, TABELA_CONTROLE]);
  if (!col.rows.length) {
    throw new Error(
      'a tabela "' + config.dbSchema + "." + TABELA_CONTROLE + '" já existe neste banco ' +
      "com outro formato (sem a coluna 'versao'). Provavelmente é de outra aplicação. " +
      "Use um banco só para este projeto, ou defina DB_SCHEMA=stryker para isolá-lo.");
  }
}

/* Antes de aplicar qualquer coisa: as tabelas que as migrações
   vão criar já existem neste schema com outro formato? Se
   existirem, o CREATE TABLE IF NOT EXISTS passa batido e a falha
   aparece depois, no primeiro índice ou no primeiro INSERT — com
   uma mensagem que não ajuda ninguém. */
const TABELAS_ESPERADAS = [
  ["users", "senha_hash"],
  ["site_settings", "chave"],
  ["site_publications", "versao"],
  ["site_events", "tipo"],
  ["business_hours", "abre"]
];

async function conferirColisoes() {
  const conflitos = [];
  for (const [tabela, coluna] of TABELAS_ESPERADAS) {
    const existe = await sql.query(
      `SELECT 1 FROM information_schema.tables
        WHERE table_schema = $1 AND table_name = $2`, [config.dbSchema, tabela]);
    if (!existe.rows.length) continue;
    const temColuna = await sql.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = $2 AND column_name = $3`,
      [config.dbSchema, tabela, coluna]);
    if (!temColuna.rows.length) conflitos.push(tabela + " (sem a coluna '" + coluna + "')");
  }
  if (conflitos.length) {
    throw new Error(
      "este banco já tem tabelas de outra aplicação com os mesmos nomes: " +
      conflitos.join(", ") + ". " +
      "Duas saídas: use um banco dedicado a este projeto, ou defina " +
      "DB_SCHEMA=stryker para o projeto viver num schema próprio.");
  }
}

function arquivos() {
  if (!fs.existsSync(DIR)) return [];
  return fs.readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();
}

async function rodar({ silencioso } = {}) {
  const log = silencioso ? () => {} : console.log;
  await sql.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    await garantirTabelaControle();
    await conferirColisoes();
    const jaFeitas = new Set(
      (await sql.todos(`SELECT versao FROM ${TABELA_CONTROLE}`)).map(r => r.versao)
    );
    const pendentes = arquivos().filter(f => !jaFeitas.has(f));
    if (!pendentes.length) { log("[db] schema em dia."); return []; }

    for (const arq of pendentes) {
      const conteudo = fs.readFileSync(path.join(DIR, arq), "utf8");
      const t0 = Date.now();
      /* Cada migração é uma transação: ou entra inteira, ou não entra. */
      await sql.transacao(async (c) => {
        await c.query(conteudo);
        await c.query(
          `INSERT INTO ${TABELA_CONTROLE} (versao, duracao_ms) VALUES ($1,$2)`,
          [arq, Date.now() - t0]
        );
      });
      log("[db] migração aplicada: " + arq + " (" + (Date.now() - t0) + "ms)");
    }
    return pendentes;
  } finally {
    await sql.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

async function status() {
  await garantirTabelaControle();
  const feitas = await sql.todos(
    `SELECT versao, aplicada_em FROM ${TABELA_CONTROLE} ORDER BY versao`);
  const todas = arquivos();
  const set = new Set(feitas.map(f => f.versao));
  return { aplicadas: feitas, pendentes: todas.filter(t => !set.has(t)) };
}

if (require.main === module) {
  rodar()
    .then(() => sql.fechar())
    .then(() => db.fechar())
    .then(() => process.exit(0))
    .catch(e => { console.error("[db] falha na migração:", e.message); process.exit(1); });
}

module.exports = { rodar, status, fecharAdmin: sql.fechar };
