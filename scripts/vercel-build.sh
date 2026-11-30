#!/usr/bin/env bash
set -euo pipefail

# Vercel builds the workspace from the repository root. The demo cannot build
# until Scramjet's WebAssembly rewriter and Rspack distribution exist.
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"

if ! command -v rustup >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
fi
export PATH="$HOME/.cargo/bin:$PATH"

rustup toolchain install nightly --profile minimal --component rust-src --target wasm32-unknown-unknown

if ! command -v wasm-bindgen >/dev/null 2>&1 || [[ "$(wasm-bindgen -V)" != "wasm-bindgen 0.2.105" ]]; then
  cargo install wasm-bindgen-cli --version 0.2.105 --force
fi

if ! command -v wasm-snip >/dev/null 2>&1; then
  cargo install --git https://github.com/r58playz/wasm-snip
fi

# RELEASE=0 skips Binaryen's wasm-opt pass. The Vercel frontend build does not
# need release-size optimisation; CI/Docker builds retain their full pipeline.
export RELEASE=0
pnpm --filter @mercuryworkshop/scramjet rewriter:build
pnpm exec rspack build --mode production
pnpm --filter @mercuryworkshop/scramjet-demo build
