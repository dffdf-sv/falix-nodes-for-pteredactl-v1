# Falix-inspired Pterodactyl v1

A single-command Ubuntu installer, Falix-inspired theme for the Pterodactyl v1 client and admin panel, and managed importer for the official Pterodactyl egg catalogues.

This is an independent community project. It is not affiliated with or endorsed by Falix or the Pterodactyl project.

## Install on Canonical Ubuntu 26.04

Run from an interactive terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/install.sh | sudo bash
```

The installer requires Ubuntu 26.04 on amd64 or arm64, root access, and an interactive terminal.

| Menu | Action |
|---|---|
| 1 | Launch the community installer. Choose Panel only or Panel + Wings, then optionally apply the theme. |
| 2 | Skip Panel installation and launch the community installer for Wings only. You can theme an existing panel afterwards. |
| 3 | Skip server installation and theme an existing Pterodactyl v1 panel. |
| 4 | Restore the original panel templates/name and remove eggs/nests imported by this installer. Eggs in use are kept. |
| 5 | Download and import official game, application and language eggs into category-specific nests. |
| 6 | Install/update the separate upstream Modrinth Plugins Blueprint extension. |
| 7 | Remove that Modrinth Plugins extension. |
| 0 | Exit. |

## Theme

The theme is applied to both the Pterodactyl v1 client UI and AdminLTE admin area. It includes a dark navy palette, blue highlights, refreshed server cards, navigation, buttons, form controls, tables, dialogs, and responsive refinements. You can optionally set the panel display name.

Original client/admin templates are backed up once. If you change APP_NAME, its previous value is backed up separately. Menu item **4** restores these saved values without reverting unrelated .env settings.

## Blueprint extension bundle

The repository includes a one-line installer for the extension collection. Before using it, upload the supplied collection ZIP to this repository at `assets/blueprint-bundle.zip` using GitHub's **Add file → Upload files** page. The installer verifies the archive's SHA-256 checksum, reads the nested ZIP files automatically, and installs only contained `.blueprint` packages. It does not install the six manual-only ZIPs.

Run on the panel after the archive has been uploaded:

```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/scripts/install-blueprint-bundle.sh | sudo bash
```

The installer asks for confirmation of a panel/database backup, prompts for each extension, skips the outdated Modrinth Browser package in the collection, and asks you to choose only one of the two overlapping server.properties editors. Extensions have different Blueprint target versions; a matching manifest target is not a guarantee of compatibility. Review each prompt and take a snapshot before installing.

## Modrinth Plugins (optional Blueprint extension)

The old custom Falix Modrinth Mods page, JavaScript, API route and controller have been removed from this project. The theme installer also removes their active references from an existing panel while leaving the Falix Networking/DNS integration in place.

For a separate Modrinth **Plugins** page, installer menu option **6** downloads and verifies upstream [Modrinth Browser v1.2.3](https://github.com/fernsehheft/BluePrint-Free-Plugins-Extension), then installs it through Blueprint. It targets Blueprint `beta-2026-08` and requires Node.js 22 or newer. Menu option **7** removes that separate extension. This third-party page is for server plugin JARs, not a replacement custom Falix Mods manager.

## Falix-style container Shell

Theme version 1.8.0 adds a **Shell** tab next to the existing Console on each server page. Console commands still go to the game process; Shell opens a separate interactive Linux shell inside that server's Docker container.

The panel-side install adds a short-lived token endpoint and the Shell UI. Each Wings node also needs the terminal bridge because the Panel itself does not have access to the node's Docker socket.

### Install

1. Update the theme from the panel host using installer menu option **3**:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/install.sh | sudo bash
   ```
2. On the panel host, read the generated node secret:
   ```bash
   sudo cat /root/falix-terminal-secret.txt
   ```
   Keep this value private. It is the shared signing secret used to authorize Shell sessions.
3. On **each Wings node**, run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/scripts/install-node-terminal.sh | sudo bash
   ```
   Enter the panel's HTTPS origin (for example `https://mintjava.duckdns.org`), the node's public FQDN (for example `mj-node.duckdns.org`), and paste the secret from step 2.
