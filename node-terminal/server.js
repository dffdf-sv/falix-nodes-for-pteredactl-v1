'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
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
    if (!['live', 'maintenance'].includes(String(claims.mode || ''))) {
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

async function createMaintenanceContainer(serverUuid, serverInfo) {
    const mounts = Array.isArray(serverInfo.Mounts) ? serverInfo.Mounts : [];
    const serverVolume = mounts.find(mount =>
        mount &&
        mount.Type === 'bind' &&
        mount.Destination === '/home/container' &&
        mount.Source &&
        mount.RW === true
    );

    if (!serverVolume) {
        throw new Error('Maintenance Shell needs a writable Pterodactyl /home/container bind mount. This server volume could not be verified.');
    }

    const image = String(serverInfo.Config && serverInfo.Config.Image || '').trim();
    if (!image) throw new Error('The stopped server container has no Docker image configured.');

    const originalHostConfig = serverInfo.HostConfig || {};
    const networkMode = String(originalHostConfig.NetworkMode || 'bridge').trim() || 'bridge';
    if (/^(host|container:)/i.test(networkMode)) {
        throw new Error('Maintenance Shell refuses host or shared-container networking for safety.');
    }

    let tunAvailable = false;
    try {
        tunAvailable = fs.statSync('/dev/net/tun').isCharacterDevice();
    } catch (_) {
        tunAvailable = false;
    }

    const name = 'falix-maint-' + serverUuid.slice(0, 8) + '-' + crypto.randomBytes(6).toString('hex');
    const hostConfig = {
        Mounts: [{
            Type: 'bind',
            Source: serverVolume.Source,
            Target: '/home/container',
            ReadOnly: false
        }],
        NetworkMode: networkMode,
        CapDrop: ['ALL'],
        // Keep root scoped to this container, but allow package managers to
        // drop privileges to _apt and manage files in the temporary rootfs.
        CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETGID', 'SETUID'],
        SecurityOpt: ['no-new-privileges:true'],
        PidsLimit: 128,
        Memory: 536870912,
        MemorySwap: 1073741824,
        RestartPolicy: { Name: 'no' }
    };

    // Optional TUN support is scoped to this helper's own network namespace.
    // NET_ADMIN is deliberately not granted on the Wings host or to the live server.
    if (tunAvailable) {
        hostConfig.CapAdd.push('NET_ADMIN', 'NET_RAW');
        hostConfig.Devices = [{
            PathOnHost: '/dev/net/tun',
            PathInContainer: '/dev/net/tun',
            CgroupPermissions: 'rwm'
        }];
    }

    const helper = await docker.createContainer({
        name,
        Image: image,
        Entrypoint: ['/bin/sh', '-c'],
        Cmd: ['trap "exit 0" TERM INT; while :; do sleep 3600 & wait $!; done'],
        User: '0:0',
        WorkingDir: '/home/container',
        Env: ['TERM=xterm-256color', 'COLORTERM=truecolor'],
        Labels: {
            'com.falix.terminal.temporary': 'true',
            'com.falix.terminal.server_uuid': serverUuid
        },
        HostConfig: hostConfig
    });

    try {
        await helper.start();
    } catch (error) {
        try { await helper.remove({ force: true, v: false }); } catch (_) {}
        throw error;
    }
    return { container: helper, tunAvailable };
}

async function openContainerShell(ws, claims) {
    const serverUuid = String(claims.server_uuid).toLowerCase();
    const mode = String(claims.mode);
    let stream = null;
    let idleTimer = null;
    let pingTimer = null;
    let finished = false;
    let exec = null;
    let maintenanceContainer = null;
    let maintenanceTunAvailable = false;

    const cleanupMaintenanceContainer = async () => {
        if (!maintenanceContainer) return;
        const helper = maintenanceContainer;
        maintenanceContainer = null;
        try {
            await helper.stop({ t: 3 });
        } catch (_) {
            // It may already have stopped.
        }
        try {
            await helper.remove({ force: true, v: false });
        } catch (error) {
            console.error('Could not remove temporary maintenance container:', error.message);
        }
    };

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
        void cleanupMaintenanceContainer();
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
            if (info.State && info.State.Running) {
                throw new Error('Stop the game server first. Maintenance Shell only starts while the normal server container is stopped.');
            }
            const maintenance = await createMaintenanceContainer(serverUuid, info);
            maintenanceContainer = maintenance.container;
            maintenanceTunAvailable = maintenance.tunAvailable;
            targetContainer = maintenanceContainer;
        } else if (!info.State || !info.State.Running) {
            throw new Error('The server is stopped. Use the "Start maintenance container" button to work on its files without starting the game server.');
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
            WorkingDir: '/home/container',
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
                message: maintenanceTunAvailable
                    ? 'Temporary maintenance container started with package-manager permissions. The game server remains stopped. /home/container is writable and persistent; other container changes are temporary. /dev/net/tun is available in this helper.'
                    : 'Temporary maintenance container started with package-manager permissions. The game server remains stopped. /home/container is writable and persistent; other container changes are temporary. Host /dev/net/tun is unavailable.'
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
        activeServers.delete(serverUuid);
        await cleanupMaintenanceContainer();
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
