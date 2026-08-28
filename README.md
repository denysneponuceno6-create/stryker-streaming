# Stryker Streaming

Site de instalação, configuração e suporte técnico para Smart TVs, com painel próprio para o que muda: WhatsApp, e-mail, área de atendimento e horário.

O dono entra, troca o número do WhatsApp, clica em **Publicar** e os sete lugares da página onde aquele número aparece mudam juntos. Sem editar HTML, sem subir arquivo, sem reiniciar nada.

---

## O que isso faz

**Para o dono**
Uma tela com os campos que estão espalhados pela página, horário de atendimento com faixa que atravessa a meia-noite, publicação versionada com rollback, e a contagem de qual botão da página realmente gera contato.

**Para o visitante**
Uma página rápida, feita para o celular, que continua de pé mesmo com o backend fora do ar — e um botão de WhatsApp que abre a conversa certa.

---

## Estado atual

```
42/42 verificações passando
```

Testado contra PostgreSQL 16 real, com HTTP real. Cobre CSRF, CORS, sessão, permissão, campo desconhecido recusado, path traversal, ETag/304, o ciclo completo de publicação, horário que vira o dia e número de WhatsApp sem o código do país.

```bash
npm test                                                    # só as unidades
DATABASE_URL=postgres://localhost/stryker_teste npm test    # tudo
```

Sem `DATABASE_URL`, a metade de integração é **pulada e dito em voz alta**. Um teste que se declara "passou" sem ter rodado é pior que nenhum teste.

---

## Arquitetura

```
                        visitante
                            │
                       Nginx (TLS)
                            │
            ┌───────────────┴───────────────┐
            │                               │
      site público                    painel privado
  strykerstreaming.com.br      painel.strykerstreaming.com.br
            │                               │
            └───────────────┬───────────────┘
                            │
                   aplicação Node.js
                            │
                       PostgreSQL
```

O site traz todo o conteúdo fixo no HTML e busca só o que muda em `/api/publico/site`. Se essa chamada falhar, a página aparece inteira mesmo assim.

### Decisões que valem explicação

**Sem framework, uma dependência.** O `package.json` tem `pg` e nada mais. Não é purismo: cada dependência é superfície de ataque e trabalho de manutenção, e um roteador HTTP com `:parametro` tem 60 linhas. O painel usa JavaScript direto pelo mesmo motivo.

**O HTML continua sendo a fonte da página.** O JSON publicado substitui placeholders; não desenha a página. Renderizar tudo a partir do JSON trocaria uma página que sempre aparece por uma página que depende do banco para existir — mau negócio num site cujo trabalho é fazer alguém clicar no WhatsApp.

**Salvar não publica.** As tabelas *são* o rascunho. Publicar congela uma fotografia em JSON, com versão. Reverter é copiar uma linha, e o rollback não apaga o erro: cria uma versão nova com o conteúdo antigo, para o histórico continuar contando a verdade.

**O horário é calculado no navegador.** O snapshot leva as janelas ("sexta, 18h–02h") e o visitante decide o que vale agora. Assim a frase continua certa mesmo com o JSON vindo de um cache de uma hora.

**A publicação também vai para disco.** Se o Postgres cair, o site continua servindo o número certo, e a resposta é marcada como `degradado` para o monitoramento.

Detalhes em [`docs/CONTEUDO.md`](docs/CONTEUDO.md) — é o documento mais importante do projeto: explica qual conteúdo virou campo de painel, qual ficou no HTML e por quê.

---

## Instalação

### Banco compartilhado (Render, Railway e afins)

Se o mesmo Postgres já atende outra aplicação, defina um schema
próprio antes do primeiro deploy:

```
DB_SCHEMA=stryker
```

Sem isso, as tabelas de nome comum (`users`, `site_settings`,
`site_publications`) disputam o schema `public` com as da outra
aplicação. Quando há conflito, as migrações **param na partida com
uma mensagem que diz qual tabela colidiu** — em vez do erro cru do
Postgres, que é onde essa situação costuma custar uma madrugada.

### Desenvolvimento

