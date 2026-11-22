#!/usr/bin/env bash
# End-to-end check of workspace routing: real Caddy + web + Postgres-compatible DB + a workspace
# container. Needs: docker, the caddy binary (CADDY=...), a built web app, and sudo for :443.
# Usage: CADDY=/path/to/caddy DATABASE_URL=... test/e2e-routing.sh
set -euo pipefail
cd "$(dirname "$0")/.."

CADDY="${CADDY:-caddy}"
WS=e2e-ws
SECRET="e2e-secret-0123456789abcdef"
SESSION="e2e-session-token-$(date +%s)"
APP=pocketdesk.localhost
WSH=ws.pocketdesk.localhost
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; pass=$((pass+1)); else echo "  FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
c() { curl -sk --noproxy '*' --resolve "$APP:443:127.0.0.1" --resolve "$WSH:443:127.0.0.1" "$@"; }

cleanup() {
  docker rm -f "pd-ws-$WS" >/dev/null 2>&1 || true
  docker network rm "pd-net-$WS" >/dev/null 2>&1 || true
  sudo pkill -f "caddy run" >/dev/null 2>&1 || true
  pkill -f "next start" >/dev/null 2>&1 || true
  pkill -f "next-server" >/dev/null 2>&1 || true
  sudo sed -i "/pd-ws-$WS/d" /etc/hosts || true
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT

echo "== seed database"
DATABASE_URL="$DATABASE_URL" node apps/web/scripts/migrate.mjs
cat > apps/web/.e2e-seed.mjs <<JS
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
await sql\`insert into "user" (id, email) values ('u-alice', 'alice@example.com') on conflict do nothing\`;
await sql\`insert into session ("sessionToken", "userId", expires) values ('$SESSION', 'u-alice', now() + interval '1 hour')\`;
await sql\`insert into workspace (id, owner_id, name, template, status) values ('$WS', 'u-alice', 'E2E', 'python-ds', 'running') on conflict (id) do update set status = 'running'\`;
await sql.end();
JS
(cd apps/web && DATABASE_URL="$DATABASE_URL" node .e2e-seed.mjs && rm .e2e-seed.mjs)

echo "== workspace container (tiny HTTP server echoing the path it receives)"
docker network create "pd-net-$WS" >/dev/null
docker run -d --name "pd-ws-$WS" --network "pd-net-$WS" --user 1000:1000 --cap-drop ALL \
  --security-opt no-new-privileges:true pocketdesk-itest/web:latest "$(command -v node)" -e \
  'require("http").createServer((q,s)=>{s.setHeader("content-type","application/json");s.end(JSON.stringify({path:q.url,upstreamHeader:q.headers["x-pocketdesk-upstream"]||null}))}).listen(8080)' >/dev/null
IP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"pd-net-$WS\").IPAddress}}" "pd-ws-$WS")
echo "$IP pd-ws-$WS" | sudo tee -a /etc/hosts >/dev/null

echo "== web + caddy"
if curl -s --noproxy '*' -o /dev/null http://127.0.0.1:3000; then echo "port 3000 is already in use"; exit 1; fi
(cd apps/web && DATABASE_URL="$DATABASE_URL" DB_POOL_MAX=1 DB_PREPARE=0 AUTH_SECRET="$SECRET" AUTH_URL="https://$APP" \
  WORKSPACE_URL="https://$WSH" NODE_ENV=production npx next start -p 3000 >/tmp/e2e-web.log 2>&1 &)
sudo env WEB_UPSTREAM=127.0.0.1:3000 "$CADDY" run --config infra/Caddyfile --adapter caddyfile >/tmp/e2e-caddy.log 2>&1 &
# Wait for the stack (next start can be slow on a busy runner); without it every check is a 502.
up=0; for _ in $(seq 1 90); do c -o /dev/null -f "https://$APP/api/health" && { up=1; break; }; sleep 1; done
if [ "$up" = 0 ]; then
  echo "stack did not come up in 90 s"
  for l in web caddy; do echo "== /tmp/e2e-$l.log"; tail -n 40 "/tmp/e2e-$l.log" || true; done
  exit 1
fi

echo "== checks"
SC="__Secure-authjs.session-token=$SESSION"
open_loc=$(c -o /dev/null -w '%{redirect_url}' -b "$SC" "https://$APP/api/workspaces/$WS/open")
check "app: owner gets a hand-off to the workspace origin" "${open_loc%%\?*}" "https://$WSH/pd-claim"
check "app: open without a session is refused" "$(c -o /dev/null -w '%{http_code}' "https://$APP/api/workspaces/$WS/open")" "401"

hdrs=$(c -D - -o /dev/null "$open_loc")
cookie=$(echo "$hdrs" | grep -i '^set-cookie:' | sed -E 's/^[Ss]et-[Cc]ookie: ([^;]+);.*/\1/' | tr -d '\r')
check "ws: claim redirects into the workspace" "$(echo "$hdrs" | grep -i '^location:' | awk '{print $2}' | tr -d '\r')" "/ws/$WS/"
check "ws: cookie is scoped to the workspace path" "$(echo "$hdrs" | grep -io 'path=/ws/[^;]*' | head -1)" "Path=/ws/$WS/"

body=$(c -b "$cookie" "https://$WSH/ws/$WS/hello?x=1")
check "ws: owner reaches the container, prefix stripped" "$(echo "$body" | node -pe 'JSON.parse(require("fs").readFileSync(0)).path')" "/hello?x=1"
check "ws: internal upstream header not leaked to the workspace" "$(echo "$body" | node -pe 'JSON.parse(require("fs").readFileSync(0)).upstreamHeader')" "null"
check "ws: no cookie is blocked" "$(c -o /dev/null -w '%{http_code}' "https://$WSH/ws/$WS/hello")" "401"
check "ws: spoofed upstream header without cookie is blocked" "$(c -o /dev/null -w '%{http_code}' -H "X-Pocketdesk-Upstream: pd-ws-$WS:8080" "https://$WSH/ws/$WS/")" "401"
check "ws: cookie for one workspace doesn't open another" "$(c -o /dev/null -w '%{http_code}' -b "$cookie" "https://$WSH/ws/other-ws/")" "401"
check "ws: missing trailing slash redirects" "$(c -o /dev/null -w '%{http_code}' "https://$WSH/ws/$WS")" "308"
check "ws: other paths are 404" "$(c -o /dev/null -w '%{http_code}' "https://$WSH/api/health")" "404"
check "app: internal auth endpoint is not public" "$(c -o /dev/null -w '%{http_code}' "https://$APP/api/ws-auth")" "404"
check "app: claim endpoint is not served on the app origin" "$(c -o /dev/null -w '%{http_code}' "https://$APP/pd-claim")" "404"

echo "== $pass passed, $fail failed"
[ "$fail" -eq 0 ]
