"use strict";
/* ============================================================
   CONFIGURAÇÃO
   Nenhum segredo mora no código. Tudo vem do ambiente.
   O que faltar aparece como "não configurado" — nunca simulado.
============================================================ */
const crypto = require("crypto");
const path = require("path");

function bool(v, padrao) {
  if (v === undefined || v === "") return padrao;
  return /^(1|true|sim|yes|on)$/i.test(String(v));
}
function lista(v) {
  return String(v || "").split(",").map(s => s.trim()).filter(Boolean);
}
function inteiro(v, padrao) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : padrao;
}

const PRODUCAO = process.env.NODE_ENV === "production";

/* SESSION_SECRET é obrigatório em produção: sem ele todo deploy
   invalida as sessões e o cookie deixa de ser verificável entre
   instâncias. Em desenvolvimento geramos um efêmero e avisamos. */
let SESSION_SECRET = process.env.SESSION_SECRET || "";
if (!SESSION_SECRET) {
  if (PRODUCAO) {
    console.error("[FATAL] SESSION_SECRET não definido. Defina no ambiente do serviço.");
    process.exit(1);
  }
  SESSION_SECRET = crypto.randomBytes(32).toString("hex");
  console.warn("[aviso] SESSION_SECRET ausente: gerado temporário (só para desenvolvimento).");
}

const config = {
  producao: PRODUCAO,
  porta: inteiro(process.env.PORT, 3000),
  raiz: path.join(__dirname, ".."),

  /* --- banco --- */
  databaseUrl: process.env.DATABASE_URL || "",
  /* Conexão separada, com poder de DDL, usada SÓ pelas migrações.
     A aplicação roda com um papel que não pode alterar schema. Se
     não for definida, cai na mesma DATABASE_URL — o que serve para
     desenvolvimento e é sinalizado na partida. */
  databaseUrlAdmin: process.env.DATABASE_URL_ADMIN || process.env.DATABASE_URL || "",
  dbSsl: bool(process.env.DATABASE_SSL, PRODUCAO),
  dbPoolMax: inteiro(process.env.DATABASE_POOL_MAX, 8),

  /* Schema do Postgres onde este projeto vive.
     Existe porque é comum — em Render, Railway e afins — um banco
     só atender mais de uma aplicação. Com todo mundo em `public`,
     duas aplicações que tenham uma tabela de mesmo nome (e é o
     caso de `schema_migrations`, `users`, `site_settings`) se
     atropelam, e o sintoma é uma mensagem críptica do Postgres na
     partida. Um schema por aplicação separa tudo sem separar o
     banco. */
  dbSchema: (function () {
    const s = (process.env.DB_SCHEMA || "public").trim().toLowerCase();
    /* O nome vai para dentro de comandos SQL, então não pode vir
       cru do ambiente. */
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(s)) {
      console.error("[FATAL] DB_SCHEMA inválido: use letras minúsculas, números e _");
      process.exit(1);
    }
    return s;
  })(),
  /* Consulta que passa disso é bug ou ataque. Derrubar cedo evita
     que uma query travada segure conexão do pool inteiro. */
  statementTimeoutMs: inteiro(process.env.DB_STATEMENT_TIMEOUT_MS, 15000),

  /* --- sessão --- */
  sessionSecret: SESSION_SECRET,
  sessaoHoras: inteiro(process.env.SESSION_HOURS, 12),
  sessaoInatividadeMin: inteiro(process.env.SESSION_IDLE_MIN, 120),

  /* --- origens ---
     Domínios onde o SITE está publicado. Só eles podem ler a API
     pública de outra origem e mandar evento de medição. Com o site
     servido pelo próprio Node, isto fica vazio e nada muda: a
     requisição é same-origin. */
  siteOrigins: lista(process.env.SITE_ORIGIN),
  /* Domínio onde o painel responde. Serve para o Nginx e para o
     próprio servidor recusar painel em host que não seja este. */
  painelHost: (process.env.PAINEL_HOST || "").trim().toLowerCase(),
  /* Servir o site pelo próprio backend (útil enquanto não há CDN). */
  servirSite: bool(process.env.SERVIR_SITE, true),

  /* --- primeiro acesso ---
     Cria o proprietário na primeira partida, quando a tabela de
     usuários está vazia. Sem ADMIN_PASS, a senha é sorteada e
     mostrada uma única vez no log. */
  bootstrapUser: (process.env.ADMIN_USER || "admin").toLowerCase(),
  bootstrapPass: process.env.ADMIN_PASS || "",

  /* --- identidade do negócio ---
     Só o que precisa existir antes do primeiro login. Todo o
     resto é editável no painel e mora no banco. */
  negocio: {
    nome: process.env.NEGOCIO_NOME || "Stryker Streaming",
    siteUrl: (process.env.SITE_URL || "").replace(/\/+$/, "")
  },

  /* --- integrações: apenas presença. Nenhum valor vai ao site. --- */
  integracoes: {
    whatsapp: {
      token: process.env.WHATSAPP_TOKEN || "",
      phoneId: process.env.WHATSAPP_PHONE_ID || "",
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || ""
    },
    meta: {
      accessToken: process.env.META_ACCESS_TOKEN || "",
      igBusinessId: process.env.IG_BUSINESS_ID || ""
    }
  },

  /* --- limites e retenção --- */
  retencaoEventosDias: inteiro(process.env.RETENCAO_EVENTOS_DIAS, 180),
  retencaoVersoes: inteiro(process.env.RETENCAO_VERSOES, 60),

  /* Onde guardar a última publicação válida em disco. É o seguro
     do site: se o banco cair, o visitante continua vendo o número
     do WhatsApp certo. */
  cacheDir: process.env.CACHE_DIR || path.join(__dirname, "..", ".cache"),

  fusoHorario: process.env.TZ_PADRAO || "America/Sao_Paulo"
};

config.integracaoConfigurada = {
  whatsappApi: !!(config.integracoes.whatsapp.token && config.integracoes.whatsapp.phoneId),
  instagram: !!(config.integracoes.meta.accessToken && config.integracoes.meta.igBusinessId)
};

module.exports = config;
