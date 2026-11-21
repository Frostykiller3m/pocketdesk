#!/usr/bin/env bash
# Pocketdesk host firewall for workspace networks. Linux hosts only (not Docker Desktop).
#
# Every workspace network uses a bridge named pdw<hash> (see names.bridge in the worker), so
# `-i pdw+` matches traffic coming FROM any workspace. Rules:
#   * replies to connections the edge/host opened are allowed, and traffic that stays inside one
#     workspace bridge (the Caddy edge container <-> that workspace) is allowed
#   * workspace -> the host itself (any host IP, incl. the bridge gateway): dropped
#   * workspace -> link-local / cloud metadata (169.254.0.0/16): dropped
#   * workspace -> private, CGNAT/Tailscale and multicast ranges (your LAN, other containers): dropped
#   * workspace -> public internet: allowed
# Docker already isolates different bridge networks from each other; the private-range rule backs
# that up. Idempotent: run it again any time (e.g. after Docker restarts).
#
# Usage: sudo infra/iptables-workspaces.sh [apply|remove|status]
set -euo pipefail

IPT="${IPTABLES:-iptables}"
IN_CHAIN=POCKETDESK-IN
FWD_CHAIN=POCKETDESK-FWD
IFACE="pdw+"
# The worker API listens on the host side of the pd-ctl bridge (installer). Only containers on
# that bridge (web) may reach it; nothing from the LAN or a workspace.
CTL_CHAIN=POCKETDESK-CTL
CTL_IFACE="${CTL_IFACE:-pd-ctl}"
WORKER_PORT="${WORKER_PORT:-4000}"
BLOCKED_DEST=(
  169.254.0.0/16   # link-local, cloud metadata (169.254.169.254)
  10.0.0.0/8       # private
  172.16.0.0/12    # private (Docker networks live here)
  192.168.0.0/16   # private (home/campus LAN)
  100.64.0.0/10    # CGNAT, Tailscale
  127.0.0.0/8      # loopback (defence in depth)
  224.0.0.0/4      # multicast
  0.0.0.0/8        # "this network"
)

ensure_chain() { $IPT -N "$1" 2>/dev/null || true; $IPT -F "$1"; }
ensure_jump() {
  local parent=$1 chain=$2
  $IPT -C "$parent" -i "$IFACE" -j "$chain" 2>/dev/null || $IPT -I "$parent" 1 -i "$IFACE" -j "$chain"
}

apply() {
  # Host itself: only replies.
  ensure_chain "$IN_CHAIN"
  $IPT -A "$IN_CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  $IPT -A "$IN_CHAIN" -j DROP
  ensure_jump INPUT "$IN_CHAIN"

  # Forwarded traffic: replies OK, private/metadata destinations dropped, everything else falls
  # through to Docker's own rules (internet egress via NAT).
  ensure_chain "$FWD_CHAIN"
  $IPT -A "$FWD_CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  # Traffic that stays inside one workspace bridge (the Caddy edge <-> its workspace) is fine.
  $IPT -A "$FWD_CHAIN" -m physdev --physdev-is-bridged -j RETURN
  for net in "${BLOCKED_DEST[@]}"; do
    $IPT -A "$FWD_CHAIN" -d "${net%% *}" -j DROP
  done
  $IPT -A "$FWD_CHAIN" -j RETURN
  $IPT -N DOCKER-USER 2>/dev/null || true
  ensure_jump DOCKER-USER "$FWD_CHAIN"

  ensure_chain "$CTL_CHAIN"
  $IPT -A "$CTL_CHAIN" -i "$CTL_IFACE" -j RETURN
  $IPT -A "$CTL_CHAIN" -i lo -j RETURN
  $IPT -A "$CTL_CHAIN" -j DROP
  $IPT -C INPUT -p tcp --dport "$WORKER_PORT" -j "$CTL_CHAIN" 2>/dev/null ||
    $IPT -I INPUT 1 -p tcp --dport "$WORKER_PORT" -j "$CTL_CHAIN"
  echo "pocketdesk workspace firewall applied"
}

remove() {
  while $IPT -D INPUT -i "$IFACE" -j "$IN_CHAIN" 2>/dev/null; do :; done
  while $IPT -D DOCKER-USER -i "$IFACE" -j "$FWD_CHAIN" 2>/dev/null; do :; done
  while $IPT -D INPUT -p tcp --dport "$WORKER_PORT" -j "$CTL_CHAIN" 2>/dev/null; do :; done
  for c in "$IN_CHAIN" "$FWD_CHAIN" "$CTL_CHAIN"; do $IPT -F "$c" 2>/dev/null || true; $IPT -X "$c" 2>/dev/null || true; done
  echo "pocketdesk workspace firewall removed"
}

status() {
  $IPT -S "$IN_CHAIN" 2>/dev/null || echo "$IN_CHAIN missing"
  $IPT -S "$FWD_CHAIN" 2>/dev/null || echo "$FWD_CHAIN missing"
  $IPT -S INPUT | grep -- "-j $IN_CHAIN" || echo "INPUT jump missing"
  $IPT -S DOCKER-USER | grep -- "-j $FWD_CHAIN" || echo "DOCKER-USER jump missing"
  $IPT -S "$CTL_CHAIN" 2>/dev/null || echo "$CTL_CHAIN missing"
}

case "${1:-apply}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *) echo "usage: $0 [apply|remove|status]" >&2; exit 2 ;;
esac
