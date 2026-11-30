FROM oven/bun:1.3.13 AS build
WORKDIR /build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
RUN bun build --compile src/bin/main.ts --outfile=/build/shuclips

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg sqlite3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 shuclips \
    && useradd --uid 10001 --gid 10001 --no-create-home shuclips \
    && install -d -o shuclips -g shuclips /app/data
WORKDIR /app
COPY --from=build /build/shuclips /app/shuclips
COPY --from=build /build/src/db/migrations /app/src/db/migrations
ENV SHUCLIPS_MIGRATIONS=/app/src/db/migrations \
    SHUCLIPS_DATA=/app/data \
    SHUCLIPS_BIND=0.0.0.0 \
    SHUCLIPS_PUBLIC_BIND=0.0.0.0
USER 10001:10001
EXPOSE 7432 7433
ENTRYPOINT ["/app/shuclips"]
CMD ["server"]
