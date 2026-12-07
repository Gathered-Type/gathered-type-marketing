FROM oven/bun:1.4.0-alpine@sha256:07235578f79ef8c6f97d94aee7938e76f5cdba5f21ae5dbfdd3d3d38058437eb
USER root
RUN apk add --no-cache openssl nodejs npm
WORKDIR /app
COPY source.tar.gz /tmp/proxy.tar.gz
RUN tar -xzf /tmp/proxy.tar.gz --strip-components=1 -C /app \
    && rm /tmp/proxy.tar.gz && chown -R bun:bun /app
COPY --chown=bun:bun strip-message-id.mjs /tmp/strip-message-id.mjs
USER bun
RUN node /tmp/strip-message-id.mjs \
    && npm ci --include=dev --no-audit --no-fund
RUN DATABASE_URL=mysql://user:pass@localhost:3306/dummy \
    NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=1536 npm run build
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=5 \
    CMD wget -qO- http://127.0.0.1:3000/healthcheck >/dev/null 2>&1 || exit 1
COPY --chown=bun:bun source.tar.gz strip-message-id.mjs Dockerfile NOTICE /app/corresponding-source/
CMD ["bun", "run", "start:bun"]
