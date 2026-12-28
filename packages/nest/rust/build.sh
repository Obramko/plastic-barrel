#!/bin/sh
# Builds rust/sparrow.wasm; with --check it only compares a new build with the committed file.
# Needs rustup: rust-toolchain.toml names the compiler, Cargo.lock the crates.
set -eu
cd "$(dirname "$0")"

# Panic messages hold source paths. Naming them the same everywhere keeps the bytes the same everywhere.
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
export RUSTFLAGS="--remap-path-prefix=$PWD=/platenest --remap-path-prefix=$cargo_home=/cargo"
cargo build --quiet --release --locked --target wasm32-wasip1

built="${CARGO_TARGET_DIR:-target}/wasm32-wasip1/release/platenest-sparrow.wasm"
if [ "${1:-}" = "--check" ]; then
    cmp "$built" sparrow.wasm || { echo "rust/sparrow.wasm is out of date: run rust/build.sh and commit it" >&2; exit 1; }
    echo "rust/sparrow.wasm is up to date"
else
    cp "$built" sparrow.wasm
    ls -l sparrow.wasm
fi