4. Allow inbound TCP **8090** in the node's cloud/VPS firewall. The node installer adds the UFW rule automatically when UFW is active. The bridge uses the node's Let's Encrypt certificate at `/etc/letsencrypt/live/<node-fqdn>/`.

### Behaviour and security

- Shell sessions run as UID/GID `0:0` (root) **inside the selected server container**, with working directory `/home/container`. This is not root on the Wings host and does not grant access to the host's Docker socket. Live Shell inherits the running server container's existing capabilities and namespaces; it does not add host privileges.
- **Maintenance** starts a separate helper container from the same image and mounts only that server's writable `/home/container` data volume. It can run while the game server is online or offline; it never starts, stops, or replaces the game process.
- Server owners and root panel administrators can open Shell. A subuser can open it only when granted `control.console` plus every file permission: `file.read`, `file.read-content`, `file.create`, `file.update`, `file.delete` and `file.archive`. Users without this complete permission set are denied; the Shell tab does not grant permissions by itself.
- Session tokens expire after 60 seconds and can only be used once. Sessions close when the browser disconnects or after 30 minutes without input.
- The node bridge validates the Docker container name, Pterodactyl labels and server UUID before opening an exec session. It refuses privileged containers, host PID/IPC/network/user namespaces, and containers with the host Docker socket mounted.
- The maintenance helper is persistent independently of the Shell WebSocket. The Shell toolbar has a **Server / Maintenance** toggle: Server opens a root Shell in the live game container, while Maintenance opens the separate helper. Switching to **Console**, changing the toggle, closing Shell, or reconnecting does not stop the helper. **Save & Stop** commits the maintenance container's writable filesystem into a per-server Docker image, verifies that snapshot, and then stops the helper. This includes installed applications, package databases, binaries, tools, libraries and system changes—not only configuration files. Resume recreates a missing helper from that saved image, so installed apps remain installed even if the helper container is rebuilt. The helper installs a `tailscale` command wrapper and starts `tailscaled` automatically for `tailscale up`, `tailscale set` and other CLI commands. It checks the local API instead of trusting a stale socket file and writes state to `/home/container/maintenance-files/tailscale.state`; no systemd service is required. When `/dev/net/tun` is available it uses kernel networking for exit-node routing. The maintenance helper requires `/dev/net/tun` and container-local `NET_ADMIN`/`NET_RAW` for full-tunnel mode; it refuses to start its VPN setup if the host device is missing instead of silently falling back to proxy-only userspace mode. Once logged in, select the exit node with `tailscale set --exit-node=100.113.45.70`; normal outbound internet traffic from the Maintenance container then follows the exit-node route. This does not change the game server container's separate network namespace. When upgrading from the earlier named-volume save layout, the first Maintenance open migrates the old saved files and snapshots the old helper before replacing it with the new mount layout. The helper shares `/home/container` read/write with the game server. Its default working directory is `/home/container/maintenance-files`, a dedicated save folder inside the server's persistent data, also mounted at `/mnt/falix-maintenance`; these files remain available in the normal Pterodactyl Files page and survive helper rebuilds. Files saved elsewhere under `/home/container` also persist. Avoid changing active configuration or world files while the server is using them. The helper runs as container-root, so `sudo` is unnecessary. Its limited `SETUID`/`SETGID` and file-management capabilities let APT use its `_apt` sandbox without granting host access.
- The helper drops all Linux capabilities except a limited set needed for package management (including APT's `_apt` privilege drop). When the Wings host has `/dev/net/tun`, it additionally exposes that device and grants `NET_ADMIN` and `NET_RAW` only inside the helper's isolated network namespace to support tools that need a TUN interface. It never uses host networking or mounts the host Docker socket.
- Shell works with any user's Pterodactyl server on a configured Wings node if its image includes `/bin/sh`, its server container has a writable `/home/container` bind mount, and it does not use the unsafe host-sharing settings above. Container-root access can modify all shared server files.
- The bridge runs as root on the Wings node because it needs the Docker socket. Protect `/etc/falix-terminal.env` and the panel secret; do not expose or share either one.
- Shell command history is not yet recorded as a per-command audit log. Treat shell access as full file access for that server.

To remove the bridge from a Wings node:
```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/scripts/uninstall-node-terminal.sh | sudo bash
```
Removing the panel theme does not automatically uninstall agents from remote nodes; run the uninstall command on each node separately.

## Networking panel

The installer rebuilds Composer's optimized autoloader after installing the custom Networking/DNS API controller so Pterodactyl can resolve the `Pterodactyl\\Http\\Controllers\\Api` class.

The client panel includes a dedicated **Networking** page at `/networking`, linked from the panel navigation for normal users. The default view is simplified: users can create a server address with one button, while provider settings and other controls are tucked under **Advanced options**. New subdomain registration is Dynu-only: Networking queries Dynu's membership-filtered suffix list, creates a fresh DNS service through Dynu's v2 API, points it at the selected allocation's public IP, and verifies an SRV record using that allocation's port. Dynu supports SRV on third-level hostnames, but its current membership page marks API access as membership-only; account-level hostname quotas also apply. After successful registration, the selected Pterodactyl allocation's IP Alias is set to the new hostname. If the managed hostname is later deleted, its IP Alias is cleared only when it still matches that hostname; a manually changed alias is preserved. Existing-zone DNS record tools remain separate from new-subdomain registration. When an allocation IP is private, the plugin resolves the node FQDN and uses a public IP instead; if no public IP can be resolved, it stops rather than publish an unusable private address. Advanced networking modules are hidden until opened. It provides a server-scoped networking workspace with:
- **Subdomains & DNS:** self-service subdomain records using panel-configured Dynu or ClouDNS accounts. Supported types: A, AAAA, CNAME, TXT and SRV (including Minecraft service records). Server owners can create/delete DNS records on domains explicitly allowed by a root administrator. Subusers can view Networking information, but DNS changes are restricted to the server owner and panel administrators. Root administrators can also see all servers.
- **Bandwidth:** current network RX/TX counters reported by Wings. These counters reset when the server restarts; historical charts and traffic caps are not included.
- **Reverse Proxy, SSL, Firewall, Port Management, FastDL, Server Splitting and Proxmox:** dedicated module pages explain the node-side or administrator integration needed before those features can be activated. They are not represented as active controls until the required infrastructure exists.

### Provider subdomain registration

The Networking address selector is populated from Dynu's account-eligible top-level suffixes. Administrators use **Detect available Dynu suffixes**, tick the suffixes server owners may use, and save. Dynu supports SRV records on its third-level domains, including the Java Minecraft TCP service record; however, Dynu's current membership comparison marks API access as membership-only, so automatic registration may require a paid membership even though SRV records themselves are listed as free. Server owners then enter one hostname label (for example, `play`) and select an approved suffix. The plugin registers `play.[selected-suffix]` as a new Dynu DNS service, points its A/AAAA record at the public node IP and creates the detected service SRV record using the port of the selected Pterodactyl allocation. The port is never replaced with a game-specific default; the available ports always come from the server's allocations. If the allocation IP is private, the node FQDN must resolve to a public IP; otherwise registration is stopped to prevent publishing a private address. Deleting a managed subdomain deletes the provider-created Dynu DNS service. ClouDNS remains available only for the separate existing-zone DNS record tools.

Existing-zone record management remains available through the legacy admin DNS API; it is separate from provider subdomain registration.

### DNS provider setup

1. Install/update the theme using installer menu option **3**.
2. Sign in as a root administrator and visit **Networking → Subdomains & DNS**.
3. Enter the Dynu API key and/or ClouDNS API credentials in **Administrator DNS settings**.
4. Add the domains users may use to **Domains enabled for users**, separated by commas, then save.
5. Users open **Networking → Subdomains & DNS**, choose one of the enabled domains and create records for their server. The address creator uses the selected allocation's IP for the A/AAAA record and its port for a service SRV record by default. It does not change the Pterodactyl allocation IP Alias.

FreeDNS note: FreeDNS is not currently an automatic record-creation provider in this plugin. Its documented Dynamic DNS URL updates an existing A record; it does not provide a documented endpoint for creating a hostname or an SRV record. Create/enable the hostname in FreeDNS first, then use FreeDNS's own update URL for IP changes, or use Dynu/ClouDNS for the plugin's automatic A/AAAA + SRV workflow.

Provider credentials and per-server record mappings are encrypted with Laravel's `APP_KEY` and stored in `storage/app/private/falix-dns.enc`. Credentials are not returned to the browser. Back up the panel's APP_KEY and keep it unchanged. New records request a 30-second TTL by default. Dynu receives 30 seconds; ClouDNS has a 60-second minimum and the plugin rounds up to its next supported TTL (with a 1-hour fallback if the account does not permit custom TTLs).

Dynu API documentation: https://www.dynu.com/en-US/Support/API  
ClouDNS API documentation: https://www.cloudns.net/wiki/article/41/

This feature edits DNS records in existing zones. It does not register domains, change nameservers, configure Nginx/reverse proxies, install SSL certificates, or change node firewall rules. DNS changes may take time to propagate. Test on a non-production hostname first.

## Egg catalogue import

Menu item **5** downloads and imports these official repositories:

- https://github.com/pterodactyl/game-eggs
- https://github.com/pterodactyl/application-eggs
- https://github.com/pterodactyl/generic-eggs

Eggs are imported through Pterodactyl v1's own `EggImporterService`, not copied into an arbitrary folder or inserted using hand-written SQL. Each source category becomes a Nest:
- Game folders are grouped under **Games — [category]**.
- Application folders are grouped under **Applications — [category]**.
- Language folders are grouped under **Languages — [category]**.

Existing eggs with the same name in the target nest are skipped. The importer records only eggs and nests it created in `/var/lib/falix-pterodactyl/managed-eggs.json`.

**Security:** eggs contain Docker images, startup commands and installation scripts. Review community egg content before deploying servers that use it.

## Restore

Menu item **4** removes only eggs recorded as imported by this installer, then removes only nests created by this installer if they are empty and have no servers. Eggs that are used by servers or have dependent eggs are kept, and the installer reports them. It then restores the original client/admin templates and the previous APP_NAME value.

Eggs or nests that existed before this installer are not recorded or removed. The restore process does not delete servers, server data, users, nodes, allocations or databases.

## Scope and safety

Pterodactyl's existing server-management features remain available, including console, file manager, schedules, backups, databases and subusers (subject to each server's permissions and configuration).

