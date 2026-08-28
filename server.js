"use strict";
/* ============================================================
   STRYKER STREAMING — servidor

   Sem framework web: a única dependência é o driver do Postgres.
   O que existe aqui é o roteamento e a costura das camadas de
   segurança, nesta ordem, para toda requisição:

     cabeçalhos → rota → CORS → sessão → CSRF → permissão → limite

   A separação entre API PÚBLICA e API PRIVADA é estrutural:
   rotas marcadas `publico` nunca leem cookie de sessão, e rotas
   não marcadas nunca respondem sem sessão. Não há meio-termo.
============================================================ */
const http = require("http");
const path = require("path");
const fs = require("fs");
const os = require("os");

const config = require("./src/config");
const db = require("./src/db/pool");
const migrate = require("./src/db/migrate");

const { ErroHttp, Roteador, lerJson, json, texto,
        jsonComEtag, servirArquivo, caminhoSeguro, ipDe } = require("./src/core/http");
const seg = require("./src/core/security");
const auth = require("./src/core/auth");
const perm = require("./src/core/permissions");
const auditoria = require("./src/core/audit");
const v = require("./src/core/validate");

const conteudo = require("./src/modules/content");
const horarios = require("./src/modules/hours");
const publicacao = require("./src/modules/publications");
const metricas = require("./src/modules/analytics");
const usuarios = require("./src/modules/users");
const whatsapp = require("./src/modules/whatsapp");

const DIR_PAINEL = path.join(__dirname, "public");
const DIR_SITE = path.join(__dirname, "site");
const r = new Roteador();

/* Limites de corpo por tipo de rota. Nada aqui recebe imagem, e
   por isso tudo pode ser apertado. */
const CORPO = { pequeno: 8 * 1024, medio: 64 * 1024 };

/* ============================================================
   API PÚBLICA — sem login, sem cookie, sem dado interno
   É a única superfície que o site enxerga.
============================================================ */
r.options("/api/publico/site", async (ctx) => {
  seg.corsPublico(ctx.req, ctx.res);
  ctx.res.writeHead(204); ctx.res.end();
}, { publico: true, semSessao: true, semCsrf: true });

r.options("/api/publico/evento", async (ctx) => {
  seg.corsPublico(ctx.req, ctx.res);
  ctx.res.writeHead(204); ctx.res.end();
}, { publico: true, semSessao: true, semCsrf: true });

/* O conteúdo publicado, num JSON só. ETag faz o navegador
   reaproveitar tudo enquanto a versão não mudar. */
r.get("/api/publico/site", async (ctx) => {
  if (!seg.corsPublico(ctx.req, ctx.res)) throw new ErroHttp(403, "origem não autorizada");
  seg.limitar("pub:" + ctx.ip, seg.LIMITES.publica.max, seg.LIMITES.publica.janela);

  const atual = await publicacao.publicado();
  if (!atual.publicado) {
    /* Nada publicado ainda não é erro: o site tem todo o conteúdo
       fixo no HTML e continua servindo. */
    json(ctx.res, 200, { publicado: false, versao: 0 });
    return;
  }
  jsonComEtag(ctx.req, ctx.res,
    { publicado: true, versao: atual.versao, conteudo: atual.conteudo },
    { etag: '"v' + atual.versao + "-" + atual.checksum + '"', maxAge: 300 });
}, { publico: true, semSessao: true, semCsrf: true });

/* Resposta minúscula: o site pergunta a versão de tempos em tempos
   e só baixa o JSON inteiro quando o número muda. */
r.get("/api/publico/versao", async (ctx) => {
  if (!seg.corsPublico(ctx.req, ctx.res)) throw new ErroHttp(403, "origem não autorizada");
  json(ctx.res, 200, { versao: await publicacao.versaoAtual() });
}, { publico: true, semSessao: true, semCsrf: true });

/* Medição de intenção de contato. Sem cookie, sem identificador. */
r.post("/api/publico/evento", async (ctx) => {
  if (!seg.corsPublico(ctx.req, ctx.res)) throw new ErroHttp(403, "origem não autorizada");
  seg.limitar("ev:" + ctx.ip, seg.LIMITES.metricas.max, seg.LIMITES.metricas.janela);
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  await metricas.registrar(corpo, ctx.req);
  /* 204 e não 200: o site não precisa de resposta nenhuma, e o
     sendBeacon já foi embora quando isto chega. */
  ctx.res.writeHead(204); ctx.res.end();
}, { publico: true, semSessao: true, semCsrf: true });

