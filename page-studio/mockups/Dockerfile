FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY installation/build-from-repository-root.txt ./
COPY . .
RUN node scripts/build-service-files.mjs mockups /tmp/mockups

FROM mcr.microsoft.com/playwright:v1.58.2-noble@sha256:6446946a1d9fd62d9ae501312a2d76a43ee688542b21622056a372959b65d63d
WORKDIR /app
COPY --from=installation /tmp/mockups/page-studio/mockups/package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=installation /tmp/mockups/page-studio/ ./page-studio/
COPY --from=installation /tmp/mockups/typography/ ./typography/
ENV NODE_ENV=production PORT=8083 MOCKUP_ROOT=/app
USER pwuser
EXPOSE 8083
CMD ["node", "page-studio/mockups/service.mjs"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:8083/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
