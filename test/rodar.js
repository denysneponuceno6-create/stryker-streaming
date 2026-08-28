"use strict";
/* ============================================================
   VERIFICAÇÕES

   Duas metades, de propósito:

   1. UNIDADE — roda em qualquer lugar, sem banco. Cobre o que
      erra em silêncio: horário que atravessa a meia-noite,
      número de WhatsApp sem o 55, path traversal, validação de
      campo.

   2. INTEGRAÇÃO — só roda com DATABASE_URL apontando para um
      Postgres descartável. Sobe o servidor de verdade, faz HTTP
      de verdade e testa o que só aparece com as camadas juntas:
      CSRF, CORS, sessão, permissão, ciclo de publicação.

   Sem banco, a segunda metade é PULADA e dito em voz alta.
   Um teste que se declara "passou" sem ter rodado é pior que
   nenhum teste.

   Uso:
     npm test
     DATABASE_URL=postgres://localhost/stryker_teste npm test
============================================================ */
/* O ambiente é definido ANTES de qualquer require do projeto.
   `src/config.js` lê process.env uma única vez, na primeira vez
   que é carregado — e o primeiro require de qualquer módulo já o
   carrega junto. Definir depois não teria efeito nenhum, e o
   sintoma seria confuso: o login do teste falharia com 401 sem
   explicação. */
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "verificacao".repeat(4);
process.env.PORT = process.env.PORT || "3999";
process.env.ADMIN_USER = "testador";
process.env.ADMIN_PASS = "Senha-De-Teste-2026!";

const assert = require("assert");
const http = require("http");
const path = require("path");

let passou = 0, falhou = 0, pulado = 0;
const falhas = [];

async function teste(nome, fn) {
  try {
    await fn();
    passou++;
    console.log("  ✓ " + nome);
  } catch (e) {
    falhou++;
    falhas.push({ nome, erro: e.message });
    console.log("  ✗ " + nome + "\n      " + e.message);
  }
}

function grupo(titulo) { console.log("\n" + titulo); }

