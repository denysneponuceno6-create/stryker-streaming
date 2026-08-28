"use strict";
/* ============================================================
   WHATSAPP

   O botão do site usa link `wa.me`. Não é integração: não precisa
   de token, não precisa de aprovação da Meta, funciona hoje para
   todo mundo e não tem como quebrar sozinho.

   A API oficial (WhatsApp Business Platform) tem lugar reservado
   aqui. Enquanto não houver credencial, o sistema responde
   "integração não configurada" — nunca simula envio nem inventa
   número de mensagem entregue.

   O que este projeto não vai usar, e o motivo: Baileys, Venom e
   qualquer automação do WhatsApp Web. Além de violar os termos,
   é o caminho mais rápido para o número do negócio ser banido —
   e num negócio de atendimento o número É o negócio.
============================================================ */
const config = require("../config");

/* Monta o link com a mensagem já escrita. Mensagem pronta muda a
   taxa de resposta: quem abre a conversa com "Olá! Quero
   configurar minha Smart TV" já disse o que precisa, e o
   atendente responde direto em vez de perguntar o óbvio. */
function link(numero, mensagem) {
  const digitos = String(numero || "").replace(/\D/g, "");
  if (!digitos) return null;
  const base = "https://wa.me/" + digitos;
  return mensagem ? base + "?text=" + encodeURIComponent(mensagem) : base;
}

/* Confere o erro mais caro e mais comum: número sem o 55 na
   frente. O link abre, a conversa não existe, e ninguém percebe
   porque o botão "funciona". */
function conferir(numero) {
  const d = String(numero || "").replace(/\D/g, "");
  if (!d) return { ok: false, motivo: "número não preenchido" };
  if (d.length < 12) return { ok: false, motivo: "faltou o código do país (55)" };
  if (!d.startsWith("55")) return { ok: false, motivo: "o número não começa com 55" };
  if (d.length > 13) return { ok: false, motivo: "número com dígitos demais" };
  return { ok: true, numero: d };
}

/* Estado das integrações, para o painel mostrar a verdade. */
function estado() {
  return {
    link_direto: { ativo: true, descricao: "Link wa.me. Funciona sem credencial." },
    api_oficial: {
      ativo: config.integracaoConfigurada.whatsappApi,
      descricao: config.integracaoConfigurada.whatsappApi
        ? "Credenciais presentes no ambiente."
        : "Integração não configurada. Nenhuma mensagem é enviada pelo sistema."
    },
    instagram: {
      ativo: config.integracaoConfigurada.instagram,
      descricao: config.integracaoConfigurada.instagram
        ? "Credenciais presentes no ambiente."
        : "Integração não configurada."
    }
  };
}

module.exports = { link, conferir, estado };
