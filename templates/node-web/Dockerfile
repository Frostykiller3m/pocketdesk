# Pocketdesk template: node-web
# Node.js 22 + pnpm/yarn (corepack) for web apps, edited in VS Code (code-server).
# Read-only root at runtime: everything a user installs goes to the home folder.
FROM node:22-bookworm-slim

ARG CODE_SERVER_VERSION=4.96.4
# Optional: pin the code-server .deb by sha256 (the build prints the hash it saw).
ARG CODE_SERVER_SHA256=

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep build-essential python3 \
 && curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_$(dpkg --print-architecture).deb" -o /tmp/cs.deb \
 && echo "code-server sha256: $(sha256sum /tmp/cs.deb | cut -d' ' -f1)" \
 && { [ -z "$CODE_SERVER_SHA256" ] || echo "$CODE_SERVER_SHA256  /tmp/cs.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/cs.deb \
 && rm -rf /tmp/cs.deb /var/lib/apt/lists/* \
 && corepack enable

# The base image's "node" user already has uid 1000; reuse it under our name and home.
RUN usermod -l pocketdesk -d /home/pocketdesk -m node && groupmod -n pocketdesk node
USER pocketdesk
WORKDIR /home/pocketdesk
# npm/pnpm globals and caches live in the home (the root filesystem is read-only).
ENV NPM_CONFIG_PREFIX=/home/pocketdesk/.npm-global \
    PNPM_HOME=/home/pocketdesk/.local/share/pnpm \
    COREPACK_HOME=/home/pocketdesk/.cache/corepack \
    PATH=/home/pocketdesk/.npm-global/bin:/home/pocketdesk/.local/share/pnpm:$PATH

EXPOSE 8080 3000 5173
CMD ["code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "none", "/home/pocketdesk"]
