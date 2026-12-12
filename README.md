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

## Subdomain Manager (Dynu + ClouDNS)

The client UI includes a **Subdomain Manager** launcher for root administrators. It supports Dynu API-key authentication and ClouDNS API-user/sub-user authentication. Administrators can save credentials, list DNS zones, view records, create A, AAAA, CNAME, TXT, MX and SRV records, and delete records.

Provider credentials are encrypted with Laravel's APP_KEY and stored in `storage/app/private/falix-dns.enc` with restrictive file permissions. Credentials are never returned to the browser. Keep the panel's APP_KEY backed up and unchanged; changing it makes the stored credentials unreadable. Only Pterodactyl root administrators can access the DNS API endpoints.

Setup:
1. Install/update the theme using menu option **3**.
2. Sign in to Pterodactyl as a root administrator and open **Subdomain Manager**.
3. Create a Dynu API key in the Dynu account's API Credentials page, or create a ClouDNS API user/sub-user with DNS read/write access.
4. Save the relevant credentials, choose a provider and zone, then create or remove DNS records.

Dynu API documentation: https://www.dynu.com/en-US/Support/API  
ClouDNS API documentation: https://www.cloudns.net/wiki/article/41/

The manager edits DNS records inside existing zones; it does not register domains, change nameservers, or provision web-server virtual hosts, reverse proxies, firewall rules or TLS certificates. DNS changes can take time to propagate. Test changes carefully before using them for production services.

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
