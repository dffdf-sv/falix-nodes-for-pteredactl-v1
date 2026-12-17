#!/usr/bin/env bash
set -Eeuo pipefail

[[ "$EUID" -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }
systemctl disable --now falix-terminal.service 2>/dev/null || true
rm -f /etc/systemd/system/falix-terminal.service /etc/falix-terminal.env
systemctl daemon-reload
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    ufw delete allow 8090/tcp 2>/dev/null || true
fi
rm -rf /opt/falix-terminal
echo "Falix container Shell bridge removed. Check your cloud firewall and remove its TCP 8090 rule if you added one."