/* Health-check da infraestrutura. Responde só { ok }. */
r.get("/api/saude", async (ctx) => {
  const ok = await db.saudavel();
  json(ctx.res, ok ? 200 : 503, { ok });
}, { publico: true, semSessao: true, semCsrf: true });

/* ============================================================
   ENTRAR / SAIR
============================================================ */
r.post("/api/entrar", async (ctx) => {
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  const usuario = String(corpo.usuario || "").toLowerCase().trim().slice(0, 40);
  const senha = String(corpo.senha || "");
  if (!usuario || !senha) throw new ErroHttp(400, "informe usuário e senha");

  /* Dois limites com propósitos diferentes: por IP (uma máquina
     tentando muitos usuários) e por usuário (muitas máquinas
     tentando um usuário). O segundo mora no banco. */
  seg.limitar("login:" + ctx.ip, seg.LIMITES.login.max, seg.LIMITES.login.janela);
  await auth.checarBloqueio(usuario, ctx.ip);

  const u = await db.um(
    "SELECT id, usuario, nome, senha_hash, perfil, ativo, totp_ativo, totp_secret FROM users WHERE usuario = $1",
    [usuario]);

  const senhaOk = u ? await auth.conferirSenha(senha, u.senha_hash) : false;
  if (!u || !senhaOk || !u.ativo) {
    await auth.registrarFalhaLogin(usuario, ctx.ip);
    /* Mensagem única para usuário inexistente, senha errada e
       conta desativada: distinguir os três entrega a lista de
       quem tem acesso. */
    throw new ErroHttp(401, "usuário ou senha incorretos");
  }

  /* 2FA: quando ativo, a senha sozinha não abre sessão. */
  if (u.totp_ativo) {
    const codigo = String(corpo.codigo || "").replace(/\D/g, "");
    if (!codigo) throw new ErroHttp(428, "informe o código de verificação", { exige: "totp" });
    if (!auth.conferirTotp(u.totp_secret, codigo)) {
      await auth.registrarFalhaLogin(usuario, ctx.ip);
      throw new ErroHttp(401, "código de verificação incorreto");
    }
  }

  await auth.limparFalhasLogin(usuario, ctx.ip);
  const sessao = await auth.criarSessao(u.id, ctx.req, { doisFatores: u.totp_ativo });
  seg.definirCookie(ctx.res, auth.COOKIE_SESSAO, sessao.token,
    { maxAge: config.sessaoHoras * 3600 });
  seg.garantirTokenCsrf(ctx.req, ctx.res);

  await db.query("UPDATE users SET ultimo_login = now(), ultimo_login_ip = $2 WHERE id = $1",
    [u.id, ctx.ip]);

  /* Senha guardada com algoritmo antigo é atualizada em silêncio,
     no único momento em que a senha em claro existe. */
  if (auth.precisaReHash(u.senha_hash)) {
    db.query("UPDATE users SET senha_hash = $2 WHERE id = $1", [u.id, await auth.hashSenha(senha)])
      .catch(() => {});
  }

  await auditoria.registrar({ ip: ctx.ip, sessao: { userId: u.id, usuario: u.usuario } },
    { acao: "sessao.iniciada", recurso: "users", recursoId: u.id,
      descricao: u.usuario + " entrou no painel" });

  json(ctx.res, 200, {
    ok: true,
    usuario: { usuario: u.usuario, nome: u.nome, perfil: u.perfil },
    permissoes: perm.permissoesExpandidas(u.perfil)
  });
}, { publico: true, semSessao: true, semCsrf: true });

r.post("/api/sair", async (ctx) => {
  if (ctx.sessao) await auth.revogarSessao(ctx.sessao.sessaoId);
  seg.definirCookie(ctx.res, auth.COOKIE_SESSAO, "", { maxAge: 0 });
  json(ctx.res, 200, { ok: true });
});

