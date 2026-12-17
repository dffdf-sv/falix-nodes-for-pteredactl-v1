#!/usr/bin/env bash
set -Eeuo pipefail

REPO_RAW="https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main"
INSTALL_DIR="/opt/falix-terminal"
SERVICE_FILE="/etc/systemd/system/falix-terminal.service"
ENV_FILE="/etc/falix-terminal.env"
PORT="8090"

die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }
[[ "$EUID" -eq 0 ]] || die "Run as root with sudo."
command -v curl >/dev/null 2>&1 || die "curl is required."
command -v node >/dev/null 2>&1 || die "Node.js 20 or newer is required on this Wings node."
command -v npm >/dev/null 2>&1 || die "npm is required."
[[ -S /var/run/docker.sock ]] || die "Docker socket /var/run/docker.sock was not found. Is Docker running on this Wings node?"

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 20 )) || die "Node.js 20 or newer is required; found $(node --version)."

printf 'Falix Shell node setup\n'
printf 'This installs a restricted Docker exec bridge on this Wings node.\n\n'

read -r -p "Panel HTTPS origin (for example https://mintjava.duckdns.org): " PANEL_ORIGIN </dev/tty
PANEL_ORIGIN="${PANEL_ORIGIN%/}"
[[ "$PANEL_ORIGIN" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "Enter a valid HTTPS panel origin."

read -r -p "This node hostname (for example mj-node.duckdns.org) [$(hostname -f)]: " NODE_FQDN </dev/tty
NODE_FQDN="${NODE_FQDN:-$(hostname -f)}"
[[ "$NODE_FQDN" =~ ^[A-Za-z0-9.-]+$ ]] || die "Invalid node hostname."

read -r -s -p "Paste the FALIX_TERMINAL_SECRET from the panel host: " SECRET </dev/tty
printf '\n'
[[ "$SECRET" =~ ^[A-Fa-f0-9]{64,}$ ]] || die "The secret must be at least 64 hexadecimal characters."

TLS_CERT="/etc/letsencrypt/live/$NODE_FQDN/fullchain.pem"
TLS_KEY="/etc/letsencrypt/live/$NODE_FQDN/privkey.pem"
[[ -r "$TLS_CERT" && -r "$TLS_KEY" ]] || die "Let's Encrypt certificate files not found at $TLS_CERT and $TLS_KEY. Issue a certificate for this node hostname first."

mkdir -p "$INSTALL_DIR"
if [[ -f "$INSTALL_DIR/server.js" && ! -f "$INSTALL_DIR/server.js.falix-backup" ]]; then
    cp -a "$INSTALL_DIR/server.js" "$INSTALL_DIR/server.js.falix-backup"
fi

curl --proto '=https' --tlsv1.2 -fsSL "$REPO_RAW/node-terminal/package.json" -o "$INSTALL_DIR/package.json"
curl --proto '=https' --tlsv1.2 -fsSL "$REPO_RAW/node-terminal/server.js" -o "$INSTALL_DIR/server.js"
cd "$INSTALL_DIR"
npm install --omit=dev --no-audit --no-fund

umask 077
cat > "$ENV_FILE" <<EOF
FALIX_TERMINAL_SECRET=$SECRET
PANEL_ORIGIN=$PANEL_ORIGIN
TLS_CERT=$TLS_CERT
TLS_KEY=$TLS_KEY
DOCKER_SOCKET=/var/run/docker.sock
PORT=$PORT
EOF
chown root:root "$ENV_FILE"
chmod 0600 "$ENV_FILE"

cat > "$SERVICE_FILE" <<'EOF'
[Unit]
Description=Falix Pterodactyl container Shell bridge
After=network-online.target docker.service
Wants=network-online.target
Requires=docker.service

[Service]
Type=simple
User=root
Group=root
WorkingDirectory=/opt/falix-terminal
EnvironmentFile=/etc/falix-terminal.env
ExecStart=/usr/bin/node /opt/falix-terminal/server.js
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now falix-terminal.service
sleep 1
systemctl is-active --quiet falix-terminal.service || {
    journalctl -u falix-terminal.service -n 40 --no-pager >&2
    die "Falix terminal service did not start."
}

if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    ufw allow "$PORT/tcp" comment 'Falix container Shell'
fi

printf '\n'
printf 'Falix Shell bridge is running on https://%s:%s/\n' "$NODE_FQDN" "$PORT"
printf 'Open TCP port %s in your VPS/cloud firewall as well as UFW, if one is used.\n' "$PORT"
printf 'The bridge accepts only signed short-lived tokens issued by the configured panel.\n'
