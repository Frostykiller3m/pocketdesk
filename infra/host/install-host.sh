#!/usr/bin/env bash
# Pocketdesk host installer: Ubuntu 22.04 / 24.04 on a home PC, a VM, or Windows via WSL2.
#
# Installs Docker Engine (signed repo, pinned key) + gVisor, prepares encrypted-home storage,
# hardens the host (no swap, no core dumps, workspace firewall), builds the images, runs the
# worker as a root systemd service and the rest (Postgres, web, Caddy, Cloudflare Tunnel) with
# Docker Compose under systemd. Idempotent: run it again to repair or update.
#
# Usage (from a checkout of the repo):
#   sudo infra/host/install-host.sh --domain pocketdesk.example.com [--tunnel-token <token>]
#   sudo infra/host/install-host.sh --dry-run ...       print what would happen, change nothing
# Options:
#   --domain <host>        public app hostname; workspaces get ws.<host>
#   --ws-domain <host>     override the workspace hostname
#   --tunnel-token <tok>   Cloudflare Tunnel token (or set TUNNEL_TOKEN in .env.host later)
#   --no-gvisor            skip gVisor (workspaces then use runc; less isolation)
#   --skip-docker          use the Docker Engine that's already installed (e.g. CI runners)
#   --volume-homes         plain Docker volumes instead of LUKS-encrypted homes (not recommended)
#   --update-images        re-resolve image digests (otherwise the pinned ones are kept)
#   --release <images.env> use a release's prebuilt images (by digest) instead of building
#   --dry-run              print the steps and commands only
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
# shellcheck source-path=SCRIPTDIR source=pins.env
. "$HERE/pins.env"

RELEASE_IMAGES="" SKIP_DOCKER=0 DRY=0 GVISOR=1 HOMES=luks UPDATE_IMAGES=0 DOMAIN="" WS_DOMAIN="" TUNNEL_TOKEN="${TUNNEL_TOKEN:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --no-gvisor) GVISOR=0 ;;
    --skip-docker) SKIP_DOCKER=1 ;;
    --volume-homes) HOMES=volume ;;
    --update-images) UPDATE_IMAGES=1 ;;
    --release) RELEASE_IMAGES="${2:?}"; shift ;;
    --domain) DOMAIN="${2:?}"; shift ;;
    --ws-domain) WS_DOMAIN="${2:?}"; shift ;;
    --tunnel-token) TUNNEL_TOKEN="${2:?}"; shift ;;
    -h|--help) sed -n '2,23p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

ENV_FILE="$REPO/.env.host"
DATA=/var/lib/pocketdesk
OPT=/opt/pocketdesk
CTL_NET=pocketdesk-ctl CTL_BRIDGE=pd-ctl CTL_SUBNET=172.30.99.0/24 CTL_GW=172.30.99.1
KEYRINGS=/etc/apt/keyrings

step() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
note() { printf '   %s\n' "$*"; }
die() { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
run() {
  if [ "$DRY" = 1 ]; then printf '   + %s\n' "$*"; else "$@"; fi
}
# Write stdin to a file (root-owned, given mode) unless dry-run.
put() {
  local path=$1 mode=$2
  if [ "$DRY" = 1 ]; then printf '   + write %s (%s)\n' "$path" "$mode"; cat >/dev/null; return; fi
  install -d -m 0755 "$(dirname "$path")"
  local tmp; tmp=$(mktemp); cat >"$tmp"; install -m "$mode" "$tmp" "$path"; rm -f "$tmp"
}

is_wsl() { grep -qi microsoft /proc/version 2>/dev/null; }

check_system() {
  step "Checking the system"
  [ "$DRY" = 1 ] || [ "$(id -u)" = 0 ] || die "run with sudo"
  . /etc/os-release
  [ "${ID:-}" = ubuntu ] || die "Ubuntu 22.04 or 24.04 is required (found ${PRETTY_NAME:-unknown})"
  case "${VERSION_ID:-}" in 22.04|24.04) ;; *) note "Ubuntu $VERSION_ID is untested; continuing" ;; esac
  case "$(dpkg --print-architecture)" in amd64|arm64) ;; *) die "amd64 or arm64 only" ;; esac
  note "Ubuntu $VERSION_ID ($(dpkg --print-architecture))$(is_wsl && echo ', WSL2')"
  [ -n "$DOMAIN" ] || [ -f "$ENV_FILE" ] || die "--domain is required on first install"
  if is_wsl && [ "$(ps -p 1 -o comm= 2>/dev/null)" != systemd ]; then
    step "WSL2: turning on systemd"
    printf '[boot]\nsystemd=true\n' | put /etc/wsl.conf 0644
    note "Now run 'wsl --shutdown' in Windows PowerShell, open Ubuntu again and rerun this script."
    exit 3
  fi
}

