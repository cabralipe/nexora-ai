# v0.8.9

# Base node image
FROM docker.io/library/node:24.22.3-alpine AS node

RUN apk upgrade --no-cache
RUN apk add --no-cache bash jemalloc
RUN apk add --no-cache python3 py3-pip uv

# Set environment variable to use jemalloc
ENV LD_PRELOAD=/usr/lib/libjemalloc.so.2
# Disable dependency installation analytics before any npm lifecycle scripts run.
ENV SCARF_ANALYTICS=false

# Add `uv` for extended MCP support
COPY --from=ghcr.io/astral-sh/uv:0.9.5-python3.12-alpine /usr/local/bin/uv /usr/local/bin/uvx /bin/
RUN uv --version

# Set configurable max-old-space-size with default
ARG NODE_MAX_OLD_SPACE_SIZE=6144
# Nexora AI: tetos de rede da instalação de dependências, todos ajustáveis por
# `--build-arg` para quem estiver numa conexão pior (ou melhor) que a daqui.
#
# O teto por tentativa subiu de 1500s para 3600s e o número de tentativas de 2
# para 4 porque, com o cache persistente adicionado abaixo, uma tentativa
# interrompida RETOMA em vez de recomeçar: repetir ficou barato, e cortar cedo
# uma instalação que estava progredindo virou o desperdício maior.
ARG NPM_CI_TIMEOUT_SECONDS=3600
ARG NPM_CI_ATTEMPTS=4
# O padrão do npm é 5 min por requisição e 15 conexões simultâneas. Numa rede
# ruim os dois atrapalham: um tarball grande estoura o prazo antes de terminar,
# e a concorrência alta é justamente o que faz o par derrubar a sessão TLS
# ("Client network socket disconnected before secure TLS connection was
# established"). Menos sockets, mais paciência.
ARG NPM_FETCH_TIMEOUT_MS=1200000
ARG NPM_MAX_SOCKETS=6

RUN mkdir -p /app && chown node:node /app
WORKDIR /app

USER node

COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node api/package.json ./api/package.json
COPY --chown=node:node client/package.json ./client/package.json
COPY --chown=node:node packages/data-provider/package.json ./packages/data-provider/package.json
COPY --chown=node:node packages/data-schemas/package.json ./packages/data-schemas/package.json
COPY --chown=node:node packages/api/package.json ./packages/api/package.json
COPY --chown=node:node vendor/code ./vendor/code
COPY --chown=node:node packages/chat/package.json ./packages/chat/package.json

# Nexora AI: a instalação de dependências precisa SOBREVIVER a uma rede ruim.
#
# Como estava, cada tentativa reinstalava do zero: o cache do npm fica em
# ~/.npm, dentro da camada que o BuildKit descarta quando o passo falha, e o
# laço ainda rodava `npm cache clean --force` entre as tentativas. Numa rede
# lenta esse é o pior comportamento possível — num build real nesta máquina a
# primeira tentativa baixou por horas, caiu com ECONNRESET, e a segunda
# recomeçou do zero para cair igual.
#
# `--mount=type=cache` guarda ~/.npm FORA da camada, num volume que persiste
# entre tentativas E entre builds. Com ele o que já desceu, desceu: uma
# tentativa interrompida retoma de onde parou. Por isso o `npm cache clean` saiu
# do laço (jogava fora exatamente o que queremos preservar) e o
# `--prefer-offline` entrou (usa o tarball em cache em vez de rebaixá-lo).
#
# `uid=1000,gid=1000` não é opcional: o `USER node` acima já está valendo, e um
# volume de cache pertencente ao root seria somente-leitura para o npm.
RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000,sharing=locked \
    # Allow mounting of these files, which have no default
    touch .env ; \
    # Create directories for the volumes to inherit the correct permissions
    mkdir -p /app/client/public/images /app/logs /app/uploads /app/skill /app/data ; \
    chmod 1777 /app/data ; \
    npm config set fetch-retry-maxtimeout 600000 ; \
    npm config set fetch-retries 5 ; \
    npm config set fetch-retry-mintimeout 15000 ; \
    npm config set fetch-timeout "$NPM_FETCH_TIMEOUT_MS" ; \
    npm config set maxsockets "$NPM_MAX_SOCKETS" ; \
    attempt=1 ; \
    until timeout "$NPM_CI_TIMEOUT_SECONDS" npm ci --no-audit --prefer-offline ; do \
        status=$? ; \
        if [ "$attempt" -ge "$NPM_CI_ATTEMPTS" ]; then \
            exit "$status" ; \
        fi ; \
        echo "npm ci --no-audit failed with exit code $status; retrying attempt $((attempt + 1))/$NPM_CI_ATTEMPTS" ; \
        attempt=$((attempt + 1)) ; \
        sleep 10 ; \
    done

COPY --chown=node:node . .

ARG VITE_MCP_SANDBOX_URL=
RUN \
    # React client build with configurable memory
    NODE_OPTIONS="--max-old-space-size=${NODE_MAX_OLD_SPACE_SIZE}" npm run frontend && \
    npm prune --omit=dev --no-audit --no-fund && \
    npm cache clean --force

# Optional build metadata surfaced in Settings -> About for support triage.
# Declared here (after the heavy install/build steps) so that commit/date
# changing on every CI run does not bust the cache for dependency install
# and frontend build layers. When unset, the backend falls back to local
# git resolution (if .git is present), and finally to empty values.
ARG BUILD_COMMIT=
ARG BUILD_BRANCH=
ARG BUILD_DATE=
ENV BUILD_COMMIT=${BUILD_COMMIT}
ENV BUILD_BRANCH=${BUILD_BRANCH}
ENV BUILD_DATE=${BUILD_DATE}

# Node API setup
EXPOSE 3080
ENV HOST=0.0.0.0
CMD ["npm", "run", "backend"]

# Optional: for client with nginx routing
# FROM nginx:stable-alpine AS nginx-client
# WORKDIR /usr/share/nginx/html
# COPY --from=node /app/client/dist /usr/share/nginx/html
# COPY client/nginx.conf /etc/nginx/conf.d/default.conf
# ENTRYPOINT ["nginx", "-g", "daemon off;"]
