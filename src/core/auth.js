"use strict";
/* ============================================================
   AUTENTICAÇÃO E SESSÃO

   Senha: PBKDF2-SHA256, 210k iterações, salt por usuário. O
   formato guardado carrega o algoritmo no prefixo, então trocar
   para Argon2id depois é possível sem migração destrutiva: basta
   instalar o pacote, e o re-hash acontece no próximo login bem
   sucedido (ver `precisaReHash`). Enquanto o pacote não existe,
   PBKDF2 segue valendo — e o sistema não mente sobre isso.

   2FA: TOTP (RFC 6238) implementado aqui, sem dependência.

   Sessão: id opaco no banco + assinatura HMAC no cookie. A
   assinatura evita ida ao banco com lixo. Expiração é dupla:
   absoluta (não importa o uso) e por inatividade.
============================================================ */
const crypto = require("crypto");
const db = require("../db/pool");
const config = require("../config");
const { ErroHttp, ipDe } = require("./http");
const seg = require("./security");
const perm = require("./permissions");

const ITERACOES = 210000;
const COOKIE_SESSAO = "sessao";

/* Argon2id se disponível. Não é dependência declarada: o sistema
   sobe sem ele. Se o operador instalar `argon2`, passa a ser usado
   automaticamente para senhas novas. */
let argon2 = null;
try { argon2 = require("argon2"); } catch (e) { argon2 = null; }

const ALGORITMO_PREFERIDO = argon2 ? "argon2id" : "pbkdf2";

/* ---------- senha ---------- */
async function hashSenha(senha) {
  if (argon2) {
    return argon2.hash(String(senha), {
      type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1
    });
  }
  const salt = crypto.randomBytes(16).toString("hex");
  const dk = crypto.pbkdf2Sync(String(senha), salt, ITERACOES, 32, "sha256");
  return "pbkdf2$" + ITERACOES + "$" + salt + "$" + dk.toString("hex");
}

async function conferirSenha(senha, guardado) {
  if (!guardado) return false;
  const g = String(guardado);
  if (g.startsWith("$argon2")) {
    if (!argon2) return false;             // hash argon2 num servidor sem o pacote
    try { return await argon2.verify(g, String(senha)); } catch (e) { return false; }
  }
  const p = g.split("$");
  if (p.length !== 4 || p[0] !== "pbkdf2") return false;
  const iter = parseInt(p[1], 10);
  if (!iter || iter < 1000) return false;
  let dk;
  try { dk = crypto.pbkdf2Sync(String(senha), p[2], iter, 32, "sha256"); }
  catch (e) { return false; }
  const esperado = Buffer.from(p[3], "hex");
  if (esperado.length !== dk.length) return false;
  return crypto.timingSafeEqual(esperado, dk);
}

/* Um hash antigo continua válido, mas é regravado no formato
   preferido assim que o usuário provar que sabe a senha. */
function precisaReHash(guardado) {
  if (!guardado) return true;
  if (ALGORITMO_PREFERIDO === "argon2id") return !String(guardado).startsWith("$argon2");
  return !String(guardado).startsWith("pbkdf2$" + ITERACOES + "$");
}

/* Palavras que, sozinhas, não viram senha só por ganharem números
   no fim. A checagem é sobre a parte alfabética inteira: "Lanche2026"
   cai, "LancheDoBairroBom26" passa. */
const PALAVRAS_FRACAS = new Set([
  "senha", "admin", "password", "qwerty", "abcd", "teste", "loja",
  "lanche", "lanchonete", "burger", "hamburguer", "fastfood",
  "administrador", "usuario", "gerente", "operador"
]);

function forcaSenha(senha) {
  const s = String(senha || "");
  if (s.length < 10) return "a senha precisa de pelo menos 10 caracteres";
  if (!/[a-zA-Z]/.test(s) || !/[0-9]/.test(s)) return "use letras e números";
  const soLetras = s.replace(/[^a-zA-Z]/g, "").toLowerCase();
  if (PALAVRAS_FRACAS.has(soLetras)) {
    return "senha previsível: '" + soLetras + "' com números no fim é a primeira coisa que se tenta";
  }
  if (/^(\d)\1+$/.test(s.replace(/\D/g, "")) && soLetras.length < 4) return "senha previsível demais";
  if (/^(0123|1234|2345|9876)/.test(s)) return "senha previsível demais";
  return null;
}

/* ---------- TOTP ---------- */
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function gerarSegredoTotp() {
  const bytes = crypto.randomBytes(20);
  let bits = "", saida = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  for (let i = 0; i + 5 <= bits.length; i += 5) saida += B32[parseInt(bits.slice(i, i + 5), 2)];
  return saida;
}

function base32ParaBuffer(s) {
  const limpo = String(s).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = "";
  for (const c of limpo) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function codigoTotp(segredo, contador) {
  const chave = base32ParaBuffer(segredo);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(contador / 0x100000000), 0);
  buf.writeUInt32BE(contador >>> 0, 4);
  const h = crypto.createHmac("sha1", chave).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 1000000).padStart(6, "0");
}

