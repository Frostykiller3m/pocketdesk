#!/usr/bin/env bash
# End-to-end: dashboard API -> worker -> Docker -> Caddy, including the idle auto-stop.
# Needs: docker, Postgres (DATABASE_URL), caddy (CADDY=...), built web + worker, sudo for :443,
# and the test image: apps/worker/test/build-itest-image.sh pocketdesk-itest/web:latest "$(command -v node)"
set -euo pipefail
cd "$(dirname "$0")/.."

CADDY="${CADDY:-caddy}"
SECRET="e2e-secret-0123456789abcdef"
TOKEN="e2e-worker-token-0123456789"
APP=pocketdesk.localhost
WSH=ws.pocketdesk.localhost
TPL="$(mktemp -d)"
pass=0; fail=0
check() { if [ "$2" = "$3" ]; then echo "  ok   $1"; pass=$((pass+1)); else echo "  FAIL $1 (got '$2', want '$3')"; fail=$((fail+1)); fi; }
c() { curl -sk --noproxy '*' --resolve "$APP:443:127.0.0.1" --resolve "$WSH:443:127.0.0.1" "$@"; }
j() { node -pe "const d=JSON.parse(require('fs').readFileSync(0,'utf8'));$1"; }

cleanup() {
  sudo pkill -f "caddy run" >/dev/null 2>&1 || true
  pkill -f "next start" >/dev/null 2>&1 || true
  pkill -f "next-server" >/dev/null 2>&1 || true
  pkill -f "apps/worker/dist/main.js" >/dev/null 2>&1 || true
  docker ps -aq --filter label=dev.pocketdesk.managed=true | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker network rm >/dev/null 2>&1 || true
  docker volume ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker volume rm >/dev/null 2>&1 || true
  sudo sed -i '/# pocketdesk-e2e/d' /etc/hosts || true
  rm -rf "$TPL"
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT
for p in 3000 4000; do
  if curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$p"; then echo "port $p is already in use"; exit 1; fi
done

echo "== seed"
DATABASE_URL="$DATABASE_URL" node apps/web/scripts/migrate.mjs
cat > apps/web/.e2e-seed.mjs <<'JS'
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
await sql`delete from workspace`;
await sql`delete from wipe_certificate`;
await sql`delete from vault_secret`;
await sql`delete from session`;
await sql`update "user" set home_key_wrapped = null`; // each run uses a fresh VAULT_MASTER_KEY
for (const u of ["alice", "bob"]) {
  await sql`insert into "user" (id, email) values (${"u-" + u}, ${u + "@example.com"}) on conflict do nothing`;
  await sql`insert into session ("sessionToken", "userId", expires) values (${"sess-" + u}, ${"u-" + u}, now() + interval '1 day')`;
}
await sql.end();
JS
(cd apps/web && DATABASE_URL="$DATABASE_URL" node .e2e-seed.mjs && rm .e2e-seed.mjs)

mkdir -p "$TPL/web"
cat > "$TPL/web/pocketdesk.json" <<JSON
{"name":"web","title":"Test web app","description":"tiny HTTP server","kind":"code","uiPort":8080,
 "startCommand":["$(command -v node)","-e","require('http').createServer((q,s)=>s.end(JSON.stringify({path:q.url}))).listen(8080)"],
 "limits":{"cpus":0.5,"memoryMb":256,"diskGb":1}}
JSON

echo "== start worker, web, caddy"
WORKER_TOKEN="$TOKEN" TEMPLATES_DIR="$TPL" IMAGE_PREFIX=pocketdesk-itest PORT=4000 \
  node apps/worker/dist/main.js >/tmp/e2e-worker.log 2>&1 &
(cd apps/web && DATABASE_URL="$DATABASE_URL" AUTH_SECRET="$SECRET" AUTH_URL="https://$APP" PUBLIC_URL="https://$APP" \
  WORKSPACE_URL="https://$WSH" WORKER_URL=http://127.0.0.1:4000 WORKER_TOKEN="$TOKEN" NODE_ENV=production \
  VAULT_MASTER_KEY="$(openssl rand -base64 32)" \
  IDLE_MINUTES=0.4 REAPER_INTERVAL_SECONDS=2 npx next start -p 3000 >/tmp/e2e-web.log 2>&1 &)
sudo env WEB_UPSTREAM=127.0.0.1:3000 "$CADDY" run --config infra/Caddyfile --adapter caddyfile >/tmp/e2e-caddy.log 2>&1 &
# Wait for the stack (next start can be slow on a busy runner); without it every check is a 502.
up=0; for _ in $(seq 1 90); do c -o /dev/null -f "https://$APP/api/health" && { up=1; break; }; sleep 1; done
if [ "$up" = 0 ]; then
  echo "stack did not come up in 90 s"
  for l in web worker caddy; do echo "== /tmp/e2e-$l.log"; tail -n 40 "/tmp/e2e-$l.log" || true; done
  exit 1
fi

A=(-b "__Secure-authjs.session-token=sess-alice" -H "Origin: https://$APP" -H "content-type: application/json")
B=(-b "__Secure-authjs.session-token=sess-bob" -H "Origin: https://$APP")

echo "== checks"
check "templates come from the worker" "$(c "${A[@]}" "https://$APP/api/templates" | j 'd.templates.map(t=>t.name).join()')" "web"
check "signed-out users can't list" "$(c -o /dev/null -w '%{http_code}' "https://$APP/api/workspaces")" "401"
check "cross-site create is refused" "$(c -o /dev/null -w '%{http_code}' "${A[@]}" -H 'Sec-Fetch-Site: cross-site' -d '{"name":"x","template":"web"}' "https://$APP/api/workspaces")" "403"

SECRET_VAL="ghp_e2e_$(openssl rand -hex 6)_it's"
check "save a secret" "$(c "${A[@]}" -X PUT -d "{\"name\":\"GH_TOKEN\",\"value\":\"$SECRET_VAL\"}" "https://$APP/api/secrets" | j 'd.secret.name')" "GH_TOKEN"
check "secret list shows names, never values" "$(c "${A[@]}" "https://$APP/api/secrets" | grep -c "$SECRET_VAL")" "0"
check "bad secret name refused" "$(c -o /dev/null -w '%{http_code}' "${A[@]}" -X PUT -d '{"name":"PATH","value":"x"}' "https://$APP/api/secrets")" "400"
check "other user can't see the secret" "$(c "${B[@]}" "https://$APP/api/secrets" | j 'd.secrets.length')" "0"

ID=$(c "${A[@]}" -d '{"name":"E2E App","template":"web"}' "https://$APP/api/workspaces" | j 'd.workspace.id')
check "create returns a URL-safe id" "$(echo "$ID" | grep -cE '^e2e-app-[0-9a-f]{6}$')" "1"
check "start -> running" "$(c "${A[@]}" -X POST "https://$APP/api/workspaces/$ID/start" | j 'd.workspace.status')" "running"
check "container is up with limits" "$(docker inspect -f '{{.State.Running}} {{.HostConfig.Memory}} {{.Config.User}}' "pd-ws-$ID")" "true 268435456 1000:1000"
check "secret is available in the workspace" "$(docker exec "pd-ws-$ID" /bin/sh -c '. /run/pocketdesk/env && printf "%s" "$GH_TOKEN"')" "$SECRET_VAL"
check "secret is not in Docker's container config" "$(docker inspect "pd-ws-$ID" | grep -c "ghp_e2e_" || true)" "0"
check "another user can't start it" "$(c -o /dev/null -w '%{http_code}' "${B[@]}" -X POST "https://$APP/api/workspaces/$ID/start")" "404"
check "another user doesn't see it" "$(c "${B[@]}" "https://$APP/api/workspaces" | j 'd.workspaces.length')" "0"

IP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"pd-net-$ID\").IPAddress}}" "pd-ws-$ID")
echo "$IP pd-ws-$ID # pocketdesk-e2e" | sudo tee -a /etc/hosts >/dev/null
sleep 6 # Caddy (Go resolver) re-reads /etc/hosts every 5 s; in Docker, container DNS does this
claim=$(c -o /dev/null -w '%{redirect_url}' "${A[@]}" "https://$APP/api/workspaces/$ID/open")
cookie=$(c -D - -o /dev/null "$claim" | grep -i '^set-cookie:' | sed -E 's/^[Ss]et-[Cc]ookie: ([^;]+);.*/\1/' | tr -d '\r')
res=$(c -w '\n%{http_code}' -b "$cookie" "https://$WSH/ws/$ID/hi")
[ -n "${DEBUG:-}" ] && echo "  debug: claim=$claim cookie=${cookie:0:20} res=$res"
check "open from the dashboard reaches the workspace" "$(echo "$res" | head -1 | j 'd.path' 2>/dev/null)" "/hi"

