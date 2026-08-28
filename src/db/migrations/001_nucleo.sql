-- ============================================================
-- 001_nucleo.sql — identidade, acesso e rastro
--
-- Tudo aqui é infraestrutura: quem entra, com qual poder, e o que
-- cada um fez. Nada de conteúdo do site ainda.
-- Idempotente: pode rodar mais de uma vez sem quebrar.
--
-- Não existe tabela `tenants`. O projeto de origem era uma
-- plataforma que vendia o mesmo sistema para várias lanchonetes;
-- aqui há um negócio só. Se um dia isso mudar, a coluna
-- `tenant_id` volta nestas tabelas e o RLS volta junto — mas
-- carregar a coluna agora seria manter um custo sem o benefício.
-- ============================================================

-- ---------- usuários ----------
CREATE TABLE IF NOT EXISTS users (
  id                bigserial PRIMARY KEY,
  usuario           text NOT NULL UNIQUE,
  nome              text NOT NULL DEFAULT '',
  email             text,
  senha_hash        text NOT NULL,
  perfil            text NOT NULL DEFAULT 'visualizacao',
  ativo             boolean NOT NULL DEFAULT true,
  totp_secret       text,
  totp_ativo        boolean NOT NULL DEFAULT false,
  senha_alterada_em timestamptz NOT NULL DEFAULT now(),
  ultimo_login      timestamptz,
  ultimo_login_ip   text,
  criado_em         timestamptz NOT NULL DEFAULT now(),
  atualizado_em     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_perfil_ck CHECK (perfil IN
    ('proprietario','atendente','tecnico','visualizacao'))
);

-- ---------- sessões ----------
CREATE TABLE IF NOT EXISTS sessions (
  id                text PRIMARY KEY,       -- id opaco; o cookie leva id + assinatura HMAC
  user_id           bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  criada_em         timestamptz NOT NULL DEFAULT now(),
  expira_em         timestamptz NOT NULL,   -- expiração absoluta
  ultimo_uso        timestamptz NOT NULL DEFAULT now(),  -- base da expiração por inatividade
  dois_fatores      boolean NOT NULL DEFAULT false,
  confirmado_2fa_em timestamptz,            -- confirmação recente para ação crítica
  ip                text,
  user_agent        text,
  revogada_em       timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_exp_idx  ON sessions(expira_em);

-- ---------- bloqueio progressivo de login ----------
-- No banco, não em memória: precisa sobreviver a deploy e valer
-- para todas as instâncias. É a defesa contra brute force que não
-- pode depender de um Map do processo.
CREATE TABLE IF NOT EXISTS login_attempts (
  chave     text PRIMARY KEY,               -- usuario|ip
  falhas    integer NOT NULL DEFAULT 0,
  ultima_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_idx ON login_attempts(ultima_em);

-- ---------- auditoria ----------
CREATE TABLE IF NOT EXISTS audit_logs (
  id             bigserial PRIMARY KEY,
  ocorrido_em    timestamptz NOT NULL DEFAULT now(),
  user_id        bigint REFERENCES users(id) ON DELETE SET NULL,
  usuario        text,
  acao           text NOT NULL,             -- ex: 'conteudo.whatsapp.alterado'
  recurso        text,                      -- ex: 'site_settings'
  recurso_id     text,
  descricao      text,                      -- frase legível, montada na hora do registro
  valor_anterior jsonb,
  valor_novo     jsonb,
  ip             text
);
CREATE INDEX IF NOT EXISTS audit_data_idx    ON audit_logs(ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS audit_recurso_idx ON audit_logs(recurso, recurso_id);
CREATE INDEX IF NOT EXISTS audit_usuario_idx ON audit_logs(usuario, ocorrido_em DESC);

-- ---------- configurações do sistema ----------
-- Diferente de site_settings (002): aqui fica o que é do sistema,
-- não do site. Ponteiro da publicação corrente, por exemplo.
CREATE TABLE IF NOT EXISTS system_settings (
  chave          text PRIMARY KEY,
  valor          jsonb NOT NULL,
  descricao      text,
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_por text
);
