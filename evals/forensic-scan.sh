#!/usr/bin/env bash
# Counts places a byte string can be found in raw storage, including deleted/unallocated blocks.
#   forensic-scan.sh <block-device|file|directory> <marker>
# Prints a number (0 is a normal answer, exit status 0). Uses sudo for devices and protected dirs.
#
# Block devices are read with O_DIRECT. Reading through the page cache can return a stale copy
# from an earlier read and miss data written since, which would make "0 found" meaningless.
# The O_DIRECT read is done by a few lines of Python (page-aligned mmap buffer) rather than
# `dd iflag=direct`: the Rust coreutils that newer Ubuntu ships as `dd` (26.04+) fails there
# with "IO error: Invalid input", and a failed read must never look like "nothing found".
set -euo pipefail
target=$1 marker=$2
export LC_ALL=C
read_direct() {
  sudo python3 -I -c '
import mmap, os, sys
fd = os.open(sys.argv[1], os.O_RDONLY | os.O_DIRECT)
buf = mmap.mmap(-1, 1 << 20)  # anonymous mmap: page-aligned, as O_DIRECT requires
out = sys.stdout.buffer
while True:
    n = os.readv(fd, [buf])
    if n <= 0:
        break
    out.write(buf[:n])
' "$1"
}
if [ -d "$target" ]; then
  # Every file under the directory (Docker's data root, a mount point...)
  { sudo grep -r -a -l -F -- "$marker" "$target" 2>/dev/null || true; } | wc -l | tr -d ' '
elif [ -b "$target" ]; then
  sync
  read_direct "$target" | { grep -a -o -F -- "$marker" || true; } | wc -l | tr -d ' '
else
  { sudo grep -a -o -F -- "$marker" "$target" 2>/dev/null || true; } | wc -l | tr -d ' '
fi
