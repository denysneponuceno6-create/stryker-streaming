"use strict";
/* ============================================================
   PUBLICAÇÃO

   O que o painel edita não vai ao ar sozinho. Publicar congela o
   conteúdo atual num JSON (o snapshot), grava com número de
   versão e passa a ser o que o site lê. Três consequências
   práticas:

   1. Reverter é copiar uma linha. Errou o telefone? Volta a
      versão anterior em um clique, sem procurar o valor antigo.
   2. A leitura pública é uma consulta por chave, sem JOIN.
   3. O site sobrevive ao banco. Toda publicação também é gravada
      em disco; se o Postgres cair, o visitante continua vendo o
      número certo, com um aviso interno de que está degradado.

   Entidade: site_publications. API: /api/publicacoes.
   Permissão: publicar.executar / publicar.reverter.
============================================================ */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const db = require("../db/pool");
const config = require("../config");
const auditoria = require("../core/audit");
const { ErroHttp } = require("../core/http");
const c = require("./_comum");

const conteudo = require("./content");
const horarios = require("./hours");

const ARQUIVO_CACHE = path.join(config.cacheDir, "publicacao.json");

/* ---------- montar o snapshot ---------- */
async function montar() {
  const [campos, faixas] = await Promise.all([conteudo.mapa(), horarios.listar()]);
  return {
    gerado_em: new Date().toISOString(),
    negocio: config.negocio.nome,
    conteudo: Object.assign({}, campos, {
      horarios: faixas.map(f => ({ dia: f.dia, abre: f.abre, fecha: f.fecha, ativo: f.ativo }))
    })
  };
}

function checksumDe(snapshot) {
  return crypto.createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0, 32);
}

/* ---------- publicar ---------- */
async function publicar(observacao, ctx) {
  const pendentes = await conteudo.pendencias();
  if (pendentes.length) {
    /* Recusar antes é a diferença entre um site incompleto e um
       site errado no ar. A mensagem diz o que falta, não "dados
       inválidos". */
    throw new ErroHttp(400, "antes de publicar, preencha: " + pendentes.join(", "));
  }

  const snapshot = await montar();
  const checksum = checksumDe(snapshot);

  const atual = await db.um(
    "SELECT versao, checksum FROM site_publications ORDER BY versao DESC LIMIT 1");
  if (atual && atual.checksum === checksum) {
    /* Publicar duas vezes a mesma coisa cria versão nova sem
       diferença nenhuma e polui o histórico que alguém vai
       precisar ler depois de um erro. */
    return { versao: atual.versao, inalterado: true };
  }

  const versao = (atual ? atual.versao : 0) + 1;
  const linha = await db.um(
    `INSERT INTO site_publications (versao, snapshot, checksum, publicado_por, observacao)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, versao, publicado_em`,
    [versao, JSON.stringify(snapshot), checksum, c.quem(ctx), observacao || null]);

  await gravarCache({ publicado: true, versao, checksum, conteudo: snapshot.conteudo });
  await limparAntigas();

  await auditoria.registrar(ctx, {
    acao: "site.publicado", recurso: "site_publications", recursoId: linha.id,
    descricao: c.quem(ctx) + " publicou a versão " + versao + " do site",
    depois: { versao, checksum }
  });

  return { versao, publicado_em: linha.publicado_em, inalterado: false };
}

/* ---------- reverter ----------
   Não apaga a versão errada: cria uma nova com o conteúdo da
   antiga. O histórico continua contando a verdade, inclusive o
   erro — que é justamente o que se quer poder auditar depois. */
async function reverter(versaoAlvo, ctx) {
  const alvo = await db.um(
    "SELECT versao, snapshot, checksum FROM site_publications WHERE versao = $1", [versaoAlvo]);
  if (!alvo) throw new ErroHttp(404, "versão não encontrada");

  const topo = await db.um("SELECT versao FROM site_publications ORDER BY versao DESC LIMIT 1");
  const nova = topo.versao + 1;

  await db.um(
    `INSERT INTO site_publications (versao, snapshot, checksum, publicado_por, observacao, revertida_de)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [nova, JSON.stringify(alvo.snapshot), alvo.checksum, c.quem(ctx),
     "rollback para a versão " + versaoAlvo, versaoAlvo]);

  await gravarCache({
    publicado: true, versao: nova, checksum: alvo.checksum,
    conteudo: (alvo.snapshot || {}).conteudo || {}
  });

  await auditoria.registrar(ctx, {
    acao: "site.revertido", recurso: "site_publications", recursoId: nova,
    descricao: c.quem(ctx) + " voltou o site para o conteúdo da versão " + versaoAlvo,
    depois: { versao: nova, revertida_de: versaoAlvo }
  });

  return { versao: nova, revertida_de: versaoAlvo };
}

/* ---------- leitura pública ---------- */
async function publicado() {
  try {
    const linha = await db.um(
      `SELECT versao, checksum, snapshot, publicado_em
         FROM site_publications ORDER BY versao DESC LIMIT 1`);
    if (!linha) return { publicado: false, versao: 0, conteudo: {} };
    return {
      publicado: true,
      versao: linha.versao,
      checksum: linha.checksum,
      publicado_em: linha.publicado_em,
      conteudo: (linha.snapshot || {}).conteudo || {}
    };
  } catch (e) {
    /* Banco fora do ar: o site não pode cair junto. Lê a última
       publicação gravada em disco e sinaliza `degradado` para o
       monitoramento — o visitante não precisa saber, mas quem
       cuida da VPS precisa. */
    const cache = lerCache();
    if (cache) return Object.assign({ degradado: true }, cache);
    throw e;
  }
}

/* Endpoint de 30 bytes que o site pergunta para saber se vale a
   pena baixar o JSON de novo. */
async function versaoAtual() {
  try {
    const l = await db.um("SELECT versao FROM site_publications ORDER BY versao DESC LIMIT 1");
    return l ? l.versao : 0;
  } catch (e) {
    const cache = lerCache();
    return cache ? cache.versao : 0;
  }
}

async function historico(limite) {
  return db.todos(
    `SELECT versao, publicado_em, publicado_por, observacao, revertida_de, checksum
       FROM site_publications ORDER BY versao DESC LIMIT $1`, [Math.min(200, limite || 30)]);
}

/* ---------- cache em disco ---------- */
async function gravarCache(dados) {
  try {
    fs.mkdirSync(config.cacheDir, { recursive: true });
    /* Grava em arquivo temporário e renomeia: rename é atômico no
       mesmo sistema de arquivos, então nunca existe um instante em
       que o cache está pela metade. */
    const tmp = ARQUIVO_CACHE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(dados));
    fs.renameSync(tmp, ARQUIVO_CACHE);
  } catch (e) {
    console.error("[publicacao] não consegui gravar o cache em disco:", e.message);
  }
}

function lerCache() {
  try {
    return JSON.parse(fs.readFileSync(ARQUIVO_CACHE, "utf8"));
  } catch (e) {
    return null;
  }
}

/* Histórico não cresce para sempre. O padrão guarda as últimas 60
   publicações — o suficiente para voltar meses atrás num site que
   muda poucas vezes por mês. */
async function limparAntigas() {
  await db.query(
    `DELETE FROM site_publications
      WHERE versao <= (SELECT max(versao) - $1 FROM site_publications)`,
    [config.retencaoVersoes]);
}

module.exports = {
  montar, publicar, reverter, publicado, versaoAtual, historico,
  gravarCache, lerCache, checksumDe
};
