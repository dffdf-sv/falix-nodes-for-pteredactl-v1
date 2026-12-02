#!/usr/bin/env bash
# Falix-inspired Pterodactyl v1 installer for Canonical Ubuntu 26.04 LTS.
# Supports amd64 and arm64. Visual changes only; see README for feature scope.
set -Eeuo pipefail

REPO_RAW="https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main"
UPSTREAM_INSTALLER="https://pterodactyl-installer.se"
DEFAULT_PANEL_DIR="/var/www/pterodactyl"
THEME_ID="falix-inspired"
THEME_VERSION="1.0.1"
RED='\033[31m'; GREEN='\033[32m'; BLUE='\033[36m'; RESET='\033[0m'

info() { printf '%b\n' "$BLUE$*$RESET"; }
ok() { printf '%b\n' "$GREEN$*$RESET"; }
warn() { printf '%b\n' "$RED$*$RESET" >&2; }
fail() { warn "ERROR: $*"; exit 1; }
trap 'code=$?; if [[ $code -ne 0 ]]; then warn "Installer stopped (exit $code)."; fi' EXIT

[[ "$EUID" -eq 0 ]] || fail "Run as root, for example: curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/install.sh | sudo bash"
[[ -r /etc/os-release ]] || fail "Cannot identify this operating system."
# shellcheck disable=SC1091
source /etc/os-release
[[ "$ID" == "ubuntu" && "$VERSION_ID" == "26.04" ]] || fail "This installer targets Canonical Ubuntu 26.04. Detected: $PRETTY_NAME."

ARCH="$(dpkg --print-architecture)"
case "$ARCH" in
    amd64|arm64) ;;
    *) fail "Unsupported CPU architecture: $ARCH." ;;
esac
[[ -e /dev/tty ]] || fail "Run this command from an interactive terminal."

if ! command -v curl >/dev/null 2>&1 || ! command -v python3 >/dev/null 2>&1; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates python3
fi

confirm() {
    local answer
    read -r -p "$1 Type YES to continue: " answer </dev/tty
    [[ "$answer" == "YES" ]]
}
press_enter() {
    printf "\nPress Enter to return to the menu..."
    read -r _ </dev/tty || true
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
    if [[ -n "$supplied" ]]; then PANEL_DIR="$supplied"; else PANEL_DIR="$detected"; fi
    PANEL_DIR="$(realpath -m "$PANEL_DIR")"
}
download_file() {
    curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error "$1" -o "$2"
    [[ -s "$2" ]] || fail "Download was empty: $1"
}
apply_brand_name() {
    local brand="$1"
    [[ -n "$brand" ]] || return 0
    local name_backup="$PANEL_DIR/.env.falix-theme-app-name.bak"
    if [[ ! -f "$name_backup" ]]; then
        if grep -m1 '^APP_NAME=' "$PANEL_DIR/.env" > "$name_backup"; then :; else : > "$name_backup"; fi
        chmod 0600 "$name_backup"
    fi
    python3 - "$PANEL_DIR/.env" "$brand" <<'PY'
import pathlib, re, sys
path = pathlib.Path(sys.argv[1])
value = sys.argv[2].replace("\\", "\\\\").replace('"', '\\"')
text = path.read_text()
line = f'APP_NAME="{value}"'
if re.search(r"(?m)^APP_NAME=.*$", text):
    text = re.sub(r"(?m)^APP_NAME=.*$", lambda _: line, text, count=1)
else:
    text = text.rstrip() + "\n" + line + "\n"
path.write_text(text)
PY
}

