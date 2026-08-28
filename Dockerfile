# ============================================================
# Imagem da aplicação
#
# Multi-stage não traz ganho aqui: a única dependência é `pg`,
# que é JavaScript puro, sem etapa de compilação. Um estágio só
# deixa o Dockerfile legível e o build rápido.
# ============================================================
FROM node:22-alpine

# dumb-init como PID 1: sem ele, o Node não recebe SIGTERM
# corretamente e o encerramento gracioso do servidor nunca roda.
RUN apk add --no-cache dumb-init curl tzdata

ENV NODE_ENV=production \
    TZ=America/Sao_Paulo

WORKDIR /app

# Dependências primeiro: assim mudar código não invalida a camada
# de node_modules e o rebuild leva segundos.
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

COPY --chown=node:node . .

# O cache da última publicação é volume; o diretório precisa
# existir e pertencer ao usuário não-root antes da primeira
# gravação.
RUN mkdir -p /app/.cache && chown -R node:node /app/.cache

# Nunca root. Um RCE numa aplicação rodando como root é um RCE
# no host inteiro.
USER node

EXPOSE 3000

# O healthcheck usa o endpoint público, que responde só { ok }.
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/saude || exit 1

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "server.js"]
