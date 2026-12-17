'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const Docker = require('dockerode');
const WebSocket = require('ws');

const PORT = Number(process.env.PORT || 8090);
const SECRET = String(process.env.FALIX_TERMINAL_SECRET || '');
const PANEL_ORIGIN = String(process.env.PANEL_ORIGIN || '').replace(/\/$/, '');
const TLS_CERT = process.env.TLS_CERT || '';
const TLS_KEY = process.env.TLS_KEY || '';
const DOCKER_SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 20;

if (SECRET.length < 64) throw new Error('FALIX_TERMINAL_SECRET must be at least 64 characters.');
if (!/^https:\/\//i.test(PANEL_ORIGIN)) throw new Error('PANEL_ORIGIN must be an HTTPS origin.');
if (!TLS_CERT || !TLS_KEY || !fs.existsSync(TLS_CERT) || !fs.existsSync(TLS_KEY)) {
    throw new Error('TLS_CERT and TLS_KEY must point to readable node TLS certificate files.');
}
if (!fs.existsSync(DOCKER_SOCKET)) throw new Error('Docker socket not found: ' + DOCKER_SOCKET);

const docker = new Docker({ socketPath: DOCKER_SOCKET });
const activeServers = new Set();
const usedNonces = new Map();

function hasUnsafeHostAccess(info) {
    const hostConfig = (info && info.HostConfig) || {};
    if (hostConfig.Privileged === true) return true;

    // Host namespaces weaken the boundary between a server container and its node.
    const namespaceModes = [
        hostConfig.PidMode,
        hostConfig.IpcMode,
        hostConfig.NetworkMode,
        hostConfig.UsernsMode
    ];
    if (namespaceModes.some(mode => /^host(?::|$)/i.test(String(mode || '').trim()))) {
        return true;
    }

    // Never expose a container that has the host Docker socket mounted into it.
    const isDockerSocket = value => /(?:^|[\\/])docker\.sock$/i.test(String(value || '').trim());
    const mounts = Array.isArray(info && info.Mounts) ? info.Mounts : [];
    if (mounts.some(mount => isDockerSocket(mount.Source) || isDockerSocket(mount.Destination))) {
        return true;
    }

    const binds = Array.isArray(hostConfig.Binds) ? hostConfig.Binds : [];
    return binds.some(bind => String(bind).split(':').slice(0, 2).some(isDockerSocket));
}

function sendJson(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
}

function decodeAndVerifyToken(token) {
    if (typeof token !== 'string' || token.length > 4096) throw new Error('Missing or invalid terminal token.');
    const parts = token.split('.');
    if (parts.length !== 2) throw new Error('Invalid terminal token format.');

    const [encoded, signature] = parts;
    const expected = crypto.createHmac('sha256', SECRET).update(encoded).digest();
    let supplied;
    try {
        supplied = Buffer.from(signature, 'hex');
    } catch (_) {
        throw new Error('Invalid terminal token signature.');
    }
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        throw new Error('Terminal token signature check failed.');
    }

    let claims;
    try {
        claims = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    } catch (_) {
        throw new Error('Terminal token payload is invalid.');
    }

    const now = Math.floor(Date.now() / 1000);
    if (!claims || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(claims.server_uuid || ''))) {
        throw new Error('Terminal token has no valid server UUID.');
    }
    if (!Number.isInteger(Number(claims.exp)) || Number(claims.exp) <= now || Number(claims.exp) > now + 90) {
        throw new Error('Terminal token has expired. Reopen the Shell tab.');
    }
    if (!/^[a-f0-9]{32}$/i.test(String(claims.nonce || '')) || !Number.isSafeInteger(Number(claims.user_id)) || Number(claims.user_id) <= 0) {
        throw new Error('Terminal token is missing required claims.');
    }
    if (!['live', 'maintenance', 'maintenance-stop', 'maintenance-status'].includes(String(claims.mode || ''))) {
        throw new Error('Terminal token has no valid Shell mode.');
    }
    return claims;
}

function pruneNonces() {
    const now = Math.floor(Date.now() / 1000);
    for (const [nonce, expires] of usedNonces.entries()) {
        if (expires < now) usedNonces.delete(nonce);
    }
}

