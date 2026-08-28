"use strict";
/* ============================================================
   VALIDAÇÃO DE ENTRADA
   Nada vindo do cliente entra cru. Todo campo é lido por uma
   função daqui, que corta tamanho, tipa e normaliza. O que não
   passa por aqui não chega ao SQL.
============================================================ */
const config = require("../config");
const { ErroHttp } = require("./http");

function texto(v, { max = 255, min = 0, campo = "campo", obrigatorio = false, padrao = "" } = {}) {
  if (v === undefined || v === null) {
    if (obrigatorio) throw new ErroHttp(400, "informe " + campo);
    return padrao;
  }
  if (typeof v === "object") throw new ErroHttp(400, campo + " inválido");
  /* Remove caracteres de controle: eles não têm uso legítimo em
     nome de lanche e sujam log, CSV e o próprio site. */
  const s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
  if (obrigatorio && !s) throw new ErroHttp(400, "informe " + campo);
  if (s && s.length < min) throw new ErroHttp(400, campo + " precisa de ao menos " + min + " caracteres");
  return s;
}

function textoLongo(v, opcoes) {
  return texto(v, Object.assign({ max: 4000 }, opcoes || {}));
}

function inteiro(v, { min = -2147483648, max = 2147483647, padrao = 0, campo = "campo" } = {}) {
  if (v === undefined || v === null || v === "") return padrao;
  const n = typeof v === "number" ? Math.trunc(v) : parseInt(String(v), 10);
  if (!Number.isFinite(n)) throw new ErroHttp(400, campo + " precisa ser um número inteiro");
  return Math.min(max, Math.max(min, n));
}

function dinheiro(v, { campo = "valor", padrao = 0, max = 99999.99 } = {}) {
  if (v === undefined || v === null || v === "") return padrao;
  let n;
  if (typeof v === "number") n = v;
  else {
    /* Aceita "29,90", "29.90" e "1.234,56". */
    const s = String(v).trim().replace(/\s/g, "");
    const br = /^\d{1,3}(\.\d{3})*(,\d{1,2})?$/.test(s);
    n = parseFloat(br ? s.replace(/\./g, "").replace(",", ".") : s.replace(",", "."));
  }
  if (!Number.isFinite(n)) throw new ErroHttp(400, campo + " precisa ser um número");
  if (n < 0) throw new ErroHttp(400, campo + " não pode ser negativo");
  if (n > max) throw new ErroHttp(400, campo + " acima do limite permitido");
  return Math.round(n * 100) / 100;
}

/* Id vindo da URL. Sem isto, "/api/produtos/abc" vira NaN, chega no
   Postgres e volta como 500 — quando é claramente um 400. */
function id(v, { campo = "id" } = {}) {
  const s = String(v == null ? "" : v).trim();
  if (!/^\d{1,15}$/.test(s)) throw new ErroHttp(400, campo + " inválido");
  const n = parseInt(s, 10);
  if (!n || n < 1) throw new ErroHttp(400, campo + " inválido");
  return n;
}

function listaIds(v, { max = 200, campo = "lista" } = {}) {
  if (!v) return [];
  if (!Array.isArray(v)) throw new ErroHttp(400, campo + " precisa ser uma lista");
  return v.slice(0, max).map(x => id(x, { campo }));
}

function booleano(v, padrao = false) {
  if (v === undefined || v === null || v === "") return padrao;
  if (typeof v === "boolean") return v;
  return /^(1|true|sim|yes|on)$/i.test(String(v));
}

function opcao(v, permitidos, { padrao, campo = "campo" } = {}) {
  if (v === undefined || v === null || v === "") {
    if (padrao !== undefined) return padrao;
    throw new ErroHttp(400, "informe " + campo);
  }
  const s = String(v);
  if (permitidos.indexOf(s) < 0) throw new ErroHttp(400, campo + " inválido");
  return s;
}

function slug(v, { campo = "identificador", max = 60, obrigatorio = false } = {}) {
  const s = String(v == null ? "" : v).toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max);
  if (obrigatorio && !s) throw new ErroHttp(400, "informe " + campo);
  return s;
}

/* Telefone brasileiro: guarda só dígitos, com DDI 55 quando dá para inferir. */
function telefone(v, { campo = "telefone", obrigatorio = false } = {}) {
  if (v === undefined || v === null || String(v).trim() === "") {
    if (obrigatorio) throw new ErroHttp(400, "informe " + campo);
    return null;
  }
  let d = String(v).replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  if (d.length < 10 || d.length > 15) throw new ErroHttp(400, campo + " não parece um número válido");
  return d;
}

function email(v, { obrigatorio = false } = {}) {
  if (!v) {
    if (obrigatorio) throw new ErroHttp(400, "informe o e-mail");
    return null;
  }
  const s = String(v).trim().toLowerCase().slice(0, 180);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) throw new ErroHttp(400, "e-mail inválido");
  return s;
}

function corHex(v, { padrao = null, campo = "cor" } = {}) {
  if (!v) return padrao;
  const s = String(v).trim();
  if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s)) throw new ErroHttp(400, campo + " precisa ser um código hexadecimal, como #E8442B");
  return s.toUpperCase();
}

/* URL externa. Só http(s), e sem credencial embutida — é a porta
   por onde open redirect e SSRF costumam entrar. */
