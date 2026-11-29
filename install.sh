#!/usr/bin/env bash
# Falix-inspired Pterodactyl v1 bootstrap
# Target: Canonical Ubuntu 26.04 LTS (amd64/arm64)
#
# This bootstrap uses the maintained community installer to deploy the
# official Pterodactyl Panel/Wings. It does NOT yet install a Falix-style
# theme or custom backend; those components will be added to this repository
# separately. Review the upstream installer before running it.

set -Eeuo pipefail

readonly UPSTREAM_INSTALLER="https://pterodactyl-installer.se"

red() { printf '\033[31m%s\033[0m\n' "$*" >&2; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }
info() { printf '\033[36m%s\033[0m\n' "$*"; }

fail() { red "ERROR: $*"; exit 1; }

[[ "${EUID}" -eq 0 ]] || fail "Run as root: sudo bash install.sh"

[[ -r /etc/os-release ]] || fail "Cannot identify operating system."
# shellcheck disable=SC1091
source /etc/os-release

[[ "${ID:-}" == "ubuntu" ]] || fail "This installer targets Canonical Ubuntu 26.04 only."
[[ "${VERSION_ID:-}" == "26.04" ]] || fail "Detected Ubuntu ${VERSION_ID:-unknown}; required version is 26.04."

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
  amd64|arm64) ;;
  *) fail "Unsupported architecture: $ARCH (supported: amd64, arm64)." ;;
esac

if [[ -n "${SSH_CONNECTION:-}" ]]; then
  info "SSH session detected."
fi

command -v curl >/dev/null 2>&1 || {
  apt-get update
  apt-get install -y curl ca-certificates
}

info "Falix-inspired Pterodactyl v1 bootstrap"
printf '\nThis will launch the Pterodactyl community installer.\n'
printf 'It can install the Panel, Wings, or both.\n'
printf 'It may change packages, services, firewall rules, and web-server configuration.\n'
printf 'It does not overwrite an existing panel automatically; inspect your choices carefully.\n\n'

[[ -e /dev/tty ]] || fail "Run this installer from an interactive terminal."
read -r -p "Continue? Type YES: " confirmation </dev/tty
[[ "$confirmation" == "YES" ]] || { info "Cancelled."; exit 0; }

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

info "Downloading upstream installer..."
curl --fail --location --silent --show-error "$UPSTREAM_INSTALLER" -o "$tmp"
[[ -s "$tmp" ]] || fail "The upstream installer download was empty."

info "Starting upstream Pterodactyl installer..."
bash "$tmp" </dev/tty

green "Upstream installer finished."
info "Panel/Wings installation is handled by the upstream installer."
info "Falix-style theme, extra panel pages, and custom egg collection are not part of this bootstrap yet."