```bash
npm install

createdb stryker
export DATABASE_URL="postgres://localhost/stryker"
export SESSION_SECRET="$(openssl rand -hex 32)"

npm start
```

Sobe em `http://localhost:3000`. Na primeira partida, o proprietário é criado e a senha aparece no terminal **uma única vez**.

- Site: `http://localhost:3000/`
- Painel: `http://localhost:3000/entrar`

### Produção (VPS)

```bash
# 1. Docker
curl -fsSL https://get.docker.com | sh

# 2. Configuração
cp .env.example .env
nano .env        # preencha os segredos (o arquivo explica cada um)

# 3. Nginx
cd infrastructure/nginx/conf.d
cp servidores.conf.modelo servidores.conf
nano servidores.conf     # troque os domínios
cd -

# 4. Firewall — só 22, 80 e 443 abertos
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable

# 5. DNS: aponte o domínio e o PAINEL_HOST para o IP da VPS

# 6. Subir
docker compose up -d

# 7. Certificados
./scripts/emitir-ssl.sh strykerstreaming.com.br
./scripts/emitir-ssl.sh painel.strykerstreaming.com.br

# 8. Cron
crontab -e
```

```cron
0  3 * * *  cd /opt/stryker && ./scripts/backup.sh diario
0  4 * * 0  cd /opt/stryker && ./scripts/backup.sh semanal
0  5 1 * *  cd /opt/stryker && ./scripts/backup.sh mensal
*/5 * * * * cd /opt/stryker && ./scripts/monitorar.sh
0  6 1 * *  cd /opt/stryker && ./scripts/restaurar.sh $(ls -dt backups/mensal/*/ | head -1) --testar
```

A última linha é a que costuma faltar: **backup que nunca foi restaurado não é backup, é uma suposição**. Uma vez por mês o sistema restaura a cópia mais recente num banco descartável e confere que os dados estão lá.

---

## Primeira configuração do site

Entre no painel e preencha, na aba **Conteúdo**:

| Campo | Formato | Cuidado |
|---|---|---|
| WhatsApp | `5563999990000` | **Comece com 55.** Sem o código do país o link abre uma conversa que não existe — e o botão parece funcionar |
| Telefone como aparece | `(63) 99999-0000` | Só o texto exibido |
| E-mail | `contato@…` | |
| Área de atendimento | `Palmas/TO e região` | |
| Cidade / UF | | Vai para os dados estruturados do Google |

O botão **Conferir o número do WhatsApp** monta o link e abre a conversa: confira que é a sua antes de publicar.

O sistema **recusa publicar** enquanto WhatsApp, telefone, e-mail e área de atendimento estiverem vazios. Um site no ar com `[(00) 00000-0000]` no rodapé é pior que um site fora do ar.

---

## Estrutura

```
├── server.js                    roteamento e pipeline de segurança
├── src/
│   ├── config.js                tudo vem do ambiente
│   ├── core/
│   │   ├── http.js              roteador, ETag, proteção de caminho
│   │   ├── security.js          CSP, CSRF, rate limit, CORS
│   │   ├── auth.js              senha, TOTP, sessão
│   │   ├── permissions.js       perfis do painel
│   │   ├── validate.js          nada entra cru
│   │   └── audit.js             rastro com SAVEPOINT
│   ├── db/
│   │   ├── pool.js              transação por requisição
│   │   └── migrations/          001 núcleo · 002 conteúdo · 003 publicação
│   └── modules/                 content, hours, publications,
│                                analytics, users, whatsapp
├── site/                        index.html + css/ + js/ + assets/
├── public/                      painel
├── scripts/                     backup, restaurar, monitorar,
│                                implantar, emitir-ssl
├── infrastructure/              nginx, postgres
├── docs/CONTEUDO.md             o que é editável e o que fica no HTML
└── test/rodar.js                42 verificações
```

---

## Segurança

