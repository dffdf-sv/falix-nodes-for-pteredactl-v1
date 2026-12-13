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
| 0 | Exit. |

## Theme

The theme is applied to both the Pterodactyl v1 client UI and AdminLTE admin area. It includes a dark navy palette, blue highlights, refreshed server cards, navigation, buttons, form controls, tables, dialogs, and responsive refinements. You can optionally set the panel display name.

Original client/admin templates are backed up once. If you change APP_NAME, its previous value is backed up separately. Menu item **4** restores these saved values without reverting unrelated .env settings.

## Modrinth mod manager

The client panel includes a dedicated **Modrinth** page linked in the top navigation. It searches Minecraft Java mods, lets you choose one of your accessible servers, filters versions by loader (Fabric, Forge, NeoForge or Quilt) and Minecraft version, and installs the selected JAR into that server's `/mods` folder using the signed upload URL from Pterodactyl's existing Client API. Public Modrinth metadata is fetched through a rate-limited, cached Panel-side proxy with a project-specific User-Agent; no Modrinth token or Panel API key is stored in the browser.

The server must use a compatible Minecraft Java loader. Check each mod's requirements and dependencies on Modrinth. The manager does not restart servers automatically; restart after installing or updating mods. Back up the server before making changes. Review third-party mod files before installation.

## Networking panel

The installer rebuilds Composer's optimized autoloader after installing the custom API controllers so Pterodactyl can resolve the `Pterodactyl\\Http\\Controllers\\Api` classes.

The client panel includes a dedicated **Networking** page at `/networking`, linked from the panel navigation for normal users. The default view is simplified: users can create a server address with one button, while provider selection, custom record types and other controls are tucked under **Advanced options**. The new-subdomain workflow is focused on Dynu. After the DNS service and SRV record are created, Networking updates the selected Pterodactyl allocation's IP Alias to the new hostname. The previous alias is stored securely and is restored on deletion only if the alias still matches the managed hostname; any manual intervening change is left untouched. It queries Dynu's membership-filtered top-level suffix endpoint, creates a fresh DNS service through Dynu's API, and adds the server's public IP and an SRV record using the selected allocation port. ClouDNS existing-zone record tools remain separate and are not offered in the new-subdomain flow. A user chooses one suffix/master zone and enters a single hostname label; the plugin registers a brand-new Dynu DNS service or ClouDNS Cloud Domain (not a record beneath an already-registered hostname). It applies the selected server allocation's public IP and port, creates an SRV record by default, and never modifies the Pterodactyl allocation IP Alias. ClouDNS creation requires a master zone/account that supports its Cloud Domains API. When an allocation IP is private, the plugin resolves the node FQDN and uses its public IP instead; if no public IP can be resolved, it stops rather than publish an unusable private address. Advanced networking modules are hidden until opened. It provides a server-scoped networking workspace with:
- **Subdomains & DNS:** self-service subdomain records using panel-configured Dynu or ClouDNS accounts. Supported types: A, AAAA, CNAME, TXT and SRV (including Minecraft service records). Users can create/delete DNS records for servers they own or have been added to as a subuser, on domains explicitly allowed by a root administrator. Root administrators can also see all servers.
- **Bandwidth:** current network RX/TX counters reported by Wings. These counters reset when the server restarts; historical charts and traffic caps are not included.
- **Reverse Proxy, SSL, Firewall, Port Management, FastDL, Server Splitting and Proxmox:** dedicated module pages explain the node-side or administrator integration needed before those features can be activated. They are not represented as active controls until the required infrastructure exists.

### Provider subdomain registration

The Networking address selector is populated from the connected providers, not from arbitrary DNS record labels:
- **Dynu:** calls the membership-filtered top-level suffix endpoint, then creates a new DNS service through Dynu's DNS API.
- **ClouDNS:** lists the account's master zones and creates a new Cloud Domain beneath the selected master domain. The selected master zone must be eligible for Cloud Domains on the account.

Administrators use **Detect available suffixes and master domains**, tick the bases that server owners may use, and save. Server owners then enter one hostname label (for example, `play`) and select a provider base. The plugin registers `play.[selected-base]` as a new provider-managed domain, points its A/AAAA record at the public node IP and creates the detected service SRV record using the selected allocation's port. If the allocation IP is private, the node FQDN must resolve to a public IP; otherwise registration is stopped to prevent publishing a private address. Deleting a managed subdomain deletes the provider-created DNS service or Cloud Domain.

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