r.get("/api/sessao", async (ctx) => {
  json(ctx.res, 200, {
    usuario: {
      usuario: ctx.sessao.usuario, nome: ctx.sessao.nome,
      perfil: ctx.sessao.perfil, totpAtivo: ctx.sessao.totpAtivo
    },
    permissoes: ctx.sessao.permissoes,
    perfis: perm.PERFIS.map(p => ({ id: p, descricao: perm.DESCRICAO_PERFIL[p] }))
  });
});

/* ============================================================
   CONTEÚDO DO SITE
============================================================ */
r.get("/api/conteudo", async (ctx) => {
  auth.exigirPermissao(ctx, "conteudo.ler");
  json(ctx.res, 200, {
    itens: await conteudo.listar(),
    pendencias: await conteudo.pendencias()
  });
});

r.put("/api/conteudo", async (ctx) => {
  auth.exigirPermissao(ctx, "conteudo.escrever");
  const corpo = await lerJson(ctx.req, CORPO.medio);
  const r2 = await conteudo.salvar(corpo, ctx);
  json(ctx.res, 200, Object.assign(r2, { pendencias: await conteudo.pendencias() }));
});

/* Confere o número do WhatsApp antes de publicar. É o campo que
   mais dá trabalho quando está errado, porque o link continua
   abrindo — só que numa conversa que não existe. */
r.get("/api/conteudo/whatsapp/conferir", async (ctx) => {
  auth.exigirPermissao(ctx, "conteudo.ler");
  const mapa = await conteudo.mapa();
  const check = whatsapp.conferir(mapa.whatsapp);
  json(ctx.res, 200, Object.assign(check, {
    link: check.ok ? whatsapp.link(check.numero, "Olá! Quero configurar minha Smart TV.") : null,
    integracoes: whatsapp.estado()
  }));
});

/* ============================================================
   HORÁRIO
============================================================ */
r.get("/api/horarios", async (ctx) => {
  auth.exigirPermissao(ctx, "horario.ler");
  const faixas = await horarios.listar();
  json(ctx.res, 200, { itens: faixas, agora: horarios.estadoAgora(faixas) });
});

r.put("/api/horarios", async (ctx) => {
  auth.exigirPermissao(ctx, "horario.escrever");
  const corpo = await lerJson(ctx.req, CORPO.medio);
  json(ctx.res, 200, { itens: await horarios.substituir(corpo.itens, ctx) });
});

/* ============================================================
   PUBLICAÇÃO
============================================================ */
r.get("/api/publicacoes", async (ctx) => {
  auth.exigirPermissao(ctx, "conteudo.ler");
  const [historico, atual, rascunho] = await Promise.all([
    publicacao.historico(v.inteiro(ctx.query.get("limite"), { padrao: 30, min: 1, max: 200 })),
    publicacao.publicado(),
    publicacao.montar()
  ]);
  /* "Tem alteração não publicada?" é comparação de checksum, não
     de data: salvar sem mudar nada não deve acender o aviso. */
  const pendente = !atual.publicado || atual.checksum !== publicacao.checksumDe(rascunho);
  json(ctx.res, 200, {
    versao_atual: atual.versao || 0,
    alteracoes_nao_publicadas: pendente,
    pendencias: await conteudo.pendencias(),
    historico
  });
});

r.post("/api/publicacoes", async (ctx) => {
  auth.exigirPermissao(ctx, "publicar.executar");
  seg.limitar("pub:" + ctx.sessao.userId, seg.LIMITES.publicar.max, seg.LIMITES.publicar.janela);
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  const obs = v.texto(corpo.observacao, { max: 200, campo: "a observação" });
  json(ctx.res, 200, await publicacao.publicar(obs, ctx));
});

r.post("/api/publicacoes/:versao/reverter", async (ctx) => {
  auth.exigirPermissao(ctx, "publicar.reverter");
  const versao = v.inteiro(ctx.params.versao, { min: 1, campo: "a versão" });
  json(ctx.res, 200, await publicacao.reverter(versao, ctx));
});

/* ============================================================
   MÉTRICAS E REGISTRO
============================================================ */
r.get("/api/metricas", async (ctx) => {
  auth.exigirPermissao(ctx, "metricas.ler");
  json(ctx.res, 200, await metricas.resumo(
    v.inteiro(ctx.query.get("dias"), { padrao: 30, min: 1, max: 365 })));
});