apply_theme() {
    choose_panel_dir
    [[ -f "$PANEL_DIR/artisan" ]] || fail "No Laravel artisan file found in $PANEL_DIR."
    [[ -f "$PANEL_DIR/.env" ]] || fail "No .env file found in $PANEL_DIR."
    [[ -f "$PANEL_DIR/resources/views/templates/wrapper.blade.php" ]] || fail "Pterodactyl v1 client wrapper was not found."
    [[ -f "$PANEL_DIR/resources/views/layouts/admin.blade.php" ]] || fail "Pterodactyl v1 admin layout was not found."

    local assets_dir="$PANEL_DIR/public/themes"
    local css_file="$assets_dir/$THEME_ID.css"
    local wrapper="$PANEL_DIR/resources/views/templates/wrapper.blade.php"
    local admin="$PANEL_DIR/resources/views/layouts/admin.blade.php"
    local link_url="/themes/$THEME_ID.css?v=$THEME_VERSION"
    local tmp_css
    mkdir -p "$assets_dir"

    # Preserve the first untouched copy, so repeated updates remain reversible.
    [[ -e "$wrapper.falix-theme.bak" ]] || cp -a "$wrapper" "$wrapper.falix-theme.bak"
    [[ -e "$admin.falix-theme.bak" ]] || cp -a "$admin" "$admin.falix-theme.bak"
    if [[ -e "$css_file" && ! -e "$css_file.falix-theme.bak" ]]; then
        cp -a "$css_file" "$css_file.falix-theme.bak"
    fi

    tmp_css="$(mktemp)"
    download_file "$REPO_RAW/theme/$THEME_ID.css" "$tmp_css"
    install -m 0644 "$tmp_css" "$css_file"
    rm -f "$tmp_css"

    python3 - "$wrapper" "$admin" "$link_url" <<'PY'
import pathlib, re, sys
marker = "<!-- Falix-inspired Pterodactyl theme -->"
link = '<link rel="stylesheet" href="' + sys.argv[3] + '">'
pattern = r"(?m)^[ \t]*<!-- Falix-inspired Pterodactyl theme -->[ \t]*\n[ \t]*<link rel=\"stylesheet\" href=\"/themes/falix-inspired\.css[^\"]*\">"
replacement = "        " + marker + "\n        " + link
for filename in sys.argv[1:3]:
    path = pathlib.Path(filename)
    content = path.read_text()
    legacy_link = r'<link rel="stylesheet" href="/themes/falix-inspired\.css[^"]*">'
    if re.search(pattern, content):
        content = re.sub(pattern, lambda _: replacement, content, count=1)
    elif re.search(legacy_link, content):
        content = re.sub(legacy_link, lambda _: marker + "\n        " + link, content, count=1)
    else:
        if "</head>" not in content:
            raise SystemExit("Cannot safely install theme link into " + filename + ": no closing head tag")
        content = content.replace("</head>", "        " + marker + "\n        " + link + "\n    </head>", 1)
    path.write_text(content)
PY

    printf "\nOptional branding: enter the name shown in the panel header/browser title.\n"
    printf "Leave blank to keep the current name.\n"
    local brand
    read -r -p "Panel display name: " brand </dev/tty
    local brand_pattern='^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}    apply_brand_name "$brand"

    chown root:root "$css_file"
    chmod 0644 "$css_file"
    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    php artisan cache:clear || true
    ok "Falix-inspired theme installed in the client and admin panel."
    info "Original Blade templates are backed up as *.falix-theme.bak."
}

restore_theme() {
    choose_panel_dir
    local assets_dir="$PANEL_DIR/public/themes"
    local wrapper="$PANEL_DIR/resources/views/templates/wrapper.blade.php"
    local admin="$PANEL_DIR/resources/views/layouts/admin.blade.php"
    [[ -f "$wrapper.falix-theme.bak" ]] || fail "No client theme backup found in $PANEL_DIR."
    [[ -f "$admin.falix-theme.bak" ]] || fail "No admin theme backup found in $PANEL_DIR."
    cp -a "$wrapper.falix-theme.bak" "$wrapper"
    cp -a "$admin.falix-theme.bak" "$admin"
    if [[ -f "$PANEL_DIR/.env.falix-theme-app-name.bak" ]]; then
        python3 - "$PANEL_DIR/.env" "$PANEL_DIR/.env.falix-theme-app-name.bak" <<'PY'
import pathlib, sys
env_path = pathlib.Path(sys.argv[1])
backup_path = pathlib.Path(sys.argv[2])
old_line = backup_path.read_text().rstrip("\n")
lines = [line for line in env_path.read_text().splitlines() if not line.startswith("APP_NAME=")]
if old_line:
    lines.append(old_line)
env_path.write_text("\n".join(lines) + "\n")
PY
    fi
    if [[ -f "$assets_dir/$THEME_ID.css.falix-theme.bak" ]]; then
        cp -a "$assets_dir/$THEME_ID.css.falix-theme.bak" "$assets_dir/$THEME_ID.css"
    else
        rm -f "$assets_dir/$THEME_ID.css"
    fi
    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    ok "Original panel templates restored."
}

