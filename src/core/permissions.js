"use strict";
/* ============================================================
   PERMISSÕES
   Uma tabela só, verificada no servidor. Nenhum botão escondido
   no painel conta como permissão.

   Os perfis vieram de quem realmente mexe num negócio de
   instalação e suporte técnico:

   proprietario — o dono. Tudo, inclusive usuários e segurança.
   atendente    — responde contato, muda horário e publica. Não
                  mexe em preço de plano nem em usuário.
   tecnico      — o instalador em campo. Vê os contatos que
                  chegaram e o horário. Não publica.
   visualizacao — vê e não altera. Contador, sócio, consultor.
============================================================ */

/* Cada permissão é "recurso.acao". Curtas de propósito: uma lista
   que ninguém consegue ler não é revisada por ninguém. */
const PERMISSOES = {
  proprietario: ["*"],

  atendente: [
    "painel.ver",
    "conteudo.ler", "conteudo.escrever",
    "horario.ler", "horario.escrever",
    "publicar.executar", "publicar.reverter",
    "contatos.ler",
    "metricas.ler",
    "auditoria.ler"
  ],

  tecnico: [
    "painel.ver",
    "conteudo.ler",
    "horario.ler",
    "contatos.ler"
  ],

  visualizacao: [
    "painel.ver",
    "conteudo.ler",
    "horario.ler",
    "metricas.ler"
  ]
};

const PERFIS = Object.keys(PERMISSOES);

const DESCRICAO_PERFIL = {
  proprietario: "Acesso total, incluindo usuários, segurança e exclusões.",
  atendente: "Edita o conteúdo do site, o horário e publica. Não mexe em usuários.",
  tecnico: "Consulta os contatos recebidos e o horário. Não altera o site.",
  visualizacao: "Só consulta. Não altera nada."
};

/* Ações que exigem confirmar o 2FA (ou a senha) de novo, mesmo com
   a sessão aberta. A lista é curta por escolha: pedir código a
   cada clique treina o usuário a digitar sem ler. */
const EXIGEM_2FA_NOVAMENTE = new Set([
  "usuarios.criar",
  "usuarios.perfil.alterar",
  "usuarios.senha.redefinir",
  "seguranca.alterar",
  "integracao.credenciais.alterar"
]);

function permissoesDe(perfil) {
  return PERMISSOES[perfil] || PERMISSOES.visualizacao;
}

function pode(perfil, permissao) {
  const p = permissoesDe(perfil);
  return p.indexOf("*") >= 0 || p.indexOf(permissao) >= 0;
}

/* Expande "*" para a lista real, para o painel saber o que
   desenhar. O painel usa isso só para esconder o que não serve —
   a decisão continua sendo tomada no servidor. */
function permissoesExpandidas(perfil) {
  const p = permissoesDe(perfil);
  if (p.indexOf("*") < 0) return p.slice();
  const todas = new Set();
  for (const perf of PERFIS) {
    for (const perm of PERMISSOES[perf]) if (perm !== "*") todas.add(perm);
  }
  for (const extra of ["usuarios.ler", "usuarios.escrever", "seguranca.escrever", "auditoria.exportar"]) {
    todas.add(extra);
  }
  return [...todas].sort();
}

module.exports = {
  PERMISSOES, PERFIS, DESCRICAO_PERFIL, EXIGEM_2FA_NOVAMENTE,
  permissoesDe, pode, permissoesExpandidas
};
