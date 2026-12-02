# Falix-inspired Pterodactyl v1

A single-command Ubuntu installer, a dark Falix-inspired theme for the Pterodactyl v1 client and admin panel, and an optional downloader for the official Pterodactyl egg libraries.

This is an independent community project. It is not affiliated with or endorsed by Falix or the Pterodactyl project.

## Install on Canonical Ubuntu 26.04

Run from an interactive terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/install.sh | sudo bash
```

The installer requires Ubuntu 26.04 on amd64 or arm64, root access, and an interactive terminal. It presents these choices:

| Menu | Action |
|---|---|
| 1 | Launch the Pterodactyl community installer. Select Panel only or Panel + Wings in its menu, then apply the theme when prompted. |
| 2 | Skip Panel installation. Launch the community installer and select Wings only. Afterwards, you can choose to theme an existing panel at its default or custom path. |
| 3 | Skip all server installation. Apply the theme to an existing Pterodactyl v1 panel. |
| 4 | Restore the saved original client/admin templates and original APP_NAME. |
| 5 | Download official game, application, and generic egg repositories into `/opt/falix-pterodactyl-eggs`. |

For a panel-only theme install, choose **3**. The installer asks for the existing panel directory (default: `/var/www/pterodactyl`).

## Theme

The theme is applied to both the Pterodactyl v1 client UI and the AdminLTE admin area. It includes a dark navy palette, blue highlights, refreshed server cards, navigation, buttons, form controls, tables, dialogs, and responsive refinements. You can optionally set the panel display name.

The installer backs up the original client/admin templates and, only when you change the panel name, the original APP_NAME setting. Choose menu item **4** to restore those saved values without reverting unrelated .env changes. Panel updates may replace the modified Blade templates; re-run menu item **3** after a panel update to re-apply the theme.

## Eggs

Menu item **5** downloads the official Pterodactyl repositories:

- https://github.com/pterodactyl/game-eggs
- https://github.com/pterodactyl/application-eggs
- https://github.com/pterodactyl/generic-eggs

For Pterodactyl v1, import chosen egg JSON files from the panel's **Admin → Nests → Import Egg** page. The downloader does not insert eggs into the database or overwrite existing eggs.

## What this provides — and what it does not

The visual theme and installer are included. Pterodactyl's existing server-management features remain available, including console, file manager, schedules, backups, databases and subusers (subject to each server's permissions and configuration).

This repository does **not yet** implement a separate Falix-style hosting business backend: customer billing, credit balances, public server ordering, automated plan/resource quotas, promotional systems, cross-node placement, off-site backup storage, or a full customer website. Those require additional services, database design, API permissions, and operational configuration; a CSS theme cannot add them.

## Safety notes

- Take a VPS snapshot and a database/file backup before installing or theming a production panel.
- Option 1/2 runs the third-party community Panel/Wings installer at https://pterodactyl-installer.se. Review its source and prompts before proceeding.
- The theme only changes panel templates, APP_NAME (when supplied), and its own public CSS file. It does not change server allocations, limits, passwords, API keys, or database records.
- The installer has not been run against a live Ubuntu host as part of this repository change. Use a test server first.