# fetch_key <url> <pinned-fingerprint> <keyring-name>
fetch_key() {
  local url=$1 pin=$2 name=$3 tmp fpr
  if [ "$DRY" = 1 ]; then printf '   + verify key %s against %s\n' "$url" "${pin:-<unpinned>}"; return; fi
  tmp=$(mktemp)
  curl -fsSL --proto '=https' --tlsv1.2 "$url" -o "$tmp"
  fpr=$(gpg --show-keys --with-colons "$tmp" 2>/dev/null | awk -F: '/^fpr/ {print $10; exit}')
  [ -n "$fpr" ] || die "couldn't read the key from $url"
  if [ -z "$pin" ]; then
    rm -f "$tmp"
    die "key for $name is not pinned. It has fingerprint $fpr. Check it against the vendor's docs, put it in infra/host/pins.env, and rerun."
  fi
  [ "$fpr" = "$pin" ] || { rm -f "$tmp"; die "fingerprint mismatch for $name: got $fpr, pinned $pin"; }
  install -d -m 0755 "$KEYRINGS"
  gpg --dearmor <"$tmp" >"$KEYRINGS/$name.gpg"
  chmod 0644 "$KEYRINGS/$name.gpg"
  rm -f "$tmp"
  note "$name key verified ($fpr)"
}

# apt_version <package> <prefix>  -> exact version to install ("" = candidate)
apt_version() {
  local pkg=$1 prefix=$2
  [ -n "$prefix" ] || { echo ""; return; }
  apt-cache madison "$pkg" | awk -v p="$prefix" '$3 ~ "^"p {print $3; exit}'
}
pkg_spec() { local v; v=$(apt_version "$1" "$2"); [ -n "$v" ] && echo "$1=$v" || echo "$1"; }

install_base() {
  step "Base packages"
  run apt-get update -qq
  run apt-get install -y -qq ca-certificates curl gnupg openssl git iptables cryptsetup-bin dmsetup restic jq
}

install_docker() {
  if [ "$SKIP_DOCKER" = 1 ]; then step "Docker Engine: using the installed one (--skip-docker)"; return; fi
  step "Docker Engine (official signed repo)"
  if [ "$DRY" = 0 ] && command -v docker >/dev/null && docker info 2>/dev/null | grep -q 'Docker Desktop'; then
    die "Docker Desktop's engine is active. Pocketdesk needs Docker Engine inside Ubuntu (WSL integration off for this distro)."
  fi
  fetch_key https://download.docker.com/linux/ubuntu/gpg "$DOCKER_KEY_FPR" docker
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=$KEYRINGS/docker.gpg] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" |
    put /etc/apt/sources.list.d/docker.list 0644
  run apt-get update -qq
  local pkgs=()
  for p in docker-ce docker-ce-cli; do pkgs+=("$( [ "$DRY" = 1 ] && echo "$p" || pkg_spec "$p" "$DOCKER_VERSION_PREFIX")"); done
  run apt-get install -y -qq "${pkgs[@]}" containerd.io docker-buildx-plugin docker-compose-plugin
  run apt-mark hold docker-ce docker-ce-cli
  run systemctl enable --now docker
}

