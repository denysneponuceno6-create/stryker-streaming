-- ============================================================
-- 002_conteudo.sql — o que o dono edita sem tocar em HTML
--
-- A régua para decidir o que entra aqui foi uma só: o campo muda
-- sem o site mudar de forma? Telefone, e-mail, área de atendimento
-- e horário mudam — e hoje estão escritos à mão em quatro lugares
-- diferentes da página, o que garante que um dia vão discordar
-- entre si. Layout, texto de seção e ilustração não mudam: seguem
-- no HTML, onde são mais fáceis de revisar.
-- ============================================================

-- ---------- campos avulsos do site ----------
-- Chave/valor tipado em vez de uma tabela com 30 colunas: incluir
-- um campo novo vira um INSERT, não uma migração.
CREATE TABLE IF NOT EXISTS site_settings (
  chave          text PRIMARY KEY,
  valor          text NOT NULL DEFAULT '',
  tipo           text NOT NULL DEFAULT 'texto',   -- texto, telefone, email, url, cnpj
  rotulo         text NOT NULL DEFAULT '',        -- o que aparece no painel
  ajuda          text,                            -- explicação curta ao lado do campo
  ordem          integer NOT NULL DEFAULT 100,
  atualizado_em  timestamptz NOT NULL DEFAULT now(),
  atualizado_por text,
  CONSTRAINT site_settings_tipo_ck CHECK (tipo IN
    ('texto','telefone','email','url','cnpj','texto_longo'))
);

-- Valores iniciais: os mesmos placeholders que estão hoje no HTML.
-- Nascem visivelmente vazios de propósito — um número de telefone
-- inventado como padrão é pior que um campo em branco, porque
-- ninguém percebe que está errado.
INSERT INTO site_settings (chave, valor, tipo, rotulo, ajuda, ordem) VALUES
  ('whatsapp',           '', 'telefone', 'WhatsApp (só números)',
   'Formato 55 + DDD + número. Ex.: 5563999990000. Atualiza todos os botões da página de uma vez.', 10),
  ('telefone_exibicao',  '', 'texto',    'Telefone como aparece',
   'Ex.: (63) 99999-0000', 20),
  ('email',              '', 'email',    'E-mail de contato', NULL, 30),
  ('area_atendimento',   '', 'texto',    'Área de atendimento',
   'Ex.: Palmas/TO e região', 40),
  ('cidade',             '', 'texto',    'Cidade', 'Usado nos dados estruturados do Google.', 50),
  ('uf',                 '', 'texto',    'UF', NULL, 60),
  ('cnpj',               '', 'cnpj',     'CNPJ', NULL, 70),
  ('instagram',          '', 'url',      'Instagram', 'Endereço completo do perfil.', 80),
  ('facebook',           '', 'url',      'Facebook', NULL, 90),
  ('site_url',           '', 'url',      'Endereço do site', 'Ex.: https://www.strykerstreaming.com.br', 100)
ON CONFLICT (chave) DO NOTHING;

-- ---------- horário de atendimento ----------
-- Uma linha por faixa. Faixa que fecha antes de abrir é legítima
-- (18:00–02:00 vira o dia); o que não pode é abrir e fechar no
-- mesmo minuto.
CREATE TABLE IF NOT EXISTS business_hours (
  id    bigserial PRIMARY KEY,
  dia   smallint NOT NULL,                  -- 0 = domingo … 6 = sábado
  abre  time NOT NULL,
  fecha time NOT NULL,
  ativo boolean NOT NULL DEFAULT true,
  CONSTRAINT business_hours_dia_ck CHECK (dia BETWEEN 0 AND 6)
);
CREATE INDEX IF NOT EXISTS business_hours_dia_idx ON business_hours(dia);

-- Seg a Sex, 08:00–18:00. Um horário plausível para começar; o
-- painel corrige em trinta segundos.
INSERT INTO business_hours (dia, abre, fecha, ativo)
SELECT d, '08:00'::time, '18:00'::time, true
  FROM generate_series(1, 5) AS d
 WHERE NOT EXISTS (SELECT 1 FROM business_hours);
