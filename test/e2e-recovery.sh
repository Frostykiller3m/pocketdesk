#!/usr/bin/env bash
# Forensic recovery test (M2-T4). Proves that after a workspace's data is written, then its
# workspace stopped and burned, the data can't be found anywhere on disk — not even in deleted
# blocks. Linux + Docker + sudo + cryptsetup + device-mapper (GitHub's Ubuntu runners have all).
#
# Layout: the worker's HOME_STORE_DIR sits on a dedicated loop-backed ext4 disk, so we can grep
# that disk's *raw device*, which includes blocks of deleted files.
#
#   0. positive control: a plaintext file written then deleted on that disk IS found by the scan
#   1. a workspace writes a marker to its home (encrypted) and /tmp (RAM)
#   2. while running and after stop: no plaintext on the raw disk; LUKS header present
#   3. after Burn: still no plaintext, no LUKS header left (header overwritten), file gone,
#      and no copy in Docker's data root
# Without device-mapper only step 0 runs (exit 0 with SKIP) unless REQUIRE_FULL=1.
set -euo pipefail
cd "$(dirname "$0")/.."

SCAN=evals/forensic-scan.sh
WORK="$(mktemp -d)"
STORE="$WORK/store"
TPL="$WORK/templates"
TOKEN="rec-worker-token-0123456789"
MARKER="PDREC-$(openssl rand -hex 12)"
CONTROL="PDCTRL-$(openssl rand -hex 12)"
WS=rec-ws-1
OWNER=rec-owner
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; pass=$((pass+1)); else echo "  FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
W() { curl -s --noproxy '*' -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
# LUKS on-disk magic: "LUKS" 0xBA 0xBE (literal bytes; -P would treat \xba as a Unicode char)
luks_headers() { $SCAN "$LOOP" $'LUKS\xba\xbe'; }

cleanup() {
  if [ "$fail" -ne 0 ] && [ -f "$WORK/worker.log" ]; then
    echo "== worker log (last 80 lines)"; tail -n 80 "$WORK/worker.log" || true
  fi
  [ -n "${WORKER_PID:-}" ] && sudo kill "$WORKER_PID" >/dev/null 2>&1 || true
  docker rm -f "pd-ws-$WS" >/dev/null 2>&1 || true
  docker network rm "pd-net-$WS" >/dev/null 2>&1 || true
  sudo umount "$STORE/mnt/$OWNER" >/dev/null 2>&1 || true
  sudo cryptsetup close "pdhome-$OWNER" >/dev/null 2>&1 || true
  sudo umount "$STORE" >/dev/null 2>&1 || true
  [ -n "${LOOP:-}" ] && sudo losetup -d "$LOOP" >/dev/null 2>&1 || true
  sudo rm -rf "$WORK"
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT

echo "== dedicated disk for the home store"
truncate -s 1G "$WORK/disk.img"
LOOP=$(sudo losetup -f --show "$WORK/disk.img")
sudo mkfs.ext4 -q "$LOOP"
mkdir -p "$STORE" && sudo mount "$LOOP" "$STORE"

echo "== 0. positive control"
$SCAN "$LOOP" "warm-the-page-cache" >/dev/null   # a stale cached read must not hide later writes
echo "$CONTROL" | sudo tee "$STORE/control.txt" >/dev/null
sync; sudo rm -f "$STORE/control.txt"; sync
check "scanner finds plaintext from a DELETED file on the raw disk" "$([ "$($SCAN "$LOOP" "$CONTROL")" -ge 1 ] && echo yes || echo no)" "yes"

echo "== worker with encrypted homes on that disk"
mkdir -p "$TPL/web"
cat > "$TPL/web/pocketdesk.json" <<JSON
{"name":"web","title":"t","description":"d","kind":"code","uiPort":8080,"tmpMb":64,
 "startCommand":["/bin/sleep","600"],"limits":{"cpus":0.5,"memoryMb":256,"diskGb":1}}
JSON
# Backups live on the same scanned disk, so the raw scan covers them too.
sudo env WORKER_TOKEN="$TOKEN" TEMPLATES_DIR="$TPL" IMAGE_PREFIX=pocketdesk-itest PORT=4100 \
  HOME_STORAGE=luks HOME_STORE_DIR="$STORE" BACKUP_REPO="$STORE/backups" BACKUP_PASSWORD="$(openssl rand -hex 16)" \
  node apps/worker/dist/main.js >"$WORK/worker.log" 2>&1 &
WORKER_PID=$!
for _ in $(seq 1 30); do curl -s --noproxy '*' -o /dev/null http://127.0.0.1:4100/health && break; sleep 0.5; done
U=http://127.0.0.1:4100
if ! grep -q device-mapper /proc/devices; then
  if [ -n "${REQUIRE_FULL:-}" ]; then echo "device-mapper missing but REQUIRE_FULL=1"; exit 1; fi
  echo "== no device-mapper: checking the real burn against the raw disk with a formatted home"
  sudo mkdir -p "$STORE/homes"
  sudo truncate -s 64M "$STORE/homes/$OWNER.luks"
  openssl rand 32 | sudo cryptsetup luksFormat --type luks2 --batch-mode --pbkdf pbkdf2 --pbkdf-force-iterations 1000 \
    --key-file - "$STORE/homes/$OWNER.luks"
  sync
  check "LUKS header present before burn" "$([ "$(luks_headers)" -ge 1 ] && echo yes || echo no)" "yes"
  report=$(W -X POST -d '{"fullPasses":0}' "http://127.0.0.1:4100/v1/homes/$OWNER/burn")
  check "burn erased the key slot" "$(echo "$report" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).keySlotsErased')" "1"
  sync
  check "container file deleted" "$(sudo test -e "$STORE/homes/$OWNER.luks" && echo exists || echo gone)" "gone"
  check "no LUKS header left on the raw disk, incl. deleted blocks" "$(luks_headers)" "0"
  echo "== SKIP steps 1-3 (plaintext checks need to unlock a volume): run in CI or on a Linux host"
  echo "== $pass passed, $fail failed"
  [ "$fail" -eq 0 ]; exit
fi

echo "== 1. workspace with an encrypted home writes the marker"
KEY=$(openssl rand -base64 32)
res=$(W -X POST -d "{\"ownerId\":\"$OWNER\",\"template\":\"web\",\"homeKey\":\"$KEY\"}" "$U/v1/workspaces/$WS/start")
check "workspace started on an encrypted home" "$(echo "$res" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).homeStorage')" "luks"
docker exec "pd-ws-$WS" /bin/sh -c "echo $MARKER > /home/pocketdesk/notes.txt && echo $MARKER > /tmp/session.txt && /bin/cat /home/pocketdesk/notes.txt" >/dev/null
check "workspace can read its own data" "$(docker exec "pd-ws-$WS" /bin/cat /home/pocketdesk/notes.txt)" "$MARKER"
sync; sudo sync

echo "== 2. at rest"
check "no plaintext on the raw disk while running" "$($SCAN "$LOOP" "$MARKER")" "0"
stop_res=$(W -X POST -d '{}' "$U/v1/workspaces/$WS/stop")  # W sends JSON; an empty body is a 400
echo "  stop -> $stop_res"
sync
check "home locked after stop" "$(sudo cryptsetup status "pdhome-$OWNER" >/dev/null 2>&1 && echo open || echo locked)" "locked"
check "no plaintext on the raw disk after stop" "$($SCAN "$LOOP" "$MARKER")" "0"
check "LUKS header present before burn" "$([ "$(luks_headers)" -ge 1 ] && echo yes || echo no)" "yes"
check "a backup was taken on stop" "$(sudo test -d "$STORE/backups/homes/$OWNER/snapshots" && sudo ls "$STORE/backups/homes/$OWNER/snapshots" | wc -l | tr -d ' ')" "1"
check "no plaintext in the backup repository" "$($SCAN "$STORE/backups" "$MARKER")" "0"

echo "== 3. after Burn"
report=$(W -X POST -d '{"fullPasses":0}' "$U/v1/homes/$OWNER/burn")
echo "  burn -> $report"
check "burn erased the key slot" "$(echo "$report" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).keySlotsErased')" "1"
check "burn deleted the backup snapshot" "$(echo "$report" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).backupSnapshotsDeleted')" "1"
sync
check "container file deleted" "$(sudo test -e "$STORE/homes/$OWNER.luks" && echo exists || echo gone)" "gone"
check "no plaintext anywhere on the raw disk (incl. deleted blocks)" "$($SCAN "$LOOP" "$MARKER")" "0"
check "no LUKS header left on the raw disk (can't even try a key)" "$(luks_headers)" "0"
check "no copy in Docker's data root (/tmp was RAM-only)" "$($SCAN /var/lib/docker "$MARKER")" "0"


echo "== $pass passed, $fail failed"
[ "$fail" -eq 0 ]