r.get("/api/registro", async (ctx) => {
  auth.exigirPermissao(ctx, "auditoria.ler");
  json(ctx.res, 200, await auditoria.listar({
    limite: v.inteiro(ctx.query.get("limite"), { padrao: 100, min: 1, max: 500 }),
    offset: v.inteiro(ctx.query.get("offset"), { padrao: 0, min: 0 }),
    recurso: ctx.query.get("recurso") || undefined
  }));
});

/* ============================================================
   USUÁRIOS
============================================================ */
r.get("/api/usuarios", async (ctx) => {
  auth.exigirPermissao(ctx, "usuarios.ler");
  json(ctx.res, 200, { itens: await usuarios.listar() });
});

r.post("/api/usuarios", async (ctx) => {
  auth.exigirPermissao(ctx, "usuarios.escrever");
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  /* Ação crítica: exige 2FA ou a senha de novo, mesmo logado. */
  await auth.exigirConfirmacaoForte(ctx, corpo, "usuarios.criar");
  json(ctx.res, 201, await usuarios.criar(corpo, ctx));
});

r.patch("/api/usuarios/:id", async (ctx) => {
  auth.exigirPermissao(ctx, "usuarios.escrever");
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  if (corpo.perfil !== undefined) {
    await auth.exigirConfirmacaoForte(ctx, corpo, "usuarios.perfil.alterar");
  }
  json(ctx.res, 200, await usuarios.alterar(v.id(ctx.params.id), corpo, ctx));
});

r.post("/api/usuarios/:id/senha", async (ctx) => {
  auth.exigirPermissao(ctx, "usuarios.escrever");
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  await auth.exigirConfirmacaoForte(ctx, corpo, "usuarios.senha.redefinir");
  json(ctx.res, 200, await usuarios.redefinirSenha(v.id(ctx.params.id), ctx));
});

r.delete("/api/usuarios/:id", async (ctx) => {
  auth.exigirPermissao(ctx, "usuarios.escrever");
  json(ctx.res, 200, await usuarios.excluir(v.id(ctx.params.id), ctx));
});

r.post("/api/minha-senha", async (ctx) => {
  const corpo = await lerJson(ctx.req, CORPO.pequeno);
  json(ctx.res, 200, await usuarios.trocarPropriaSenha(corpo, ctx));
});

/* ============================================================
   DIAGNÓSTICO
   Mostra as limitações conhecidas em vez de escondê-las. Um
   painel que só mostra verde ensina a não olhar para ele.
============================================================ */
r.get("/api/diagnostico", async (ctx) => {
  auth.exigirPermissao(ctx, "metricas.ler");
  const bancoOk = await db.saudavel();
  const mapa = await conteudo.mapa();
  json(ctx.res, 200, {
    ok: bancoOk,
    node: process.version,
    ambiente: config.producao ? "produção" : "desenvolvimento",
    uptime_s: Math.round(process.uptime()),
    memoria: {
      processo_mb: Math.round(process.memoryUsage().rss / 1048576),
      sistema_livre_mb: Math.round(os.freemem() / 1048576),
      sistema_total_mb: Math.round(os.totalmem() / 1048576)
    },
    carga: os.loadavg().map(x => Math.round(x * 100) / 100),
    banco: Object.assign({ conectado: bancoOk }, db.estatisticas()),
    whatsapp: whatsapp.conferir(mapa.whatsapp),
    integracoes: whatsapp.estado(),
    algoritmo_senha: auth.ALGORITMO_PREFERIDO,
    aviso_rate_limit: "Contadores em memória do processo. Com várias instâncias, o limite vale por instância."
  });
});

/* ============================================================
   PÁGINAS
============================================================ */
const PAGINAS = {
  "/entrar": { arquivo: "entrar.html", publica: true },
  "/painel": { arquivo: "painel.html", publica: false }
};

