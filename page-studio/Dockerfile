# Keep this client on the same MySQL series as the two database servers.
ARG MYSQL_CLIENT_IMAGE=mysql:8.4.13.1@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378
FROM ${MYSQL_CLIENT_IMAGE} AS mysql-client

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY installation/build-from-repository-root.txt ./
COPY package.json pnpm-lock.yaml ./
RUN corepack pnpm install --prod --frozen-lockfile
COPY . .
RUN node scripts/build-service-files.mjs page-studio /tmp/page-studio

FROM node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
RUN apt-get update && apt-get install -y --no-install-recommends libssl3 python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=mysql-client /usr/bin/mysqldump /usr/local/bin/mysqldump
COPY --from=mysql-client /usr/share/doc/mysql-community-server-minimal/LICENSE /usr/share/doc/mysqldump/LICENSE
RUN mysqldump --no-defaults --version
USER node
WORKDIR /app
COPY --from=installation --chown=node:node /checkout/node_modules /app/node_modules
COPY --from=installation --chown=node:node /tmp/page-studio /app
ENV NODE_ENV=production PORT=8082
EXPOSE 8082
ENTRYPOINT ["node", "server.mjs"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "const {namespace}=require('./installation.json');fetch('http://127.0.0.1:8082/ghost/'+namespace+'/landing/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