function maintenanceContainerName(serverUuid) {
    return 'falix-maint-' + String(serverUuid).toLowerCase();
}

async function inspectMaintenanceContainer(serverUuid) {
    let helper = docker.getContainer(maintenanceContainerName(serverUuid));
    let info;
    try {
        info = await helper.inspect();
    } catch (error) {
        if (Number(error && error.statusCode) !== 404) throw error;

        // Older builds used a random suffix in the maintenance helper name.
        // Find that labelled helper so upgrades can resume or explicitly stop it.
        const legacyPrefix = 'falix-maint-' + serverUuid.slice(0, 8) + '-';
        const matches = await docker.listContainers({
            all: true,
            filters: {
                label: [
                    'com.falix.terminal.temporary=true',
                    'com.falix.terminal.server_uuid=' + serverUuid
                ]
            }
        });
        const legacy = matches.find(item =>
            (Array.isArray(item.Names) ? item.Names : []).some(name =>
                (String(name).startsWith('/') ? String(name).slice(1) : String(name)).startsWith(legacyPrefix)
            )
        );
        if (!legacy) return null;
        helper = docker.getContainer(legacy.Id);
        info = await helper.inspect();
    }

    const labels = (info.Config && info.Config.Labels) || {};
    if (labels['com.falix.terminal.temporary'] !== 'true'
        || String(labels['com.falix.terminal.server_uuid'] || '').toLowerCase() !== serverUuid) {
        throw new Error('The reserved maintenance-container name is occupied by an unverified Docker container.');
    }
    if (hasUnsafeHostAccess(info)) throw new Error('The existing maintenance container failed the isolation checks.');
    const networkMode = String(info.HostConfig && info.HostConfig.NetworkMode || '').trim();
    if (/^(host|container:)/i.test(networkMode)) throw new Error('The existing maintenance container uses an unsafe network mode.');
    return { container: helper, info };
}

function ensureMaintenanceFilesDirectory(serverVolumeSource) {
    const serverDataPath = path.resolve(String(serverVolumeSource || ''));
    const serverDataInfo = fs.statSync(serverDataPath);
    if (!serverDataInfo.isDirectory()) throw new Error('The Pterodactyl server data path is not a directory.');

    const savedFilesPath = path.resolve(serverDataPath, 'maintenance-files');
    if (path.dirname(savedFilesPath) !== serverDataPath) {
        throw new Error('The maintenance save folder path is invalid.');
    }

    fs.mkdirSync(savedFilesPath, { recursive: true, mode: 0o775 });
    try { fs.chownSync(savedFilesPath, serverDataInfo.uid, serverDataInfo.gid); }
    catch (error) {
        if (!['EPERM', 'EINVAL'].includes(String(error && error.code || ''))) throw error;
    }
    fs.chmodSync(savedFilesPath, 0o775);
    return savedFilesPath;
}

function migrateLegacyMaintenanceFiles(sourcePath, destinationPath) {
    if (!sourcePath || !fs.existsSync(sourcePath)) return;
    fs.mkdirSync(destinationPath, { recursive: true, mode: 0o775 });

    for (const name of fs.readdirSync(sourcePath)) {
        const source = path.join(sourcePath, name);
        const destination = path.join(destinationPath, name);
        let sourceInfo;
        try { sourceInfo = fs.lstatSync(source); } catch (_) { continue; }
        let destinationInfo = null;
        try { destinationInfo = fs.lstatSync(destination); } catch (_) {}

        if (sourceInfo.isDirectory() && destinationInfo && destinationInfo.isDirectory()) {
            migrateLegacyMaintenanceFiles(source, destination);
            continue;
        }

        // The old /mnt volume is authoritative for paths it contains. Replace
        // matching files, but preserve files that exist only in the new folder.
        if (destinationInfo) fs.rmSync(destination, { recursive: true, force: true });
        fs.cpSync(source, destination, {
            recursive: true,
            force: true,
            dereference: false
        });
    }
}

function maintenanceImageReference(serverUuid) {
    return 'falix-maintenance:' + String(serverUuid).toLowerCase();
}

async function inspectSavedMaintenanceImage(serverUuid) {
    const reference = maintenanceImageReference(serverUuid);
    try {
        const info = await docker.getImage(reference).inspect();
        return { reference, info };
    } catch (error) {
        if (Number(error && error.statusCode) === 404) return null;
        throw error;
    }
}