function servirPagina(ctx, arquivo, { site: ehSite } = {}) {
  const caminho = path.join(ehSite ? DIR_SITE : DIR_PAINEL, arquivo);
  fs.readFile(caminho, "utf8", (err, html) => {
    if (err) { texto(ctx.res, 404, "Página não encontrada"); return; }
    /* CSP com nonce: só roda o script que o servidor marcou. */
    const corpo = html
      .replace(/__NONCE__/g, ctx.nonce)
      .replace(/<script(?![^>]*\bsrc=)(?![^>]*\bnonce=)/g, '<script nonce="' + ctx.nonce + '"')
      .replace(/<style(?![^>]*\bnonce=)/g, '<style nonce="' + ctx.nonce + '"');
    ctx.res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": Buffer.byteLength(corpo),
      "Cache-Control": "no-store",
      "Content-Security-Policy": ehSite
        ? seg.cspSite(ctx.nonce, config.siteOrigins)
        : seg.cspPainel(ctx.nonce)
    });
    ctx.res.end(corpo);
  });
}

function hostDe(req) {
  return String(req.headers.host || "").toLowerCase().split(":")[0];
}

/* O painel responde no host administrativo quando PAINEL_HOST
   existe. Reduz descoberta — e é tratado exatamente como isso:
   uma camada a menos de exposição, nunca como autenticação. */
function ehHostDoPainel(req) {
  if (!config.painelHost) return true;
  return hostDe(req) === config.painelHost;
}

/* ============================================================
   SERVIDOR
============================================================ */
const servidor = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, "http://" + (req.headers.host || "local")); }
  catch (e) { texto(res, 400, "Requisição inválida"); return; }

  const ctx = {
    req, res, url, query: url.searchParams,
    ip: ipDe(req), params: {}, sessao: null, nonce: seg.nonce()
  };

  try {
    seg.cabecalhosBase(res);

    const achado = r.resolver(req.method, url.pathname);

    if (achado && achado.erro405) {
      json(res, 405, { ok: false, erro: "método não suportado nesta rota" });
      return;
    }

    if (achado) {
      const { rota, params } = achado;
      ctx.params = params;

      /* --- painel --- */
      if (!rota.opcoes.publico) {
        if (!ehHostDoPainel(req)) { texto(res, 404, "Não encontrado"); return; }
        seg.naoIndexar(res);
        seg.bloquearCorsPrivado(req);
        ctx.sessao = await auth.lerSessao(req);
        if (!rota.opcoes.semCsrf) seg.verificarCsrf(req);
        auth.exigirLogin(ctx);
        seg.limitar("api:" + ctx.sessao.userId, seg.LIMITES.privada.max, seg.LIMITES.privada.janela);
        await rota.handler(ctx);
        if (!res.writableEnded) json(res, 204, null);
        return;
      }

      /* --- rotas públicas ---
         Nunca leem cookie de sessão. É o que garante que um bug de
         permissão numa delas não vire vazamento de sessão. */
      if (!rota.opcoes.semSessao) {
        seg.bloquearCorsPrivado(req);
        ctx.sessao = await auth.lerSessao(req);
      }
      if (!rota.opcoes.semCsrf) seg.verificarCsrf(req);
      await rota.handler(ctx);
      if (!res.writableEnded) json(res, 204, null);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") { texto(res, 404, "Não encontrado"); return; }

    /* --- páginas do painel --- */
    const pagina = PAGINAS[url.pathname];
    if (pagina) {
      if (!ehHostDoPainel(req)) { texto(res, 404, "Não encontrado"); return; }
      seg.naoIndexar(res);
      seg.garantirTokenCsrf(req, res);
      if (!pagina.publica) {
        ctx.sessao = await auth.lerSessao(req);
        if (!ctx.sessao) {
          res.writeHead(302, { Location: "/entrar?proximo=" + encodeURIComponent(url.pathname) });
          res.end();
          return;
        }
      }
      servirPagina(ctx, pagina.arquivo);
      return;
    }

    /* estáticos do painel */
    if (url.pathname.startsWith("/painel/")) {
      if (!ehHostDoPainel(req)) { texto(res, 404, "Não encontrado"); return; }
      seg.naoIndexar(res);
      const arq = caminhoSeguro(DIR_PAINEL, url.pathname.slice("/painel".length));
      if (arq && fs.existsSync(arq) && fs.statSync(arq).isFile()) {
        servirArquivo(req, res, arq, { semCache: !config.producao });
        return;
      }
    }

    if (url.pathname === "/robots.txt") {
      const admin = config.painelHost && hostDe(req) === config.painelHost;
      texto(res, 200, admin ? "User-agent: *\nDisallow: /\n" : "User-agent: *\nAllow: /\n");
      return;
    }

    /* --- site público --- */
    if (config.servirSite) {
      if (url.pathname === "/") {
        if (config.painelHost && hostDe(req) === config.painelHost) {
          res.writeHead(302, { Location: "/entrar" }); res.end(); return;
        }
        servirPagina(ctx, "index.html", { site: true });
        return;
      }
      const arq = caminhoSeguro(DIR_SITE, url.pathname);
      if (arq && fs.existsSync(arq) && fs.statSync(arq).isFile()) {
        servirArquivo(req, res, arq, { maxAge: config.producao ? 86400 : 0, semCache: !config.producao });
        return;
      }
    }

    texto(res, 404, "Não encontrado");

  } catch (e) {
    const status = e instanceof ErroHttp ? e.status : 500;
    if (status >= 500) {
      /* Stack trace fica no log do servidor, nunca na resposta. */
      console.error("[erro]", req.method, url.pathname, "→", e.message);
      if (!config.producao) console.error(e.stack);
    }
    if (!res.writableEnded) {
      if (e.detalhes && e.detalhes.retryAfter) res.setHeader("Retry-After", e.detalhes.retryAfter);
      json(res, status, {
        ok: false,
        erro: status >= 500 ? "Não foi possível concluir a operação." : e.message,
        detalhes: e.detalhes || undefined
      });
    }
  }
});

