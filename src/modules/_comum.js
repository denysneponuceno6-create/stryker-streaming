"use strict";
/* ============================================================
   HELPERS COMPARTILHADOS DOS MÓDULOS

   O projeto de origem tinha mais coisa aqui — slug único,
   `exigirDoTenant`, limite por plano — porque lá cada consulta
   precisava provar de qual empresa era a linha. Com um negócio
   só, o que sobrou é o que de fato se repetia: montar UPDATE
   parcial e assinar a auditoria.
============================================================ */

/* Monta "campo = $n" só para o que veio no corpo. Retorna null
   quando não há nada a alterar, para o chamador poder sair cedo. */
function montarUpdate(tabela, id, dados, retorno) {
  const campos = Object.keys(dados);
  if (!campos.length) return null;
  const sets = campos.map((c, i) => c + " = $" + (i + 2));
  return {
    sql: `UPDATE ${tabela} SET ${sets.join(", ")}, atualizado_em = now()
           WHERE id = $1 RETURNING ${retorno || "*"}`,
    params: [id, ...campos.map(c => dados[c])]
  };
}

/* Frase curta de auditoria, sempre no mesmo formato. */
function quem(ctx) {
  return (ctx && ctx.sessao && ctx.sessao.usuario) || "sistema";
}

module.exports = { montarUpdate, quem };