check "stop -> stopped" "$(c "${A[@]}" -X POST "https://$APP/api/workspaces/$ID/stop" | j 'd.workspace.status')" "stopped"
check "container removed on stop" "$(docker ps -aq --filter name="pd-ws-$ID" | wc -l | tr -d ' ')" "0"
check "workspace link stops working after stop" "$(sleep 16; c -o /dev/null -w '%{http_code}' -b "$cookie" "https://$WSH/ws/$ID/hi")" "403"

c "${A[@]}" -X POST "https://$APP/api/workspaces/$ID/start" >/dev/null
echo "  ..  waiting for the idle stop (24 s idle limit in this test)"
st=running
for _ in $(seq 1 45); do
  sleep 1
  st=$(c "${A[@]}" "https://$APP/api/workspaces" | j 'd.workspaces[0].status')
  [ "$st" = "stopped" ] && break
done
check "idle workspace is stopped automatically" "$st" "stopped"
check "idle stop removed the container" "$(docker ps -aq --filter name="pd-ws-$ID" | wc -l | tr -d ' ')" "0"
check "idle stop is in the log" "$(grep -c "stopped $ID (idle)" /tmp/e2e-web.log)" "1"

check "burn needs the exact name" "$(c -o /dev/null -w '%{http_code}' "${A[@]}" -d '{"confirm":"wrong"}' "https://$APP/api/workspaces/$ID/burn")" "400"
check "burn workspace -> certificate" "$(c "${A[@]}" -d '{"confirm":"E2E App"}' "https://$APP/api/workspaces/$ID/burn" | j 'd.certificate.kind')" "workspace"
check "list is empty after burn" "$(c "${A[@]}" "https://$APP/api/workspaces" | j 'd.workspaces.length')" "0"