/* ============================================================
   AGENDADOR
   Sem cron externo para o que é do próprio processo. Os jobs são
   idempotentes: rodar duas vezes não duplica nada.
============================================================ */
function agendar() {
  const dia = 24 * 60 * 60 * 1000;
  setInterval(async () => {
    try {
      await auth.limparSessoesVencidas();
      await db.query("DELETE FROM login_attempts WHERE ultima_em < now() - interval '1 day'");
      await metricas.limparAntigos(config.retencaoEventosDias);
      await db.query("REFRESH MATERIALIZED VIEW CONCURRENTLY site_events_diario");
    } catch (e) { console.error("[faxina diária]", e.message); }
  }, dia).unref();
}

async function iniciar() {
  if (!config.databaseUrl) {
    console.error("\n[FATAL] DATABASE_URL não configurado.");
    console.error("Crie um PostgreSQL e aponte DATABASE_URL para ele.\n");
    process.exit(1);
  }
  await migrate.rodar();
  await auth.garantirProprietario();

  /* Aquece o cache em disco na partida: se o banco cair depois, o
     site continua servindo a última publicação. */
  try {
    const atual = await publicacao.publicado();
    if (atual.publicado) await publicacao.gravarCache(atual);
  } catch (e) { console.error("[partida] não consegui aquecer o cache:", e.message); }

  agendar();

  servidor.listen(config.porta, () => {
    console.log("\nStryker Streaming — no ar na porta " + config.porta);
    console.log("  Site:   " + (config.negocio.siteUrl || "http://localhost:" + config.porta + "/"));
    console.log("  Painel: " + (config.painelHost
      ? "https://" + config.painelHost + "/entrar"
      : "http://localhost:" + config.porta + "/entrar"));
    console.log("  Ambiente: " + (config.producao ? "produção" : "desenvolvimento"));
    console.log("  Senha: " + auth.ALGORITMO_PREFERIDO);
    if (config.producao && !config.painelHost) {
      console.log("  [aviso] PAINEL_HOST vazio: o painel responde em qualquer host.");
    }
    console.log("");
  });
}

/* Encerramento gracioso: para de aceitar conexão nova, termina o
   que está em andamento e devolve as conexões do banco. */
function encerrar(sinal) {
  console.log("\n[" + sinal + "] encerrando…");
  servidor.close(async () => {
    await db.fechar().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", () => encerrar("SIGTERM"));
process.on("SIGINT", () => encerrar("SIGINT"));

if (require.main === module) {
  iniciar().catch(e => {
    console.error("[FATAL] falha na partida:", e.message);
    process.exit(1);
  });
}

module.exports = { servidor, iniciar, roteador: r };
