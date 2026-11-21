#!/usr/bin/env bash
# Builds a tiny local image (FROM scratch) from host binaries, so tests need no registry.
#   build-itest-image.sh <tag> [extra binaries...]   e.g. add "$(command -v node)" for an HTTP server
set -euo pipefail
TAG="${1:-pocketdesk-itest/itest:latest}"
shift || true
ROOT="$(mktemp -d)"
DF="$(mktemp)"
trap 'rm -rf "$ROOT" "$DF"' EXIT
for bin in /bin/sh /bin/sleep /usr/bin/id /bin/cat /usr/bin/touch /bin/mkdir /bin/grep \
  /usr/bin/realpath /usr/bin/find /usr/bin/head /usr/bin/stat /usr/bin/dirname /usr/bin/timeout /bin/ln /usr/bin/yes \
  /bin/tar /bin/gzip /bin/rm /bin/mv /bin/ls /usr/bin/tail "$@"; do
  real="$(readlink -f "$bin")"
  mkdir -p "$ROOT$(dirname "$bin")"
  cp "$real" "$ROOT$bin"
  for lib in $(ldd "$real" | grep -oE '/[^ ]+\.so[^ ]*'); do
    mkdir -p "$ROOT$(dirname "$lib")"
    [ -e "$ROOT$lib" ] || cp "$(readlink -f "$lib")" "$ROOT$lib"
  done
done
mkdir -p "$ROOT/home/pocketdesk" "$ROOT/tmp" "$ROOT/var/tmp" "$ROOT/run" && chmod 1777 "$ROOT/tmp" "$ROOT/var/tmp"
printf 'FROM scratch\nCOPY . /\nCOPY --chown=1000:1000 home/ /home/\n' > "$DF"
docker build -q -t "$TAG" -f "$DF" "$ROOT" >/dev/null
echo "$TAG"
