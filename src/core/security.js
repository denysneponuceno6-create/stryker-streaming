"use strict";
/* ============================================================
   SEGURANÇA TRANSVERSAL
   Cabeçalhos, CSP com nonce, CSRF (double-submit), rate limiting
   e CORS. A separação entre API PÚBLICA e API PRIVADA é aplicada
   aqui, não na camada de rota: é o ponto mais difícil de esquecer.

   LIMITAÇÃO CONHECIDA E ASSUMIDA: os contadores de rate limit
   vivem na memória do processo. Com mais de uma instância o
   limite passa a ser "por instância". Está no README; a saída é
   mover para Redis ou para uma tabela no Postgres quando houver
   escala. O bloqueio progressivo de login, que é o mais crítico,
   JÁ está no banco (tabela login_attempts) justamente por isso.
============================================================ */
const crypto = require("crypto");
const config = require("../config");
const { ErroHttp } = require("./http");

/* ---------- cabeçalhos ---------- */
function nonce() {
  return crypto.randomBytes(16).toString("base64");
}

/* CSP do painel. Sem 'unsafe-inline' em script: todo script do
   painel é externo ou carrega o nonce injetado pelo servidor. */
function cspPainel(n) {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'nonce-" + n + "'",
    "font-src 'self' data:",
    "script-src 'self' 'nonce-" + n + "'",
    "connect-src 'self'",
    "form-action 'self'",
    "upgrade-insecure-requests"
  ].join("; ");
}

/* CSP do site público.

   Três exceções em style-src e script-src, cada uma com motivo e
   com saída documentada:

   1. fonts.googleapis.com / fonts.gstatic.com — a página carrega
      Saira e Inter do Google Fonts. Baixar as duas famílias para
      /assets tira a exceção e ainda economiza uma conexão.

   2. cdnjs.cloudflare.com — GSAP e ScrollTrigger. A animação é
      opcional (sem GSAP a página aparece inteira), então este é o
      candidato mais fácil a virar arquivo local.

   3. 'unsafe-inline' em style — o HTML tem atributos style="…" em
      alguns pontos do rodapé. Nonce não vale para atributo, só
      para <style>. Mover essas regras para o site.css remove a
      exceção. O que NÃO se abre mão é de script-src sem
      'unsafe-inline': é ali que XSS vira execução.
*/
const FONTES_CSS = ["https://fonts.googleapis.com"];
const FONTES_ARQ = ["https://fonts.gstatic.com"];
const SCRIPTS_EXTERNOS = ["https://cdnjs.cloudflare.com"];

function cspSite(n, origensApi) {
  const conecta = ["'self'"].concat(origensApi || []).join(" ");
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline' " + FONTES_CSS.join(" "),
    "font-src 'self' data: " + FONTES_ARQ.join(" "),
    "script-src 'self' 'nonce-" + n + "' " + SCRIPTS_EXTERNOS.join(" "),
    "connect-src " + conecta,
    "form-action 'self'",
    "upgrade-insecure-requests"
  ].join("; ");
}

function cabecalhosBase(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy",
    "geolocation=(), microphone=(), camera=(), payment=(), interest-cohort=()");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  if (config.producao) {
    res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
}

/* O painel nunca deve aparecer em buscador. Isso reduz descoberta;
   não é — e nunca é tratado como — autenticação. */
function naoIndexar(res) {
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
}

/* ---------- cookies ---------- */
function lerCookie(req, nome) {
  const bruto = req.headers.cookie || "";
  for (const parte of bruto.split(";")) {
    const i = parte.indexOf("=");
    if (i > 0 && parte.slice(0, i).trim() === nome) {
      try { return decodeURIComponent(parte.slice(i + 1).trim()); }
      catch (e) { return null; }
    }
  }
  return null;
}

function definirCookie(res, nome, valor, opcoes) {
  const o = opcoes || {};
  let c = nome + "=" + encodeURIComponent(valor) + "; Path=/";
  if (o.httpOnly !== false) c += "; HttpOnly";
  c += "; SameSite=" + (o.sameSite || "Lax");
  if (config.producao) c += "; Secure";
  if (o.maxAge !== undefined) c += "; Max-Age=" + o.maxAge;
  const atuais = res.getHeader("Set-Cookie");
  const lista = atuais ? (Array.isArray(atuais) ? atuais.slice() : [atuais]) : [];
  lista.push(c);
  res.setHeader("Set-Cookie", lista);
}

