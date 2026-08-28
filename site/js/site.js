"use strict";
/* ============================================================
   SITE PÚBLICO — comportamento

   Duas responsabilidades, nesta ordem de importância:

   1. A página funciona sozinha. Todo o conteúdo fixo já está no
      HTML. Se o backend cair, se o JSON demorar, se o JavaScript
      falhar, o visitante continua vendo a página inteira e o
      botão do WhatsApp continua abrindo conversa.

   2. O que muda com o tempo chega depois. Telefone, e-mail, área
      de atendimento, horário e redes sociais vêm de um JSON só
      (`/api/publico/site`) e substituem os placeholders. É o que
      permite trocar o número do WhatsApp pelo painel, sem editar
      HTML e sem subir arquivo.

   A ordem importa: hidratar é melhoria, nunca requisito. Por isso
   nada aqui usa `await` antes de desenhar, e toda troca é feita
   dentro de try/catch — um campo novo com formato inesperado não
   pode derrubar o menu.
============================================================ */

(function () {

  /* A API responde na mesma origem quando o site é servido pelo
     próprio Node. Com o site num CDN, basta apontar aqui — e
     incluir esta origem em SITE_ORIGIN no servidor, senão o CORS
     recusa, que é exatamente o comportamento desejado. */
  var API = "";

  var $ = function (s, raiz) { return (raiz || document).querySelector(s); };
  var $$ = function (s, raiz) { return Array.prototype.slice.call((raiz || document).querySelectorAll(s)); };

  document.addEventListener("DOMContentLoaded", function () {
    interfaceBase();
    animacoes();
    hidratar();
  });

  /* ============================================================
     1. INTERFACE — não depende de rede
  ============================================================ */
  function interfaceBase() {

    /* ---------- ano no rodapé ---------- */
    var ano = document.getElementById("year");
    if (ano) ano.textContent = new Date().getFullYear();

    /* ---------- header ao rolar ---------- */
    var header = document.getElementById("header");
    if (header) {
      var aoRolar = function () {
        header.classList.toggle("is-scrolled", window.scrollY > 20);
      };
      aoRolar();
      window.addEventListener("scroll", aoRolar, { passive: true });
    }

    /* ---------- menu mobile ---------- */
    var burger = document.getElementById("burger");
    var drawer = document.getElementById("drawer");

    if (burger && drawer) {
      var abrirMenu = function (aberto) {
        burger.setAttribute("aria-expanded", String(aberto));
        burger.setAttribute("aria-label", aberto ? "Fechar menu" : "Abrir menu");
        drawer.classList.toggle("is-open", aberto);
        drawer.setAttribute("aria-hidden", String(!aberto));
        document.body.classList.toggle("no-scroll", aberto);
      };

      burger.addEventListener("click", function () {
        abrirMenu(burger.getAttribute("aria-expanded") !== "true");
      });

      $$("a", drawer).forEach(function (link) {
        link.addEventListener("click", function () { abrirMenu(false); });
      });

      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && drawer.classList.contains("is-open")) {
          abrirMenu(false);
          burger.focus();
        }
      });

      window.addEventListener("resize", function () {
        if (window.innerWidth >= 960 && drawer.classList.contains("is-open")) abrirMenu(false);
      });
    }

    /* ---------- medição de intenção de contato ----------
       Não é analytics de terceiros: é um POST para a própria API,
       sem cookie, sem identificador de pessoa. O que se quer saber
       é uma coisa só — de qual ponto da página sai contato. Isso
       decide onde colocar o próximo botão. */
    $$("[data-wa]").forEach(function (a) {
      a.addEventListener("click", function () {
        registrarEvento("clique_whatsapp", origemDe(a));
      });
    });
    $$("[data-mail]").forEach(function (a) {
      a.addEventListener("click", function () {
        registrarEvento("clique_email", origemDe(a));
      });
    });
  }

  /* De qual seção da página partiu o clique. */
  function origemDe(el) {
    if (el.classList.contains("wa-float")) return "flutuante";
    if (el.closest(".header")) return "topo";
    if (el.closest(".drawer")) return "menu";
    if (el.closest(".footer")) return "rodape";
    var sec = el.closest("section[id]");
    return sec ? sec.id : "pagina";
  }

  function registrarEvento(tipo, origem) {
    try {
      var corpo = JSON.stringify({ tipo: tipo, origem: origem });
      /* sendBeacon sobrevive à navegação que o próprio clique
         provoca; fetch com keepalive é o plano B. */
      if (navigator.sendBeacon) {
        navigator.sendBeacon(API + "/api/publico/evento",
          new Blob([corpo], { type: "application/json" }));
      } else {
        fetch(API + "/api/publico/evento", {
          method: "POST", body: corpo, keepalive: true,
          headers: { "Content-Type": "application/json" }
        }).catch(function () {});
      }
    } catch (e) { /* medição nunca atrapalha o contato */ }
  }

  /* ============================================================
     2. HIDRATAÇÃO — o que vem do painel
  ============================================================ */
  function hidratar() {
    fetch(API + "/api/publico/site", { headers: { Accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (dados) {
        if (!dados || !dados.publicado) return;
        try { aplicar(dados.conteudo || {}); } catch (e) {
          console.warn("[site] conteúdo publicado em formato inesperado:", e.message);
        }
      })
      .catch(function () {
        /* Sem rede ou sem backend: a página fica como está no HTML.
           É o comportamento correto, não um erro a esconder. */
      });
  }

  var NUMERO_MODELO = "5500000000000";

  function aplicar(c) {

    /* ---------- WhatsApp: todos os links de uma vez ---------- */
    if (c.whatsapp) {
      $$("[data-wa]").forEach(function (a) {
        a.href = a.href.replace(NUMERO_MODELO, c.whatsapp);
      });
    }

    /* ---------- textos simples ---------- */
    texto("telefone", c.telefone_exibicao);
    texto("area", c.area_atendimento);
    texto("cnpj", c.cnpj ? "CNPJ " + c.cnpj : null);
    texto("horario", resumoHorario(c.horarios) || c.horario_texto);

    /* ---------- e-mail ---------- */
    if (c.email) {
      $$("[data-mail]").forEach(function (a) { a.href = "mailto:" + c.email; });
      texto("email", c.email);
    }

    /* ---------- redes sociais ---------- */
    if (c.instagram) endereco('[data-social="instagram"]', c.instagram);
    if (c.facebook) endereco('[data-social="facebook"]', c.facebook);

    /* ---------- dados estruturados ----------
       O JSON-LD precisa concordar com a página. Deixar o
       placeholder no schema.org é pior que não ter schema: o
       buscador passa a mostrar um telefone que não existe. */
    var ld = document.getElementById("dados-estruturados");
    if (ld) {
      try {
        var dados = JSON.parse(ld.textContent);
        if (c.whatsapp) dados.telephone = "+" + c.whatsapp;
        if (c.email) dados.email = c.email;
        if (c.site_url) dados.url = c.site_url;
        if (c.cidade) dados.address = {
          "@type": "PostalAddress",
          addressLocality: c.cidade,
          addressRegion: c.uf || "",
          addressCountry: "BR"
        };
        var oh = horarioSchema(c.horarios);
        if (oh) dados.openingHours = oh;
        ld.textContent = JSON.stringify(dados);
      } catch (e) { /* schema inválido não pode quebrar a página */ }
    }
  }

  function texto(campo, valor) {
    if (valor === null || valor === undefined || valor === "") return;
    $$('[data-cfg="' + campo + '"]').forEach(function (el) { el.textContent = valor; });
  }

  function endereco(seletor, url) {
    $$(seletor).forEach(function (a) { a.href = url; });
  }

  /* ============================================================
     3. HORÁRIO
     As faixas vêm cruas do servidor e o texto é montado aqui, no
     relógio de quem está lendo. É o mesmo motivo do projeto de
     origem: assim a frase continua certa mesmo que o JSON venha
     de um cache de uma hora atrás.
  ============================================================ */
  var DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
  var DIAS_CURTO = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

  function resumoHorario(faixas) {
    if (!Array.isArray(faixas) || !faixas.length) return null;
    var ativas = faixas.filter(function (f) { return f.ativo !== false; });
    if (!ativas.length) return null;

    /* Agrupa dias consecutivos com o mesmo horário: "Seg a Sex,
       08h às 18h" em vez de cinco linhas iguais. */
    var porDia = {};
    ativas.forEach(function (f) {
      porDia[f.dia] = (porDia[f.dia] || []).concat(f.abre + "–" + f.fecha);
    });

    var grupos = [], atual = null;
    for (var d = 0; d <= 6; d++) {
      var chave = (porDia[d] || []).sort().join(" e ");
      if (!chave) { atual = null; continue; }
      if (atual && atual.chave === chave && atual.fim === d - 1) { atual.fim = d; continue; }
      atual = { chave: chave, ini: d, fim: d };
      grupos.push(atual);
    }

    return grupos.map(function (g) {
      var dias = g.ini === g.fim ? DIAS_CURTO[g.ini]
        : (g.fim - g.ini === 1 ? DIAS_CURTO[g.ini] + " e " + DIAS_CURTO[g.fim]
          : DIAS_CURTO[g.ini] + " a " + DIAS_CURTO[g.fim]);
      return dias + ", " + g.chave.replace(/–/g, " às ");
    }).join(" · ");
  }

  /* openingHours do schema.org tem formato próprio. */
  function horarioSchema(faixas) {
    if (!Array.isArray(faixas) || !faixas.length) return null;
    var mapa = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
    return faixas
      .filter(function (f) { return f.ativo !== false; })
      .map(function (f) { return mapa[f.dia] + " " + f.abre + "-" + f.fecha; });
  }

  /* ============================================================
     4. ANIMAÇÕES
     GSAP é opcional por design: sem ele — ou com "reduzir
     movimento" ligado — a classe js-anim sai e tudo aparece
     normalmente. Animação nunca pode ser pré-requisito para ler.
  ============================================================ */
  function animacoes() {
    var reduzido = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reduzido || typeof gsap === "undefined") {
      document.documentElement.classList.remove("js-anim");
      return;
    }

    gsap.registerPlugin(ScrollTrigger);

    var intro = gsap.timeline({ defaults: { ease: "power3.out" } });
    intro.fromTo(".hero__copy [data-rv]",
           { opacity: 0, y: 26 },
           { opacity: 1, y: 0, duration: .75, stagger: .09 })
         .to(".tv", { opacity: 1, duration: .7 }, .25)
         .from(".tv__screen", { scale: .965, duration: .8 }, .25)
         /* Assinatura da marca: os aplicativos entram em ordem. */
         .from(".tv__app", {
           opacity: 0, scale: .78, y: 14,
           duration: .5, stagger: { each: .035, from: "start" }
         }, .45)
         .from(".tv__badge", { opacity: 0, x: -18, duration: .5 }, .95);

    gsap.utils.toArray("[data-rv]").forEach(function (el) {
      if (el.closest(".hero__copy") || el.classList.contains("tv")) return;
      gsap.fromTo(el,
        { opacity: 0, y: 22 },
        {
          opacity: 1, y: 0, duration: .7, ease: "power2.out",
          scrollTrigger: { trigger: el, start: "top 88%", once: true }
        }
      );
    });
  }

})();