run_upstream_installer() {
    local mode="$1"
    local tmp
    tmp="$(mktemp)"
    if ! confirm "This downloads and runs the Pterodactyl community installer. It can change packages, firewall, NGINX and services."; then
        rm -f "$tmp"; info "Cancelled."; return 0
    fi
    info "Downloading the community Panel/Wings installer..."
    download_file "$UPSTREAM_INSTALLER" "$tmp"
    chmod 0700 "$tmp"
    if [[ "$mode" == "full" ]]; then
        printf "\nIn the next menu, choose Panel only or Panel + Wings, depending on your setup.\n"
    else
        printf "\nIn the next menu, choose Wings only. Do NOT choose Panel.\n"
    fi
    printf "The upstream installer will ask its own setup questions.\n\n"
    if bash "$tmp" </dev/tty; then
        rm -f "$tmp"
    else
        local status=$?
        rm -f "$tmp"
        fail "The community installer exited with status $status."
    fi
    if confirm "Do you have an existing Pterodactyl v1 panel that should receive the theme?"; then
        apply_theme
    else
        info "Theme step skipped."
    fi
}


download_egg_catalogues() {
    local base="/opt/falix-pterodactyl-eggs"
    local repo
    if ! confirm "Download the official Pterodactyl game, application and language egg repositories to $base?"; then
        info "Cancelled."
        return 0
    fi
    if ! command -v git >/dev/null 2>&1; then
        apt-get update
        DEBIAN_FRONTEND=noninteractive apt-get install -y git
    fi
    mkdir -p "$base"
    for repo in game-eggs application-eggs generic-eggs; do
        if [[ -d "$base/$repo/.git" ]]; then
            info "Updating $repo..."
            git -C "$base/$repo" pull --ff-only
        else
            info "Downloading $repo..."
            git clone --depth 1 "https://github.com/pterodactyl/$repo.git" "$base/$repo"
        fi
    done
    local count
    count="$(find "$base" -type f -name '*.json' | wc -l)"
    ok "Egg repositories downloaded: $count JSON files."
    info "For Panel v1, import the JSON eggs manually in Admin > Nests > Import Egg."
    info "Files are stored in $base. Nothing has been inserted into your database."
}

show_menu() {
    clear 2>/dev/null || true
    printf '%b' "$BLUE"
    cat <<'BANNER'
  FALIX-INSPIRED PTERODACTYL
           VERSION 1
BANNER
    printf '%b\n\n' "$RESET"
    printf "  1) Install Panel (or Panel + Wings), then apply theme\n"
    printf "  2) Skip Panel installation — install Wings only\n"
    printf "  3) Skip installation — theme an existing Panel\n"
    printf "  4) Restore the original Panel appearance\n"
    printf "  5) Download official egg catalogues\n"
    printf "  0) Exit\n\n"
    read -r -p "Select an option: " choice </dev/tty
    case "$choice" in
        1) run_upstream_installer full ;;
        2) run_upstream_installer wings ;;
        3) apply_theme ;;
        4)
            if confirm "Restore the original client and admin templates?"; then restore_theme; else info "Cancelled."; fi
            ;;
        5) download_egg_catalogues ;;
        0) exit 0 ;;
        *) warn "Invalid selection." ;;
    esac
}

while true; do
    show_menu
    press_enter
done

    if [[ -n "$brand" && ! "$brand" =~ $brand_pattern ]]; then
        fail "Use a display name with letters, numbers, spaces, dots, underscores or hyphens (maximum 40 characters)."
    fi
    apply_brand_name "$brand"

    chown root:root "$css_file"
    chmod 0644 "$css_file"
    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    php artisan cache:clear || true
    ok "Falix-inspired theme installed in the client and admin panel."
    info "Original Blade templates are backed up as *.falix-theme.bak."
}