async function saveMaintenanceImage(serverUuid, container) {
    const reference = maintenanceImageReference(serverUuid);
    const result = await container.commit({
        repo: 'falix-maintenance',
        tag: String(serverUuid).toLowerCase(),
        comment: 'Falix maintenance save for server ' + String(serverUuid).toLowerCase(),
        pause: true
    });
    if (!result || !result.Id) {
        throw new Error('Docker did not return an image ID for the maintenance save.');
    }

    const saved = await docker.getImage(reference).inspect();
    if (!saved.Id || String(saved.Id) !== String(result.Id)) {
        throw new Error('The maintenance image save could not be verified. The container has not been stopped.');
    }
    return { reference, imageId: saved.Id, size: Number(saved.Size || 0) };
}

function maintenanceContainerCommand() {
    return String.raw`mkdir -p /usr/local/bin /var/run/tailscale /home/container/maintenance-files
chmod 0775 /home/container/maintenance-files

cat > /usr/local/bin/falix-start-tailscaled <<'FALIX_TAILSCALED_START'
#!/bin/sh
SOCKET=/var/run/tailscale/tailscaled.sock
STATE=/home/container/maintenance-files/tailscale.state
PIDFILE=/var/run/tailscale/tailscaled.pid
LOG=/home/container/maintenance-files/tailscaled.log

CLI=
for candidate in /usr/bin/tailscale /bin/tailscale; do
    if [ -x "$candidate" ]; then CLI="$candidate"; break; fi
done
if [ -z "$CLI" ]; then
    echo "Tailscale CLI is not installed. Install the tailscale package first."
    exit 127
fi

DAEMON=
for candidate in /usr/sbin/tailscaled /usr/bin/tailscaled /sbin/tailscaled; do
    if [ -x "$candidate" ]; then DAEMON="$candidate"; break; fi
done
if [ -z "$DAEMON" ]; then
    echo "Tailscale daemon is not installed. Install the tailscale package first."
    exit 127
fi

# Do not trust a socket file by itself: it can remain after tailscaled crashes.
# Ask the real CLI to contact the local API before treating the daemon as ready.
if [ -S "$SOCKET" ] && "$CLI" --socket="$SOCKET" status >/dev/null 2>&1; then
    exit 0
fi

if [ -r "$PIDFILE" ]; then
    PID="$(cat "$PIDFILE" 2>/dev/null || true)"
    if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null \
        && [ -r "/proc/$PID/cmdline" ] \
        && tr '\000' ' ' < "/proc/$PID/cmdline" | grep -q '[t]ailscaled'; then
        attempt=0
        while [ "$attempt" -lt 10 ]; do
            if [ -S "$SOCKET" ] && "$CLI" --socket="$SOCKET" status >/dev/null 2>&1; then
                exit 0
            fi
            sleep 1
            attempt=$((attempt + 1))
        done
        if kill -0 "$PID" 2>/dev/null; then
            echo "tailscaled PID $PID is alive but its local API is not responding."
            tail -n 40 "$LOG" 2>/dev/null || true
            exit 1
        fi
    fi
    rm -f "$PIDFILE"
fi

# Remove an orphan socket only after verifying no working daemon owns it.
if [ -S "$SOCKET" ]; then rm -f "$SOCKET"; fi

if [ ! -c /dev/net/tun ]; then
    echo "ERROR: /dev/net/tun is missing. Full-container exit-node routing requires the TUN device."
    exit 1
fi
TUN_MODE=tailscale0

umask 077
nohup "$DAEMON" --state="$STATE" --socket="$SOCKET" --tun="$TUN_MODE" >>"$LOG" 2>&1 </dev/null &
PID=$!
echo "$PID" > "$PIDFILE"

attempt=0
while [ "$attempt" -lt 15 ]; do
    if [ -S "$SOCKET" ] && "$CLI" --socket="$SOCKET" status >/dev/null 2>&1; then
        exit 0
    fi
    if ! kill -0 "$PID" 2>/dev/null; then
        break
    fi
    sleep 1
    attempt=$((attempt + 1))
done

echo "tailscaled failed to become ready. Recent log:"
tail -n 50 "$LOG" 2>/dev/null || true
rm -f "$PIDFILE"
exit 1
FALIX_TAILSCALED_START
chmod 0755 /usr/local/bin/falix-start-tailscaled

cat > /usr/local/bin/tailscale <<'FALIX_TAILSCALE_WRAPPER'
#!/bin/sh
CLI=
for candidate in /usr/bin/tailscale /bin/tailscale; do
    if [ -x "$candidate" ] && [ "$candidate" != "$0" ]; then CLI="$candidate"; break; fi
done
if [ -z "$CLI" ]; then
    echo "Tailscale CLI is not installed. Install the tailscale package first." >&2
    exit 127
fi
/usr/local/bin/falix-start-tailscaled || exit $?
exec "$CLI" --socket=/var/run/tailscale/tailscaled.sock "$@"
FALIX_TAILSCALE_WRAPPER
chmod 0755 /usr/local/bin/tailscale

# Keep the daemon alive for the lifetime of the maintenance helper.
trap 'exit 0' TERM INT
while :; do
    /usr/local/bin/falix-start-tailscaled >/dev/null 2>&1 || true
    sleep 5 &
    wait $!
done`;
}

