FROM node:24-bookworm-slim AS web
WORKDIR /build
COPY package*.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts ./
COPY src src
COPY web web
COPY tools/make-sw.mjs tools/make-sw.mjs
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
COPY src src
COPY server server
COPY --from=web /build/dist/web dist/web
RUN mkdir /state && chown node:node /state
USER node
ENV PORT=8771 CUELEDGER_BIND=0.0.0.0 CUELEDGER_DB=/state/ledger.db
EXPOSE 8771
CMD ["node","server/main.ts"]
