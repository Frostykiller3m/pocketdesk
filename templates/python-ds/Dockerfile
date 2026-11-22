# Pocketdesk template: python-ds
# Auth is handled by Caddy forward-auth in front of the container, so code-server runs with --auth none
# and must never be exposed directly.
FROM python:3.12-slim

ARG CODE_SERVER_VERSION=4.96.4
# code-server .deb sha256 per architecture (for CODE_SERVER_VERSION above; the build prints the
# hash it saw). Changing the version means updating these. CODE_SERVER_SHA256 overrides both.
ARG CODE_SERVER_SHA256_AMD64=9062963bfa22664a2fb443343fbaa3ae39b4d12817c2002e0f550bcf4f3ffb2c
ARG CODE_SERVER_SHA256_ARM64=39f33b7ede6521cfdd769607ffa0db5984933a174eed8cd42a87a18cd82e1483
ARG CODE_SERVER_SHA256=

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep \
 && curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_$(dpkg --print-architecture).deb" -o /tmp/cs.deb \
 && echo "code-server sha256: $(sha256sum /tmp/cs.deb | cut -d' ' -f1)" \
 && want="${CODE_SERVER_SHA256:-$(case "$(dpkg --print-architecture)" in amd64) echo "$CODE_SERVER_SHA256_AMD64" ;; arm64) echo "$CODE_SERVER_SHA256_ARM64" ;; esac)}" \
 && { [ -z "$want" ] || echo "$want  /tmp/cs.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/cs.deb \
 && rm -rf /tmp/cs.deb /var/lib/apt/lists/*

RUN pip install --no-cache-dir jupyterlab pandas numpy matplotlib

RUN useradd --create-home --uid 1000 --shell /bin/bash pocketdesk
USER pocketdesk
WORKDIR /home/pocketdesk

EXPOSE 8080 8888
CMD ["code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "none", "/home/pocketdesk"]
