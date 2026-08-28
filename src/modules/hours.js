"use strict";
/* ============================================================
   HORÁRIO DE ATENDIMENTO

   Problema que resolve: o visitante abre a página às 22h e
   precisa saber se ainda adianta chamar. "Seg a Sex, 00h às 00h"
   escrito à mão no HTML está errado o tempo todo — e, pior,
   parece certo.

   Entidade: business_hours. API: /api/horarios.
   Permissão: horario.escrever.
   Público: as faixas cruas. O cálculo de "atendendo agora"
   acontece no navegador, com o relógio de quem está lendo. É o
   que mantém a frase certa mesmo com o JSON vindo de um cache de
   uma hora atrás.
============================================================ */
const db = require("../db/pool");
const v = require("../core/validate");
const auditoria = require("../core/audit");
const { ErroHttp } = require("../core/http");
const c = require("./_comum");

const NOMES = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

async function listar() {
  return db.todos("SELECT id, dia, to_char(abre,'HH24:MI') AS abre, " +
                  "to_char(fecha,'HH24:MI') AS fecha, ativo " +
                  "FROM business_hours ORDER BY dia, abre");
}

/* Recebe a semana inteira e substitui. Editar faixa por faixa
   daria um id por linha na tela para ganhar nada: a semana toda
   cabe numa tela só. */
async function substituir(faixas, ctx) {
  const bruta = Array.isArray(faixas) ? faixas.slice(0, 30) : [];
  const limpas = bruta.map(f => ({
    dia: v.inteiro(f.dia, { min: 0, max: 6, campo: "o dia" }),
    abre: v.hora(f.abre, { campo: "o horário de abertura", padrao: "08:00" }),
    fecha: v.hora(f.fecha, { campo: "o horário de fechamento", padrao: "18:00" }),
    ativo: v.booleano(f.ativo, true)
  }));

  /* Faixa que fecha antes de abrir é legítima: 18:00–02:00 vira o
     dia. O que não pode é abrir e fechar no mesmo minuto. */
  for (const f of limpas) {
    if (f.abre === f.fecha) {
      throw new ErroHttp(400,
        "em " + NOMES[f.dia] + ", o horário de abertura e o de fechamento estão iguais");
    }
  }

  await db.transacao(async (cli) => {
    await cli.query("DELETE FROM business_hours");
    for (const f of limpas) {
      await cli.query(
        "INSERT INTO business_hours (dia, abre, fecha, ativo) VALUES ($1,$2,$3,$4)",
        [f.dia, f.abre, f.fecha, f.ativo]);
    }
  });

  await auditoria.registrar(ctx, {
    acao: "horario.alterado", recurso: "business_hours",
    descricao: c.quem(ctx) + " alterou o horário de atendimento",
    depois: { faixas: limpas.length }
  });
  return listar();
}

/* Mesmo cálculo que o site faz no navegador. Fica aqui para o
   painel poder mostrar "vocês estão atendendo agora" sem depender
   do JavaScript da página pública. */
function minutos(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
}

function estadoAgora(faixas, agora) {
  const d = agora || new Date();
  const dia = d.getDay();
  const min = d.getHours() * 60 + d.getMinutes();
  const ativas = (faixas || []).filter(f => f.ativo);

  for (const f of ativas) {
    const abre = minutos(f.abre), fecha = minutos(f.fecha);
    const viraDia = fecha <= abre;
    if (f.dia === dia && (viraDia ? min >= abre : (min >= abre && min < fecha))) {
      return { atendendo: true, fecha_as: f.fecha, faixa: f };
    }
    /* Faixa de ontem que atravessou a meia-noite. */
    const ontem = (dia + 6) % 7;
    if (f.dia === ontem && viraDia && min < fecha) {
      return { atendendo: true, fecha_as: f.fecha, faixa: f };
    }
  }

  /* Fora do horário: procura a próxima abertura, até 7 dias à frente. */
  for (let i = 0; i < 8; i++) {
    const alvo = (dia + i) % 7;
    const doDia = ativas.filter(f => f.dia === alvo).sort((a, b) => minutos(a.abre) - minutos(b.abre));
    for (const f of doDia) {
      if (i > 0 || minutos(f.abre) > min) {
        return {
          atendendo: false,
          abre_as: f.abre,
          abre_em: i === 0 ? "hoje" : (i === 1 ? "amanhã" : NOMES[alvo]),
          faixa: f
        };
      }
    }
  }
  return { atendendo: false, abre_as: null, abre_em: null, faixa: null };
}

module.exports = { NOMES, listar, substituir, estadoAgora, minutos };
