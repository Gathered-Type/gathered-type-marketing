FROM ghost:6.73.0-alpine@sha256:4195f6c405e40230cd10c0770425cf500c1f542a96e9f6584c11649c150e5a89 AS installation
ARG EXPECT_INSTALLATION
WORKDIR /checkout
# A service-directory build fails here before any broad copy.
COPY installation/build-from-repository-root.txt ./
COPY . .
RUN node scripts/build-service-files.mjs contests /tmp/contests

FROM python:3.13-alpine@sha256:7984cf56ceaddebe4fefeb75d64000b9f45d8b77b11a09b24524da6cdc3af0c8
WORKDIR /app
RUN apk add --no-cache tzdata bind-tools
COPY --from=installation /tmp/contests /app
RUN mkdir /data && chown -R 1000:1000 /app /data
USER 1000:1000
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8081
CMD ["python", "service.py"]
