# Pocketdesk template: rust
# Stable Rust (rustup, cargo, clippy, rustfmt, rust-analyzer), edited in VS Code (code-server).
FROM rust:1-slim-bookworm

ARG CODE_SERVER_VERSION=4.96.4
ARG CODE_SERVER_SHA256=

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates git ripgrep pkg-config libssl-dev \
 && curl -fsSL "https://github.com/coder/code-server/releases/download/v${CODE_SERVER_VERSION}/code-server_${CODE_SERVER_VERSION}_$(dpkg --print-architecture).deb" -o /tmp/cs.deb \
 && echo "code-server sha256: $(sha256sum /tmp/cs.deb | cut -d' ' -f1)" \
 && { [ -z "$CODE_SERVER_SHA256" ] || echo "$CODE_SERVER_SHA256  /tmp/cs.deb" | sha256sum -c -; } \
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
