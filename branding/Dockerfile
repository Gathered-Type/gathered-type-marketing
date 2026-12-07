FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY installation/build-from-repository-root.txt ./
COPY . .
RUN node scripts/prepare-installation.mjs /tmp/installation.json

FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89
WORKDIR /var/lib/ghost
COPY --from=installation /tmp/installation.json /tmp/marketing-branding/installation.json
COPY --from=installation /checkout/branding/apply.cjs /checkout/branding/verify.cjs /tmp/marketing-branding/
ARG BRAND_NAME
ARG BRAND_ICON_URL
ARG BRAND_HOME_URL
RUN node /tmp/marketing-branding/apply.cjs /var/lib/ghost/current \
    && node /tmp/marketing-branding/verify.cjs \
    && BRANDING_TEST_TITLE="Custom Marketing Name" node /tmp/marketing-branding/verify.cjs

COPY --from=installation /checkout/branding/signup-limit.cjs /checkout/branding/install-signup-limit.cjs /tmp/marketing-branding/
RUN node /tmp/marketing-branding/install-signup-limit.cjs /var/lib/ghost/current
