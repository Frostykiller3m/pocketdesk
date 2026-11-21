#!/usr/bin/env bash
# Counts places a byte string can be found in raw storage, including deleted/unallocated blocks.
#   forensic-scan.sh <block-device|file|directory> <marker>
# Prints a number (0 is a normal answer, exit status 0). Uses sudo for devices and protected dirs.
#
# Block devices are read with O_DIRECT (iflag=direct). Reading through the page cache can return
# a stale copy from an earlier read and miss data written since, which would make "0 found"
# meaningless.
set -euo pipefail
target=$1 marker=$2
export LC_ALL=C
if [ -d "$target" ]; then
  # Every file under the directory (Docker's data root, a mount point...)
  { sudo grep -r -a -l -F -- "$marker" "$target" 2>/dev/null || true; } | wc -l | tr -d ' '
elif [ -b "$target" ]; then
  sync
  sudo dd if="$target" bs=1M iflag=direct status=none | { grep -a -o -F -- "$marker" || true; } | wc -l | tr -d ' '
else
  { sudo grep -a -o -F -- "$marker" "$target" 2>/dev/null || true; } | wc -l | tr -d ' '
fi
