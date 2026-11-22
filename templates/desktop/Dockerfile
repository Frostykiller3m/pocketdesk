# Pocketdesk template: desktop
# A full Linux desktop in the browser: XFCE on KasmVNC, with VS Code, LibreOffice, GIMP and Firefox.
# Read-only root at runtime: X sockets in /tmp (tmpfs), settings and files in the home folder.
FROM ubuntu:24.04

# Downloads are pinned by version and sha256 per architecture (the build prints the hash it saw).
# Changing a version means updating its hashes; KASMVNC_SHA256 / VSCODE_SHA256 override them.
# VS Code hashes: https://update.code.visualstudio.com/api/update/linux-deb-<x64|arm64>/stable/<version>
ARG KASMVNC_VERSION=1.3.4
ARG KASMVNC_SHA256_AMD64=b222f104a839b1ec6ac4a28f5f2876463204e3c2ba3724a31c3fb59e1a780740
ARG KASMVNC_SHA256_ARM64=1689f97c5a63876c143fb77122b96b057d9d6458d4e2a3a280d9282bbf566a6c
ARG KASMVNC_SHA256=
ARG VSCODE_VERSION=1.147.0
ARG VSCODE_SHA256_AMD64=749efcdf5008a8323d76773b836199cdecf708fdb993f0f0544d9475176837ab
ARG VSCODE_SHA256_ARM64=13b65c06a51f573db750878fa671cd89701b5f628e73d5309b7b0c2884814101
ARG VSCODE_SHA256=
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dbus-x11 xfce4 xfce4-terminal xfce4-whiskermenu-plugin \
      libreoffice-calc libreoffice-writer libreoffice-impress libreoffice-gtk3 gimp \
      fonts-dejavu fonts-noto-color-emoji git ripgrep python3 \
 && arch=$(dpkg --print-architecture) \
 && curl -fsSL "https://github.com/kasmtech/KasmVNC/releases/download/v${KASMVNC_VERSION}/kasmvncserver_noble_${KASMVNC_VERSION}_${arch}.deb" -o /tmp/kasmvnc.deb \
 && echo "kasmvnc sha256: $(sha256sum /tmp/kasmvnc.deb | cut -d' ' -f1)" \
 && want="${KASMVNC_SHA256:-$(case "$arch" in amd64) echo "$KASMVNC_SHA256_AMD64" ;; arm64) echo "$KASMVNC_SHA256_ARM64" ;; esac)}" \
 && { [ -z "$want" ] || echo "$want  /tmp/kasmvnc.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/kasmvnc.deb \
 && vsarch=$(case "$arch" in amd64) echo x64 ;; *) echo "$arch" ;; esac) \
 && curl -fsSL "https://update.code.visualstudio.com/${VSCODE_VERSION}/linux-deb-${vsarch}/stable" -o /tmp/code.deb \
 && echo "vscode sha256: $(sha256sum /tmp/code.deb | cut -d' ' -f1)" \
 && want="${VSCODE_SHA256:-$(case "$arch" in amd64) echo "$VSCODE_SHA256_AMD64" ;; arm64) echo "$VSCODE_SHA256_ARM64" ;; esac)}" \
 && { [ -z "$want" ] || echo "$want  /tmp/code.deb" | sha256sum -c -; } \
 && apt-get install -y /tmp/code.deb \
 && rm -f /etc/apt/sources.list.d/vscode.* \
 && { apt-get purge -y xfce4-screensaver light-locker 2>/dev/null || true; } \
 && rm -rf /tmp/*.deb /var/lib/apt/lists/*

RUN userdel -r ubuntu 2>/dev/null || true \
 && useradd --create-home --uid 1000 --shell /bin/bash pocketdesk
COPY pd-desktop /usr/local/bin/pd-desktop
RUN chmod 0755 /usr/local/bin/pd-desktop

USER pocketdesk
WORKDIR /home/pocketdesk
EXPOSE 6901
CMD ["/usr/local/bin/pd-desktop"]
