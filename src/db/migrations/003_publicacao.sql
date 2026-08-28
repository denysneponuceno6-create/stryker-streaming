-- ============================================================
-- 003_publicacao.sql — publicação versionada e medição
--
-- A mesma decisão do projeto de origem, pelo mesmo motivo: as
-- tabelas de conteúdo SÃO o rascunho. Publicar congela uma
-- fotografia em JSON. Manter duas cópias de tudo dobraria o
-- schema e criaria o problema de sincronizá-las.
--
-- Guardar o snapshot inteiro custa espaço e paga em três coisas:
-- reverter é copiar uma linha, a leitura pública não faz JOIN
-- nenhum, e o site continua de pé com o resto do banco fora do ar.
-- ============================================================

CREATE TABLE IF NOT EXISTS site_publications (
  id          bigserial PRIMARY KEY,
  versao      integer NOT NULL,
  snapshot    jsonb NOT NULL,
  checksum    text NOT NULL,
  publicado_em timestamptz NOT NULL DEFAULT now(),
  publicado_por text,
  observacao  text,
  revertida_de integer,                    -- versão de origem, quando é rollback
  UNIQUE (versao)
);
CREATE INDEX IF NOT EXISTS site_pub_versao_idx ON site_publications(versao DESC);

-- ---------- medição de contato ----------
-- O que se quer saber é uma coisa só: de qual ponto da página sai
-- contato. Sem cookie, sem identificador de pessoa, sem terceiro.
-- O IP não é gravado: para responder "qual botão funciona" ele não
-- serve, e guardar dado pessoal que não se usa é só risco.
CREATE TABLE IF NOT EXISTS site_events (
  id         bigserial PRIMARY KEY,
  ocorrido_em timestamptz NOT NULL DEFAULT now(),
  tipo       text NOT NULL,                -- clique_whatsapp, clique_email
  origem     text,                         -- topo, planos, rodape, flutuante…
  referencia text,                         -- domínio de origem, quando houver
  CONSTRAINT site_events_tipo_ck CHECK (tipo IN ('clique_whatsapp','clique_email','visita'))
);
CREATE INDEX IF NOT EXISTS site_events_data_idx ON site_events(ocorrido_em DESC);
CREATE INDEX IF NOT EXISTS site_events_tipo_idx ON site_events(tipo, ocorrido_em DESC);

-- Resumo por dia e origem. Existe para o painel não varrer a
-- tabela de eventos a cada abertura de tela.
CREATE MATERIALIZED VIEW IF NOT EXISTS site_events_diario AS
  SELECT date_trunc('day', ocorrido_em)::date AS dia,
         tipo, coalesce(origem, 'pagina') AS origem,
         count(*)::int AS total
    FROM site_events
   GROUP BY 1, 2, 3;
CREATE UNIQUE INDEX IF NOT EXISTS site_events_diario_idx
  ON site_events_diario(dia, tipo, origem);