echo "  ..  burn everything"
ID2=$(c "${A[@]}" -d '{"name":"Home Test","template":"web"}' "https://$APP/api/workspaces" | j 'd.workspace.id')
c "${A[@]}" -X POST "https://$APP/api/workspaces/$ID2/start" >/dev/null
docker exec "pd-ws-$ID2" /bin/sh -c 'echo my-secret-notes > /home/pocketdesk/notes.txt'
check "home volume exists before burn" "$(docker volume ls -q --filter name=pd-home-u-alice | wc -l | tr -d ' ')" "1"
check "burn everything needs the phrase" "$(c -o /dev/null -w '%{http_code}' "${A[@]}" -d '{"confirm":"yes"}' "https://$APP/api/burn-everything")" "400"
CERT=$(c "${A[@]}" -d '{"confirm":"burn everything","fullPasses":0}' "https://$APP/api/burn-everything")
CERT_ID=$(echo "$CERT" | j 'd.certificate.id')
check "burn everything -> certificate" "$(echo "$CERT" | j 'd.certificate.body.homeKeyDestroyed')" "true"
check "running workspace was stopped" "$(docker ps -aq --filter name="pd-ws-$ID2" | wc -l | tr -d ' ')" "0"
check "home volume is gone" "$(docker volume ls -q --filter name=pd-home-u-alice | wc -l | tr -d ' ')" "0"
check "no workspaces left" "$(c "${A[@]}" "https://$APP/api/workspaces" | j 'd.workspaces.length')" "0"
check "secrets deleted by burn everything" "$(c "${A[@]}" "https://$APP/api/secrets" | j 'd.secrets.length')" "0"
check "home key deleted from the database" "$(cd apps/web && DATABASE_URL="$DATABASE_URL" node --input-type=module -e 'import p from "postgres";const s=p(process.env.DATABASE_URL,{max:1});const[r]=await s`select home_key_wrapped from "user" where id=${"u-alice"}`;console.log(r.home_key_wrapped===null);await s.end()')" "true"
DL=$(c "${A[@]}" "https://$APP/api/certificates/$CERT_ID")
check "certificate downloads with hash and signature" "$(echo "$DL" | j '[d.sha256.length,d.signature.length].join()')" "64,64"
check "certificate hash matches its body" "$(echo "$DL" | node -e '
const d=JSON.parse(require("fs").readFileSync(0,"utf8"));
const c=v=>Array.isArray(v)?"["+v.map(c).join(",")+"]":v&&typeof v==="object"?"{"+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+":"+c(v[k])).join(",")+"}":JSON.stringify(v);
console.log(require("crypto").createHash("sha256").update(c(d.certificate)).digest("hex")===d.sha256)')" "true"
check "certificates are listed" "$(c "${A[@]}" "https://$APP/api/certificates" | j 'd.certificates.length')" "2"
check "another user can't download it" "$(c -o /dev/null -w '%{http_code}' "${B[@]}" "https://$APP/api/certificates/$CERT_ID")" "404"
check "old unconfirmed delete endpoint is gone (4xx)" "$(c -o /dev/null -w '%{http_code}' "${A[@]}" -X DELETE "https://$APP/api/workspaces/$ID" | cut -c1)" "4"
check "dashboard page renders for a signed-in user" "$(c "${A[@]}" "https://$APP/dashboard" | grep -c 'Your workspaces')" "1"

echo "== $pass passed, $fail failed"
[ "$fail" -eq 0 ]
