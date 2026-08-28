"use strict";
/* ============================================================
   TELA DE ENTRADA
   Arquivo separado do painel de propósito: a CSP do painel não
   permite script inline, e quem ainda não entrou não precisa
   baixar o painel inteiro.
============================================================ */
(function () {
  const $ = (s) => document.querySelector(s);
  const aviso = $("#aviso");
  const botao = $("#botao");

  function mostrarErro(msg) {
    aviso.textContent = msg;
    aviso.hidden = false;
  }

  function csrf() {
    const m = document.cookie.match(/(?:^|;\s*)csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }

  async function entrar() {
    aviso.hidden = true;
    botao.disabled = true;
    botao.textContent = "Entrando…";

    try {
      const resp = await fetch("/api/entrar", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf() },
        body: JSON.stringify({
          usuario: $("#usuario").value.trim(),
          senha: $("#senha").value,
          codigo: $("#codigo").value.trim()
        })
      });
      const dados = await resp.json().catch(() => ({}));

      if (resp.status === 428 && dados.detalhes && dados.detalhes.exige === "totp") {
        $("#campoCodigo").hidden = false;
        $("#codigo").focus();
        mostrarErro("Informe o código do seu aplicativo autenticador.");
        return;
      }
      if (!resp.ok) {
        mostrarErro(dados.erro || "Não foi possível entrar.");
        return;
      }

      /* `proximo` só é aceito se for um caminho interno: sem essa
         checagem, um link com ?proximo=https://outro.site vira
         redirecionamento aberto. */
      const proximo = new URLSearchParams(location.search).get("proximo") || "/painel";
      location.href = /^\/[^/]/.test(proximo) ? proximo : "/painel";

    } catch (e) {
      mostrarErro("Sem conexão com o servidor.");
    } finally {
      botao.disabled = false;
      botao.textContent = "Entrar";
    }
  }

  botao.addEventListener("click", entrar);
  document.addEventListener("keydown", (e) => { if (e.key === "Enter") entrar(); });
})();
