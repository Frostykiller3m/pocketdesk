#!/usr/bin/env bash
# Pocketdesk host hardening for "nothing recoverable from disk". Linux hosts only.
#   * swap: tmpfs pages (workspace /tmp) and process memory (keys!) can be written to swap.
#     Disable swap, or use swap encrypted with a fresh random key each boot.
#   * core dumps: a crashing process can dump keys to disk. Turn them off host-wide.
# Usage: sudo infra/host-hardening.sh [check|apply]
#   check  report only (default; exit 1 if anything needs fixing)
#   apply  fix it: swapoff + comment out swap in /etc/fstab (backup kept), disable core dumps
set -euo pipefail

MODE="${1:-check}"
problems=0
say() { printf '  %-6s %s\n' "$1" "$2"; }

check_swap() {
  local active encrypted=1
  active=$(awk 'NR>1 {print $1}' /proc/swaps)
  if [ -z "$active" ]; then say ok "swap is off"; return; fi
  for dev in $active; do
    # dm-crypt swap shows up as /dev/mapper/* or /dev/dm-*
    case "$dev" in /dev/mapper/*|/dev/dm-*) ;; *) encrypted=0 ;; esac
  done
  if [ "$encrypted" = 1 ]; then say ok "swap is encrypted ($active)"; else say FIX "unencrypted swap active: $active"; problems=$((problems+1)); fi
}

check_core() {
  local pattern suid
  pattern=$(cat /proc/sys/kernel/core_pattern 2>/dev/null || echo "?")
  suid=$(cat /proc/sys/fs/suid_dumpable 2>/dev/null || echo "?")
  if [ "$pattern" = "|/bin/false" ]; then say ok "core dumps disabled (core_pattern)"; else say FIX "core_pattern is '$pattern'"; problems=$((problems+1)); fi
  if [ "$suid" = "0" ]; then say ok "setuid core dumps disabled"; else say FIX "fs.suid_dumpable is '$suid'"; problems=$((problems+1)); fi
  if [ -f /etc/docker/daemon.json ] && grep -q '"core"' /etc/docker/daemon.json; then
    say ok "Docker default ulimit for core is set"
  else
    say info "Docker default-ulimits core not set (workspaces already get core=0 from the worker)"
  fi
}

apply_fixes() {
  if awk 'NR>1' /proc/swaps | grep -q .; then
    swapoff -a
    if grep -qE '^[^#].*\sswap\s' /etc/fstab; then
      cp /etc/fstab "/etc/fstab.pocketdesk.$(date +%s).bak"
      sed -i -E 's|^([^#].*\sswap\s.*)$|# disabled by pocketdesk: \1|' /etc/fstab
    fi
    say "done" "swap turned off and disabled in /etc/fstab (backup kept)"
  fi
  cat > /etc/sysctl.d/90-pocketdesk.conf <<'CONF'
# Pocketdesk: never write process memory (keys) to disk via core dumps
kernel.core_pattern=|/bin/false
fs.suid_dumpable=0
CONF
  sysctl -q -p /etc/sysctl.d/90-pocketdesk.conf
  mkdir -p /etc/security/limits.d
  printf '* hard core 0\n* soft core 0\n' > /etc/security/limits.d/90-pocketdesk.conf
  if [ -d /etc/systemd ]; then
    mkdir -p /etc/systemd/coredump.conf.d
    printf '[Coredump]\nStorage=none\nProcessSizeMax=0\n' > /etc/systemd/coredump.conf.d/90-pocketdesk.conf
  fi
  say "done" "core dumps disabled (sysctl, limits, systemd-coredump)"
}

echo "pocketdesk host hardening: $MODE"
case "$MODE" in
  check) check_swap; check_core; [ "$problems" -eq 0 ] ;;
  apply) apply_fixes; echo "-- after:"; problems=0; check_swap; check_core; [ "$problems" -eq 0 ] ;;
  *) echo "usage: $0 [check|apply]" >&2; exit 2 ;;
esac
