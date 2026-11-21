#!/bin/sh
# docker compose for the host stack, with the tunnel turned on once a token exists.
#   infra/host/compose.sh up -d | logs -f web | ps | down
set -e
cd "$(dirname "$0")/../.."
ENV_FILE=${ENV_FILE:-.env.host}
if grep -q '^TUNNEL_TOKEN=.' "$ENV_FILE"; then export COMPOSE_PROFILES=tunnel; fi
exec docker compose --env-file "$ENV_FILE" -f infra/docker-compose.host.yml "$@"
