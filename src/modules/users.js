"use strict";
/* ============================================================
   USUÁRIOS DO PAINEL

   Poucos usuários, muito poder: quem entra aqui muda o telefone
   que aparece para todo visitante. Por isso criar usuário, trocar
   perfil e redefinir senha exigem confirmação forte (2FA ou senha
   de novo), mesmo com a sessão aberta.

   Entidade: users. API: /api/usuarios.
   Permissão: usuarios.ler / usuarios.escrever.
============================================================ */
const db = require("../db/pool");
const v = require("../core/validate");
const auth = require("../core/auth");
const perm = require("../core/permissions");
const auditoria = require("../core/audit");
const { ErroHttp } = require("../core/http");
const c = require("./_comum");

const CAMPOS_PUBLICOS = `id, usuario, nome, email, perfil, ativo, totp_ativo,
                         ultimo_login, criado_em`;

async function listar() {
  return db.todos(`SELECT ${CAMPOS_PUBLICOS} FROM users ORDER BY usuario`);
}

async function criar(corpo, ctx) {
  const usuario = v.texto(corpo.usuario, { max: 40, min: 3, campo: "o usuário", obrigatorio: true })
    .toLowerCase().replace(/[^a-z0-9._-]/g, "");
  if (usuario.length < 3) throw new ErroHttp(400, "o usuário precisa de ao menos 3 caracteres");

  const nome = v.texto(corpo.nome, { max: 80, campo: "o nome", obrigatorio: true });
  const email = v.email(corpo.email);
  const perfil = v.opcao(corpo.perfil, perm.PERFIS, { campo: "o perfil" });

  /* Senha sorteada, mostrada uma vez. Deixar o criador escolher a
     senha do outro é o caminho mais curto para "123456" e para
     duas pessoas sabendo a mesma senha. */
  const senha = require("crypto").randomBytes(9).toString("base64url");

  const jaExiste = await db.um("SELECT id FROM users WHERE usuario = $1", [usuario]);
  if (jaExiste) throw new ErroHttp(409, "já existe um usuário com esse nome de acesso");

  const linha = await db.um(
    `INSERT INTO users (usuario, nome, email, senha_hash, perfil)
     VALUES ($1,$2,$3,$4,$5) RETURNING ${CAMPOS_PUBLICOS}`,
    [usuario, nome, email, await auth.hashSenha(senha), perfil]);

  await auditoria.registrar(ctx, {
    acao: "usuario.criado", recurso: "users", recursoId: linha.id,
    descricao: c.quem(ctx) + " criou o usuário " + usuario + " com perfil " + perfil,
    depois: { usuario, perfil }
  });

  /* A senha volta uma única vez, na resposta desta chamada. Não é
     guardada em lugar nenhum além do hash. */
  return { usuario: linha, senha_temporaria: senha };
}

async function alterar(id, corpo, ctx) {
  const alvo = await db.um("SELECT * FROM users WHERE id = $1", [id]);
  if (!alvo) throw new ErroHttp(404, "usuário não encontrado");

  const mudancas = {};
  if (corpo.nome !== undefined) mudancas.nome = v.texto(corpo.nome, { max: 80, campo: "o nome" });
  if (corpo.email !== undefined) mudancas.email = v.email(corpo.email);
  if (corpo.perfil !== undefined) mudancas.perfil = v.opcao(corpo.perfil, perm.PERFIS, { campo: "o perfil" });
  if (corpo.ativo !== undefined) mudancas.ativo = v.booleano(corpo.ativo, true);

  /* Duas travas que evitam o sistema ficar sem dono:
     ninguém rebaixa a si mesmo, e o último proprietário ativo não
     pode ser desligado nem trocado de perfil. */
  if (String(alvo.id) === String(ctx.sessao.userId) &&
      (mudancas.perfil !== undefined || mudancas.ativo === false)) {
    throw new ErroHttp(400, "você não pode alterar o próprio perfil nem se desativar");
  }
  if (alvo.perfil === "proprietario" &&
      (mudancas.perfil !== undefined || mudancas.ativo === false)) {
    const outros = await db.um(
      "SELECT count(*)::int AS n FROM users WHERE perfil='proprietario' AND ativo AND id <> $1", [id]);
    if (!outros.n) throw new ErroHttp(400, "este é o último proprietário ativo do sistema");
  }

  const upd = c.montarUpdate("users", id, mudancas, CAMPOS_PUBLICOS);
  if (!upd) return alvo;
  const novo = await db.um(upd.sql, upd.params);

  /* Trocar perfil ou desativar precisa derrubar as sessões: senão
     a permissão antiga continua valendo até o cookie expirar. */
  if (mudancas.perfil !== undefined || mudancas.ativo === false) {
    await auth.revogarTodasDoUsuario(id);
  }

  const dif = auditoria.diferenca(alvo, novo, ["nome", "email", "perfil", "ativo"]);
  if (dif.houve) {
    await auditoria.registrar(ctx, {
      acao: "usuario.alterado", recurso: "users", recursoId: id,
      descricao: c.quem(ctx) + " alterou " + dif.campos.join(", ") + " de " + alvo.usuario,
      antes: dif.de, depois: dif.para
    });
  }
  return novo;
}