async function createMaintenanceContainer(serverUuid, serverInfo) {
    const mounts = Array.isArray(serverInfo.Mounts) ? serverInfo.Mounts : [];
    const serverVolume = mounts.find(mount =>
        mount && mount.Type === 'bind' && mount.Destination === '/home/container'
        && mount.Source && mount.RW === true
    );
    if (!serverVolume) throw new Error('Maintenance Shell needs a writable Pterodactyl /home/container bind mount. This server volume could not be verified.');
    const maintenanceFilesPath = ensureMaintenanceFilesDirectory(serverVolume.Source);

    const existing = await inspectMaintenanceContainer(serverUuid);
    if (existing) {
        const existingMounts = Array.isArray(existing.info.Mounts) ? existing.info.Mounts : [];
        const sharedVolume = existingMounts.some(mount =>
            mount && mount.Type === 'bind' && mount.Destination === '/home/container'
            && mount.Source === serverVolume.Source && mount.RW === true
        );
        if (!sharedVolume) throw new Error('The existing maintenance container is attached to a different server volume. Stop it before starting a new one.');

        const savedFilesMount = existingMounts.find(mount =>
            mount && mount.Destination === '/mnt/falix-maintenance'
        );
        const hasCurrentSaveMount = Boolean(savedFilesMount
            && savedFilesMount.Type === 'bind'
            && path.resolve(String(savedFilesMount.Source || '')) === path.resolve(maintenanceFilesPath)
            && savedFilesMount.RW === true);

        const helperVersion = String((existing.info.Config && existing.info.Config.Labels || {})['com.falix.terminal.maintenance_version'] || '');
        if (hasCurrentSaveMount && helperVersion === '4') {
            if (!existing.info.State || !existing.info.State.Running) await existing.container.start();
            const devices = Array.isArray(existing.info.HostConfig && existing.info.HostConfig.Devices) ? existing.info.HostConfig.Devices : [];
            return { container: existing.container, tunAvailable: devices.some(d => String(d.PathInContainer || '') === '/dev/net/tun'), reused: true };
        }

        // Upgrade earlier helpers too: save their writable filesystem, migrate
        // any old save-volume files, then recreate with the new auto-start setup.
        if (savedFilesMount && savedFilesMount.Source
            && path.resolve(String(savedFilesMount.Source)) !== path.resolve(maintenanceFilesPath)) {
            migrateLegacyMaintenanceFiles(savedFilesMount.Source, maintenanceFilesPath);
        }

        const upgradeSnapshot = await saveMaintenanceImage(serverUuid, existing.container);
        if (existing.info.State && existing.info.State.Running) {
            try { await existing.container.stop({ t: 5 }); }
            catch (error) {
                if (Number(error && error.statusCode) !== 304 && !/not running|is not running/i.test(String(error && error.message || ''))) {
                    throw new Error('The old maintenance helper was saved as ' + upgradeSnapshot.reference + ', but could not be stopped for upgrade: ' + String(error.message || error));
                }
            }
        }
        try { await existing.container.remove({ force: false, v: false }); }
        catch (error) {
            throw new Error('The old maintenance helper was saved, but could not be safely replaced: ' + String(error.message || error));
        }
    }

    const savedSnapshot = await inspectSavedMaintenanceImage(serverUuid);
    const baseImage = String(serverInfo.Config && serverInfo.Config.Image || '').trim();
    const image = savedSnapshot ? savedSnapshot.reference : baseImage;
    if (!image) throw new Error('The server container has no Docker image configured and no saved maintenance image exists.');
    const networkMode = String(serverInfo.HostConfig && serverInfo.HostConfig.NetworkMode || 'bridge').trim() || 'bridge';
    if (/^(host|container:)/i.test(networkMode)) throw new Error('Maintenance Shell refuses host or shared-container networking for safety.');
    let tunAvailable = false;
    try { tunAvailable = fs.statSync('/dev/net/tun').isCharacterDevice(); } catch (_) { tunAvailable = false; }
    if (!tunAvailable) {
        throw new Error('Full-container Tailscale exit-node routing requires /dev/net/tun on this Wings node. Enable the TUN device on the host before starting Maintenance.');
    }

    const hostConfig = {
        Mounts: [
            { Type: 'bind', Source: serverVolume.Source, Target: '/home/container', ReadOnly: false },
            { Type: 'bind', Source: maintenanceFilesPath, Target: '/mnt/falix-maintenance', ReadOnly: false }
        ],
        NetworkMode: networkMode,
        CapDrop: ['ALL'],
        CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETGID', 'SETUID', 'NET_ADMIN', 'NET_RAW'],
        SecurityOpt: ['no-new-privileges:true'],
        PidsLimit: 128,
        Memory: 536870912,
        MemorySwap: 1073741824,
        RestartPolicy: { Name: 'no' }
    };
    hostConfig.Devices = [{ PathOnHost: '/dev/net/tun', PathInContainer: '/dev/net/tun', CgroupPermissions: 'rwm' }];
    const helper = await docker.createContainer({
        name: maintenanceContainerName(serverUuid),
        Image: image,
        Entrypoint: ['/bin/sh', '-c'],
        Cmd: [maintenanceContainerCommand()],
        User: '0:0',
        WorkingDir: '/home/container',
        Env: ['TERM=xterm-256color', 'COLORTERM=truecolor'],
        Labels: { 'com.falix.terminal.temporary': 'true', 'com.falix.terminal.server_uuid': serverUuid, 'com.falix.terminal.maintenance_version': '4' },
        HostConfig: hostConfig
    });
    try { await helper.start(); }
    catch (error) { try { await helper.remove({ force: true, v: false }); } catch (_) {} throw error; }
    return { container: helper, tunAvailable, reused: false, restoredFromSnapshot: Boolean(savedSnapshot) };
}