restore_theme() {
    choose_panel_dir
    local assets_dir="$PANEL_DIR/public/themes"
    local wrapper="$PANEL_DIR/resources/views/templates/wrapper.blade.php"
    local admin="$PANEL_DIR/resources/views/layouts/admin.blade.php"
    [[ -f "$wrapper.falix-theme.bak" ]] || fail "No client theme backup found in $PANEL_DIR."
    [[ -f "$admin.falix-theme.bak" ]] || fail "No admin theme backup found in $PANEL_DIR."
    cp -a "$wrapper.falix-theme.bak" "$wrapper"
    cp -a "$admin.falix-theme.bak" "$admin"
    if [[ -f "$PANEL_DIR/.env.falix-theme-app-name.bak" ]]; then
        python3 - "$PANEL_DIR/.env" "$PANEL_DIR/.env.falix-theme-app-name.bak" <<'PY'
import pathlib, sys
env_path = pathlib.Path(sys.argv[1])
backup_path = pathlib.Path(sys.argv[2])
old_line = backup_path.read_text().rstrip("\n")
lines = [line for line in env_path.read_text().splitlines() if not line.startswith("APP_NAME=")]
if old_line:
    lines.append(old_line)
env_path.write_text("\n".join(lines) + "\n")
PY
    fi
    if [[ -f "$assets_dir/$THEME_ID.css.falix-theme.bak" ]]; then
        cp -a "$assets_dir/$THEME_ID.css.falix-theme.bak" "$assets_dir/$THEME_ID.css"
    else
        rm -f "$assets_dir/$THEME_ID.css"
    fi
    cd "$PANEL_DIR"
    php artisan view:clear
    php artisan config:clear
    ok "Original panel templates restored."
}

run_upstream_installer() {
    local mode="$1"
    local tmp
    tmp="$(mktemp)"
    if ! confirm "This downloads and runs the Pterodactyl community installer. It can change packages, firewall, NGINX and services."; then
        rm -f "$tmp"; info "Cancelled."; return 0
    fi
    info "Downloading the community Panel/Wings installer..."
    download_file "$UPSTREAM_INSTALLER" "$tmp"
    chmod 0700 "$tmp"
    if [[ "$mode" == "full" ]]; then
        printf "\nIn the next menu, choose Panel only or Panel + Wings, depending on your setup.\n"
    else
        printf "\nIn the next menu, choose Wings only. Do NOT choose Panel.\n"
    fi
    printf "The upstream installer will ask its own setup questions.\n\n"
    if bash "$tmp" </dev/tty; then
        rm -f "$tmp"
    else
        local status=$?
        rm -f "$tmp"
        fail "The community installer exited with status $status."
    fi
    if confirm "Do you have an existing Pterodactyl v1 panel that should receive the theme?"; then
        apply_theme
    else
        info "Theme step skipped."
    fi
}


download_egg_catalogues() {
    local base="/opt/falix-pterodactyl-eggs"
    local repo
    if ! confirm "Download the official Pterodactyl game, application and language egg repositories to $base?"; then
        info "Cancelled."
        return 0
    fi
    if ! command -v git >/dev/null 2>&1; then
        apt-get update
        DEBIAN_FRONTEND=noninteractive apt-get install -y git
    fi
    mkdir -p "$base"
    for repo in game-eggs application-eggs generic-eggs; do
        if [[ -d "$base/$repo/.git" ]]; then
            info "Updating $repo..."
            git -C "$base/$repo" pull --ff-only
        else
            info "Downloading $repo..."
            git clone --depth 1 "https://github.com/pterodactyl/$repo.git" "$base/$repo"
        fi
    done
    local count
    count="$(find "$base" -type f -name '*.json' | wc -l)"
    ok "Egg repositories downloaded: $count JSON files."
    info "For Panel v1, import the JSON eggs manually in Admin > Nests > Import Egg."
    info "Files are stored in $base. Nothing has been inserted into your database."
}

show_menu() {
    clear 2>/dev/null || true
    printf '%b' "$BLUE"
    cat <<'BANNER'
  FALIX-INSPIRED PTERODACTYL
           VERSION 1
BANNER
    printf '%b\n\n' "$RESET"
    printf "  1) Install Panel (or Panel + Wings), then apply theme\n"
    printf "  2) Skip Panel installation — install Wings only\n"
    printf "  3) Skip installation — theme an existing Panel\n"
    printf "  4) Restore the original Panel appearance\n"
    printf "  5) Download official egg catalogues\n"
    printf "  0) Exit\n\n"
    read -r -p "Select an option: " choice </dev/tty
    case "$choice" in
        1) run_upstream_installer full ;;
        2) run_upstream_installer wings ;;
        3) apply_theme ;;
        4)
            if confirm "Restore the original client and admin templates?"; then restore_theme; else info "Cancelled."; fi
            ;;
        5) download_egg_catalogues ;;
        0) exit 0 ;;
        *) warn "Invalid selection." ;;
    esac
}

while true; do
    show_menu
    press_enter
done