/* ---------- CSRF: double-submit ----------
   O cookie csrf é legível por JS por design; o valor precisa voltar
   no cabeçalho X-CSRF-Token. Um site de terceiros consegue forçar o
   navegador a mandar o cookie, mas não consegue ler o valor para
   repetir no cabeçalho. */
const CSRF_COOKIE = "csrf";
const CSRF_HEADER = "x-csrf-token";
const METODOS_SEGUROS = new Set(["GET", "HEAD", "OPTIONS"]);

function garantirTokenCsrf(req, res) {
  let t = lerCookie(req, CSRF_COOKIE);
  if (!t || t.length < 20) {
    t = crypto.randomBytes(24).toString("base64url");
    definirCookie(res, CSRF_COOKIE, t, { httpOnly: false, maxAge: 12 * 3600 });
  }
  return t;
}

function verificarCsrf(req) {
  if (METODOS_SEGUROS.has(req.method)) return;
  const cookie = lerCookie(req, CSRF_COOKIE);
  const cabecalho = req.headers[CSRF_HEADER];
  if (!cookie || !cabecalho) throw new ErroHttp(403, "sua sessão expirou. Recarregue a página e tente de novo.");
  const a = Buffer.from(String(cookie));
  const b = Buffer.from(String(cabecalho));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ErroHttp(403, "sua sessão expirou. Recarregue a página e tente de novo.");
  }
  /* Defesa em profundidade: se o navegador mandou Origin, ele
     precisa bater com o host da requisição. */
  const origem = req.headers.origin;
  if (origem) {
    let host;
    try { host = new URL(origem).host; } catch (e) { throw new ErroHttp(403, "origem inválida"); }
    if (host !== req.headers.host) throw new ErroHttp(403, "origem não autorizada");
  }
}

/* ---------- rate limiting ---------- */
const baldes = new Map();

function limitar(chave, maximo, janelaMs) {
  const agora = Date.now();
  let b = baldes.get(chave);
  if (!b || agora > b.ate) {
    b = { n: 0, ate: agora + janelaMs };
    baldes.set(chave, b);
  }
  b.n++;
  if (b.n > maximo) {
    const espera = Math.ceil((b.ate - agora) / 1000);
    throw new ErroHttp(429, "muitas tentativas seguidas. Aguarde " + espera + "s.", { retryAfter: espera });
  }
  return { restante: maximo - b.n, reiniciaEm: b.ate };
}

const faxina = setInterval(() => {
  const agora = Date.now();
  for (const [k, v] of baldes) if (agora > v.ate) baldes.delete(k);
}, 60000);
faxina.unref();

function limparBaldes() { baldes.clear(); }

/* Perfis de limite por tipo de rota. Números diferentes porque os
   riscos são diferentes: login é alvo de brute force, a API pública
   é alvo de raspagem, e o painel é usado por gente real. */
const LIMITES = {
  login:     { max: 8,   janela: 10 * 60000 },
  loginUser: { max: 5,   janela: 10 * 60000 },
  privada:   { max: 600, janela: 60000 },
  publica:   { max: 240, janela: 60000 },
  metricas:  { max: 600, janela: 60000 },
  publicar:  { max: 20,  janela: 60000 }
};

/* ---------- CORS ----------
   Duas funções distintas de propósito. A privada nunca ecoa origem
   arbitrária; a pública só libera os domínios do site configurados. */
function corsPublico(req, res, { permitirSemOrigem = true } = {}) {
  const origem = req.headers.origin || "";
  res.setHeader("Vary", "Origin");
  if (!origem) return permitirSemOrigem;              // navegação direta / curl
  if (config.siteOrigins.indexOf(origem) < 0) return false;
  res.setHeader("Access-Control-Allow-Origin", origem);
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, If-None-Match");
  res.setHeader("Access-Control-Expose-Headers", "ETag");
  res.setHeader("Access-Control-Max-Age", "86400");
  return true;
}

/* A API administrativa é same-origin. Nenhum Access-Control-Allow-Origin
   é emitido — é isso que impede outro site de chamá-la com o cookie. */
function bloquearCorsPrivado(req) {
  const origem = req.headers.origin;
  if (!origem) return;
  let host;
  try { host = new URL(origem).host; } catch (e) { throw new ErroHttp(403, "origem inválida"); }
  if (host !== req.headers.host) throw new ErroHttp(403, "origem não autorizada");
}

module.exports = {
  nonce, cspPainel, cspSite, cabecalhosBase, naoIndexar,
  lerCookie, definirCookie,
  garantirTokenCsrf, verificarCsrf, CSRF_COOKIE,
  limitar, limparBaldes, LIMITES,
  corsPublico, bloquearCorsPrivado
};