install_gvisor() {
  [ "$GVISOR" = 1 ] || { step "gVisor: skipped (--no-gvisor)"; return; }
  step "gVisor (runsc)"
  fetch_key https://gvisor.dev/archive.key "$GVISOR_KEY_FPR" gvisor
  echo "deb [arch=$(dpkg --print-architecture) signed-by=$KEYRINGS/gvisor.gpg] https://storage.googleapis.com/gvisor/releases release main" |
    put /etc/apt/sources.list.d/gvisor.list 0644
  run apt-get update -qq
  run apt-get install -y -qq "$( [ "$DRY" = 1 ] && echo runsc || pkg_spec runsc "$GVISOR_VERSION_PREFIX")"
  run apt-mark hold runsc
  run runsc install
  run systemctl restart docker
  if [ "$DRY" = 0 ]; then
    docker info --format '{{json .Runtimes}}' | grep -q runsc || die "Docker doesn't list the runsc runtime"
    note "runsc registered with Docker"
  fi
}

check_luks() {
  [ "$HOMES" = luks ] || { step "Homes: plain Docker volumes (--volume-homes): NOT encrypted at rest"; return; }
  step "Encrypted homes (LUKS2)"
  if [ "$DRY" = 1 ]; then note "+ check the kernel has dm-crypt"; return; fi
  modprobe dm_crypt 2>/dev/null || true
  if ! dmsetup targets 2>/dev/null | grep -q '^crypt'; then
    die "this kernel has no dm-crypt, so homes can't be encrypted. $(is_wsl && echo 'On WSL2 update the kernel (wsl --update). ')Or rerun with --volume-homes (homes NOT encrypted at rest)."
  fi
  note "dm-crypt available"
}

harden() {
  step "Host hardening (swap, core dumps)"
  run "$REPO/infra/host-hardening.sh" apply
  is_wsl && note "WSL2: also set 'swap=0' under [wsl2] in %UserProfile%\\.wslconfig on Windows (WSL's swap file lives outside Ubuntu)."
  run install -d -m 0700 "$DATA" "$DATA/homes" "$DATA/backups"
}

write_env() {
  step "Configuration ($ENV_FILE)"
  if [ -f "$ENV_FILE" ]; then
    note "keeping existing $ENV_FILE (secrets are never regenerated)"
    [ -z "$TUNNEL_TOKEN" ] || run sed -i "s|^TUNNEL_TOKEN=.*|TUNNEL_TOKEN=$TUNNEL_TOKEN|" "$ENV_FILE"
    return
  fi
  local ws=${WS_DOMAIN:-ws.$DOMAIN} pgpass
  pgpass=$(openssl rand -hex 24)
  put "$ENV_FILE" 0600 <<ENV
# Generated by install-host.sh on $(date -u +%F). Secrets: keep this file private (0600).
PUBLIC_HOST=$DOMAIN
WORKSPACE_HOST=$ws
PUBLIC_URL=https://$DOMAIN
AUTH_URL=https://$DOMAIN
WORKSPACE_URL=https://$ws
AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')
WORKER_TOKEN=$(openssl rand -hex 32)
WORKER_URL=http://$CTL_GW:4000
VAULT_MASTER_KEY=$(openssl rand -base64 32 | tr -d '\n')
POSTGRES_PASSWORD=$pgpass
DATABASE_URL=postgresql://pocketdesk:$pgpass@postgres:5432/pocketdesk
HOME_STORAGE=$HOMES
HOME_STORE_DIR=$DATA/homes
BACKUP_REPO=$DATA/backups
BACKUP_PASSWORD=$(openssl rand -hex 24)
EDGE_CONTAINER=pocketdesk-caddy
TUNNEL_TOKEN=$TUNNEL_TOKEN
# Behind Cloudflare Tunnel the real client IP arrives in this header (used for rate limits).
CLIENT_IP_HEADER=cf-connecting-ip
# Optional: GitHub sign-in (GITHUB_ID/GITHUB_SECRET), email sign-in (EMAIL_SERVER/EMAIL_FROM),
# Web Push (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY/VAPID_SUBJECT), ANTHROPIC_API_KEY.
ENV
  note "secrets generated; back up $ENV_FILE somewhere safe (VAULT_MASTER_KEY unlocks every home)"
}

