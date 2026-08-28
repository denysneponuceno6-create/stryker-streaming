"use strict";
/* ============================================================
   CONTEÚDO DO SITE

   Problema que resolve: hoje o número do WhatsApp aparece em seis
   lugares do HTML — cabeçalho, menu, hero, planos, contato,
   rodapé e botão flutuante. Trocar de número significa achar
   todos, editar todos e subir arquivo. Um esquecido é uma
   conversa perdida, e ninguém descobre porque o link continua
   funcionando: só leva para o número antigo.

   Entidade: site_settings. API: /api/conteudo.
   Permissão: conteudo.escrever.
   Público: sai no snapshot publicado, nunca direto do banco.
============================================================ */
const db = require("../db/pool");
const v = require("../core/validate");
const auditoria = require("../core/audit");
const { ErroHttp } = require("../core/http");
const c = require("./_comum");

/* Como cada tipo é validado. A tabela guarda o tipo; aqui mora o
   que fazer com ele. Campo novo no banco funciona sem tocar em
   código — desde que use um destes tipos. */
const VALIDADORES = {
  texto: (valor, campo) => v.texto(valor, { max: 200, campo, obrigatorio: false }),
  texto_longo: (valor, campo) => v.textoLongo(valor, { max: 2000, campo, obrigatorio: false }),
  email: (valor, campo) => (valor ? v.email(valor, { campo }) : ""),
  url: (valor, campo) => (valor ? v.url(valor, { campo }) : ""),

  /* O WhatsApp é o campo mais importante da página inteira e o
     mais fácil de errar. Aceitamos como a pessoa digita — com
     parênteses, traço, espaço — e guardamos só dígitos. */
  telefone: (valor, campo) => {
    if (!valor) return "";
    const digitos = String(valor).replace(/\D/g, "");
    if (digitos.length < 10 || digitos.length > 15) {
      throw new ErroHttp(400, campo + ": informe DDI, DDD e número. Ex.: 5563999990000");
    }
    /* Erro clássico: colar (63) 99999-0000 e esquecer o 55. O link
       do wa.me abre uma conversa com um número dos Estados Unidos
       e ninguém entende por que ninguém responde. */
    if (digitos.length <= 11) {
      throw new ErroHttp(400,
        campo + ": faltou o código do país. Comece com 55 — ex.: 55" + digitos);
    }
    return digitos;
  },

  cnpj: (valor, campo) => {
    if (!valor) return "";
    const d = String(valor).replace(/\D/g, "");
    if (d.length !== 14) throw new ErroHttp(400, campo + ": o CNPJ tem 14 dígitos");
    return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  }
};

async function listar() {
  return db.todos(
    "SELECT chave, valor, tipo, rotulo, ajuda, ordem, atualizado_em, atualizado_por " +
    "FROM site_settings ORDER BY ordem, chave");
}

/* Mapa chave → valor, que é a forma que o snapshot e o site usam. */
async function mapa() {
  const linhas = await db.todos("SELECT chave, valor FROM site_settings");
  const saida = {};
  for (const l of linhas) if (l.valor !== "") saida[l.chave] = l.valor;
  return saida;
}

/* Recebe { chave: valor, … } e grava só o que existe na tabela.
   Chave desconhecida é recusada em vez de ignorada em silêncio:
   ignorar faz o painel parecer que salvou algo que sumiu. */
async function salvar(dados, ctx) {
  if (!dados || typeof dados !== "object") throw new ErroHttp(400, "nada para salvar");

  const atuais = await listar();
  const porChave = new Map(atuais.map(l => [l.chave, l]));
  const alteracoes = [];

  for (const chave of Object.keys(dados)) {
    const def = porChave.get(chave);
    if (!def) throw new ErroHttp(400, "campo desconhecido: " + chave);

    const validar = VALIDADORES[def.tipo] || VALIDADORES.texto;
    const limpo = validar(dados[chave], def.rotulo || chave);
    if (String(limpo) === String(def.valor)) continue;      // nada mudou
    alteracoes.push({ chave, de: def.valor, para: limpo, rotulo: def.rotulo });
  }

  if (!alteracoes.length) return { alterados: 0, itens: await listar() };

  await db.transacao(async (cli) => {
    for (const a of alteracoes) {
      await cli.query(
        `UPDATE site_settings SET valor = $2, atualizado_em = now(), atualizado_por = $3
          WHERE chave = $1`,
        [a.chave, a.para, c.quem(ctx)]);
    }
  });

  /* Um registro por campo, não um só com tudo dentro: quando
     alguém perguntar "quando o telefone mudou?", a resposta
     precisa ser uma busca por 'telefone', não a leitura de um
     JSON grande. */
  for (const a of alteracoes) {
    await auditoria.registrar(ctx, {
      acao: "conteudo." + a.chave + ".alterado",
      recurso: "site_settings", recursoId: a.chave,
      descricao: c.quem(ctx) + " alterou " + (a.rotulo || a.chave),
      antes: { valor: a.de }, depois: { valor: a.para }
    });
  }

  return { alterados: alteracoes.length, itens: await listar() };
}

/* O que falta preencher antes de publicar. O painel usa isto para
   avisar antes, e não depois de o site já estar no ar com
   "[(00) 00000-0000]" no rodapé. */
async function pendencias() {
  const m = await mapa();
  const faltando = [];
  if (!m.whatsapp) faltando.push("o número do WhatsApp");
  if (!m.telefone_exibicao) faltando.push("o telefone como aparece na página");
  if (!m.email) faltando.push("o e-mail de contato");
  if (!m.area_atendimento) faltando.push("a área de atendimento");
  return faltando;
}

module.exports = { listar, mapa, salvar, pendencias, VALIDADORES };
