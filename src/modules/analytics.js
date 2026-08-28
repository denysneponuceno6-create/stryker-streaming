"use strict";
/* ============================================================
   MEDIÇÃO

   Uma pergunta só: de qual ponto da página sai contato. Isso
   decide onde colocar o próximo botão e se o botão flutuante
   está pagando o espaço que ocupa.

   O que NÃO é guardado, de propósito: IP, cookie, identificador
   de pessoa, impressão digital de navegador. Nada disso responde
   à pergunta acima, e dado pessoal que não se usa é só risco —
   de vazamento, de LGPD e de ter que explicar depois.

   Entidade: site_events. API: /api/publico/evento (escrita, sem
   sessão) e /api/metricas (leitura, com sessão).
============================================================ */
const db = require("../db/pool");
const v = require("../core/validate");

const TIPOS = ["clique_whatsapp", "clique_email", "visita"];

/* Lista fechada de origens. Sem isso, qualquer um pode encher a
   tabela com strings arbitrárias de 200 caracteres — e a métrica
   vira lixo antes de virar problema de espaço. */
const ORIGENS = new Set([
  "topo", "menu", "flutuante", "rodape", "pagina",
  "sobre", "servicos", "processo", "beneficios", "planos", "parcerias", "faq", "contato"
]);

async function registrar(dados, req) {
  const tipo = v.opcao(dados.tipo, TIPOS, { campo: "o tipo de evento" });
  const bruta = String(dados.origem || "pagina").slice(0, 40);
  const origem = ORIGENS.has(bruta) ? bruta : "pagina";

  /* Só o domínio de quem referenciou, nunca a URL inteira: a query
     string de um anúncio costuma trazer dado de pessoa junto. */
  let referencia = null;
  const ref = req && req.headers.referer;
  if (ref) { try { referencia = new URL(ref).hostname.slice(0, 120); } catch (e) { /* ignora */ } }

  await db.query(
    "INSERT INTO site_events (tipo, origem, referencia) VALUES ($1,$2,$3)",
    [tipo, origem, referencia]);
}

/* Resumo dos últimos N dias, para a tela inicial do painel. */
async function resumo(dias) {
  const janela = Math.min(365, Math.max(1, dias || 30));

  const porOrigem = await db.todos(
    `SELECT origem, tipo, count(*)::int AS total
       FROM site_events
      WHERE ocorrido_em >= now() - ($1 || ' days')::interval
      GROUP BY origem, tipo
      ORDER BY total DESC`, [janela]);

  const porDia = await db.todos(
    `SELECT date_trunc('day', ocorrido_em)::date AS dia, count(*)::int AS total
       FROM site_events
      WHERE ocorrido_em >= now() - ($1 || ' days')::interval
        AND tipo <> 'visita'
      GROUP BY 1 ORDER BY 1`, [janela]);

  const totais = await db.um(
    `SELECT count(*) FILTER (WHERE tipo = 'clique_whatsapp')::int AS whatsapp,
            count(*) FILTER (WHERE tipo = 'clique_email')::int     AS email
       FROM site_events
      WHERE ocorrido_em >= now() - ($1 || ' days')::interval`, [janela]);

  return { dias: janela, totais, por_origem: porOrigem, por_dia: porDia };
}

/* Retenção: evento velho não responde nada e ocupa espaço.
   Chamado pelo mesmo cron do backup. */
async function limparAntigos(dias) {
  const r = await db.query(
    "DELETE FROM site_events WHERE ocorrido_em < now() - ($1 || ' days')::interval",
    [Math.max(30, dias || 180)]);
  return r.rowCount;
}

module.exports = { TIPOS, ORIGENS, registrar, resumo, limparAntigos };