This project does **not** yet implement a separate Falix-style hosting business backend: customer billing, credit balances, public server ordering, automated plan/resource quotas, promotional systems, cross-node placement, off-site backup storage, or a full customer website.

- Take a VPS snapshot and database/file backup before changing a production panel.
- Options 1/2 run the third-party community installer at https://pterodactyl-installer.se. Review its source and prompts before proceeding.
- The theme and egg manager have not been tested against a live production host as part of this repository change. Use a test panel first.


**Dynu SRV port handling:** The plugin uses Dynu v2 `host` as the target hostname and `port` as a separate integer SRV field. It updates an existing matching SRV record rather than blindly adding another one, reads the record back to verify target and port, and exposes a **Fix SRV / port** action for previously registered hostnames.


**Dynu SRV fix (v1.5.1):** Dynu v2 record lists use the `dnsRecords` response array. The integration now parses that exact envelope, sends explicit JSON request bodies, checks Dynu's API-level `statusCode`, updates the matching record by ID, and verifies the stored `port` and `host` values. A single-server SRV record uses weight 0.


**Minecraft Java connection:** Java server eggs always use `_minecraft._tcp`; a separate Geyser/Bedrock allocation on UDP 19132 no longer changes the Java SRV protocol. If both 25565 and 19132 allocations exist, the Java allocation (25565) is selected automatically, while explicit Bedrock/Geyser eggs use UDP. Repairing a managed hostname updates its service name and removes the obsolete UDP SRV entry after the TCP record is verified. Players enter the hostname without `:port`.


**IP Alias deletion behavior (v1.5.4):** Deleting a managed Dynu subdomain clears the selected allocation's IP Alias instead of restoring a previous alias. It only clears the field when it still matches the deleted hostname, preserving any manual alias change.