async function redefinirSenha(id, ctx) {
  const alvo = await db.um("SELECT id, usuario FROM users WHERE id = $1", [id]);
  if (!alvo) throw new ErroHttp(404, "usuário não encontrado");

  const senha = require("crypto").randomBytes(9).toString("base64url");
  await db.query(
    "UPDATE users SET senha_hash = $2, senha_alterada_em = now() WHERE id = $1",
    [id, await auth.hashSenha(senha)]);
  await auth.revogarTodasDoUsuario(id);

  await auditoria.registrar(ctx, {
    acao: "usuario.senha.redefinida", recurso: "users", recursoId: id,
    descricao: c.quem(ctx) + " redefiniu a senha de " + alvo.usuario
  });
  return { usuario: alvo.usuario, senha_temporaria: senha };
}

async function trocarPropriaSenha(corpo, ctx) {
  const atual = String(corpo.senha_atual || "");
  const nova = String(corpo.senha_nova || "");
  const u = await db.um("SELECT id, senha_hash FROM users WHERE id = $1", [ctx.sessao.userId]);
  if (!u || !(await auth.conferirSenha(atual, u.senha_hash))) {
    throw new ErroHttp(403, "a senha atual está incorreta");
  }
  const problema = auth.forcaSenha(nova);
  if (problema) throw new ErroHttp(400, problema);

  await db.query(
    "UPDATE users SET senha_hash = $2, senha_alterada_em = now() WHERE id = $1",
    [u.id, await auth.hashSenha(nova)]);
  /* Derruba as outras sessões, não a atual: trocar senha porque
     desconfia de acesso indevido só serve se expulsar o outro. */
  await auth.revogarTodasDoUsuario(u.id, ctx.sessao.sessaoId);

  await auditoria.registrar(ctx, {
    acao: "usuario.senha.alterada", recurso: "users", recursoId: u.id,
    descricao: c.quem(ctx) + " alterou a própria senha"
  });
  return { ok: true };
}

async function excluir(id, ctx) {
  const alvo = await db.um("SELECT id, usuario, perfil FROM users WHERE id = $1", [id]);
  if (!alvo) throw new ErroHttp(404, "usuário não encontrado");
  if (String(alvo.id) === String(ctx.sessao.userId)) {
    throw new ErroHttp(400, "você não pode excluir a si mesmo");
  }
  if (alvo.perfil === "proprietario") {
    const outros = await db.um(
      "SELECT count(*)::int AS n FROM users WHERE perfil='proprietario' AND ativo AND id <> $1", [id]);
    if (!outros.n) throw new ErroHttp(400, "este é o último proprietário ativo do sistema");
  }

  await db.query("DELETE FROM users WHERE id = $1", [id]);
  await auditoria.registrar(ctx, {
    acao: "usuario.excluido", recurso: "users", recursoId: id,
    descricao: c.quem(ctx) + " excluiu o usuário " + alvo.usuario,
    antes: { usuario: alvo.usuario, perfil: alvo.perfil }
  });
  return { ok: true };
}

module.exports = {
  listar, criar, alterar, redefinirSenha, trocarPropriaSenha, excluir
};
