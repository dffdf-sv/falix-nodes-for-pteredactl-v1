# Falix Nodes for Pterodactyl v1

## Ubuntu 26.04 installer

Run this from an interactive terminal on a fresh Canonical Ubuntu 26.04 server:

```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/install.sh | sudo bash
```

The script checks for Ubuntu 26.04 and a supported CPU architecture, asks for confirmation, and launches the Pterodactyl community installer. That installer presents choices for Panel, Wings, or both.

**Important:** the current bootstrap installs the standard Pterodactyl components. It does not yet install a Falix-style theme, custom backend, billing system, or custom egg catalogue. Back up an existing installation before changing server packages or services.

Ubuntu 26.04 is listed as supported by the community installer. Pterodactyl v1's own OS support table does not list 26.04, so treat this as community-supported deployment rather than an official v1 OS certification.
