#!/usr/bin/env bash
# Builds a tiny local image (FROM scratch) from host binaries, so integration tests need no registry.
set -euo pipefail
TAG="${1:-pocketdesk-itest/itest:latest}"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
for bin in /bin/sh /bin/sleep /usr/bin/id /bin/cat /usr/bin/touch; do
  real="$(readlink -f "$bin")"
  mkdir -p "$ROOT$(dirname "$bin")"
  cp "$real" "$ROOT$bin"
  for lib in $(ldd "$real" | grep -oE '/[^ ]+\.so[^ ]*'); do
    mkdir -p "$ROOT$(dirname "$lib")"
    cp -n "$(readlink -f "$lib")" "$ROOT$lib"
  done
done
mkdir -p "$ROOT/home/pocketdesk" "$ROOT/tmp" && chmod 1777 "$ROOT/tmp"
cat > "$ROOT/../Dockerfile.$$" <<DOCKER
FROM scratch
COPY . /
DOCKER
docker build -q -t "$TAG" -f "$ROOT/../Dockerfile.$$" "$ROOT" >/dev/null
rm -f "$ROOT/../Dockerfile.$$"
echo "$TAG"
