#!/usr/bin/env bash
# The whole user journey in a real browser (Playwright), against real web + worker + Docker +
# Caddy, with local fakes for GitHub and Anthropic:
#   QR sign-in on a "lab PC" -> new workspace from a GitHub repo (Claude proposes the setup)
#   -> start (image build + setup) -> open the app -> repo tour -> stop -> recap -> burn
#   -> Lab-mode sign-out.
# Needs: docker, Postgres (DATABASE_URL), caddy (CADDY=...), sudo, Playwright + Chromium,
# built web (next build) + worker (pnpm --filter @pocketdesk/worker build).
# HEADED=1 shows the browser (needs a display); SLOWMO=<ms> slows it down for a demo.
# Screenshots of every step land in test-results/journey/.
set -euo pipefail
cd "$(dirname "$0")/.."

CADDY="${CADDY:-caddy}"
TOKEN="journey-worker-token-0123456789"
APP=pocketdesk.localhost
TPL="$(mktemp -d)"
cleanup() {
  sudo pkill -f "caddy run" >/dev/null 2>&1 || true
  pkill -f "next-server" >/dev/null 2>&1 || true
  pkill -f "next start" >/dev/null 2>&1 || true
  [ -z "${WORKER_PID:-}" ] || kill "$WORKER_PID" 2>/dev/null || true
  [ -z "${FAKES_PID:-}" ] || kill "$FAKES_PID" 2>/dev/null || true
  docker ps -aq --filter label=dev.pocketdesk.managed=true | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker network ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker network rm >/dev/null 2>&1 || true
  docker volume ls -q --filter label=dev.pocketdesk.managed=true | xargs -r docker volume rm >/dev/null 2>&1 || true
  sudo sed -i '/# pocketdesk-journey/d' /etc/hosts || true
  rm -rf "$TPL"
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT
for p in 3000 4000 4010 4011; do
  if curl -s --noproxy '*' -o /dev/null "http://127.0.0.1:$p"; then echo "port $p is already in use"; exit 1; fi
done

echo "== images (tiny stand-ins: node + fake apt-get/git, no registry needed)"
apps/worker/test/build-itest-image.sh pocketdesk-itest/web:latest "$(command -v node)" >/dev/null
BASE=pocketdesk-itest/web:latest apps/worker/test/build-itest-tools-image.sh pocketdesk-itest/journey:latest >/dev/null
mkdir -p "$TPL/journey"
cat > "$TPL/journey/pocketdesk.json" <<JSON
{"name":"journey","title":"Journey test","description":"node server + fake apt/git","kind":"code","uiPort":8080,
 "startCommand":["$(command -v node)","-e","require('http').createServer((q,s)=>{s.setHeader('content-type','text/html');s.end('<h1>workspace ui</h1><p>'+q.url+'</p>')}).listen(8080)"],
 "labArgs":["--","--lab"], "limits":{"cpus":0.5,"memoryMb":256,"diskGb":1}}
JSON

echo "== seed (a phone that's already signed in)"
DATABASE_URL="$DATABASE_URL" node apps/web/scripts/migrate.mjs
cat > apps/web/.journey-seed.mjs <<'JS'
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL, { max: 1 });
await sql`delete from "user" where id = 'u-journey'`;
await sql`insert into "user" (id, email) values ('u-journey', 'journey@example.com')`;
await sql`insert into session ("sessionToken", "userId", expires) values ('sess-journey-phone', 'u-journey', now() + interval '1 day')`;
await sql.end();
JS
(cd apps/web && DATABASE_URL="$DATABASE_URL" node .journey-seed.mjs && rm .journey-seed.mjs)

echo "== start fakes, worker, web, caddy"
node test/fakes/server.mjs 4010 4011 >/tmp/journey-fakes.log 2>&1 &
FAKES_PID=$!
WORKER_TOKEN="$TOKEN" TEMPLATES_DIR="$TPL" IMAGE_PREFIX=pocketdesk-itest PORT=4000 WARM_INTERVAL_MINUTES=0 \
  node apps/worker/dist/main.js >/tmp/journey-worker.log 2>&1 &
WORKER_PID=$!
(cd apps/web && DATABASE_URL="$DATABASE_URL" AUTH_SECRET="journey-secret-0123456789abcdef" \
  AUTH_URL="https://$APP" PUBLIC_URL="https://$APP" WORKSPACE_URL="https://ws.$APP" \
  WORKER_URL=http://127.0.0.1:4000 WORKER_TOKEN="$TOKEN" NODE_ENV=production \
  VAULT_MASTER_KEY="$(openssl rand -base64 32)" REAPER_INTERVAL_SECONDS=2 \
  GITHUB_API_URL=http://127.0.0.1:4010 ANTHROPIC_BASE_URL=http://127.0.0.1:4011 ANTHROPIC_API_KEY=fake-key \
  npx next start -p 3000 >/tmp/journey-web.log 2>&1 &)
sudo env WEB_UPSTREAM=127.0.0.1:3000 "$CADDY" run --config infra/Caddyfile --adapter caddyfile >/tmp/journey-caddy.log 2>&1 &
# Wait for the stack (next start can be slow on a busy runner).
up=0
for _ in $(seq 1 90); do
  curl -skf --noproxy '*' --resolve "$APP:443:127.0.0.1" -o /dev/null "https://$APP/api/health" && { up=1; break; }
  sleep 1
done
if [ "$up" = 0 ]; then
  echo "stack did not come up in 90 s"
  for l in web worker caddy fakes; do echo "== /tmp/journey-$l.log"; tail -n 40 "/tmp/journey-$l.log" || true; done
  exit 1
fi

echo "== journey"
BASE_URL="https://$APP" DATABASE_URL="$DATABASE_URL" node test/journey.mjs