async function stopMaintenanceContainer(serverUuid) {
    const existing = await inspectMaintenanceContainer(serverUuid);
    if (!existing) {
        const saved = await inspectSavedMaintenanceImage(serverUuid);
        return { stopped: false, saved: Boolean(saved), image: saved && saved.reference };
    }

    // Commit the entire container writable filesystem before stopping it.
    // Docker excludes bind-mounted server files, which are persisted separately.
    // This captures installed apps, package databases, binaries, tools and libraries.
    const snapshot = await saveMaintenanceImage(serverUuid, existing.container);

    if (existing.info.State && existing.info.State.Running) {
        try { await existing.container.stop({ t: 5 }); }
        catch (error) {
            if (Number(error && error.statusCode) !== 304 && !/not running|is not running/i.test(String(error && error.message || ''))) {
                throw new Error('Maintenance was saved as ' + snapshot.reference + ', but Docker could not stop the container: ' + String(error.message || error));
            }
        }
    }

    // Keep the stopped helper too; the image also allows recovery after rebuild.
    return { stopped: true, saved: true, image: snapshot.reference, imageId: snapshot.imageId, size: snapshot.size };
}

async function openContainerShell(ws, claims) {
    const serverUuid = String(claims.server_uuid).toLowerCase();
    const mode = String(claims.mode);
    let stream = null;
    let idleTimer = null;
    let pingTimer = null;
    let finished = false;
    let exec = null;
    let maintenanceTunAvailable = false;
    let maintenanceRestoredFromSnapshot = false;

    const closeShell = (reason, notify = false) => {
        if (finished) return;
        finished = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (pingTimer) clearInterval(pingTimer);
        activeServers.delete(serverUuid);

        if (notify) sendJson(ws, { type: 'notice', message: reason });
        try {
            if (stream && !stream.destroyed) {
                stream.write(Buffer.from([4]));
                stream.end();
            }
        } catch (_) {
            // The container or exec may already have ended.
        }
        // The maintenance container has its own lifecycle and survives this WebSocket closing.
        if (ws.readyState === WebSocket.OPEN) {
            setTimeout(() => {
                if (ws.readyState === WebSocket.OPEN) ws.close(1000, String(reason || 'Shell closed').slice(0, 120));
            }, notify ? 150 : 0);
        }
    };

    const touch = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => closeShell('Closed after 30 minutes without input.'), IDLE_TIMEOUT_MS);
    };

    try {
        if (mode === 'maintenance-status') {
            const existing = await inspectMaintenanceContainer(serverUuid);
            const running = Boolean(existing && existing.info.State && existing.info.State.Running);
            const savedSnapshot = await inspectSavedMaintenanceImage(serverUuid);
            sendJson(ws, {
                type: 'notice',
                maintenanceRunning: running,
                maintenanceSaved: Boolean(savedSnapshot),
                message: running
                    ? 'Maintenance container is running. Use Save & Stop to save installed applications and system changes.'
                    : savedSnapshot
                        ? 'Maintenance is stopped. Its installed applications and system changes are saved and will be restored on Resume.'
                        : 'No maintenance save exists yet. Use Save & Stop after installing tools or applications.'
            });
            setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'Maintenance status checked'); }, 100);
            return;
        }
        if (mode === 'maintenance-stop') {
            const result = await stopMaintenanceContainer(serverUuid);
            sendJson(ws, {
                type: 'notice',
                maintenanceRunning: false,
                maintenanceSaved: Boolean(result.saved),
                message: result.stopped
                    ? 'Maintenance saved to ' + result.image + ' and stopped. Installed applications, packages, system changes and files in /home/container/maintenance-files are saved for Resume.'
                    : result.saved
                        ? 'Maintenance is already stopped. Its installed applications, packages and system changes are saved in ' + result.image + '.'
                        : 'No maintenance container or saved maintenance image exists.'
            });
            setTimeout(() => { if (ws.readyState === WebSocket.OPEN) ws.close(1000, 'Maintenance stopped'); }, 100);
            return;
        }
        if (activeServers.size >= MAX_SESSIONS) throw new Error('The node has reached its active Shell session limit.');
        if (activeServers.has(serverUuid)) throw new Error('A Shell session is already open for this server.');
        activeServers.add(serverUuid);

        const serverContainer = docker.getContainer(serverUuid);
        const info = await serverContainer.inspect();

        const labels = (info.Config && info.Config.Labels) || {};
        if (labels.Service !== 'Pterodactyl' || labels.ContainerType !== 'server_process') {
            throw new Error('The Docker container could not be verified as this Pterodactyl server.');
        }
        if (String(info.Config && info.Config.Hostname || '').toLowerCase() !== serverUuid) {
            throw new Error('The Docker container identity does not match this server.');
        }
        if (hasUnsafeHostAccess(info)) {
            throw new Error('Shell is disabled for containers using privileged mode, host namespaces, or a Docker socket mount.');
        }

        let targetContainer = serverContainer;
        if (mode === 'maintenance') {
            // The helper shares only /home/container and may run beside the live game container.
            const maintenance = await createMaintenanceContainer(serverUuid, info);
            maintenanceTunAvailable = maintenance.tunAvailable;
            maintenanceRestoredFromSnapshot = Boolean(maintenance.restoredFromSnapshot);
            targetContainer = maintenance.container;
        } else if (!info.State || !info.State.Running) {
            throw new Error('The server is stopped. Use Start maintenance to work on its files.');
        }

        // UID/GID 0 is root inside the selected container only.
        // In maintenance mode only /home/container is shared with the real server.
        exec = await targetContainer.exec({
            Cmd: ['/bin/sh', '-l'],
            AttachStdin: true,
            AttachStdout: true,
            AttachStderr: true,
            Tty: true,
            User: '0:0',
            WorkingDir: mode === 'maintenance' ? '/home/container/maintenance-files' : '/home/container',
            Env: ['TERM=xterm-256color', 'COLORTERM=truecolor']
        });

        stream = await exec.start({ hijack: true, stdin: true, Tty: true });
        touch();
        pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.ping();
        }, 25000);

        if (mode === 'maintenance') {
            sendJson(ws, {
                type: 'notice',
                maintenanceRunning: true,
                message: (info.State && info.State.Running
                    ? 'Persistent maintenance container is running alongside the game server.'
                    : 'Persistent maintenance container is running while the game server remains stopped.')
                    + ' /home/container is shared with the game server. Save your files in /home/container/maintenance-files (also available at /mnt/falix-maintenance); this folder is stored with the server files and survives Stop/Resume or helper rebuilds.'
                    + (maintenanceRestoredFromSnapshot ? ' The previous saved maintenance environment has been restored, including installed apps and packages.' : '')
                    + ' Tailscale runs in kernel TUN mode inside this Maintenance container. After login, set your exit node with tailscale set --exit-node=100.113.45.70; normal outbound traffic from this Maintenance container then follows the exit-node route. The selection is kept in /home/container/maintenance-files/tailscale.state.'
                    + (maintenanceTunAvailable ? ' /dev/net/tun is available in this helper.' : ' Host /dev/net/tun is unavailable.')
            });
        } else {
            sendJson(ws, {
                type: 'notice',
                message: 'Connected to the running server container as root. This is not root access to the Wings node.'
            });
        }

        stream.on('data', chunk => {
            if (!finished && ws.readyState === WebSocket.OPEN) ws.send(chunk, { binary: true });
        });
        stream.on('error', error => {
            console.error('Docker exec stream error for', serverUuid, error.message);
            closeShell('The container Shell stream ended unexpectedly.');
        });
        stream.on('end', () => closeShell('Shell closed. Press Enter to open a new one.', true));

        ws.on('message', (data, isBinary) => {
            if (finished) return;
            touch();

            if (!isBinary) {
                const text = Buffer.from(data).toString('utf8');
                try {
                    const message = JSON.parse(text);
                    if (message && message.type === 'resize') {
                        const cols = Math.max(20, Math.min(300, Number(message.cols) || 100));
                        const rows = Math.max(5, Math.min(100, Number(message.rows) || 30));
                        exec.resize({ w: cols, h: rows }).catch(error => {
                            console.error('Terminal resize failed:', error.message);
                        });
                        return;
                    }
                } catch (_) {
                    // Ordinary terminal input is passed through as-is.
                }
            }

            if (stream && !stream.destroyed) stream.write(Buffer.from(data));
        });

        ws.on('close', () => closeShell('Shell connection closed.'));
        ws.on('error', () => closeShell('Shell connection error.'));
        console.log('Shell opened:', serverUuid, 'user:', String(claims.user_id), 'mode:', mode);
    } catch (error) {
        if (mode !== 'maintenance-stop') activeServers.delete(serverUuid);
        console.error('Unable to open shell for', serverUuid, error.message);
        sendJson(ws, { type: 'error', message: error.message });
        setTimeout(() => {
            if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Unable to open Shell');
        }, 150);
    }
}

const server = https.createServer({
    cert: fs.readFileSync(TLS_CERT),
    key: fs.readFileSync(TLS_KEY)
}, (_request, response) => {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
});

const wss = new WebSocket.Server({ noServer: true, maxPayload: 4096 });

server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'https://terminal.local');

    if (url.pathname !== '/') {
        socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }

    if (request.headers.origin !== PANEL_ORIGIN) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
    }

    try {
        pruneNonces();
        const claims = decodeAndVerifyToken(url.searchParams.get('token'));
        if (usedNonces.has(claims.nonce)) throw new Error('This Shell token has already been used.');
        usedNonces.set(claims.nonce, Number(claims.exp));

        wss.handleUpgrade(request, socket, head, ws => {
            openContainerShell(ws, claims);
        });
    } catch (error) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
    }
});

server.listen(PORT, '0.0.0.0', () => {
    console.log('Falix container terminal listening on HTTPS port', PORT);
});