| Camada | Implementação |
|---|---|
| Senha | PBKDF2-SHA256 210k, migra para Argon2id sozinho se o pacote existir |
| Sessão | id opaco no banco + HMAC no cookie; expiração absoluta e por inatividade |
| 2FA | TOTP, opcional por usuário |
| Ação crítica | Exige 2FA ou senha de novo (criar usuário, trocar perfil, redefinir senha) |
| Brute force | Bloqueio progressivo **no banco**, sobrevive a deploy |
| CSRF | Double-submit + validação de `Origin` |
| CORS | API do painel nunca emite `Access-Control-Allow-Origin` |
| CSP | Com nonce no script; sem `unsafe-inline` em script |
| Injeção | Consultas parametrizadas, sempre |
| Mass assignment | Campo desconhecido é **recusado**, não ignorado |
| Segredos | Só em variável de ambiente; auditoria e log sanitizados |
| Banco | Papel da aplicação sem DDL; migrações usam o dono |
| Painel | Host próprio + `noindex`; tratado como redução de exposição, nunca como autenticação |

### Limitações conhecidas

**O rate limiting vive na memória do processo.** Com mais de uma instância, o limite passa a ser por instância. O bloqueio progressivo de login — a defesa que mais importa — já está no banco justamente por isso. Redis entra quando houver escala horizontal; subir agora seria um serviço a manter sem problema para resolver.

**Três exceções na CSP do site**, cada uma com saída documentada em `src/core/security.js`: Google Fonts (baixar as duas famílias para `assets/` remove), cdnjs para o GSAP (a animação é opcional; vendorizar remove) e `'unsafe-inline'` em `style` por causa de dois atributos `style=` no rodapé (mover para o `site.css` remove). O que não se abre mão é de `script-src` sem `unsafe-inline`.

**O cálculo de horário existe em dois lugares** — `site.js` e `hours.js` — pelos motivos em `docs/CONTEUDO.md`. Se a regra mudar, mudam os dois.

---

## Integrações

O botão de contato usa link `wa.me`. **Não é integração**: não precisa de token, não precisa de aprovação, funciona hoje.

A API oficial (WhatsApp Business Platform) e o Instagram têm a arquitetura pronta. Enquanto não houver credencial, o sistema mostra **"Integração não configurada"** em vez de simular funcionamento. Nenhuma métrica é inventada.

Não usamos — e não usaremos — Baileys, Venom ou WhatsApp Web automatizado. Além de violar os termos, é o caminho mais rápido para o número ser banido, e num negócio de atendimento o número **é** o negócio.

---

## Comandos

```bash
npm start                               # sobe
npm test                                # verificações
npm run migrate                         # aplica migrações

./scripts/backup.sh diario              # backup
./scripts/restaurar.sh <pasta> --testar # prova que o backup serve
./scripts/monitorar.sh --verboso        # saúde da VPS
./scripts/implantar.sh                  # deploy com backup antes
./scripts/emitir-ssl.sh dominio.com     # certificado
```

---

## O que falta

Honestamente, para uso comercial ainda faltam:

- **Planos, FAQ e serviços editáveis.** Hoje estão no HTML. O motivo está em `docs/CONTEUDO.md`: viram tela de painel quando alguém precisar mudá-los mais de duas vezes por ano.
- **Formulário de contato.** A página leva tudo para o WhatsApp. Quem prefere escrever fora do horário não tem por onde. Um formulário exigiria tratar dado pessoal — captura, retenção, exclusão — e isso é uma decisão de negócio, não uma tela.
- **Galeria de trabalhos.** Precisa de upload, redimensionamento e verificação de assinatura de arquivo. É um projeto próprio.
- **Rate limit distribuído.** Ver limitação acima.
- **Testes de carga.** A suíte prova correção, não capacidade.

---

## Sobre a origem

A estrutura deste projeto veio do **FastFood Control Center**, uma plataforma SaaS multi-empresa. O que **não** veio junto, e por quê:

`tenant_id` em toda tabela, Row Level Security no Postgres, `comTenant()` no pool e painel master existem lá porque várias lanchonetes dividem o mesmo banco. Aqui existe um negócio só: RLS sem uma segunda empresa para isolar é cerimônia, não segurança, e a coluna seria custo de manutenção sem benefício.

Os pontos onde a camada volta, se um dia o mesmo site for vendido para outras assistências técnicas, estão marcados em `src/db/pool.js` e em `src/db/migrations/001_nucleo.sql`.