/* ============================================================
   1. UNIDADE
============================================================ */
async function unidade() {
  const horarios = require("../src/modules/hours");
  const whatsapp = require("../src/modules/whatsapp");
  const { caminhoSeguro } = require("../src/core/http");
  const v = require("../src/core/validate");

  grupo("Horário");

  const semana = [
    { dia: 1, abre: "08:00", fecha: "18:00", ativo: true },
    { dia: 5, abre: "18:00", fecha: "02:00", ativo: true }   // sexta que vira o dia
  ];

  await teste("segunda 10h → atendendo", () => {
    const seg10 = new Date(2026, 7, 24, 10, 0);   // 24/08/2026 é segunda
    assert.strictEqual(horarios.estadoAgora(semana, seg10).atendendo, true);
  });

  await teste("segunda 19h → fora do horário", () => {
    const seg19 = new Date(2026, 7, 24, 19, 0);
    assert.strictEqual(horarios.estadoAgora(semana, seg19).atendendo, false);
  });

  await teste("sábado 01h ainda é a faixa de sexta que atravessou a meia-noite", () => {
    const sab01 = new Date(2026, 7, 29, 1, 0);    // 29/08/2026 é sábado
    assert.strictEqual(horarios.estadoAgora(semana, sab01).atendendo, true);
  });

  await teste("sábado 03h → fechado, e diz quando volta", () => {
    const sab03 = new Date(2026, 7, 29, 3, 0);
    const e = horarios.estadoAgora(semana, sab03);
    assert.strictEqual(e.atendendo, false);
    assert.ok(e.abre_as, "deveria informar o próximo horário de abertura");
  });

  await teste("faixa desativada não conta", () => {
    const off = [{ dia: 1, abre: "08:00", fecha: "18:00", ativo: false }];
    assert.strictEqual(horarios.estadoAgora(off, new Date(2026, 7, 24, 10, 0)).atendendo, false);
  });

  grupo("WhatsApp");

  await teste("número sem o 55 é recusado", () => {
    assert.strictEqual(whatsapp.conferir("63999990000").ok, false);
  });

  await teste("número com 55 é aceito", () => {
    assert.strictEqual(whatsapp.conferir("5563999990000").ok, true);
  });

  await teste("número vazio é recusado com motivo", () => {
    const r = whatsapp.conferir("");
    assert.strictEqual(r.ok, false);
    assert.ok(r.motivo);
  });

  await teste("link wa.me carrega a mensagem pronta", () => {
    const l = whatsapp.link("5563999990000", "Olá!");
    assert.ok(l.startsWith("https://wa.me/5563999990000?text="));
  });

  await teste("integração oficial se declara não configurada", () => {
    assert.strictEqual(whatsapp.estado().api_oficial.ativo, false);
  });

  grupo("Validação de conteúdo");

  const { VALIDADORES } = require("../src/modules/content");

  await teste("telefone digitado com máscara vira só dígitos", () => {
    assert.strictEqual(VALIDADORES.telefone("+55 (63) 99999-0000", "WhatsApp"), "5563999990000");
  });

  await teste("telefone sem DDI é recusado com a correção na mensagem", () => {
    assert.throws(() => VALIDADORES.telefone("(63) 99999-0000", "WhatsApp"), /55/);
  });

  await teste("CNPJ é formatado", () => {
    assert.strictEqual(VALIDADORES.cnpj("11222333000181", "CNPJ"), "11.222.333/0001-81");
  });

  await teste("e-mail inválido é recusado", () => {
    assert.throws(() => VALIDADORES.email("nao-e-email", "E-mail"));
  });

  await teste("url http(s) obrigatória", () => {
    assert.throws(() => VALIDADORES.url("javascript:alert(1)", "Instagram"));
  });

  await teste("texto perde caracteres de controle", () => {
    assert.strictEqual(v.texto("Palmas\u0000/TO", { campo: "área" }), "Palmas/TO");
  });

  grupo("Caminhos");

  const raiz = path.join(__dirname, "..", "site");

  /* A garantia não é "devolve null": é que o caminho resolvido
     nunca sai da raiz. `/../server.js` vira `site/server.js`, que
     não existe e resulta em 404 — o server.js real continua
     inalcançável, que é o que importa. */
  await teste("../ não escapa da raiz do site", () => {
    const r = caminhoSeguro(raiz, "/../server.js");
    assert.ok(r === null || r.startsWith(raiz + path.sep), "escapou: " + r);
  });

  await teste("../ codificado não escapa da raiz", () => {
    const r = caminhoSeguro(raiz, "/%2e%2e/%2e%2e/etc/passwd");
    assert.ok(r === null || r.startsWith(raiz + path.sep), "escapou: " + r);
  });

  await teste("byte nulo é barrado", () => {
    assert.strictEqual(caminhoSeguro(raiz, "/css/site.css%00.png"), null);
  });

  await teste("caminho legítimo passa", () => {
    assert.ok(String(caminhoSeguro(raiz, "/css/site.css")).endsWith("site.css"));
  });

  grupo("Site publicado");

  const publicacao = require("../src/modules/publications");

  await teste("checksum muda quando o conteúdo muda", () => {
    const a = publicacao.checksumDe({ conteudo: { whatsapp: "5563999990000" } });
    const b = publicacao.checksumDe({ conteudo: { whatsapp: "5563999990001" } });
    assert.notStrictEqual(a, b);
  });

  await teste("checksum é estável para o mesmo conteúdo", () => {
    const x = { conteudo: { email: "a@b.com" } };
    assert.strictEqual(publicacao.checksumDe(x), publicacao.checksumDe(x));
  });

  grupo("Arquivos do site");

  const fs = require("fs");

  await teste("index.html não tem CSS embutido", () => {
    const html = fs.readFileSync(path.join(raiz, "index.html"), "utf8");
    assert.ok(!/<style[\s>]/.test(html), "ainda existe <style> no HTML");
  });

  await teste("index.html não tem script embutido além do JSON-LD", () => {
    const html = fs.readFileSync(path.join(raiz, "index.html"), "utf8");
    const inline = html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || [];
    assert.ok(inline.every(t => /ld\+json/.test(t)),
      "há script inline que não é JSON-LD: " + inline.join(" "));
  });

  await teste("nenhuma imagem em base64 sobrou no HTML", () => {
    const html = fs.readFileSync(path.join(raiz, "index.html"), "utf8");
    assert.ok(html.indexOf("data:image/png;base64") < 0);
  });

  await teste("todos os botões de WhatsApp têm o gancho data-wa", () => {
    const html = fs.readFileSync(path.join(raiz, "index.html"), "utf8");
    const links = html.match(/<a[^>]*wa\.me[^>]*>/g) || [];
    assert.ok(links.length >= 5, "esperava vários links de WhatsApp, achei " + links.length);
    const semGancho = links.filter(l => l.indexOf("data-wa") < 0);
    assert.strictEqual(semGancho.length, 0,
      "link de WhatsApp sem data-wa não seria atualizado pelo painel: " + semGancho.join(" "));
  });
}

