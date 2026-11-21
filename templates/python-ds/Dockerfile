# Pocketdesk template: python-ds
# Auth is handled by Caddy forward-auth in front of the container, so code-server runs with --auth none
# and must never be exposed directly.
FROM python:3.12-slim

ARG CODE_SERVER_VERSION=4.96.4
ARG CODE_SERVER_SHA256=

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep \
 && curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_$(dpkg --print-architecture).deb" -o /tmp/cs.deb \
 && echo "code-server sha256: $(sha256sum /tmp/cs.deb | cut -d' ' -f1)" \
 && { [ -z "$CODE_SERVER_SHA256" ] || echo "$CODE_SERVER_SHA256  /tmp/cs.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/cs.deb \
 && rm -rf /tmp/cs.deb /var/lib/apt/lists/*

RUN pip install --no-cache-dir jupyterlab pandas numpy matplotlib

RUN useradd --create-home --uid 1000 --shell /bin/bash pocketdesk
USER pocketdesk
WORKDIR /home/pocketdesk

EXPOSE 8080 8888
CMD ["code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "none", "/home/pocketdesk"]