pin_images() {
  step "Pinning container images to digests"
  local var ref digest
  for var in POSTGRES_IMAGE CADDY_IMAGE CLOUDFLARED_IMAGE NODE_IMAGE; do
    if [ "$DRY" = 0 ] && grep -q "^$var=.*@sha256:" "$ENV_FILE" && [ "$UPDATE_IMAGES" = 0 ]; then
      note "$var kept: $(grep "^$var=" "$ENV_FILE" | cut -d= -f2)"; continue
    fi
    ref=${!var}
    run docker pull -q "$ref"
    if [ "$DRY" = 1 ]; then continue; fi
    digest=$(docker image inspect --format '{{index .RepoDigests 0}}' "$ref")
    sed -i "/^$var=/d" "$ENV_FILE"; echo "$var=$digest" >>"$ENV_FILE"
    note "$var=$digest"
  done
}

control_network() {
  step "Control network (web -> worker only)"
  if [ "$DRY" = 0 ] && docker network inspect "$CTL_NET" >/dev/null 2>&1; then note "$CTL_NET exists"; return; fi
  run docker network create --driver bridge --subnet "$CTL_SUBNET" --gateway "$CTL_GW" \
    -o "com.docker.network.bridge.name=$CTL_BRIDGE" "$CTL_NET"
}

# Pull a release's images by digest and give them the local names the rest of the install uses.
pull_release_images() {
  step "Release images ($RELEASE_IMAGES)"
  [ -f "$RELEASE_IMAGES" ] || die "no such file: $RELEASE_IMAGES"
  local name ref local_name
  while IFS='=' read -r name ref; do
    case "$name" in ''|\#*) continue ;; esac
    case "$ref" in *@sha256:*) ;; *) die "$name isn't pinned by digest: $ref" ;; esac
    case "$name" in
      web | worker) local_name="pocketdesk/$name:local" ;;
      web-build) local_name="pocketdesk/web-build:local" ;;
      *) local_name="pocketdesk/$name:latest" ;;
    esac
    run docker pull -q "$ref"
    run docker tag "$ref" "$local_name"
    note "$local_name <- $ref"
  done <"$RELEASE_IMAGES"
}

