# O que é editável e o que fica no HTML

Este é o documento mais importante do projeto. A pergunta que ele
responde — **qual conteúdo vira campo de painel?** — decide se o
sistema economiza trabalho ou cria trabalho novo.

---

## A régua

Um campo entra no painel quando **muda sem o site mudar de
forma**. Telefone novo é o mesmo site com outro número. Uma seção
nova de depoimentos é outro site.

Aplicando a régua à página da Stryker:

| Conteúdo | Onde vive | Por quê |
|---|---|---|
| WhatsApp, telefone, e-mail | banco | Muda, e aparece em 6 lugares da página |
| Área de atendimento, cidade/UF | banco | Muda quando o negócio cresce |
| CNPJ, Instagram, Facebook | banco | Muda uma vez e ninguém lembra de onde estava |
| Horário de atendimento | banco | Muda por temporada; escrito à mão está errado o tempo todo |
| Textos das seções, títulos, ilustração da TV | HTML | Mudam junto com o layout, e no HTML são mais fáceis de revisar |
| Planos e preços | HTML (por enquanto) | Ver "O que ficou de fora", abaixo |

---

## O problema real que isso resolve

Na página original, o número do WhatsApp aparecia **seis vezes**:
botão do cabeçalho, menu mobile, hero, seção de contato, rodapé e
botão flutuante. Mais o `telephone` dos dados estruturados, que o
Google lê.

Trocar de número significava achar os sete, editar os sete e subir
arquivo. Um esquecido é uma conversa perdida — e ninguém descobre,
porque **o link continua funcionando**: só leva para o número
antigo. Esse é o tipo de erro que não aparece em teste, não aparece
em log e não aparece no monitoramento. Aparece no faturamento, três
meses depois.

Hoje é um campo, um clique em **Publicar**, e os sete mudam juntos.

---

## Como a página é hidratada

O HTML continua trazendo tudo. Os campos variáveis estão marcados:

```html
<a data-wa href="https://wa.me/5500000000000?text=...">WhatsApp</a>
<span data-cfg="telefone">[(00) 00000-0000]</span>
<span data-cfg="horario">[Seg a Sex, 00h às 00h]</span>
```

O `site.js` busca `/api/publico/site` e substitui. **A ordem
importa**: hidratar é melhoria, nunca requisito.

- Backend fora do ar → a página aparece inteira, com os
  placeholders. Feio, mas de pé.
- JavaScript desligado → mesma coisa.
- JSON lento → a página não espera por ele para desenhar.

O que **não** se faz aqui: renderizar a página a partir do JSON.
Isso trocaria uma página que sempre aparece por uma página que
depende do banco para existir — e, num site cujo trabalho é fazer
alguém clicar no WhatsApp, isso é um mau negócio.

---

## Por que o horário é calculado no navegador

O snapshot leva as faixas cruas (`{dia: 5, abre: "18:00", fecha:
"02:00"}`). Quem monta a frase é o `site.js`, com o relógio de quem
está lendo.

O motivo é cache. Se o servidor mandasse "atendendo agora", a
resposta estaria errada dez minutos depois — e com um CDN na
frente, errada por uma hora. Mandando a janela, a frase continua
certa por mais tempo que o cache dura.

O mesmo cálculo existe em `src/modules/hours.js`, para o painel
poder mostrar "vocês estão atendendo agora" sem depender da página
pública. São duas implementações da mesma regra, e isso é uma
dívida conhecida: se a regra mudar, mudam as duas.

---

## Publicação: por que não salvar direto no site

Salvar não publica. Publicar congela o conteúdo num JSON com número
de versão, e é esse JSON que o site lê.

Três coisas que isso compra:

1. **Reverter é copiar uma linha.** Errou o telefone às 23h? Volta
   a versão anterior em um clique, sem precisar lembrar qual era o
   número certo.
2. **A leitura pública não faz JOIN.** É uma consulta por chave.
3. **O site sobrevive ao banco.** Toda publicação também vai para
   disco (`.cache/publicacao.json`). Se o Postgres cair, o
   visitante continua vendo o número certo; o sistema marca a
   resposta como `degradado` para quem cuida da VPS.

O rollback **não apaga** a versão errada: cria uma nova com o
conteúdo da antiga. O histórico continua contando a verdade,
inclusive o erro — que é justamente o que se quer poder auditar
depois.

---

## O que ficou de fora, e por quê

**Planos e preços.** São seis blocos com título, preço, lista de
itens e destaque. Virariam uma tabela com ordenação, um editor de
lista no painel e um trecho de renderização no `site.js` — o
começo de um CMS. Se os preços mudarem mais de duas vezes por ano,
vale fazer; hoje não sabemos se mudam. Fazer antes de saber é
construir tela para ninguém usar.

**FAQ.** Mesmo raciocínio. As perguntas mudam quando o serviço
muda, e aí o texto ao redor muda junto.

**Fotos de trabalhos.** Precisaria de upload, redimensionamento,
verificação de assinatura de arquivo e um lugar para guardar. É um
projeto próprio, não um campo.

Quando qualquer um dos três passar a incomodar de verdade, o
caminho já está aberto: uma tabela nova, um módulo em
`src/modules/` e uma aba no painel. A publicação versionada e o
cache em disco já cobrem os três sem mudança nenhuma.