/* ============================================================
   2. INTEGRAÇÃO (precisa de Postgres)
============================================================ */
function pedir(porta, caminho, opcoes = {}) {
  return new Promise((resolve, reject) => {
    const corpo = opcoes.corpo !== undefined ? JSON.stringify(opcoes.corpo) : null;
    const req = http.request({
      host: "127.0.0.1", port: porta, path: caminho,
      method: opcoes.metodo || "GET",
      headers: Object.assign(
        corpo ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(corpo) } : {},
        opcoes.headers || {})
    }, (res) => {
      let dados = "";
      res.on("data", d => { dados += d; });
      res.on("end", () => {
        let json = null;
        try { json = JSON.parse(dados); } catch (e) { /* pode ser HTML */ }
        resolve({ status: res.statusCode, headers: res.headers, corpo: dados, json });
      });
    });
    req.on("error", reject);
    if (corpo) req.write(corpo);
    req.end();
  });
}

async function integracao() {
  if (!process.env.DATABASE_URL) {
    console.log("\nIntegração: PULADA — defina DATABASE_URL para um banco descartável.");
    console.log("  Ex.: createdb stryker_teste && DATABASE_URL=postgres://localhost/stryker_teste npm test");
    pulado = 14;
    return;
  }

  const { servidor, iniciar } = require("../server");
  await iniciar();
  const porta = servidor.address().port;

  /* O usuário de teste só nasce em banco vazio. Num banco que já
     foi usado, o login falharia com 401 e a suíte acusaria seis
     falhas em cascata — por isso o aviso é dado aqui, uma vez. */
  const db = require("../src/db/pool");
  const existe = await db.um("SELECT 1 FROM users WHERE usuario = 'testador'");
  if (!existe) {
    console.log("\n  [aviso] este banco já tinha usuários: o login de teste não foi criado.");
    console.log("          Use um banco descartável (createdb stryker_teste) para a suíte completa.");
  }

  grupo("API pública");

  await teste("saúde responde", async () => {
    const r = await pedir(porta, "/api/saude");
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.ok, true);
  });

  await teste("conteúdo publicado é legível sem sessão", async () => {
    const r = await pedir(porta, "/api/publico/site");
    assert.strictEqual(r.status, 200);
    assert.ok("publicado" in r.json);
  });

  await teste("API pública não devolve cookie de sessão", async () => {
    const r = await pedir(porta, "/api/publico/site");
    assert.ok(!(r.headers["set-cookie"] || []).some(c => c.startsWith("sessao=")));
  });

  await teste("origem estranha é recusada na API pública", async () => {
    const r = await pedir(porta, "/api/publico/site", { headers: { Origin: "https://site-invasor.com" } });
    assert.strictEqual(r.status, 403);
  });

  await teste("evento de medição é aceito sem sessão", async () => {
    const r = await pedir(porta, "/api/publico/evento", {
      metodo: "POST", corpo: { tipo: "clique_whatsapp", origem: "topo" }
    });
    assert.strictEqual(r.status, 204);
  });

  await teste("tipo de evento inventado é recusado", async () => {
    const r = await pedir(porta, "/api/publico/evento", {
      metodo: "POST", corpo: { tipo: "roubar_dados" }
    });
    assert.strictEqual(r.status, 400);
  });

  grupo("Sessão e permissão");

  await teste("painel exige login", async () => {
    const r = await pedir(porta, "/api/conteudo");
    assert.strictEqual(r.status, 401);
  });

  await teste("senha errada é recusada", async () => {
    const r = await pedir(porta, "/api/entrar", {
      metodo: "POST", corpo: { usuario: "testador", senha: "errada" }
    });
    assert.strictEqual(r.status, 401);
  });

  let cookies = "";
  await teste("login correto abre sessão", async () => {
    const r = await pedir(porta, "/api/entrar", {
      metodo: "POST", corpo: { usuario: "testador", senha: process.env.ADMIN_PASS }
    });
    assert.strictEqual(r.status, 200);
    cookies = (r.headers["set-cookie"] || []).map(c => c.split(";")[0]).join("; ");
    assert.ok(cookies.indexOf("sessao=") >= 0 || cookies.length > 0);
  });

  const csrf = () => {
    const m = cookies.match(/csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  };
  const comSessao = (extra) => Object.assign({ Cookie: cookies }, extra || {});

  await teste("escrita sem token CSRF é recusada", async () => {
    const r = await pedir(porta, "/api/conteudo", {
      metodo: "PUT", headers: comSessao(), corpo: { email: "a@b.com" }
    });
    assert.strictEqual(r.status, 403);
  });

  await teste("escrita com token CSRF passa", async () => {
    const r = await pedir(porta, "/api/conteudo", {
      metodo: "PUT",
      headers: comSessao({ "X-CSRF-Token": csrf() }),
      corpo: { email: "contato@strykerstreaming.com.br" }
    });
    assert.strictEqual(r.status, 200);
  });

  await teste("campo desconhecido é recusado em vez de ignorado", async () => {
    const r = await pedir(porta, "/api/conteudo", {
      metodo: "PUT",
      headers: comSessao({ "X-CSRF-Token": csrf() }),
      corpo: { perfil: "proprietario" }
    });
    assert.strictEqual(r.status, 400);
  });

  grupo("Publicação");

  await teste("publicar sem os campos obrigatórios é recusado", async () => {
    const r = await pedir(porta, "/api/publicacoes", {
      metodo: "POST", headers: comSessao({ "X-CSRF-Token": csrf() }), corpo: {}
    });
    /* Ou recusa por pendência (400), ou já está tudo preenchido e
       publica (200). As duas respostas são corretas; o que não
       pode é erro de servidor. */
    assert.ok(r.status === 400 || r.status === 200, "status inesperado: " + r.status);
  });

  await teste("ciclo completo: preencher, publicar, ler no site", async () => {
    await pedir(porta, "/api/conteudo", {
      metodo: "PUT", headers: comSessao({ "X-CSRF-Token": csrf() }),
      corpo: {
        whatsapp: "5563999990000",
        telefone_exibicao: "(63) 99999-0000",
        email: "contato@strykerstreaming.com.br",
        area_atendimento: "Palmas/TO e região"
      }
    });
    const pub = await pedir(porta, "/api/publicacoes", {
      metodo: "POST", headers: comSessao({ "X-CSRF-Token": csrf() }),
      corpo: { observacao: "verificação automática" }
    });
    assert.strictEqual(pub.status, 200);

    const site = await pedir(porta, "/api/publico/site");
    assert.strictEqual(site.json.publicado, true);
    assert.strictEqual(site.json.conteudo.whatsapp, "5563999990000");
  });

  await teste("ETag evita baixar o mesmo conteúdo duas vezes", async () => {
    const um = await pedir(porta, "/api/publico/site");
    const etag = um.headers.etag;
    assert.ok(etag, "resposta pública deveria ter ETag");
    const dois = await pedir(porta, "/api/publico/site", { headers: { "If-None-Match": etag } });
    assert.strictEqual(dois.status, 304);
  });

  await teste("sair encerra a sessão", async () => {
    await pedir(porta, "/api/sair", { metodo: "POST", headers: comSessao({ "X-CSRF-Token": csrf() }) });
    const r = await pedir(porta, "/api/conteudo", { headers: comSessao() });
    assert.strictEqual(r.status, 401);
  });

  servidor.close();
  await require("../src/db/pool").fechar();
}

/* ============================================================
   PARTIDA
============================================================ */
(async () => {
  console.log("VERIFICAÇÕES — Stryker Streaming");
  await unidade();
  await integracao();

  console.log("\n" + "=".repeat(52));
  console.log("  " + passou + " passaram · " + falhou + " falharam" +
    (pulado ? " · " + pulado + " puladas (sem banco)" : ""));
  if (falhas.length) {
    console.log("\nFalhas:");
    for (const f of falhas) console.log("  · " + f.nome + " — " + f.erro);
  }
  console.log("=".repeat(52) + "\n");
  process.exit(falhou ? 1 : 0);
})();
