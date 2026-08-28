"use strict";
/* ============================================================
   NÚCLEO HTTP
   Roteador minúsculo com :parametro, sem framework. O que existe
   aqui é o mínimo para não repetir plumbing em cada rota.
============================================================ */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

class ErroHttp extends Error {
  /* `publica` marca mensagens que podem ser mostradas ao usuário
     final. Tudo que não for marcado vira texto genérico em produção. */
  constructor(status, mensagem, detalhes) {
    super(mensagem);
    this.status = status;
    this.detalhes = detalhes || null;
    this.publica = status < 500;
  }
}

function compilar(padrao) {
  const partes = padrao.split("/").filter(Boolean);
  return {
    partes,
    casar(caminho) {
      const alvo = caminho.split("/").filter(Boolean);
      if (alvo.length !== partes.length) return null;
      const params = {};
      for (let i = 0; i < partes.length; i++) {
        if (partes[i].startsWith(":")) {
          try { params[partes[i].slice(1)] = decodeURIComponent(alvo[i]); }
          catch (e) { return null; }
        } else if (partes[i] !== alvo[i]) return null;
      }
      return params;
    }
  };
}

class Roteador {
  constructor() { this.rotas = []; }
  add(metodo, padrao, handler, opcoes) {
    this.rotas.push({ metodo, padrao: compilar(padrao), texto: padrao, handler, opcoes: opcoes || {} });
    return this;
  }
  get(p, h, o) { return this.add("GET", p, h, o); }
  post(p, h, o) { return this.add("POST", p, h, o); }
  put(p, h, o) { return this.add("PUT", p, h, o); }
  patch(p, h, o) { return this.add("PATCH", p, h, o); }
  delete(p, h, o) { return this.add("DELETE", p, h, o); }
  options(p, h, o) { return this.add("OPTIONS", p, h, o); }

  resolver(metodo, caminho) {
    let caminhoExiste = false;
    for (const r of this.rotas) {
      const params = r.padrao.casar(caminho);
      if (!params) continue;
      caminhoExiste = true;
      if (r.metodo === metodo) return { rota: r, params };
    }
    return caminhoExiste ? { erro405: true } : null;
  }
}

/* ---------- corpo da requisição ---------- */
function lerCorpo(req, limiteBytes) {
  const max = limiteBytes || 256 * 1024;
  return new Promise((resolve, reject) => {
    const declarado = parseInt(req.headers["content-length"], 10);
    if (Number.isFinite(declarado) && declarado > max) {
      reject(new ErroHttp(413, "conteúdo grande demais"));
      req.resume();
      return;
    }
    const pedacos = [];
    let tam = 0;
    req.on("data", (c) => {
      tam += c.length;
      if (tam > max) {
        reject(new ErroHttp(413, "conteúdo grande demais"));
        req.destroy();
        return;
      }
      pedacos.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(pedacos).toString("utf8")));
    req.on("error", () => reject(new ErroHttp(400, "falha ao ler o conteúdo enviado")));
  });
}

async function lerJson(req, limiteBytes) {
  const bruto = await lerCorpo(req, limiteBytes);
  if (!bruto.trim()) return {};
  let dados;
  try { dados = JSON.parse(bruto); }
  catch (e) { throw new ErroHttp(400, "conteúdo enviado está mal formatado"); }
  /* Corpo precisa ser objeto. Array ou escalar no lugar de objeto é
     quase sempre tentativa de confundir a leitura de campos. */
  if (dados === null || typeof dados !== "object" || Array.isArray(dados)) {
    throw new ErroHttp(400, "conteúdo enviado está mal formatado");
  }
  return dados;
}

/* ---------- respostas ---------- */
function json(res, status, dados, cabecalhos) {
  if (res.writableEnded) return;
  const corpo = JSON.stringify(dados === undefined ? null : dados);
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(corpo),
    "Cache-Control": "no-store"
  }, cabecalhos || {}));
  res.end(corpo);
}

function texto(res, status, corpo, tipo) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": (tipo || "text/plain") + "; charset=utf-8",
    "Content-Length": Buffer.byteLength(corpo),
    "Cache-Control": "no-store"
  });
  res.end(corpo);
}

/* JSON cacheável com ETag. É assim que o site reaproveita o
   catálogo inteiro: se a versão não mudou, volta 304 sem corpo. */
function jsonComEtag(req, res, dados, { etag, maxAge = 30, publico = true } = {}) {
  const corpo = JSON.stringify(dados);
  const tag = etag || 'W/"' + crypto.createHash("sha256").update(corpo).digest("hex").slice(0, 16) + '"';
  const controle = (publico ? "public" : "private") +
    ", max-age=" + maxAge + ", stale-while-revalidate=300";

  const enviado = req.headers["if-none-match"];
  if (enviado && enviado.split(",").some(t => t.trim() === tag)) {
    res.writeHead(304, { ETag: tag, "Cache-Control": controle });
    res.end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(corpo),
    "Cache-Control": controle,
    ETag: tag
  });
  res.end(corpo);
}

const TIPOS = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8"
};

function servirArquivo(req, res, arquivo, { semCache, maxAge = 300 } = {}) {
  fs.stat(arquivo, (err, st) => {
    if (err || !st.isFile()) { texto(res, 404, "Não encontrado"); return; }
    const tag = 'W/"' + st.size.toString(36) + "-" + Math.floor(st.mtimeMs).toString(36) + '"';
    if (!semCache && req.headers["if-none-match"] === tag) {
      res.writeHead(304, { ETag: tag });
      res.end();
      return;
    }
    fs.readFile(arquivo, (err2, buf) => {
      if (err2) { texto(res, 404, "Não encontrado"); return; }
      res.writeHead(200, {
        "Content-Type": TIPOS[path.extname(arquivo).toLowerCase()] || "application/octet-stream",
        "Content-Length": buf.length,
        "Cache-Control": semCache ? "no-store" : "public, max-age=" + maxAge,
        "X-Content-Type-Options": "nosniff",
        ETag: tag
      });
      res.end(buf);
    });
  });
}

/* Resolve caminho dentro de uma raiz, barrando path traversal. */
function caminhoSeguro(raiz, pedido) {
  let bruto;
  try { bruto = decodeURIComponent(pedido); } catch (e) { return null; }
  if (bruto.indexOf("\0") >= 0) return null;
  const limpo = path.normalize(bruto).replace(/^(\.\.[/\\])+/, "");
  const alvo = path.join(raiz, limpo);
  const raizReal = path.resolve(raiz) + path.sep;
  if (!path.resolve(alvo).startsWith(raizReal)) return null;
  return alvo;
}

function ipDe(req) {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (xff || req.socket.remoteAddress || "").slice(0, 60);
}

module.exports = {
  ErroHttp, Roteador, lerCorpo, lerJson,
  json, texto, jsonComEtag, servirArquivo, caminhoSeguro, ipDe
};
