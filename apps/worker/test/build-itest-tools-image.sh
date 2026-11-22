#!/usr/bin/env bash
# Test image with stand-in apt-get and git (shell scripts), built on the scratch itest image, so
# build + setup flows can run against real Docker without registry or network access.
set -euo pipefail
TAG="${1:-pocketdesk-itest/tools:latest}"
# BASE: image to add the stand-ins to (default: the scratch itest image, built here).
BASE="${BASE:-pocketdesk-itest/itest:latest}"
DIR="$(mktemp -d)"; trap 'rm -rf "$DIR"' EXIT
[ "$BASE" != pocketdesk-itest/itest:latest ] || "$(dirname "$0")/build-itest-image.sh" pocketdesk-itest/itest:latest >/dev/null
cp "$(readlink -f /bin/rm)" "$DIR/rm"
cat > "$DIR/apt-get" <<'SH'
#!/bin/sh
# fake apt-get: "install" records package names
[ "$1" = "update" ] && exit 0
shift; for a in "$@"; do case "$a" in -*) ;; install) ;; *) echo "$a" >> /var/lib/fake-apt/installed; echo "Setting up $a";; esac; done
SH
cat > "$DIR/git" <<'SH'
#!/bin/sh
# fake git: clone makes the folder with a .git dir; checkout prints nothing
while [ "$1" = "-c" ]; do shift 2; done
case "$1" in
  clone) shift; [ "$1" = "--quiet" ] && shift; mkdir -p "$2/.git" && echo "$1" > "$2/.git/origin";;
  checkout) exit 0;;
  *) echo "fake git: $*" >&2; exit 1;;
esac
SH
chmod +x "$DIR/apt-get" "$DIR/git"
cat > "$DIR/Dockerfile" <<DF
FROM $BASE
COPY rm /bin/rm
COPY apt-get /usr/bin/apt-get
COPY git /usr/bin/git
COPY --chown=0:0 apt-get /tmp/unused
DF
docker build -q -t "$TAG" "$DIR" >/dev/null
# /var/lib/fake-apt must exist and be writable by root at build time. Numeric user AND group:
# the image has no /etc/passwd, and newer Docker refuses a bare "USER 0" it can't look up.
printf 'FROM %s\nUSER 0:0\nRUN mkdir -p /var/lib/fake-apt\n' "$TAG" | docker build -q -t "$TAG" - >/dev/null
echo "$TAG"
