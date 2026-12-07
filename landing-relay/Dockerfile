FROM scratch AS build-context
COPY . /

FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY --from=build-context /installation/build-from-repository-root.txt ./
COPY --from=build-context / .
RUN node scripts/build-service-files.mjs landing-relay /tmp/relay

FROM ghcr.io/nginx/nginx-unprivileged:1.30.7-alpine@sha256:0c53a1f2890c3526bfd201440f0fd3970e5b78f80630f58284aad0d34b5ec7bd
USER root
RUN rm /etc/nginx/conf.d/default.conf \
    && rm -rf /usr/share/nginx/html
COPY --from=installation /tmp/relay/nginx/relay.conf.template /etc/nginx/templates/relay.conf.template
COPY --from=installation /tmp/relay/nginx/relay-common.inc.template /etc/nginx/templates/relay-common.inc.template
COPY --from=installation /tmp/relay/nginx/relay-headers.inc.template /etc/nginx/templates/relay-headers.inc.template
COPY --from=installation --chmod=755 /tmp/relay/nginx/19-companion.envsh /docker-entrypoint.d/19-companion.envsh
ENV NGINX_ENVSUBST_FILTER="^COMPANION_UPSTREAM$"
USER 101:101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -q -T 2 -O /dev/null http://127.0.0.1:8080/healthz || exit 1
