FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY installation/build-from-repository-root.txt ./
COPY . .
RUN node scripts/build-service-files.mjs proxy /tmp/proxy

FROM nginx:1.30.7-alpine@sha256:caf4e1e032a20f9c3c5e28fc7f25ffd768ad8677b4975c54193075997b3a97e3
COPY --from=installation /tmp/proxy/nginx.conf /etc/nginx/templates/default.conf.template
