(() => {
    'use strict';

    const TOOLBAR_ID = 'falix-shell-tabs';
    const PANEL_ID = 'falix-shell-panel';
    const XTERM_VERSION = '5.3.0';
    let observer;
    let currentShell = null;

    const style = document.createElement('style');
    style.textContent = `
        .falix-shell-layout{display:flex;flex:1 1 0%;flex-direction:column;min-width:0;max-width:100%}
        #${TOOLBAR_ID}{display:flex;align-items:center;gap:6px;width:100%;box-sizing:border-box;margin:0 0 10px 0;border-bottom:1px solid rgba(148,163,184,.18)}
        #${TOOLBAR_ID} button{border:0;background:transparent;color:#94a3b8;padding:9px 15px;border-bottom:2px solid transparent;font-size:13px;font-weight:600;cursor:pointer}
        #${TOOLBAR_ID} button[aria-selected="true"]{color:#f8fafc;border-bottom-color:#3b82f6}
        #${PANEL_ID}{display:none;background:#080d18;border:1px solid rgba(148,163,184,.2);border-radius:8px;overflow:hidden;min-height:480px}
        #${PANEL_ID} .falix-shell-head{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 13px;background:#111827;border-bottom:1px solid rgba(148,163,184,.16);color:#cbd5e1;font-size:12px}
        #${PANEL_ID} .falix-shell-actions{display:flex;gap:7px;align-items:center;flex-wrap:wrap}
        #${PANEL_ID} .falix-shell-root-badge{display:inline-flex;align-items:center;border:1px solid rgba(34,197,94,.35);border-radius:5px;padding:4px 8px;color:#86efac;font-size:10px;font-weight:800;letter-spacing:.06em}
        #${PANEL_ID} .falix-shell-actions button{background:#263449;color:#e2e8f0;border:1px solid #3a4a61;border-radius:5px;padding:5px 10px;font-size:12px;cursor:pointer}
        #${PANEL_ID} .falix-shell-actions button:hover{background:#33465f}
        #${PANEL_ID} .falix-shell-status{color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        #${PANEL_ID} .falix-shell-host{height:440px;padding:10px 12px;box-sizing:border-box}
        #${PANEL_ID} .falix-shell-host .xterm{height:100%}
        #${PANEL_ID} .falix-shell-message{padding:14px;color:#fca5a5;font:13px/1.5 ui-monospace,monospace}
        @media(max-width:640px){#${PANEL_ID} .falix-shell-head{align-items:flex-start;flex-direction:column}#${PANEL_ID} .falix-shell-host{height:360px}}
    `;
    document.head.appendChild(style);

    function loadCss(url) {
        return new Promise((resolve, reject) => {
            if ([...document.querySelectorAll('link[rel="stylesheet"]')].some(link => link.href === url)) {
                resolve();
                return;
            }
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = url;
            link.onload = resolve;
            link.onerror = () => reject(new Error('Could not load terminal styles.'));
            document.head.appendChild(link);
        });
    }

    function loadScript(url) {
        return new Promise((resolve, reject) => {
            const existing = [...document.scripts].find(script => script.src === url);
            if (existing && existing.dataset.loaded === 'true') {
                resolve();
                return;
            }
            if (existing) {
                existing.addEventListener('load', resolve, { once: true });
                existing.addEventListener('error', () => reject(new Error('Could not load terminal library.')), { once: true });
                return;
            }
            const script = document.createElement('script');
            script.src = url;
            script.async = true;
            script.onload = () => {
                script.dataset.loaded = 'true';
                resolve();
            };
            script.onerror = () => reject(new Error('Could not load terminal library from the CDN.'));
            document.head.appendChild(script);
        });
    }

    async function loadXterm() {
        await loadCss('https://cdn.jsdelivr.net/npm/xterm@' + XTERM_VERSION + '/css/xterm.css');
        await loadScript('https://cdn.jsdelivr.net/npm/xterm@' + XTERM_VERSION + '/lib/xterm.js');
        await loadScript('https://cdn.jsdelivr.net/npm/xterm-addon-fit@0.8.0/lib/xterm-addon-fit.js');
        if (!window.Terminal || !window.FitAddon || !window.FitAddon.FitAddon) {
            throw new Error('The terminal libraries loaded, but the terminal components were not found.');
        }
    }

    function xsrfHeaders() {
        const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
        const csrf = document.querySelector('meta[name="csrf-token"]');
        if (csrf && csrf.content) headers['X-CSRF-TOKEN'] = csrf.content;
        const cookie = document.cookie.split('; ').find(part => part.startsWith('XSRF-TOKEN='));
        if (cookie) {
            try { headers['X-XSRF-TOKEN'] = decodeURIComponent(cookie.substring('XSRF-TOKEN='.length)); } catch (_) {}
        }
        return headers;
    }

    function createButton(label, selected) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.setAttribute('aria-selected', selected ? 'true' : 'false');
        return button;
    }

    function attachShellTabs() {
        if (!/^\/server\/[a-z0-9]+(?:\/.*)?$/i.test(location.pathname)) return;
        const terminal = document.querySelector('.xterm');
        if (!terminal) return;

        const consoleRoot = terminal.closest('.relative');
        if (!consoleRoot || !consoleRoot.parentElement) return;
        if (consoleRoot.parentElement.querySelector('#' + TOOLBAR_ID)) return;

        const identifierMatch = location.pathname.match(/\/server\/([a-z0-9]+)/i);
        if (!identifierMatch) return;
        const identifier = identifierMatch[1];

        const toolbar = document.createElement('div');
        toolbar.id = TOOLBAR_ID;
        toolbar.setAttribute('role', 'tablist');
        const consoleTab = createButton('Console', true);
        const shellTab = createButton('Shell', false);
        consoleTab.setAttribute('role', 'tab');
        shellTab.setAttribute('role', 'tab');
        toolbar.append(consoleTab, shellTab);

        const panel = document.createElement('section');
        panel.id = PANEL_ID;
        panel.setAttribute('role', 'tabpanel');

        const header = document.createElement('div');
        header.className = 'falix-shell-head';
        const status = document.createElement('div');
        status.className = 'falix-shell-status';
        status.textContent = 'Shell closed';
        const actions = document.createElement('div');
        actions.className = 'falix-shell-actions';
        const rootBadge = document.createElement('span');
        rootBadge.className = 'falix-shell-root-badge';
        rootBadge.textContent = 'ROOT / SUDO · CONTAINER ONLY';
        rootBadge.title = 'Root inside this server container; not root on the Wings node.';
        const maintenanceButton = document.createElement('button');
        maintenanceButton.type = 'button';
        maintenanceButton.textContent = 'Start maintenance container';
        maintenanceButton.title = 'Start a temporary root container for this server’s files without starting the game server.';
        const clearButton = document.createElement('button');
        clearButton.type = 'button';
        clearButton.textContent = 'Clear';
        const closeButton = document.createElement('button');
        closeButton.type = 'button';
        closeButton.textContent = 'Close Shell';
        actions.append(rootBadge, maintenanceButton, clearButton, closeButton);
        header.append(status, actions);

        const host = document.createElement('div');
        host.className = 'falix-shell-host';
        panel.append(header, host);

        // Keep the tabs and console in one layout item. Inserting the tabs as a
        // sibling of the console breaks Pterodactyl's responsive grid and can
        // place them in a narrow column below/alongside the terminal.
        const layout = document.createElement('div');
        layout.className = 'falix-shell-layout';
        consoleRoot.parentElement.insertBefore(layout, consoleRoot);
        layout.append(toolbar, consoleRoot, panel);

        let terminalInstance = null;
        let fitAddon = null;
        let socket = null;
        let opening = false;

        function setTab(shellActive) {
            consoleTab.setAttribute('aria-selected', shellActive ? 'false' : 'true');
            shellTab.setAttribute('aria-selected', shellActive ? 'true' : 'false');
            consoleRoot.style.display = shellActive ? 'none' : '';
            panel.style.display = shellActive ? 'block' : 'none';
        }

        function showStatus(message, error = false) {
            status.textContent = message;
            status.style.color = error ? '#fca5a5' : '#94a3b8';
        }

        function teardown(message) {
            if (socket) {
                const oldSocket = socket;
                socket = null;
                if (oldSocket.readyState === WebSocket.OPEN || oldSocket.readyState === WebSocket.CONNECTING) oldSocket.close();
            }
            if (terminalInstance) {
                terminalInstance.dispose();
                terminalInstance = null;
                fitAddon = null;
            }
            if (message) showStatus(message);
        }

        async function openShell(mode = 'live') {
            if (opening || socket || terminalInstance) return;
            opening = true;
            clearButton.disabled = true;
            maintenanceButton.disabled = true;
            showStatus(mode === 'maintenance' ? 'Starting isolated maintenance container…' : 'Authenticating root Shell session…');
            host.replaceChildren();

            try {
                await loadXterm();
                const response = await fetch('/api/client/falix/terminal/' + encodeURIComponent(identifier) + '/token', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: Object.assign(xsrfHeaders(), { 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ mode })
                });
                let credentials;
                try { credentials = await response.json(); } catch (_) { credentials = {}; }
                if (!response.ok) throw new Error(credentials.message || 'The panel refused Shell access (' + response.status + ').');
                if (!credentials.token || !credentials.socket_url) throw new Error('The panel returned incomplete Shell connection details.');

                terminalInstance = new window.Terminal({
                    cursorBlink: true,
                    convertEol: true,
                    fontSize: 13,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    theme: {
                        background: '#080d18',
                        foreground: '#dbeafe',
                        cursor: '#60a5fa',
                        selectionBackground: '#1e40af'
                    },
                    scrollback: 3000
                });
                fitAddon = new window.FitAddon.FitAddon();
                terminalInstance.loadAddon(fitAddon);
                terminalInstance.open(host);
                fitAddon.fit();
                terminalInstance.writeln('\x1b[1;34mFalix Shell\x1b[0m');
                terminalInstance.writeln(mode === 'maintenance'
                    ? 'A temporary maintenance container is being started; the game server stays stopped.'
                    : 'Commands run as root inside this running server container.');
                terminalInstance.writeln('Root access is confined to the container, not the Wings node.');
                terminalInstance.writeln('Persistent server files are under /home/container.\r\n');
                terminalInstance.writeln('Type exit or use Close Shell to end this session.\r\n');

                socket = new WebSocket(credentials.socket_url + '?token=' + encodeURIComponent(credentials.token));
                socket.binaryType = 'arraybuffer';

                socket.onopen = () => {
                    showStatus(mode === 'maintenance'
                        ? 'Maintenance container · root · game server remains stopped'
                        : 'Running server container · root · closes after 30 minutes without input');
                    clearButton.disabled = false;
                    terminalInstance.focus();
                    try { fitAddon.fit(); } catch (_) {}
                };
                socket.onmessage = event => {
                    if (!terminalInstance) return;
                    if (typeof event.data === 'string') {
                        try {
                            const message = JSON.parse(event.data);
                            if (message.message) {
                                terminalInstance.writeln('\r\n\x1b[33m' + message.message.replace(/[\x00-\x1f\x7f]/g, '') + '\x1b[0m');
                                showStatus(message.message, message.type === 'error');
                            }
                        } catch (_) {
                            terminalInstance.write(event.data);
                        }
                    } else {
                        terminalInstance.write(new Uint8Array(event.data));
                    }
                };
                socket.onerror = () => showStatus('Could not connect to the node Shell service. Check port 8090 and its TLS certificate.', true);
                socket.onclose = event => {
                    if (terminalInstance) {
                        terminalInstance.writeln('\\r\\n\\x1b[90m[Shell connection closed]\\x1b[0m');
                        terminalInstance.dispose();
                        terminalInstance = null;
                        fitAddon = null;
                    }
                    socket = null;
                    window.removeEventListener('resize', resizeTerminal);
                    const detail = event.reason ? ' · ' + event.reason : '';
                    showStatus('Shell disconnected (code ' + event.code + ')' + detail + '. Click Shell to reconnect.', event.code !== 1000);
                };

                terminalInstance.onData(data => {
                    if (socket && socket.readyState === WebSocket.OPEN) socket.send(data);
                });
                terminalInstance.onResize(size => {
                    if (socket && socket.readyState === WebSocket.OPEN) {
                        socket.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
                    }
                });
                window.addEventListener('resize', resizeTerminal);
            } catch (error) {
                host.replaceChildren();
                const message = document.createElement('div');
                message.className = 'falix-shell-message';
                message.textContent = error && error.message ? error.message : 'Unable to open the Shell.';
                host.appendChild(message);
                showStatus(message.textContent, true);
            } finally {
                opening = false;
                maintenanceButton.disabled = false;
            }
        }

        function resizeTerminal() {
            if (fitAddon && terminalInstance) {
                try { fitAddon.fit(); } catch (_) {}
            }
        }

        consoleTab.addEventListener('click', () => {
            setTab(false);
            teardown('Shell closed');
            window.removeEventListener('resize', resizeTerminal);
        });
        shellTab.addEventListener('click', () => {
            setTab(true);
            openShell('live');
        });
        maintenanceButton.addEventListener('click', () => {
            setTab(true);
            openShell('maintenance');
        });
        clearButton.addEventListener('click', () => {
            if (terminalInstance) terminalInstance.clear();
        });
        closeButton.addEventListener('click', () => {
            teardown('Shell closed');
            host.replaceChildren();
            window.removeEventListener('resize', resizeTerminal);
        });

        // End the remote shell if the user navigates to another server page.
        const cleanupTimer = window.setInterval(() => {
            if (!toolbar.isConnected) {
                teardown('Shell closed');
                window.removeEventListener('resize', resizeTerminal);
                window.clearInterval(cleanupTimer);
            }
        }, 1000);
    }

    const start = () => {
        attachShellTabs();
        if (!observer && document.body) {
            observer = new MutationObserver(() => attachShellTabs());
            observer.observe(document.body, { childList: true, subtree: true });
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
        start();
    }
})();
