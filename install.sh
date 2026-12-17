#!/usr/bin/env bash
# Falix-inspired Pterodactyl v1 installer
# Target: Canonical Ubuntu 26.04 LTS, amd64 or arm64.
set -Eeuo pipefail

REPO_RAW="https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main"
UPSTREAM_INSTALLER="https://pterodactyl-installer.se"
DEFAULT_PANEL_DIR="/var/www/pterodactyl"
THEME_ID="falix-inspired"
THEME_VERSION="1.9.0"
MODRINTH_BROWSER_VERSION="v1.2.3"
MODRINTH_BROWSER_URL="https://github.com/fernsehheft/BluePrint-Free-Plugins-Extension/releases/download/v1.2.3/modrinthbrowser.blueprint"
MODRINTH_BROWSER_SHA256="5b8c29d5b5d6802fa28190c338a2f5ddc03124cb20e5ff0c64b2633df7a11b22"

RED='\033[31m'
GREEN='\033[32m'
CYAN='\033[36m'
RESET='\033[0m'

info() { printf '%b\n' "$CYAN$*$RESET"; }
success() { printf '%b\n' "$GREEN$*$RESET"; }
error() { printf '%b\n' "$RED ERROR: $* $RESET" >&2; }
fail() { error "$*"; exit 1; }

trap 'status=$?; if [[ $status -ne 0 ]]; then error "Installer stopped (exit code $status)."; fi' EXIT

[[ "$EUID" -eq 0 ]] || fail "Run as root using the command shown in the README."
[[ -r /etc/os-release ]] || fail "Cannot identify the operating system."
# shellcheck disable=SC1091
source /etc/os-release
[[ "$ID" == "ubuntu" && "$VERSION_ID" == "26.04" ]] || fail "This installer requires Canonical Ubuntu 26.04. Detected: $PRETTY_NAME."

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
    amd64|arm64) ;;
    *) fail "Unsupported CPU architecture: $ARCH." ;;
esac

[[ -e /dev/tty ]] || fail "Run this command in an interactive terminal."

if ! command -v curl >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates python3
fi

confirm() {
    local answer
    read -r -p "$1 Type YES to continue: " answer </dev/tty
    [[ "$answer" == "YES" ]]
}

pause_menu() {
    printf '\nPress Enter to return to the menu...'
    read -r _ </dev/tty || true
}

download_file() {
    curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error "$1" -o "$2"
    [[ -s "$2" ]] || fail "The download was empty: $1"
}

choose_panel_dir() {
    local detected="$DEFAULT_PANEL_DIR"
    local candidate supplied

    for candidate in "$DEFAULT_PANEL_DIR" /var/www/pterodactyl-panel /var/www/panel; do
        if [[ -f "$candidate/artisan" && -f "$candidate/.env" ]]; then
            detected="$candidate"
            break
        fi
    done

    read -r -p "Pterodactyl panel directory [$detected]: " supplied </dev/tty
    if [[ -n "$supplied" ]]; then
        PANEL_DIR="$supplied"
    else
        PANEL_DIR="$detected"
    fi
    PANEL_DIR="$(realpath -m "$PANEL_DIR")"
}

ensure_terminal_secret() {
    local secret
    if ! grep -qE '^FALIX_TERMINAL_SECRET=' "$PANEL_DIR/.env"; then
        secret="$(openssl rand -hex 32)"
        printf '\nFALIX_TERMINAL_SECRET=%s\n' "$secret" >> "$PANEL_DIR/.env"
        touch "$PANEL_DIR/.env.falix-terminal-secret.created"
    else
        secret="$(python3 - "$PANEL_DIR/.env" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
match = re.search(r"(?m)^FALIX_TERMINAL_SECRET=(.*)$", text)
value = match.group(1).strip().strip('"').strip("'") if match else ""
print(value)
PY
)"
    fi
    [[ "${#secret}" -ge 64 ]] || fail "FALIX_TERMINAL_SECRET must contain at least 64 characters."
    install -d -m 0700 /root
    printf '%s\n' "$secret" > /root/falix-terminal-secret.txt
    chmod 0600 /root/falix-terminal-secret.txt
}