/* ±1 janela de 30s para tolerar relógio desalinhado no celular. */
function conferirTotp(segredo, codigo) {
  const alvo = String(codigo || "").replace(/\D/g, "");
  if (alvo.length !== 6) return false;
  const passo = Math.floor(Date.now() / 30000);
  for (let d = -1; d <= 1; d++) {
    const esperado = codigoTotp(segredo, passo + d);
    const a = Buffer.from(esperado), b = Buffer.from(alvo);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

function urlTotp(usuario, segredo, emissor) {
  const nome = (emissor || "FastFood Control Center").slice(0, 40);
  return "otpauth://totp/" + encodeURIComponent(nome + ":" + usuario) +
    "?secret=" + segredo + "&issuer=" + encodeURIComponent(nome) + "&digits=6&period=30";
}

/* ---------- bloqueio progressivo ----------
   Fica no banco, não na memória: é a defesa que precisa funcionar
   mesmo com várias instâncias e mesmo depois de um deploy. A espera
   dobra a cada faixa de falhas, com teto de 30 minutos. */
function esperaPorFalhas(n) {
  if (n < 3) return 0;
  const minutos = Math.min(30, Math.pow(2, n - 3));
  return minutos * 60 * 1000;
}

async function registrarFalhaLogin(usuario, ip) {
  const r = await db.um(
    `INSERT INTO login_attempts (chave, falhas, ultima_em)
     VALUES ($1, 1, now())
     ON CONFLICT (chave) DO UPDATE
       SET falhas = login_attempts.falhas + 1, ultima_em = now()
     RETURNING falhas`,
    [String(usuario || "?").toLowerCase() + "|" + ip]
  );
  return r ? r.falhas : 1;
}

async function limparFalhasLogin(usuario, ip) {
  await db.query("DELETE FROM login_attempts WHERE chave = $1",
    [String(usuario || "?").toLowerCase() + "|" + ip]);
}

async function checarBloqueio(usuario, ip) {
  const chave = String(usuario || "?").toLowerCase() + "|" + ip;
  const r = await db.um("SELECT falhas, ultima_em FROM login_attempts WHERE chave = $1", [chave]);
  if (!r) return;
  const espera = esperaPorFalhas(r.falhas);
  if (!espera) return;
  const restante = new Date(r.ultima_em).getTime() + espera - Date.now();
  if (restante > 0) {
    throw new ErroHttp(429,
      "muitas tentativas. Espere " + Math.ceil(restante / 60000) + " min antes de tentar de novo.",
      { retryAfter: Math.ceil(restante / 1000) });
  }
}

/* ---------- sessões ---------- */
function assinar(id) {
  return crypto.createHmac("sha256", config.sessionSecret).update(id).digest("base64url");
}

async function criarSessao(userId, req, { doisFatores = false } = {}) {
  const id = crypto.randomBytes(24).toString("base64url");
  const expira = new Date(Date.now() + config.sessaoHoras * 3600 * 1000);
  await db.query(
    `INSERT INTO sessions (id, user_id, expira_em, ip, user_agent, dois_fatores)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [id, userId, expira, ipDe(req),
     String(req.headers["user-agent"] || "").slice(0, 250), doisFatores]
  );
  return { token: id + "." + assinar(id), expira, id };
}

async function lerSessao(req) {
  const bruto = seg.lerCookie(req, COOKIE_SESSAO);
  if (!bruto || bruto.indexOf(".") < 0) return null;
  const i = bruto.lastIndexOf(".");
  const id = bruto.slice(0, i), sig = bruto.slice(i + 1);
  if (!id || !sig) return null;
  const esperado = assinar(id);
  const a = Buffer.from(sig), b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const linha = await db.um(
    `SELECT s.id, s.user_id, s.expira_em, s.revogada_em, s.ultimo_uso, s.dois_fatores,
            s.confirmado_2fa_em,
            u.usuario, u.nome, u.perfil, u.ativo, u.totp_ativo
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1`, [id]);
  if (!linha) return null;
  if (linha.revogada_em) return null;
  if (!linha.ativo) return null;
  if (new Date(linha.expira_em).getTime() < Date.now()) return null;

  /* Inatividade: sessão parada além do limite é tratada como morta
     e revogada, para não continuar aceitável se o cookie vazar. */
  const parada = Date.now() - new Date(linha.ultimo_uso).getTime();
  if (parada > config.sessaoInatividadeMin * 60000) {
    await revogarSessao(linha.id);
    return null;
  }

  /* Toca o último uso no máximo uma vez por minuto: sem isso cada
     request do painel vira uma escrita no banco. */
  db.query(
    "UPDATE sessions SET ultimo_uso = now() WHERE id = $1 AND ultimo_uso < now() - interval '1 minute'",
    [id]).catch(() => {});

  return {
    sessaoId: linha.id,
    userId: linha.user_id,
    usuario: linha.usuario,
    nome: linha.nome,
    perfil: linha.perfil,
    totpAtivo: linha.totp_ativo,
    doisFatores: linha.dois_fatores,
    confirmado2faEm: linha.confirmado_2fa_em,
    permissoes: perm.permissoesExpandidas(linha.perfil)
  };
}

async function revogarSessao(id) {
  await db.query("UPDATE sessions SET revogada_em = now() WHERE id = $1 AND revogada_em IS NULL", [id]);
}

async function revogarTodasDoUsuario(userId, exceto) {
  await db.query(
    `UPDATE sessions SET revogada_em = now()
      WHERE user_id = $1 AND revogada_em IS NULL AND ($2::text IS NULL OR id <> $2)`,
    [userId, exceto || null]);
}

async function limparSessoesVencidas() {
  const r = await db.query("DELETE FROM sessions WHERE expira_em < now() - interval '7 days'");
  return r.rowCount;
}

/* ---------- guardas ---------- */
function exigirLogin(ctx) {
  if (!ctx.sessao) throw new ErroHttp(401, "faça login para continuar");
  return ctx.sessao;
}

function exigirPermissao(ctx, permissao) {
  exigirLogin(ctx);
  if (!perm.pode(ctx.sessao.perfil, permissao)) {
    throw new ErroHttp(403, "seu perfil não tem permissão para fazer isso");
  }
  return ctx.sessao;
}

/* Confirmação adicional para ação crítica. Se o usuário tem 2FA
   ativo, exige um código recente ou um código novo no corpo. Se não
   tem 2FA, exige a senha — nunca deixa passar sem nada. */
async function exigirConfirmacaoForte(ctx, corpo, acao) {
  const s = exigirLogin(ctx);
  const u = await db.um("SELECT senha_hash, totp_secret, totp_ativo FROM users WHERE id=$1", [s.userId]);
  if (!u) throw new ErroHttp(401, "faça login para continuar");

  if (u.totp_ativo) {
    const recente = s.confirmado2faEm &&
      (Date.now() - new Date(s.confirmado2faEm).getTime()) < 5 * 60000;
    if (recente) return true;
    const codigo = String((corpo && corpo.codigo_2fa) || "");
    if (!codigo) throw new ErroHttp(428, "confirme com o código do aplicativo autenticador", { exige: "2fa", acao });
    if (!conferirTotp(u.totp_secret, codigo)) throw new ErroHttp(403, "código inválido");
    await db.query("UPDATE sessions SET confirmado_2fa_em = now() WHERE id=$1", [s.sessaoId]);
    return true;
  }

  const senha = String((corpo && corpo.senha_atual) || "");
  if (!senha) throw new ErroHttp(428, "confirme sua senha para continuar", { exige: "senha", acao });
  if (!(await conferirSenha(senha, u.senha_hash))) throw new ErroHttp(403, "senha incorreta");
  return true;
}

/* ---------- bootstrap do primeiro proprietário ---------- */
async function garantirProprietario() {
  const total = await db.um("SELECT count(*)::int AS n FROM users");
  if (total.n > 0) return null;

  const usuario = (config.bootstrapUser || "admin").toLowerCase();
  let senha = config.bootstrapPass;
  let temporaria = false;
  if (!senha) {
    senha = crypto.randomBytes(9).toString("base64url");
    temporaria = true;
  } else {
    const problema = forcaSenha(senha);
    if (problema) {
      console.error("[FATAL] ADMIN_PASS recusada: " + problema);
      process.exit(1);
    }
  }
  await db.query(
    `INSERT INTO users (usuario, nome, senha_hash, perfil)
     VALUES ($1,$2,$3,'proprietario')`,
    [usuario, "Proprietário", await hashSenha(senha)]
  );
  if (temporaria) {
    console.log("\n" + "=".repeat(62));
    console.log("  PRIMEIRO ACESSO — nenhum usuário existia no banco.");
    console.log("  Usuário: " + usuario);
    console.log("  Senha temporária: " + senha);
    console.log("  Ela NÃO será mostrada de novo. Troque no primeiro login");
    console.log("  ou defina ADMIN_PASS nas variáveis de ambiente.");
    console.log("=".repeat(62) + "\n");
  } else {
    console.log("[auth] proprietário criado a partir de ADMIN_USER/ADMIN_PASS.");
  }
  return usuario;
}

module.exports = {
  COOKIE_SESSAO, ALGORITMO_PREFERIDO,
  hashSenha, conferirSenha, precisaReHash, forcaSenha,
  gerarSegredoTotp, conferirTotp, codigoTotp, urlTotp,
  registrarFalhaLogin, limparFalhasLogin, checarBloqueio, esperaPorFalhas,
  criarSessao, lerSessao, revogarSessao, revogarTodasDoUsuario, limparSessoesVencidas,
  exigirLogin, exigirPermissao, exigirConfirmacaoForte, garantirProprietario
};
