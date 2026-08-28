"use strict";
/* ============================================================
   ACESSO AO BANCO

   Uma única porta de entrada. Todo SQL do sistema passa por aqui,
   sempre com parâmetros ($1, $2…) — nunca concatenando string.

   DIFERENÇA EM RELAÇÃO AO PROJETO DE ORIGEM
   Lá, este arquivo era o centro do isolamento multi-empresa:
   `comTenant()` fixava `app.current_tenant` na conexão e o Row
   Level Security do Postgres recusava linha de outra empresa.
   Aqui existe UM negócio, então não há de quem isolar — e RLS sem
   uma segunda empresa no banco é cerimônia, não segurança.

   O que ficou de propósito: o AsyncLocalStorage que amarra a
   transação da requisição. É ele que faz `db.query` dentro de
   `db.transacao` usar a mesma conexão sem que o módulo precise
   receber o cliente por parâmetro. Se um dia o sistema virar
   multi-empresa (vender o mesmo site para outras assistências),
   `comTenant` volta neste arquivo e em mais nenhum outro.
============================================================ */
const { Pool, types } = require("pg");
const { AsyncLocalStorage } = require("async_hooks");
const config = require("../config");

/* numeric (OID 1700) volta como string por padrão no driver. */
types.setTypeParser(1700, v => (v === null ? null : parseFloat(v)));
/* int8 (OID 20): ids cabem folgadamente em Number aqui. */
types.setTypeParser(20, v => (v === null ? null : parseInt(v, 10)));

const escopo = new AsyncLocalStorage();
let pool = null;

function conectar() {
  if (pool) return pool;
  if (!config.databaseUrl) {
    throw new Error(
      "DATABASE_URL não definido. O sistema não sobe sem banco — " +
      "o conteúdo do site não mora mais no HTML."
    );
  }
  pool = new Pool({
    connectionString: config.databaseUrl,
    /* O schema vai como parâmetro de conexão, e não como um
       `SET search_path` depois de conectar: o driver avisa (e a
       partir do pg@9 recusa) uma query disparada enquanto a
       conexão ainda está sendo entregue. Assim o Postgres já
       aceita a conexão apontando para o lugar certo, sem
       nenhuma ida e volta extra. */
    options: "-c search_path=" + config.dbSchema + ",public",
    max: config.dbPoolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: config.statementTimeoutMs,
    ssl: config.dbSsl ? { rejectUnauthorized: false } : false
  });
  pool.on("error", (err) => {
    /* Erro em conexão ociosa não pode derrubar o processo. */
    console.error("[db] erro no pool:", err.message);
  });

  /* Toda conexão nova nasce apontando para o schema do projeto.
     No pool isso precisa ser feito no evento `connect`, e não uma
     vez só: cada conexão tem o próprio search_path, e uma conexão
     criada depois do arranque não teria herdado nada. */
  return pool;
}

function clienteAtual() {
  const st = escopo.getStore();
  return st && st.cliente ? st.cliente : null;
}

async function query(texto, params) {
  const c = clienteAtual();
  if (c) return c.query(texto, params);
  return conectar().query(texto, params);
}

async function um(texto, params) {
  const r = await query(texto, params);
  return r.rows[0] || null;
}

async function todos(texto, params) {
  const r = await query(texto, params);
  return r.rows;
}

/* Transação com rollback automático se o callback lançar.
   Se já existe transação no escopo, reaproveita o cliente: abrir
   uma segunda conexão quebraria a atomicidade que o chamador está
   esperando. */
async function transacao(fn) {
  const existente = clienteAtual();
  if (existente) return fn(existente);

  const cliente = await conectar().connect();
  try {
    await cliente.query("BEGIN");
    const r = await escopo.run({ cliente }, () => fn(cliente));
    await cliente.query("COMMIT");
    return r;
  } catch (e) {
    try { await cliente.query("ROLLBACK"); } catch (_) { /* conexão já morreu */ }
    throw e;
  } finally {
    cliente.release();
  }
}

async function fechar() {
  if (pool) { await pool.end(); pool = null; }
}

async function saudavel() {
  try {
    const r = await conectar().query("SELECT 1 AS ok");
    return r.rows[0].ok === 1;
  } catch (e) {
    return false;
  }
}

/* Estado do pool, para o health-check da infraestrutura. */
function estatisticas() {
  if (!pool) return { conectado: false };
  return {
    conectado: true,
    total: pool.totalCount,
    ociosas: pool.idleCount,
    esperando: pool.waitingCount
  };
}

module.exports = {
  conectar, query, um, todos, transacao,
  clienteAtual, fechar, saudavel, estatisticas
};
