#!/usr/bin/env bash
set -Eeuo pipefail
PANEL_DIR="$(printenv PANEL_DIR || printf /var/www/pterodactyl)"
DEFAULT_BUNDLE_URL="https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/assets/blueprint-bundle.zip"
EXPECTED_SHA256="9d9400a3970da6173fb42be7b2e01f23d2f20c19f9a747092fae7e27575bfef9"
SOURCE=""
if [[ "$#" -gt 0 ]]; then SOURCE="$1"; else SOURCE="$DEFAULT_BUNDLE_URL"; fi
die(){ echo "ERROR: $*" >&2; exit 1; }
[[ "$EUID" -eq 0 ]] || die "Run with sudo."
[[ -r /dev/tty ]] || die "An interactive terminal is required; run this command directly in SSH."
[[ -f "$PANEL_DIR/artisan" && -f "$PANEL_DIR/.env" ]] || die "Panel missing."
command -v blueprint >/dev/null 2>&1 || die "Install official Blueprint first."
command -v python3 >/dev/null 2>&1 || die "python3 missing."
command -v curl >/dev/null 2>&1 || die "curl missing."
command -v sha256sum >/dev/null 2>&1 || die "sha256sum missing."
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
if [[ "$SOURCE" == https://* ]]; then
  curl --proto '=https' --tlsv1.2 -fsSL "$SOURCE" -o "$TMP/bundle.zip"
else
  [[ -f "$SOURCE" ]] || die "Bundle file not found."
  cp "$SOURCE" "$TMP/bundle.zip"
fi
echo "$EXPECTED_SHA256  $TMP/bundle.zip" | sha256sum -c -
mkdir "$TMP/packages"
python3 - "$TMP/bundle.zip" "$TMP/packages" "$TMP/manifest.tsv" <<'PY'
import io, os, re, sys, zipfile
bundle, out, manifest = sys.argv[1:]
rows=[]
manual=[]
with zipfile.ZipFile(bundle) as outer:
 for item in outer.infolist():
  if item.is_dir(): continue
  low=item.filename.lower()
  if low.endswith(".blueprint"):
   blobs=[(item.filename,outer.read(item))]
  elif low.endswith(".zip"):
   try:
    with zipfile.ZipFile(io.BytesIO(outer.read(item))) as z:
     blobs=[(x.filename,z.read(x)) for x in z.infolist() if not x.is_dir() and x.filename.lower().endswith(".blueprint")]
    if not blobs: manual.append(item.filename)
   except zipfile.BadZipFile: manual.append(item.filename); continue
  else: continue
  for name,data in blobs:
   try:
    with zipfile.ZipFile(io.BytesIO(data)) as pkg:
     conf=next(x for x in pkg.namelist() if x.lower()=="conf.yml" or x.lower().endswith("/conf.yml"))
     text=pkg.read(conf).decode("utf8","replace").split("\nadmin:",1)[0]
    def fld(k):
     m=re.search(r"(?m)^  "+k+r":[ 	]*[\"']?([^\"'\r\n#]+)",text)
     return m.group(1).strip() if m else "unknown"
    meta=[fld(k) for k in ("name","identifier","version","target")]
    filename=name.replace("\\","/").split("/")[-1]
    if not filename.endswith(".blueprint"): filename += ".blueprint"
    dest=os.path.join(out,filename)
    if os.path.exists(dest): continue
    open(dest,"wb").write(data)
    rows.append([filename]+meta)
   except Exception: manual.append(name+" (invalid blueprint)")
if not rows: raise SystemExit("No valid .blueprint packages found.")
with open(manifest,"w") as f:
 for row in rows: f.write("\t".join(row)+"\n")
print("Found",len(rows),"Blueprint packages; manual ZIPs:",len(manual))
for item in manual: print("MANUAL:",item)
PY
echo
echo "Found extensions:"
column -t -s "$(printf '\t')" "$TMP/manifest.tsv" || cat "$TMP/manifest.tsv"
echo
echo "WARNING: target versions vary. Backup the panel and database before proceeding."
read -r -p "Have you backed up the panel and database? Type YES: " ok </dev/tty
[[ "$ok" == YES ]] || die "Cancelled."
properties=""
all=0
while IFS="$(printf '\t')" read -r filename name identifier version target; do
 case "$identifier" in
  modrinthbrowser) echo "Skipping bundled Modrinth Browser (outdated package)."; continue ;;
  blueserverproperties|serverpropsmanager)
   if [[ -z "$properties" ]]; then
    echo "Two server.properties editors: 1) Blue Server Properties 2) Server Properties Manager 3) Skip both"
    read -r -p "Choose [1/2/3]: " choice </dev/tty
    case "$choice" in 1) properties=blueserverproperties ;; 2) properties=serverpropsmanager ;; 3) properties=skip ;; *) die "Invalid choice." ;; esac
   fi
   [[ "$properties" == "$identifier" ]] || { echo "Skipping duplicate properties editor $identifier."; continue; }
   ;;
 esac
 echo
 echo "$name ($version), Blueprint target $target"
 answer=y
 if [[ "$all" -eq 0 ]]; then read -r -p "Install? [y/N/a=all/q=quit]: " answer </dev/tty; fi
 answer="$(echo "$answer" | tr '[:upper:]' '[:lower:]')"
 case "$answer" in q) break ;; a) all=1 ;; y) ;; *) echo "Skipped."; continue ;; esac
 dest="$PANEL_DIR/$filename"
 if [[ -e "$dest" ]] && ! cmp -s "$TMP/packages/$filename" "$dest"; then echo "Existing package differs; skipped."; continue; fi
 [[ -e "$dest" ]] || install -m 0644 "$TMP/packages/$filename" "$dest"
 (cd "$PANEL_DIR" && blueprint -i "$filename") || echo "Install failed: $identifier (package left in panel folder)."
done < "$TMP/manifest.tsv"
(cd "$PANEL_DIR" && php artisan optimize:clear) || true
echo "Bundle processing finished. Review any failed installs above."
