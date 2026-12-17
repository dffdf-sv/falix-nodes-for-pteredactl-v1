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

function isRootIdentity(value) {
    const identity = String(value || '').trim().toLowerCase();
    return identity === 'root' || (/^\d+$/.test(identity) && Number(identity) === 0);
}

function isRootContainerUser(value) {
    const parts = String(value || '').trim().split(':');
    if (!parts[0] || isRootIdentity(parts[0])) return true;
    return parts.length > 1 && isRootIdentity(parts[1]);
}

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
    return claims;
}

function pruneNonces() {
    const now = Math.floor(Date.now() / 1000);
    for (const [nonce, expires] of usedNonces.entries()) {
        if (expires < now) usedNonces.delete(nonce);
    }
}

async function openContainerShell(ws, claims) {
    const serverUuid = String(claims.server_uuid).toLowerCase();
    let stream = null;
    let idleTimer = null;
    let pingTimer = null;
    let finished = false;
    let exec = null;

    const closeShell = (reason, notify = false) => {
        if (finished) return;
        finished = true;
        if (idleTimer) clearTimeout(idleTimer);
        if (pingTimer) clearInterval(pingTimer);
        activeServers.delete(serverUuid);

        if (notify) sendJson(ws, { type: 'notice', message: reason });
        // Ctrl-D asks the interactive shell to exit before the Docker attach is closed.
        try {
            if (stream && !stream.destroyed) {
                stream.write(Buffer.from([4]));
                stream.end();
            }
        } catch (_) {
            // The container or exec may already have ended.
        }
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

        const container = docker.getContainer(serverUuid);
        const info = await container.inspect();

        if (!info || !info.State || !info.State.Running) {
            throw new Error('Start the server before opening its Shell. The container is not running.');
        }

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

        const containerUser = String(info.Config && info.Config.User || '').trim();
        if (isRootContainerUser(containerUser)) {
            throw new Error('Shell access is disabled because this container does not declare a non-root user and group.');
        }

        exec = await container.exec({
            Cmd: ['/bin/sh', '-l'],
            AttachStdin: true,
            AttachStdout: true,
            AttachStderr: true,
            Tty: true,
            User: containerUser,
            WorkingDir: '/home/container',
            Env: ['TERM=xterm-256color', 'COLORTERM=truecolor']
        });

        stream = await exec.start({ hijack: true, stdin: true, Tty: true });
        touch();
        pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.ping();
        }, 25000);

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
        console.log('Shell opened:', serverUuid, 'user:', String(claims.user_id));
    } catch (error) {
        activeServers.delete(serverUuid);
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
