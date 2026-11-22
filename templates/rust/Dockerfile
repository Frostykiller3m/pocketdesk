# Pocketdesk template: rust
# Stable Rust (rustup, cargo, clippy, rustfmt, rust-analyzer), edited in VS Code (code-server).
FROM rust:1-slim-bookworm

ARG CODE_SERVER_VERSION=4.96.4
# code-server .deb sha256 per architecture (for CODE_SERVER_VERSION above; the build prints the
# hash it saw). Changing the version means updating these. CODE_SERVER_SHA256 overrides both.
ARG CODE_SERVER_SHA256_AMD64=9062963bfa22664a2fb443343fbaa3ae39b4d12817c2002e0f550bcf4f3ffb2c
ARG CODE_SERVER_SHA256_ARM64=39f33b7ede6521cfdd769607ffa0db5984933a174eed8cd42a87a18cd82e1483
ARG CODE_SERVER_SHA256=

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep pkg-config libssl-dev \
 && curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_$(dpkg --print-architecture).deb" -o /tmp/cs.deb \
 && echo "code-server sha256: $(sha256sum /tmp/cs.deb | cut -d' ' -f1)" \
 && want="${CODE_SERVER_SHA256:-$(case "$(dpkg --print-architecture)" in amd64) echo "$CODE_SERVER_SHA256_AMD64" ;; arm64) echo "$CODE_SERVER_SHA256_ARM64" ;; esac)}" \
 && { [ -z "$want" ] || echo "$want  /tmp/cs.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/cs.deb \
 && rm -rf /tmp/cs.deb /var/lib/apt/lists/* \
 && rustup component add clippy rustfmt rust-analyzer \
 && chmod -R a+rX /usr/local/rustup /usr/local/cargo

RUN useradd --create-home --uid 1000 --shell /bin/bash pocketdesk
USER pocketdesk
WORKDIR /home/pocketdesk
# Toolchain stays in the (read-only) image; the registry cache, builds and `cargo install` go home.
ENV CARGO_HOME=/home/pocketdesk/.cargo \
    RUSTUP_HOME=/usr/local/rustup \
    PATH=/home/pocketdesk/.cargo/bin:/usr/local/cargo/bin:$PATH

EXPOSE 8080 8000
CMD ["code-server", "--bind-addr", "0.0.0.0:8080", "--auth", "none", "/home/pocketdesk"]
