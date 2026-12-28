bun := env_var_or_default("BUN", "bun")
source_files := "'src/**/*.{ts,tsx,js,css}' 'test/**/*.ts' drizzle.config.ts package.json tsconfig.json"

default:
    @just --list

fmt:
    "{{bun}}" x --bun prettier --write {{source_files}}

sync-site:
    cp docs/index.html src/web/site/index.html
    cp docs/terms.html src/web/site/terms.html
    cp docs/privacy.html src/web/site/privacy.html
    cp docs/site.css src/web/site/site.css

fmt-check:
    "{{bun}}" x --bun prettier --check {{source_files}}

check:
    "{{bun}}" run typecheck
    "{{bun}}" test

build-linux-arm64: (_build "linux-arm64")

build-darwin-arm64: (_build "darwin-arm64")

build: build-linux-arm64 build-darwin-arm64

release: (_bundle "linux-arm64") (_bundle "darwin-arm64")

[private]
_build target:
    mkdir -p "dist/cued-{{target}}"
    "{{bun}}" build --compile --target="bun-{{target}}" src/bin/main.ts --outfile="dist/cued-{{target}}/cued"
    # The Nix Bun executable's signature is invalidated by compilation on macOS.
    if [ "{{target}}" = darwin-arm64 ] && [ "{{os()}}" = macos ]; then codesign --force --sign - "dist/cued-{{target}}/cued"; fi

[private]
_bundle target: (_build target)
    mkdir -p "dist/cued-{{target}}/src/db"
    rm -rf "dist/cued-{{target}}/src/db/migrations"
    cp -R src/db/migrations "dist/cued-{{target}}/src/db/"
    COPYFILE_DISABLE=1 tar -czf "dist/cued-{{target}}.tar.gz" -C dist "cued-{{target}}"
