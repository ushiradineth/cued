FROM oven/bun:1.3.13 AS build
WORKDIR /build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun build --compile src/bin/main.ts --outfile=/build/cued

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg sqlite3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 cued \
    && useradd --uid 10001 --gid 10001 --no-create-home cued \
    && install -d -o cued -g cued /app/data
WORKDIR /app
COPY --from=build /build/cued /app/cued
COPY --from=build /build/src/db/migrations /app/src/db/migrations
ENV CUED_MIGRATIONS=/app/src/db/migrations \
    CUED_DATA=/app/data \
    CUED_BIND=0.0.0.0 \
    CUED_PUBLIC_BIND=0.0.0.0
USER 10001:10001
EXPOSE 7432 7433
ENTRYPOINT ["/app/cued"]
CMD ["server"]