function url(v, { campo = "endereço", obrigatorio = false, max = 500 } = {}) {
  if (!v) {
    if (obrigatorio) throw new ErroHttp(400, "informe " + campo);
    return null;
  }
  const s = String(v).trim().slice(0, max);
  let u;
  try { u = new URL(s); } catch (e) { throw new ErroHttp(400, campo + " precisa começar com https://"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ErroHttp(400, campo + " precisa começar com https://");
  if (u.username || u.password) throw new ErroHttp(400, campo + " inválido");
  return u.toString();
}

/* Aceita AAAA-MM-DD ou DD/MM/AAAA. Devolve AAAA-MM-DD ou null. */
function data(v, { campo = "data" } = {}) {
  if (!v) return null;
  let s = String(v).trim();
  const br = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (br) s = br[3] + "-" + br[2] + "-" + br[1];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErroHttp(400, campo + " inválida");
  const d = new Date(s + "T12:00:00Z");
  if (isNaN(d.getTime())) throw new ErroHttp(400, campo + " inválida");
  if (d.toISOString().slice(0, 10) !== s) throw new ErroHttp(400, campo + " não existe no calendário");
  return s;
}

function dataHora(v, { campo = "data e hora" } = {}) {
  if (!v) return null;
  const d = new Date(v);
  if (isNaN(d.getTime())) throw new ErroHttp(400, campo + " inválida");
  return d.toISOString();
}

/* "18:00" — o formato que a lanchonete usa para abrir e fechar. */
function hora(v, { campo = "horário", padrao = null } = {}) {
  if (v === undefined || v === null || v === "") return padrao;
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new ErroHttp(400, campo + " precisa estar no formato 18:00");
  const h = parseInt(m[1], 10), min = parseInt(m[2], 10);
  if (h > 23 || min > 59) throw new ErroHttp(400, campo + " inválido");
  return String(h).padStart(2, "0") + ":" + m[2];
}

/* 0 = domingo … 6 = sábado. Mesma convenção do Date.getDay(). */
function diasSemana(v, { campo = "dias da semana" } = {}) {
  if (!v) return [0, 1, 2, 3, 4, 5, 6];
  if (!Array.isArray(v)) throw new ErroHttp(400, campo + " inválido");
  const set = new Set();
  for (const d of v) {
    const n = parseInt(d, 10);
    if (!Number.isFinite(n) || n < 0 || n > 6) throw new ErroHttp(400, campo + " inválido");
    set.add(n);
  }
  return [...set].sort();
}

function listaTexto(v, { max = 20, maxCada = 40 } = {}) {
  if (!v) return [];
  const bruta = Array.isArray(v) ? v : String(v).split(",");
  const vistos = new Set();
  const saida = [];
  for (const item of bruta) {
    const s = texto(item, { max: maxCada });
    if (!s || vistos.has(s.toLowerCase())) continue;
    vistos.add(s.toLowerCase());
    saida.push(s);
    if (saida.length >= max) break;
  }
  return saida;
}

/* ---------- imagem ----------
   Aqui só fazemos o portão de entrada: o formato é aceitável e o
   tamanho cabe? A validação profunda (assinatura do arquivo,
   dimensão, bomba de descompressão) mora em core/storage.js, que
   é quem de fato grava o byte. Duplicar aquela lógica aqui daria
   duas verdades sobre o que é uma imagem válida.

   Nada de SVG em nenhum dos dois: SVG é documento com script
   dentro, não imagem. */
function imagem(v, { campo = "imagem", obrigatorio = false } = {}) {
  if (!v) {
    if (obrigatorio) throw new ErroHttp(400, "envie " + campo);
    return null;
  }
  const s = String(v).trim();
  if (/^https?:\/\//i.test(s)) return url(s, { campo, max: 500 });
  if (s.startsWith(config.armazenamento.baseUrl + "/")) return s;   // já é arquivo nosso

  const m = s.match(/^data:(image\/(?:jpeg|png|webp|avif|gif));base64,[A-Za-z0-9+/=\s]+$/i);
  if (!m) throw new ErroHttp(400, campo + ": envie um arquivo JPG, PNG, WebP ou AVIF");

  /* Estimativa do tamanho real a partir do base64, sem decodificar:
     evita alocar 8 MB só para descobrir que passou do limite. */
  const bytes = Math.floor((s.length - s.indexOf(",") - 1) * 0.75);
  if (bytes > config.limiteImagemBytes) {
    throw new ErroHttp(400, campo + ": arquivo acima de " +
      Math.round(config.limiteImagemBytes / 1024 / 1024) + " MB. Reduza antes de enviar.");
  }
  return s;
}

/* Aceita apenas nomes de coluna que o próprio servidor conhece —
   é assim que ordenação dinâmica deixa de ser porta de SQL injection. */
function ordenacao(v, permitidos, padrao) {
  if (!v) return padrao;
  const [campo, dir] = String(v).split(":");
  if (permitidos.indexOf(campo) < 0) return padrao;
  return campo + (String(dir).toLowerCase() === "asc" ? " ASC" : " DESC");
}

/* Lê só as chaves declaradas. É a defesa contra mass assignment:
   um corpo com {"perfil":"proprietario"} numa rota que não expõe
   perfil simplesmente perde o campo. */
function somenteCampos(corpo, permitidos) {
  const saida = {};
  for (const k of permitidos) if (corpo[k] !== undefined) saida[k] = corpo[k];
  return saida;
}

module.exports = {
  texto, textoLongo, inteiro, dinheiro, id, listaIds, booleano, opcao, slug,
  telefone, email, corHex, url, data, dataHora, hora, diasSemana,
  listaTexto, imagem, ordenacao, somenteCampos
};
