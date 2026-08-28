"use strict";
/* ============================================================
   PAINEL

   JavaScript direto, sem framework. Não é purismo: o painel tem
   seis telas e uma pessoa usando por vez. React custaria mais
   bytes que o painel inteiro para resolver um problema de
   sincronização de estado que aqui não existe.

   Regra que vale para tudo neste arquivo: esconder botão é
   cortesia com o usuário, não permissão. Quem decide o que pode
   ser feito é o servidor, em toda chamada.
============================================================ */
(function () {

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));

  let sessao = null;

  /* ---------- comunicação ---------- */
  function csrf() {
    const m = document.cookie.match(/(?:^|;\s*)csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : "";
  }

  async function api(caminho, opcoes) {
    const o = Object.assign({ headers: {} }, opcoes || {});
    o.headers["X-CSRF-Token"] = csrf();
    if (o.corpo !== undefined) {
      o.headers["Content-Type"] = "application/json";
      o.body = JSON.stringify(o.corpo);
      delete o.corpo;
    }
    const resp = await fetch(caminho, o);
    if (resp.status === 401) { location.href = "/entrar"; throw new Error("sessão expirada"); }
    const dados = resp.status === 204 ? null : await resp.json().catch(() => null);
    if (!resp.ok) {
      const erro = new Error((dados && dados.erro) || "falha na operação");
      erro.status = resp.status;
      erro.detalhes = dados && dados.detalhes;
      throw erro;
    }
    return dados;
  }

  function recado(msg, tipo) {
    const el = $("#recado");
    el.className = "aviso aviso--" + (tipo || "ok");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(recado._t);
    recado._t = setTimeout(() => { el.hidden = true; }, 6000);
  }

  function pode(permissao) {
    return sessao && sessao.permissoes.indexOf(permissao) >= 0;
  }

  const escapar = (s) => String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const quando = (iso) => new Date(iso).toLocaleString("pt-BR",
    { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

  /* ============================================================
     ABAS
  ============================================================ */
  const CARREGAR = {
    conteudo: carregarConteudo,
    horario: carregarHorario,
    publicar: carregarPublicacao,
    medicao: carregarMedicao,
    usuarios: carregarUsuarios,
    registro: carregarRegistro
  };

  function abrir(nome) {
    $$(".aba").forEach(b => b.setAttribute("aria-selected", String(b.dataset.aba === nome)));
    $$("main section").forEach(s => { s.hidden = s.id !== "sec-" + nome; });
    (CARREGAR[nome] || (() => {}))().catch(e => recado(e.message, "erro"));
  }

  /* ============================================================
     CONTEÚDO
  ============================================================ */
  async function carregarConteudo() {
    const dados = await api("/api/conteudo");
    const editavel = pode("conteudo.escrever");

    $("#campos").innerHTML = dados.itens.map(item => `
      <div class="campo">
        <label for="c-${escapar(item.chave)}">${escapar(item.rotulo || item.chave)}</label>
        <input id="c-${escapar(item.chave)}" data-chave="${escapar(item.chave)}"
               value="${escapar(item.valor)}" ${editavel ? "" : "disabled"}>
        ${item.ajuda ? `<span class="ajuda">${escapar(item.ajuda)}</span>` : ""}
      </div>`).join("");

    $("#salvarConteudo").disabled = !editavel;
    mostrarPendencias(dados.pendencias);
  }

  function mostrarPendencias(lista) {
    const el = $("#pendencias");
    if (!lista || !lista.length) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = "<b>Falta preencher antes de publicar:</b><ul>" +
      lista.map(p => "<li>" + escapar(p) + "</li>").join("") + "</ul>";
  }

  async function salvarConteudo() {
    const corpo = {};
    $$("#campos input[data-chave]").forEach(i => { corpo[i.dataset.chave] = i.value; });
    const r = await api("/api/conteudo", { method: "PUT", corpo });
    mostrarPendencias(r.pendencias);
    recado(r.alterados
      ? r.alterados + (r.alterados === 1 ? " campo salvo. " : " campos salvos. ") +
        "Publique para o site mudar."
      : "Nada mudou.", r.alterados ? "alerta" : "ok");
  }

  async function conferirWhatsapp() {
    const r = await api("/api/conteudo/whatsapp/conferir");
    const el = $("#resultadoWa");
    el.hidden = false;
    if (!r.ok) {
      el.className = "aviso aviso--erro";
      el.textContent = "Número com problema: " + r.motivo;
      return;
    }
    el.className = "aviso aviso--ok";
    el.innerHTML = "Número válido. Abra o link e confira se a conversa é a sua: " +
      `<a href="${escapar(r.link)}" target="_blank" rel="noopener">testar conversa</a>`;
  }

  /* ============================================================
     HORÁRIO
  ============================================================ */
  const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

  async function carregarHorario() {
    const dados = await api("/api/horarios");
    const editavel = pode("horario.escrever");

    const est = dados.agora;
    const caixa = $("#estadoAgora");
    caixa.className = "aviso aviso--" + (est.atendendo ? "ok" : "alerta");
    caixa.textContent = est.atendendo
      ? "Atendendo agora, até " + est.fecha_as + "."
      : (est.abre_as ? "Fora do horário. Volta a atender " + est.abre_em + " às " + est.abre_as + "."
                     : "Nenhuma faixa de horário ativa.");

    $("#faixas").innerHTML = "";
    dados.itens.forEach(f => desenharFaixa(f, editavel));
    $("#salvarHorario").disabled = !editavel;
    $("#addFaixa").disabled = !editavel;
  }

  function desenharFaixa(f, editavel) {
    const div = document.createElement("div");
    div.className = "horario";
    div.innerHTML = `
      <select data-campo="dia" ${editavel ? "" : "disabled"}>
        ${DIAS.map((d, i) => `<option value="${i}" ${i === f.dia ? "selected" : ""}>${d}</option>`).join("")}
      </select>
      <input type="time" data-campo="abre" value="${escapar(f.abre)}" ${editavel ? "" : "disabled"}>
      <input type="time" data-campo="fecha" value="${escapar(f.fecha)}" ${editavel ? "" : "disabled"}>
      <button class="btn btn--fantasma btn--pequeno" data-remover ${editavel ? "" : "disabled"}>Remover</button>`;
    div.querySelector("[data-remover]").addEventListener("click", () => div.remove());
    $("#faixas").appendChild(div);
  }

  async function salvarHorario() {
    const itens = $$("#faixas .horario").map(l => ({
      dia: parseInt($('[data-campo="dia"]', l).value, 10),
      abre: $('[data-campo="abre"]', l).value,
      fecha: $('[data-campo="fecha"]', l).value,
      ativo: true
    }));
    await api("/api/horarios", { method: "PUT", corpo: { itens } });
    recado("Horário salvo. Publique para o site mudar.", "alerta");
    await carregarHorario();
  }

  /* ============================================================
     PUBLICAÇÃO
  ============================================================ */
  async function carregarPublicacao() {
    const dados = await api("/api/publicacoes");
    const caixa = $("#estadoPublicacao");

    if (dados.pendencias.length) {
      caixa.className = "aviso aviso--erro";
      caixa.innerHTML = "<b>Não dá para publicar ainda.</b> Falta: " +
        dados.pendencias.map(escapar).join(", ") + ".";
    } else if (dados.alteracoes_nao_publicadas) {
      caixa.className = "aviso aviso--alerta";
      caixa.textContent = "Há alterações salvas que ainda não estão no ar. " +
        "Versão publicada: " + dados.versao_atual + ".";
    } else {
      caixa.className = "aviso aviso--ok";
      caixa.textContent = "O site está igual ao que você editou. Versão " + dados.versao_atual + ".";
    }

    $("#publicar").disabled = !pode("publicar.executar") || dados.pendencias.length > 0;

    $("#historico").innerHTML = dados.historico.length ? dados.historico.map(h => `
      <tr>
        <td><b>v${h.versao}</b></td>
        <td>${quando(h.publicado_em)}</td>
        <td>${escapar(h.publicado_por || "")}</td>
        <td>${escapar(h.observacao || (h.revertida_de ? "rollback da v" + h.revertida_de : ""))}</td>
        <td>${pode("publicar.reverter")
              ? `<button class="btn btn--fantasma btn--pequeno" data-voltar="${h.versao}">Voltar para esta</button>`
              : ""}</td>
      </tr>`).join("") : `<tr><td class="vazio">Nada publicado ainda.</td></tr>`;

    $$("#historico [data-voltar]").forEach(b => {
      b.addEventListener("click", async () => {
        const versao = b.dataset.voltar;
        if (!confirm("Voltar o site para o conteúdo da versão " + versao + "?")) return;
        try {
          const r = await api("/api/publicacoes/" + versao + "/reverter", { method: "POST" });
          recado("Site voltou para o conteúdo da v" + versao + " (nova versão " + r.versao + ").");
          await carregarPublicacao();
        } catch (e) { recado(e.message, "erro"); }
      });
    });
  }

  async function publicar() {
    try {
      const r = await api("/api/publicacoes", {
        method: "POST", corpo: { observacao: $("#observacao").value }
      });
      $("#observacao").value = "";
      recado(r.inalterado
        ? "Nada mudou desde a última publicação (v" + r.versao + ")."
        : "Publicado. O site está no ar na versão " + r.versao + ".");
      await carregarPublicacao();
    } catch (e) { recado(e.message, "erro"); }
  }

  /* ============================================================
     MEDIÇÃO
  ============================================================ */
  async function carregarMedicao() {
    const d = await api("/api/metricas?dias=30");
    const total = d.totais.whatsapp + d.totais.email;

    if (!total) {
      $("#medicao").innerHTML = `<p class="vazio">Nenhum contato registrado nos últimos ${d.dias} dias.
        Se o site acabou de entrar no ar, isso é esperado.</p>`;
      return;
    }

    const maior = Math.max.apply(null, d.por_origem.map(o => o.total));
    $("#medicao").innerHTML = `
      <p style="margin-bottom:16px">
        <b>${total}</b> contatos em ${d.dias} dias —
        ${d.totais.whatsapp} no WhatsApp, ${d.totais.email} por e-mail.
      </p>
      <table>
        <thead><tr><th>Onde</th><th>Canal</th><th>Cliques</th><th style="width:35%"></th></tr></thead>
        <tbody>${d.por_origem.map(o => `
          <tr>
            <td>${escapar(o.origem)}</td>
            <td>${o.tipo === "clique_whatsapp" ? "WhatsApp" : "E-mail"}</td>
            <td>${o.total}</td>
            <td><div class="barra"><i style="width:${Math.round(o.total / maior * 100)}%"></i></div></td>
          </tr>`).join("")}</tbody>
      </table>`;
  }

  /* ============================================================
     USUÁRIOS
  ============================================================ */
  async function carregarUsuarios() {
    if (!pode("usuarios.ler")) {
      $("#usuarios").innerHTML = `<tr><td class="vazio">Seu perfil não vê esta lista.</td></tr>`;
      return;
    }
    const d = await api("/api/usuarios");
    const podeEscrever = pode("usuarios.escrever");

    $("#usuarios").innerHTML = d.itens.map(u => `
      <tr>
        <td><b>${escapar(u.usuario)}</b></td>
        <td>${escapar(u.nome)}</td>
        <td>${escapar(u.perfil)}</td>
        <td>${u.ativo ? '<span class="etiqueta etiqueta--ok">ativo</span>'
                      : '<span class="etiqueta">desativado</span>'}
            ${u.totp_ativo ? '<span class="etiqueta etiqueta--ok">2FA</span>' : ""}</td>
        <td>${podeEscrever && u.usuario !== sessao.usuario.usuario
              ? `<button class="btn btn--fantasma btn--pequeno" data-alternar="${u.id}" data-ativo="${u.ativo}">
                   ${u.ativo ? "Desativar" : "Ativar"}</button>`
              : ""}</td>
      </tr>`).join("");

    $$("#usuarios [data-alternar]").forEach(b => {
      b.addEventListener("click", async () => {
        try {
          await api("/api/usuarios/" + b.dataset.alternar, {
            method: "PATCH", corpo: { ativo: b.dataset.ativo !== "true" }
          });
          recado("Usuário atualizado. As sessões dele foram encerradas.");
          await carregarUsuarios();
        } catch (e) { recado(e.message, "erro"); }
      });
    });

    const sel = $("#nPerfil");
    if (!sel.options.length) {
      sel.innerHTML = sessao.perfis.map(p =>
        `<option value="${p.id}">${p.id} — ${escapar(p.descricao)}</option>`).join("");
    }
  }

  async function criarUsuario() {
    try {
      const r = await api("/api/usuarios", {
        method: "POST",
        corpo: {
          usuario: $("#nUsuario").value, nome: $("#nNome").value,
          perfil: $("#nPerfil").value, senha_atual: $("#nSenhaAtual").value
        }
      });
      $("#nUsuario").value = $("#nNome").value = $("#nSenhaAtual").value = "";
      /* A senha aparece aqui e não vai para lugar nenhum: nem log,
         nem e-mail, nem banco (só o hash). Por isso o alerta é
         bloqueante — some da tela e acabou. */
      alert("Usuário criado.\n\nSenha temporária: " + r.senha_temporaria +
            "\n\nAnote agora: ela não será mostrada de novo.");
      await carregarUsuarios();
    } catch (e) {
      if (e.status === 428) recado("Confirme sua senha no campo indicado.", "alerta");
      else recado(e.message, "erro");
    }
  }

  /* ============================================================
     REGISTRO
  ============================================================ */
  async function carregarRegistro() {
    if (!pode("auditoria.ler")) {
      $("#registro").innerHTML = `<tr><td class="vazio">Seu perfil não vê o registro.</td></tr>`;
      return;
    }
    const d = await api("/api/registro?limite=100");
    $("#registro").innerHTML = d.itens.length ? d.itens.map(l => `
      <tr>
        <td style="white-space:nowrap;color:var(--ash)">${quando(l.ocorrido_em)}</td>
        <td>${escapar(l.descricao || l.acao)}</td>
      </tr>`).join("") : `<tr><td class="vazio">Nada registrado ainda.</td></tr>`;
  }

  /* ============================================================
     PARTIDA
  ============================================================ */
  async function iniciar() {
    sessao = await api("/api/sessao");
    $("#quem").textContent = sessao.usuario.nome + " · " + sessao.usuario.perfil;

    $$(".aba").forEach(b => b.addEventListener("click", () => abrir(b.dataset.aba)));
    $("#sair").addEventListener("click", async () => {
      await api("/api/sair", { method: "POST" });
      location.href = "/entrar";
    });

    $("#salvarConteudo").addEventListener("click", () => salvarConteudo().catch(e => recado(e.message, "erro")));
    $("#conferirWa").addEventListener("click", () => conferirWhatsapp().catch(e => recado(e.message, "erro")));
    $("#salvarHorario").addEventListener("click", () => salvarHorario().catch(e => recado(e.message, "erro")));
    $("#addFaixa").addEventListener("click", () => desenharFaixa({ dia: 1, abre: "08:00", fecha: "18:00" }, true));
    $("#publicar").addEventListener("click", publicar);
    $("#criarUsuario").addEventListener("click", criarUsuario);

    abrir("conteudo");
  }

  iniciar().catch(e => {
    console.error(e);
    recado("Não consegui carregar o painel: " + e.message, "erro");
  });
})();