build_images() {
  if [ -n "$RELEASE_IMAGES" ]; then pull_release_images; return; fi
  step "Building images (web, worker, templates)"
  run docker build -q -f "$REPO/infra/web.Dockerfile" -t pocketdesk/web:local "$REPO"
  run docker build -q -f "$REPO/infra/web.Dockerfile" --target build -t pocketdesk/web-build:local "$REPO"
  run docker build -q -f "$REPO/infra/worker.Dockerfile" -t pocketdesk/worker:local "$REPO"
  local t
  for t in "$REPO"/templates/*/; do
    t=$(basename "$t")
    [ -f "$REPO/templates/$t/Dockerfile" ] || continue
    run docker build -q -t "pocketdesk/$t:latest" "$REPO/templates/$t"
  done
}

install_worker() {
  step "Worker as a systemd service (root: LUKS + Docker)"
  # The worker runs on the host, not in a container: it needs cryptsetup/losetup and the Docker
  # socket. Node and the built app are copied out of the worker image, so nothing else is added.
  if [ "$DRY" = 0 ]; then
    local cid; cid=$(docker create pocketdesk/worker:local)
    rm -rf "$OPT/worker.new"; install -d -m 0755 "$OPT/bin" "$OPT/worker.new"
    docker cp "$cid:/usr/local/bin/node" "$OPT/bin/node"
    docker cp "$cid:/app/." "$OPT/worker.new/"
    rm -rf "$OPT/templates"; cp -r "$REPO/templates" "$OPT/templates"
    docker rm "$cid" >/dev/null
    rm -rf "$OPT/worker.old"; [ -d "$OPT/worker" ] && mv "$OPT/worker" "$OPT/worker.old"
    mv "$OPT/worker.new" "$OPT/worker"
    chown -R root:root "$OPT"
  else
    note "+ copy node + app out of pocketdesk/worker:local into $OPT"
  fi
  sed -e "s|@ENV_FILE@|$ENV_FILE|g" -e "s|@OPT@|$OPT|g" -e "s|@CTL_GW@|$CTL_GW|g" -e "s|@CTL_BRIDGE@|$CTL_BRIDGE|g" \
    "$HERE/pocketdesk-worker.service" | put /etc/systemd/system/pocketdesk-worker.service 0644
}

install_units() {
  step "systemd units (firewall, worker, stack)"
  sed -e "s|@REPO@|$REPO|g" "$HERE/pocketdesk-firewall.service" | put /etc/systemd/system/pocketdesk-firewall.service 0644
  sed -e "s|@REPO@|$REPO|g" -e "s|@ENV_FILE@|$ENV_FILE|g" "$HERE/pocketdesk.service" | put /etc/systemd/system/pocketdesk.service 0644
  run systemctl daemon-reload
  run systemctl enable --now pocketdesk-firewall.service
  run systemctl enable pocketdesk-worker.service pocketdesk.service
  run systemctl restart pocketdesk-worker.service
  run systemctl restart pocketdesk.service
}

record_versions() {
  [ "$DRY" = 0 ] || return 0
  {
    echo "# $(date -u +%FT%TZ)"
    dpkg-query -W -f='${Package}=${Version}\n' docker-ce docker-ce-cli containerd.io runsc cryptsetup-bin restic 2>/dev/null || true
    grep -E '^(POSTGRES|CADDY|CLOUDFLARED|NODE)_IMAGE=' "$ENV_FILE"
    echo "node=$("$OPT/bin/node" --version)"
    echo "repo=$(git -C "$REPO" rev-parse HEAD 2>/dev/null || echo unknown)"
  } >"$DATA/installed-versions"
}

verify() {
  step "Checking"
  if [ "$DRY" = 1 ]; then note "(dry run: nothing to check)"; return; fi
  local ok=1
  for _ in $(seq 1 30); do curl -fsS "http://$CTL_GW:4000/health" >/dev/null 2>&1 && break; sleep 1; done
  curl -fsS "http://$CTL_GW:4000/health" >/dev/null && note "worker: healthy" || { note "worker: NOT healthy (journalctl -u pocketdesk-worker)"; ok=0; }
  if "$REPO/infra/iptables-workspaces.sh" status | grep -q missing; then note "firewall: missing"; ok=0; else note "firewall: on"; fi
  "$REPO/infra/host-hardening.sh" check >/dev/null && note "hardening: ok" || { note "hardening: needs attention"; ok=0; }
  systemctl is-active --quiet pocketdesk.service && note "stack: running" || { note "stack: not running (journalctl -u pocketdesk)"; ok=0; }
  grep -q '^TUNNEL_TOKEN=.\+' "$ENV_FILE" || note "tunnel: no TUNNEL_TOKEN yet; see docs/host.md to create one"
  [ "$ok" = 1 ] && printf '\n\033[32mPocketdesk is installed.\033[0m Open https://%s\n' "$(grep '^PUBLIC_HOST=' "$ENV_FILE" | cut -d= -f2)"
  [ "$ok" = 1 ]
}

main() {
  check_system
  install_base
  install_docker
  install_gvisor
  check_luks
  harden
  write_env
  control_network
  pin_images
  build_images
  install_worker
  install_units
  record_versions
  verify
}

main