backup_app_name() {
    python3 - "$PANEL_DIR/.env" "$PANEL_DIR/.env.falix-theme-app-name.bak" <<'PY'
import pathlib, re, sys
env = pathlib.Path(sys.argv[1])
backup = pathlib.Path(sys.argv[2])
if not backup.exists():
    match = re.search(r"(?m)^APP_NAME=.*$", env.read_text())
    backup.write_text((match.group(0) if match else "") + "\n")
    backup.chmod(0o600)
PY
}

set_app_name() {
    local brand="$1"
    [[ -n "$brand" ]] || return 0
    backup_app_name
    python3 - "$PANEL_DIR/.env" "$brand" <<'PY'
import pathlib, re, sys
env = pathlib.Path(sys.argv[1])
name = sys.argv[2].replace("\\", "\\\\").replace('"', '\\"')
text = env.read_text()
new_line = 'APP_NAME="' + name + '"'
if re.search(r"(?m)^APP_NAME=.*$", text):
    text = re.sub(r"(?m)^APP_NAME=.*$", lambda _: new_line, text, count=1)
else:
    text = text.rstrip() + "\n" + new_line + "\n"
env.write_text(text)
PY
}

install_theme() {
    local wrapper admin assets css tmp_css tmp_dns_route tmp_dns_controller tmp_dns_js link_url api_routes controller_dir dns_route dns_controller
    local legacy_modrinth_js legacy_modrinth_route legacy_modrinth_controller
    local terminal_route terminal_controller terminal_config terminal_js terminal_script_url tmp_terminal_route tmp_terminal_controller tmp_terminal_config tmp_terminal_js

    [[ -f "$PANEL_DIR/artisan" ]] || fail "No Laravel artisan file found in $PANEL_DIR."
    [[ -f "$PANEL_DIR/.env" ]] || fail "No .env file found in $PANEL_DIR."
    [[ -f "$PANEL_DIR/resources/views/templates/wrapper.blade.php" ]] || fail "This is not a supported Pterodactyl v1 client layout."
    [[ -f "$PANEL_DIR/resources/views/layouts/admin.blade.php" ]] || fail "The Pterodactyl v1 admin layout was not found."
    command -v php >/dev/null 2>&1 || fail "PHP CLI is missing. Install the PHP version required by your panel first."

    wrapper="$PANEL_DIR/resources/views/templates/wrapper.blade.php"
    admin="$PANEL_DIR/resources/views/layouts/admin.blade.php"
    assets="$PANEL_DIR/public/themes"
    css="$assets/$THEME_ID.css"
    link_url="/themes/$THEME_ID.css?v=$THEME_VERSION"
    dns_script_url="/themes/subdomain-manager.js?v=$THEME_VERSION"
    terminal_script_url="/themes/falix-terminal.js?v=$THEME_VERSION"
    dns_route="$PANEL_DIR/routes/falix-dns.php"
    terminal_route="$PANEL_DIR/routes/falix-terminal.php"
    terminal_config="$PANEL_DIR/config/falix-terminal.php"
    # Pterodactyl v1 uses api-client.php / api-application.php rather than api.php.
    # Prefer the client route file because this manager uses the signed-in client session.
    if [[ -f "$PANEL_DIR/routes/api-client.php" ]]; then
        api_routes="$PANEL_DIR/routes/api-client.php"
    elif [[ -f "$PANEL_DIR/routes/api.php" ]]; then
        api_routes="$PANEL_DIR/routes/api.php"
    else
        fail "Pterodactyl API route files were not found (expected routes/api-client.php)."
    fi
    controller_dir="$PANEL_DIR/app/Http/Controllers/Api"
    dns_controller="$controller_dir/FalixDnsController.php"
    terminal_controller="$controller_dir/FalixTerminalController.php"
    terminal_js="$assets/falix-terminal.js"
    legacy_modrinth_js="$assets/modrinth-manager.js"
    legacy_modrinth_route="$PANEL_DIR/routes/falix-modrinth.php"
    legacy_modrinth_controller="$controller_dir/FalixModrinthController.php"
    [[ -f "$api_routes" ]] || fail "The Pterodactyl API routes file was not found."

    mkdir -p "$assets"

    # Preserve the original files once; repeated theme updates won't overwrite backups.
    [[ -f "$wrapper.falix-theme.bak" ]] || cp -a "$wrapper" "$wrapper.falix-theme.bak"
    [[ -f "$admin.falix-theme.bak" ]] || cp -a "$admin" "$admin.falix-theme.bak"
    [[ -f "$api_routes.falix-theme.bak" ]] || cp -a "$api_routes" "$api_routes.falix-theme.bak"
    if [[ -f "$legacy_modrinth_js" && ! -f "$legacy_modrinth_js.falix-theme.bak" ]]; then cp -a "$legacy_modrinth_js" "$legacy_modrinth_js.falix-theme.bak"; fi
    if [[ -f "$legacy_modrinth_route" && ! -f "$legacy_modrinth_route.falix-theme.bak" ]]; then cp -a "$legacy_modrinth_route" "$legacy_modrinth_route.falix-theme.bak"; fi
    if [[ -f "$legacy_modrinth_controller" && ! -f "$legacy_modrinth_controller.falix-theme.bak" ]]; then cp -a "$legacy_modrinth_controller" "$legacy_modrinth_controller.falix-theme.bak"; fi
    if [[ -f "$dns_route" && ! -f "$dns_route.falix-theme.bak" ]]; then cp -a "$dns_route" "$dns_route.falix-theme.bak"; fi
    if [[ -f "$dns_controller" && ! -f "$dns_controller.falix-theme.bak" ]]; then cp -a "$dns_controller" "$dns_controller.falix-theme.bak"; fi
    if [[ -f "$terminal_route" && ! -f "$terminal_route.falix-theme.bak" ]]; then cp -a "$terminal_route" "$terminal_route.falix-theme.bak"; fi
    if [[ -f "$terminal_controller" && ! -f "$terminal_controller.falix-theme.bak" ]]; then cp -a "$terminal_controller" "$terminal_controller.falix-theme.bak"; fi
    if [[ -f "$terminal_config" && ! -f "$terminal_config.falix-theme.bak" ]]; then cp -a "$terminal_config" "$terminal_config.falix-theme.bak"; fi
    if [[ -f "$terminal_js" && ! -f "$terminal_js.falix-theme.bak" ]]; then cp -a "$terminal_js" "$terminal_js.falix-theme.bak"; fi
    if [[ -f "$css" && ! -f "$css.falix-theme.bak" ]]; then
        cp -a "$css" "$css.falix-theme.bak"
    fi

    tmp_css="$(mktemp)"
    download_file "$REPO_RAW/theme/$THEME_ID.css" "$tmp_css"
    install -m 0644 "$tmp_css" "$css"
    rm -f "$tmp_css"

    mkdir -p "$controller_dir"
    tmp_dns_route="$(mktemp)"
    download_file "$REPO_RAW/routes/falix-dns.php" "$tmp_dns_route"
    install -m 0644 "$tmp_dns_route" "$dns_route"
    rm -f "$tmp_dns_route"

    tmp_dns_controller="$(mktemp)"
    download_file "$REPO_RAW/app/Http/Controllers/Api/FalixDnsController.php" "$tmp_dns_controller"
    install -m 0644 "$tmp_dns_controller" "$dns_controller"
    rm -f "$tmp_dns_controller"

    tmp_dns_js="$(mktemp)"
    download_file "$REPO_RAW/theme/subdomain-manager.js" "$tmp_dns_js"
    install -m 0644 "$tmp_dns_js" "$assets/subdomain-manager.js"
    rm -f "$tmp_dns_js"

    tmp_terminal_route="$(mktemp)"
    download_file "$REPO_RAW/routes/falix-terminal.php" "$tmp_terminal_route"
    install -m 0644 "$tmp_terminal_route" "$terminal_route"
    rm -f "$tmp_terminal_route"

    tmp_terminal_controller="$(mktemp)"
    download_file "$REPO_RAW/app/Http/Controllers/Api/FalixTerminalController.php" "$tmp_terminal_controller"
    install -m 0644 "$tmp_terminal_controller" "$terminal_controller"
    rm -f "$tmp_terminal_controller"

    tmp_terminal_config="$(mktemp)"
    download_file "$REPO_RAW/config/falix-terminal.php" "$tmp_terminal_config"
    install -m 0644 "$tmp_terminal_config" "$terminal_config"
    rm -f "$tmp_terminal_config"

    tmp_terminal_js="$(mktemp)"
    download_file "$REPO_RAW/theme/falix-terminal.js" "$tmp_terminal_js"
    install -m 0644 "$tmp_terminal_js" "$terminal_js"
    rm -f "$tmp_terminal_js"

    ensure_terminal_secret

    python3 - "$api_routes" <<'PY'
import pathlib, re, sys
path = pathlib.Path(sys.argv[1])
content = path.read_text()
content = re.sub(r"(?m)^[ \t]*// Falix Modrinth metadata proxy[ \t]*\n?", "", content)
content = re.sub(r"(?m)^[ \t]*require_once __DIR__ \. '/falix-modrinth\.php';[ \t]*\n?", "", content)
for filename in ("falix-dns.php", "falix-terminal.php"):
    required = "require_once __DIR__ . '/" + filename + "';"
    if required not in content:
        content = content.rstrip() + "\n\n// Falix Networking and Shell routes\n" + required + "\n"
path.write_text(content)
PY

    python3 - "$wrapper" <<'PY'
import pathlib, re, sys
path = pathlib.Path(sys.argv[1])
content = path.read_text()
content = re.sub(r'(?m)^[ \t]*<!-- Falix Modrinth mod manager -->[ \t]*\n?', '', content)
content = re.sub(r'<script\s+defer\s+src="/themes/modrinth-manager\.js[^"]*"></script>', '', content)
path.write_text(content)
PY

    # Remove the retired custom Modrinth manager after preserving one-time backups.
    rm -f "$legacy_modrinth_js" "$legacy_modrinth_route" "$legacy_modrinth_controller"

    python3 - "$wrapper" "$dns_script_url" "$terminal_script_url" <<'PY'
import pathlib, re, sys
path = pathlib.Path(sys.argv[1])
content = path.read_text()
entries = [
    ("<!-- Falix Subdomain Manager -->", '<script src="' + sys.argv[2] + '"></script>', r'/themes/subdomain-manager\.js'),
    ("<!-- Falix Container Shell -->", '<script defer src="' + sys.argv[3] + '"></script>', r'/themes/falix-terminal\.js'),
]
for marker, script, asset_pattern in entries:
    content = re.sub(r'(?m)^[ \t]*' + re.escape(marker) + r'[ \t]*\n?', "", content)
    content = re.sub(r'<script[^>]+src="' + asset_pattern + r'[^"]*"[^>]*></script>', "", content)
if "</body>" not in content:
    raise SystemExit("Cannot safely install Networking/Shell scripts in " + str(path))
inserts = "\n".join("    " + marker + "\n    " + script for marker, script, _ in entries)
content = content.replace("</body>", inserts + "\n</body>", 1)
path.write_text(content)
PY


    python3 - "$wrapper" "$admin" "$link_url" <<'PY'
import pathlib, re, sys
marker = "<!-- Falix-inspired Pterodactyl theme -->"
link = '<link rel="stylesheet" href="' + sys.argv[3] + '">'
managed = re.compile(
    r'(?m)^[ \t]*<!-- Falix-inspired Pterodactyl theme -->[ \t]*\n'
    r'[ \t]*<link rel="stylesheet" href="/themes/falix-inspired\.css[^"]*">'
)
old_link = re.compile(r'<link rel="stylesheet" href="/themes/falix-inspired\.css[^"]*">')
for filename in sys.argv[1:3]:
    path = pathlib.Path(filename)
    content = path.read_text()
    if managed.search(content):
        content = managed.sub(lambda _: "        " + marker + "\n        " + link, content, count=1)
    elif old_link.search(content):
        content = old_link.sub(lambda _: marker + "\n        " + link, content, count=1)
    else:
        if "</head>" not in content:
            raise SystemExit("Cannot safely install stylesheet link in " + filename)
        content = content.replace("</head>", "        " + marker + "\n        " + link + "\n    </head>", 1)
    path.write_text(content)
PY

    printf '\nOptional panel display name. Leave blank to keep the current name.\n'
    local brand
    read -r -p "Panel display name: " brand </dev/tty
    if [[ -n "$brand" ]]; then
        brand_length="$(printf '%s' "$brand" | wc -m)"
        [[ "$brand_length" -le 40 ]] || fail "Panel display name must be 40 characters or fewer."
        set_app_name "$brand"
    fi

    # The encrypted DNS settings must be writable by the actual PHP-FPM
    # worker. Do not infer this from the storage directory owner; that can be
    # different when the panel was copied or restored with SFTP.
    [[ -d "$PANEL_DIR/storage" ]] || fail "Pterodactyl storage directory was not found."
    php_web_user=""
    for pool_conf in /etc/php/*/fpm/pool.d/*.conf; do
        [[ -f "$pool_conf" ]] || continue
        pool_user="$(awk -F= '/^[[:space:]]*user[[:space:]]*=/{gsub(/[[:space:]]/, "", $2); print $2; exit}' "$pool_conf")"
        if [[ -n "$pool_user" ]] && id "$pool_user" >/dev/null 2>&1; then
            php_web_user="$pool_user"
            break
        fi
    done
    if [[ -z "$php_web_user" ]]; then
        php_web_user="$(ps -eo user=,args= 2>/dev/null | awk '$0 ~ /php-fpm: pool/ && $1 != "root" {print $1; exit}' || true)"
    fi
    if [[ -z "$php_web_user" ]] && id www-data >/dev/null 2>&1; then
        php_web_user="www-data"
    fi
    if [[ -z "$php_web_user" ]] || ! id "$php_web_user" >/dev/null 2>&1; then
        fail "Could not identify the PHP-FPM worker account. Check your PHP-FPM pool configuration."
    fi
    php_web_group="$(id -gn "$php_web_user")"
    install -d -o "$php_web_user" -g "$php_web_group" -m 0750 "$PANEL_DIR/storage/app"
    install -d -o "$php_web_user" -g "$php_web_group" -m 0750 "$PANEL_DIR/storage/app/private"
    if [[ -f "$PANEL_DIR/storage/app/private/falix-dns.enc" ]]; then
        chown "$php_web_user:$php_web_group" "$PANEL_DIR/storage/app/private/falix-dns.enc"
        chmod 0600 "$PANEL_DIR/storage/app/private/falix-dns.enc"
    fi
    if command -v runuser >/dev/null 2>&1; then
        runuser -u "$php_web_user" -- test -r "$PANEL_DIR/storage/app/private" || fail "PHP-FPM user $php_web_user cannot read the DNS settings folder."
        runuser -u "$php_web_user" -- test -w "$PANEL_DIR/storage/app/private" || fail "PHP-FPM user $php_web_user cannot write the DNS settings folder."
    fi

    grep -Fq "$dns_script_url" "$wrapper" || fail "Networking page script was not added to the panel wrapper."
    grep -Fq "$terminal_script_url" "$wrapper" || fail "Container Shell page script was not added to the panel wrapper."
    test -s "$assets/subdomain-manager.js" || fail "Networking page script is missing from public/themes."
    test -s "$terminal_js" || fail "Container Shell script is missing from public/themes."
    test -s "$terminal_controller" && test -s "$terminal_route" && test -s "$terminal_config" || fail "Container Shell API files are incomplete."
    if grep -Eq 'modrinth-manager\.js|falix-modrinth\.php' "$wrapper" "$api_routes"; then
        fail "Legacy custom Modrinth integration references remain in the panel templates or API routes."
    fi

    chown root:root "$css" "$assets/subdomain-manager.js" "$dns_route" "$dns_controller" "$terminal_js" "$terminal_route" "$terminal_controller" "$terminal_config"
    chmod 0644 "$css" "$assets/subdomain-manager.js" "$dns_route" "$dns_controller" "$terminal_js" "$terminal_route" "$terminal_controller" "$terminal_config"
    cd "$PANEL_DIR"
    command -v composer >/dev/null 2>&1 || fail "Composer CLI is required to register the Networking API controller."
    composer dump-autoload --no-interaction --optimize
    php artisan view:clear
    php artisan config:clear
    php artisan cache:clear || true
    php artisan route:clear || true

    success "Falix-inspired theme and Container Shell tab installed in the client panel."
    info "Original templates are saved as *.falix-theme.bak."
    info "To activate Shell, install the node bridge on every Wings node:"
    info "  curl -fsSL $REPO_RAW/scripts/install-node-terminal.sh | sudo bash"
    info "On this panel host, the node installer secret is stored in /root/falix-terminal-secret.txt (root-only)."
    info "Server owners/admins and fully permissioned subusers can use Shell. Running servers get a root shell; stopped servers can use a temporary maintenance container that keeps the game stopped."
    info "Allow TCP port 8090 in each node's cloud firewall; UFW is updated automatically when active."
}

restore_theme() {
    local wrapper admin assets css backup_app_name api_routes candidate
    wrapper="$PANEL_DIR/resources/views/templates/wrapper.blade.php"
    admin="$PANEL_DIR/resources/views/layouts/admin.blade.php"
    assets="$PANEL_DIR/public/themes"
    css="$assets/$THEME_ID.css"
    api_routes=""
    for candidate in "$PANEL_DIR/routes/api-client.php" "$PANEL_DIR/routes/api.php"; do
        if [[ -f "$candidate.falix-theme.bak" ]]; then
            api_routes="$candidate"
            break
        fi
    done
    backup_app_name="$PANEL_DIR/.env.falix-theme-app-name.bak"

    if [[ ! -f "$wrapper.falix-theme.bak" && ! -f "$admin.falix-theme.bak" ]]; then
        info "No saved theme backups found; theme restore skipped."
        return 0
    fi
    [[ -f "$wrapper.falix-theme.bak" && -f "$admin.falix-theme.bak" ]] || fail "Only one theme backup exists. Restore stopped to avoid a partial rollback."

    cp -a "$wrapper.falix-theme.bak" "$wrapper"
    cp -a "$admin.falix-theme.bak" "$admin"

    if [[ -f "$backup_app_name" ]]; then
        python3 - "$PANEL_DIR/.env" "$backup_app_name" <<'PY'
import pathlib, sys
env = pathlib.Path(sys.argv[1])
backup = pathlib.Path(sys.argv[2])
old_line = backup.read_text().rstrip("\n")
lines = [line for line in env.read_text().splitlines() if not line.startswith("APP_NAME=")]
if old_line:
    lines.append(old_line)
env.write_text("\n".join(lines) + "\n")
PY
    fi

    if [[ -f "$css.falix-theme.bak" ]]; then
        cp -a "$css.falix-theme.bak" "$css"
    else
        rm -f "$css"
    fi
    rm -f "$assets/modrinth-manager.js" "$assets/subdomain-manager.js"
    if [[ -f "$assets/falix-terminal.js.falix-theme.bak" ]]; then
        cp -a "$assets/falix-terminal.js.falix-theme.bak" "$assets/falix-terminal.js"
    else
        rm -f "$assets/falix-terminal.js"
    fi
    rm -f "$PANEL_DIR/routes/falix-terminal.php" "$PANEL_DIR/app/Http/Controllers/Api/FalixTerminalController.php"
    if [[ -f "$PANEL_DIR/config/falix-terminal.php.falix-theme.bak" ]]; then
        cp -a "$PANEL_DIR/config/falix-terminal.php.falix-theme.bak" "$PANEL_DIR/config/falix-terminal.php"
    else
        rm -f "$PANEL_DIR/config/falix-terminal.php"
    fi
    if [[ -f "$PANEL_DIR/.env.falix-terminal-secret.created" ]]; then
        sed -i '/^FALIX_TERMINAL_SECRET=/d' "$PANEL_DIR/.env"
        rm -f "$PANEL_DIR/.env.falix-terminal-secret.created" /root/falix-terminal-secret.txt
    fi
    rm -f "$PANEL_DIR/routes/falix-modrinth.php" "$PANEL_DIR/app/Http/Controllers/Api/FalixModrinthController.php"
    if [[ -n "$api_routes" && -f "$api_routes.falix-theme.bak" ]]; then
        cp -a "$api_routes.falix-theme.bak" "$api_routes"
        python3 - "$api_routes" <<'PY'
import pathlib, sys
path = pathlib.Path(sys.argv[1])
lines = path.read_text().splitlines()
lines = [line for line in lines if "Falix Modrinth metadata proxy" not in line and "falix-modrinth.php" not in line]
path.write_text("\n".join(lines) + "\n")
PY
    fi
    if [[ -f "$PANEL_DIR/routes/falix-dns.php.falix-theme.bak" ]]; then
        cp -a "$PANEL_DIR/routes/falix-dns.php.falix-theme.bak" "$PANEL_DIR/routes/falix-dns.php"
    else
        rm -f "$PANEL_DIR/routes/falix-dns.php"
    fi
    if [[ -f "$PANEL_DIR/app/Http/Controllers/Api/FalixDnsController.php.falix-theme.bak" ]]; then
        cp -a "$PANEL_DIR/app/Http/Controllers/Api/FalixDnsController.php.falix-theme.bak" "$PANEL_DIR/app/Http/Controllers/Api/FalixDnsController.php"
    else
        rm -f "$PANEL_DIR/app/Http/Controllers/Api/FalixDnsController.php"
    fi
    if [[ -f "$PANEL_DIR/routes/falix-terminal.php.falix-theme.bak" ]]; then
        cp -a "$PANEL_DIR/routes/falix-terminal.php.falix-theme.bak" "$PANEL_DIR/routes/falix-terminal.php"
    else
        rm -f "$PANEL_DIR/routes/falix-terminal.php"
    fi
    if [[ -f "$PANEL_DIR/app/Http/Controllers/Api/FalixTerminalController.php.falix-theme.bak" ]]; then
        cp -a "$PANEL_DIR/app/Http/Controllers/Api/FalixTerminalController.php.falix-theme.bak" "$PANEL_DIR/app/Http/Controllers/Api/FalixTerminalController.php"
    else
        rm -f "$PANEL_DIR/app/Http/Controllers/Api/FalixTerminalController.php"
    fi

    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    php artisan route:clear || true
    success "Original panel templates and saved panel name have been restored."
}

theme_existing_panel() {
    choose_panel_dir
    install_theme
}

run_upstream_installer() {
    local mode="$1"
    local tmp status

    if ! confirm "This runs the third-party Pterodactyl installer, which can change packages and services."; then
        info "Cancelled."
        return 0
    fi

    tmp="$(mktemp)"
    info "Downloading the Pterodactyl community installer..."
    download_file "$UPSTREAM_INSTALLER" "$tmp"
    chmod 0700 "$tmp"

    if [[ "$mode" == "full" ]]; then
        printf '\nChoose Panel only or Panel + Wings in the next installer menu.\n'
    else
        printf '\nChoose Wings only in the next installer menu. Do not select Panel.\n'
    fi
    printf 'The upstream installer will ask its own setup questions.\n\n'

    if bash "$tmp" </dev/tty; then
        rm -f "$tmp"
    else
        status=$?
        rm -f "$tmp"
        fail "The community installer exited with status $status."
    fi

    if confirm "Do you have an existing Pterodactyl v1 panel you want to theme?"; then
        theme_existing_panel
    fi
}

download_egg_catalogues() {
    local base="/opt/falix-pterodactyl-eggs"
    local repository helper

    choose_panel_dir
    [[ -f "$PANEL_DIR/artisan" && -f "$PANEL_DIR/.env" ]] || fail "A valid Pterodactyl panel was not found at $PANEL_DIR."
    [[ -f "$PANEL_DIR/vendor/autoload.php" ]] || fail "Panel Composer dependencies are missing. Run this from an installed Pterodactyl v1 panel."

    if ! confirm "Download and import official game, application and language eggs into their matching Panel nests?"; then
        info "Cancelled."
        return 0
    fi

    if ! command -v git >/dev/null 2>&1; then
        apt-get update
        DEBIAN_FRONTEND=noninteractive apt-get install -y git
    fi

    mkdir -p "$base"
    for repository in game-eggs application-eggs generic-eggs; do
        if [[ -d "$base/$repository/.git" ]]; then
            info "Updating $repository..."
            git -C "$base/$repository" pull --ff-only
        else
            info "Downloading $repository..."
            git clone --depth 1 "https://github.com/pterodactyl/$repository.git" "$base/$repository"
        fi
    done

    helper="$(mktemp)"
    download_file "$REPO_RAW/scripts/manage-eggs.php" "$helper"
    info "Importing eggs into category-specific nests. Existing eggs with the same name are skipped."
    if php "$helper" import "$PANEL_DIR" "$base"; then
        rm -f "$helper"
        success "Egg catalogue import finished."
    else
        local status=$?
        rm -f "$helper"
        fail "Egg import finished with errors (exit code $status). See the lines marked FAILED above."
    fi
}

restore_panel() {
    local helper status
    choose_panel_dir
    [[ -f "$PANEL_DIR/artisan" && -f "$PANEL_DIR/.env" ]] || fail "A valid Pterodactyl panel was not found at $PANEL_DIR."
    [[ -f "$PANEL_DIR/vendor/autoload.php" ]] || fail "Panel Composer dependencies are missing."

    if ! confirm "Remove eggs and nests imported by this installer, and restore the original client/admin theme? Eggs used by servers will be kept."; then
        info "Cancelled."
        return 0
    fi

    helper="$(mktemp)"
    download_file "$REPO_RAW/scripts/manage-eggs.php" "$helper"
    if php "$helper" restore "$PANEL_DIR" "/opt/falix-pterodactyl-eggs"; then
        rm -f "$helper"
    else
        status=$?
        rm -f "$helper"
        error "Some imported eggs or nests were kept because they are in use or still have dependencies (exit code $status)."
    fi

    restore_theme
    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    success "Panel restore process finished. Check any KEPT messages above before deleting anything manually."
}

install_modrinth_browser() {
    local tmp package node_major status

    choose_panel_dir
    [[ -f "$PANEL_DIR/artisan" && -f "$PANEL_DIR/.env" ]] || fail "A valid Pterodactyl panel was not found at $PANEL_DIR."
    [[ -f "$PANEL_DIR/vendor/autoload.php" ]] || fail "Panel Composer dependencies are missing."
    command -v blueprint >/dev/null 2>&1 || fail "Blueprint is not installed. Install the official Blueprint framework first."
    command -v node >/dev/null 2>&1 || fail "Node.js 22 or newer is required."
    node_major="$(node -p 'Number(process.versions.node.split(".")[0])' 2>/dev/null || printf '0')"
    [[ "$node_major" =~ ^[0-9]+$ ]] || fail "Could not detect Node.js version."
    (( node_major >= 22 )) || fail "Modrinth Browser requires Node.js 22+. Found Node.js major version $node_major."

    if ! confirm "Install upstream Modrinth Browser $MODRINTH_BROWSER_VERSION as a separate Blueprint Plugins page?"; then
        info "Cancelled."
        return 0
    fi

    package="$PANEL_DIR/modrinthbrowser.blueprint"
    tmp="$(mktemp)"
    download_file "$MODRINTH_BROWSER_URL" "$tmp"
    if ! printf '%s  %s\n' "$MODRINTH_BROWSER_SHA256" "$tmp" | sha256sum --check --status; then
        rm -f "$tmp"
        fail "Modrinth Browser checksum mismatch; package was not installed."
    fi
    if [[ -f "$package" ]]; then
        cp -a "$package" "$package.previous"
    fi
    install -m 0644 "$tmp" "$package"
    rm -f "$tmp"

    cd "$PANEL_DIR"
    if blueprint -i modrinthbrowser.blueprint; then
        php artisan optimize:clear
        success "Upstream Modrinth Browser $MODRINTH_BROWSER_VERSION installed. This is separate from the retired Falix Modrinth Mods manager."
    else
        status=$?
        fail "Blueprint installation failed with exit code $status. The verified package remains at $package."
    fi
}

remove_modrinth_browser() {
    choose_panel_dir
    [[ -f "$PANEL_DIR/artisan" && -f "$PANEL_DIR/.env" ]] || fail "A valid Pterodactyl panel was not found at $PANEL_DIR."
    command -v blueprint >/dev/null 2>&1 || fail "Blueprint CLI was not found."
    if ! confirm "Remove the upstream Modrinth Browser Plugins page?"; then
        info "Cancelled."
        return 0
    fi
    cd "$PANEL_DIR"
    blueprint -remove modrinthbrowser.blueprint
    php artisan optimize:clear
    success "Upstream Modrinth Browser was removed."
}

show_menu() {
    clear 2>/dev/null || true
    printf '%b\n\n' "$CYAN"
    printf '  FALIX-INSPIRED PTERODACTYL\n'
    printf '  Installer for Ubuntu 26.04\n\n'
    printf '%b' "$RESET"
    printf '  1) Install Panel (or Panel + Wings), then theme it\n'
    printf '  2) Skip Panel installation — install Wings only\n'
    printf '  3) Skip installation — theme an existing Panel\n'
    printf '  4) Restore Panel (remove imported eggs and theme)\n'
    printf '  5) Import official eggs into their matching nests\n'
    printf '  6) Install/update Modrinth Plugins (official Blueprint extension)\n'
    printf '  7) Remove Modrinth Plugins extension\n'
    printf '  0) Exit\n\n'
    read -r -p 'Select an option: ' choice </dev/tty

    case "$choice" in
        1) run_upstream_installer full ;;
        2) run_upstream_installer wings ;;
        3) theme_existing_panel ;;
        4) restore_panel ;;
        5) download_egg_catalogues ;;
        6) install_modrinth_browser ;;
        7) remove_modrinth_browser ;;
        0) exit 0 ;;
        *) error "Invalid menu selection." ;;
    esac
}

while true; do
    show_menu
    pause_menu
done
