#!/usr/bin/env bash
# Proves the workspace firewall works. Linux + Docker + sudo. Steps:
#   1. without rules, a workspace CAN reach the host, a fake metadata IP and a fake LAN IP
#      (positive control: the probe really detects access)
#   2. with rules, it can't; and still can't reach another workspace or a Docker socket
#   3. the edge (a container on the same workspace network) and the host can still reach it
# Needs the test image: apps/worker/test/build-itest-image.sh pocketdesk-itest/web:latest "$(command -v node)"
set -euo pipefail
cd "$(dirname "$0")/.."

TOKEN="iso-worker-token-0123456789"
TPL="$(mktemp -d)"
PORT=9876
FAKE_IPS=(169.254.169.254 192.168.77.1 10.77.0.1)
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; pass=$((pass+1)); else echo "  FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
W() { curl -s --noproxy '*' -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }

cleanup() {
  sudo infra/iptables-workspaces.sh remove >/dev/null 2>&1 || true
  [ -n "${WORKER_PID:-}" ] && kill "$WORKER_PID" >/dev/null 2>&1 || true
  [ -n "${LISTENER_PID:-}" ] && kill "$LISTENER_PID" >/dev/null 2>&1 || true
  docker rm -f pd-iso-edge >/dev/null 2>&1 || true
  docker ps -aq --filter label=dev.pocketdesk.managed=true | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker network rm >/dev/null 2>&1 || true
  docker volume ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker volume rm >/dev/null 2>&1 || true
  for ip in "${FAKE_IPS[@]}"; do sudo ip addr del "$ip/32" dev lo >/dev/null 2>&1 || true; done
  rm -rf "$TPL"
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT
sudo infra/iptables-workspaces.sh remove >/dev/null

echo "== host-side targets: a listener on all host IPs, plus fake metadata/LAN IPs on loopback"
for ip in "${FAKE_IPS[@]}"; do sudo ip addr add "$ip/32" dev lo 2>/dev/null || true; done
node -e "require('net').createServer(s=>{s.on('error',()=>{});s.end('host')}).listen($PORT,'0.0.0.0')" &
LISTENER_PID=$!
sleep 0.5

echo "== two workspaces via the real worker"
mkdir -p "$TPL/web"
cat > "$TPL/web/pocketdesk.json" <<JSON
{"name":"web","title":"t","description":"d","kind":"code","uiPort":8080,
 "startCommand":["$(command -v node)","-e","require('http').createServer((q,s)=>s.end('ws')).listen(8080)"]}
JSON
WORKER_TOKEN="$TOKEN" TEMPLATES_DIR="$TPL" IMAGE_PREFIX=pocketdesk-itest PORT=4000 node apps/worker/dist/main.js >/tmp/iso-worker.log 2>&1 &
WORKER_PID=$!
for _ in $(seq 1 20); do curl -s --noproxy '*' -o /dev/null http://127.0.0.1:4000/health && break; sleep 0.5; done
W -X POST -d '{"ownerId":"iso","template":"web"}' http://127.0.0.1:4000/v1/workspaces/iso-a/start >/dev/null
W -X POST -d '{"ownerId":"iso","template":"web"}' http://127.0.0.1:4000/v1/workspaces/iso-b/start >/dev/null
ipof() { docker inspect -f "{{(index .NetworkSettings.Networks \"pd-net-$1\").IPAddress}}" "pd-ws-$1"; }
gwof() { docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' "pd-net-$1"; }
A_IP=$(ipof iso-a); B_IP=$(ipof iso-b); A_GW=$(gwof iso-a)
check "workspace bridge uses the pdw prefix" "$(docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' pd-net-iso-a | cut -c1-3)" "pdw"

PROBE="$(cat evals/isolation-probe.mjs | sed '1d')"
probe() { docker exec -e PROBE_TARGETS="$1" pd-ws-iso-a "$(command -v node)" --input-type=module -e "$PROBE"; }
# "true" = connected; "refused" = the packet reached the host (it answered with a reset); both mean reachable
reach() { probe "$1" | node -pe "const r=JSON.parse(require('fs').readFileSync(0,'utf8').split('\n')[0]).reachable; r===true||r==='refused'"; }
connects() { probe "$1" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8').split('\n')[0]).reachable===true"; }
TARGETS=("host-gateway|$A_GW:$PORT" "metadata|169.254.169.254:$PORT" "lan|192.168.77.1:$PORT" "private-10|10.77.0.1:$PORT")

echo "== 1. without the firewall (positive control)"
for t in "${TARGETS[@]}"; do check "connects without rules: ${t%%|*}" "$(connects "${t#*|}")" "true"; done

echo "== 2. with the firewall"
sudo infra/iptables-workspaces.sh apply >/dev/null
for t in "${TARGETS[@]}"; do check "blocked: ${t%%|*}" "$(reach "${t#*|}")" "false"; done
check "blocked: another workspace" "$(reach "$B_IP:8080")" "false"
check "no Docker socket inside" "$(probe "" | tail -1 | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).reachable')" "false"

echo "== 3. legitimate paths still work"
docker run -d --name pd-iso-edge --network pd-net-iso-a pocketdesk-itest/web:latest /bin/sleep 120 >/dev/null
EDGE_OUT=$(docker exec pd-iso-edge "$(command -v node)" -e "fetch('http://$A_IP:8080').then(r=>r.text()).then(t=>console.log(t)).catch(()=>console.log('fail'))")
check "edge container on the same network reaches the workspace" "$EDGE_OUT" "ws"
check "host reaches the workspace" "$(curl -s --noproxy '*' --max-time 3 "http://$A_IP:8080")" "ws"
if [ -n "${CHECK_EGRESS:-}" ]; then
  check "workspace still reaches the public internet" "$(reach "1.1.1.1:443")" "true"
fi

echo "== $pass passed, $fail failed"
[ "$fail" -eq 0 ]
