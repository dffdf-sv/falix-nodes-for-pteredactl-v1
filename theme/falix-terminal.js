(() => {
'use strict';
const TOOLBAR_ID='falix-shell-tabs',PANEL_ID='falix-shell-panel',XTERM_VERSION='5.3.0';
let observer;
const style=document.createElement('style');
style.textContent=[
'.falix-shell-layout{display:flex;flex:1 1 0%;flex-direction:column;min-width:0;max-width:100%}',
'.falix-shell-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;width:100%;box-sizing:border-box;margin:0 0 10px}',
'#'+TOOLBAR_ID+'{display:flex;align-items:center;gap:6px;flex:0 0 auto;border-bottom:1px solid rgba(148,163,184,.18)}',
'#'+TOOLBAR_ID+' button{border:0;background:transparent;color:#94a3b8;padding:9px 15px;border-bottom:2px solid transparent;font-size:13px;font-weight:600;cursor:pointer}',
'#'+TOOLBAR_ID+' button[aria-selected="true"]{color:#f8fafc;border-bottom-color:#3b82f6}',
'.falix-shell-tools{display:flex;align-items:center;justify-content:flex-end;gap:6px;flex:1 1 auto;flex-wrap:wrap}',
'.falix-shell-tools button{background:#263449;color:#e2e8f0;border:1px solid #3a4a61;border-radius:5px;padding:7px 10px;font-size:12px;cursor:pointer}',
'.falix-shell-tools button:hover{background:#33465f}',
'.falix-shell-mode-toggle{display:inline-flex;align-items:center;gap:2px;padding:3px;border:1px solid #3a4a61;border-radius:7px;background:#111827}',
'.falix-shell-mode-toggle button{background:transparent;border:0;border-radius:5px;padding:6px 11px;color:#94a3b8}',
'.falix-shell-mode-toggle button[aria-pressed="true"]{background:#2563eb;color:#fff}',
'.falix-shell-root-badge{display:inline-flex;align-items:center;border:1px solid rgba(34,197,94,.35);border-radius:5px;padding:5px 8px;color:#86efac;font-size:10px;font-weight:800;letter-spacing:.06em;white-space:nowrap}',
'#'+PANEL_ID+'{display:none;background:#080d18;border:1px solid rgba(148,163,184,.2);border-radius:8px;overflow:hidden;min-height:480px}',
'#'+PANEL_ID+' .falix-shell-head{display:flex;align-items:center;min-height:34px;padding:7px 13px;background:#111827;border-bottom:1px solid rgba(148,163,184,.16);color:#cbd5e1;font-size:12px}',
'#'+PANEL_ID+' .falix-shell-status{color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;width:100%}',
'#'+PANEL_ID+' .falix-shell-host{height:440px;padding:10px 12px;box-sizing:border-box}',
'#'+PANEL_ID+' .falix-shell-host .xterm{height:100%}',
'#'+PANEL_ID+' .falix-shell-message{padding:14px;color:#fca5a5;font:13px/1.5 ui-monospace,monospace}',
'@media(max-width:760px){.falix-shell-bar{align-items:flex-start;flex-direction:column}.falix-shell-tools{justify-content:flex-start;width:100%}}',
'@media(max-width:640px){#'+PANEL_ID+' .falix-shell-host{height:360px}.falix-shell-tools button{padding:6px 8px}}'
].join('');
document.head.appendChild(style);

function loadCss(url){return new Promise((resolve,reject)=>{if([...document.querySelectorAll('link[rel="stylesheet"]')].some(l=>l.href===url))return resolve();const l=document.createElement('link');l.rel='stylesheet';l.href=url;l.onload=resolve;l.onerror=()=>reject(new Error('Could not load terminal styles.'));document.head.appendChild(l);});}
function loadScript(url){return new Promise((resolve,reject)=>{const old=[...document.scripts].find(s=>s.src===url);if(old&&old.dataset.loaded==='true')return resolve();if(old){old.addEventListener('load',resolve,{once:true});old.addEventListener('error',()=>reject(new Error('Could not load terminal library.')),{once:true});return;}const s=document.createElement('script');s.src=url;s.async=true;s.onload=()=>{s.dataset.loaded='true';resolve();};s.onerror=()=>reject(new Error('Could not load terminal library from the CDN.'));document.head.appendChild(s);});}
async function loadXterm(){await loadCss('https://cdn.jsdelivr.net/npm/xterm@'+XTERM_VERSION+'/css/xterm.css');await loadScript('https://cdn.jsdelivr.net/npm/xterm@'+XTERM_VERSION+'/lib/xterm.js');await loadScript('https://cdn.jsdelivr.net/npm/xterm-addon-fit@0.8.0/lib/xterm-addon-fit.js');if(!window.Terminal||!window.FitAddon||!window.FitAddon.FitAddon)throw new Error('Terminal components were not found.');}
function xsrfHeaders(){const h={Accept:'application/json','X-Requested-With':'XMLHttpRequest'};const c=document.querySelector('meta[name="csrf-token"]');if(c&&c.content)h['X-CSRF-TOKEN']=c.content;const cookie=document.cookie.split('; ').find(p=>p.startsWith('XSRF-TOKEN='));if(cookie){try{h['X-XSRF-TOKEN']=decodeURIComponent(cookie.substring('XSRF-TOKEN='.length));}catch(_){}}return h;}
function tabButton(label,selected){const b=document.createElement('button');b.type='button';b.textContent=label;b.setAttribute('aria-selected',selected?'true':'false');b.setAttribute('role','tab');return b;}

function attachShellTabs(){
if(!/^\/server\/[a-z0-9]+(?:\/.*)?$/i.test(location.pathname))return;
const term=document.querySelector('.xterm');if(!term)return;
const consoleRoot=term.closest('.relative');if(!consoleRoot||!consoleRoot.parentElement||consoleRoot.parentElement.querySelector('#'+TOOLBAR_ID))return;
const match=location.pathname.match(/\/server\/([a-z0-9]+)/i);if(!match)return;const identifier=match[1];
const toolbar=document.createElement('div');toolbar.id=TOOLBAR_ID;toolbar.setAttribute('role','tablist');
const consoleTab=tabButton('Console',true),shellTab=tabButton('Shell',false);toolbar.append(consoleTab,shellTab);
const shellBar=document.createElement('div');shellBar.className='falix-shell-bar';
const tools=document.createElement('div');tools.className='falix-shell-tools';
const badge=document.createElement('span');badge.className='falix-shell-root-badge';badge.textContent='ROOT · CONTAINER ONLY';badge.title='Root inside this container, not root on the Wings node.';
const modeToggle=document.createElement('div');modeToggle.className='falix-shell-mode-toggle';modeToggle.setAttribute('role','group');modeToggle.setAttribute('aria-label','Shell environment');
const serverModeButton=document.createElement('button');serverModeButton.type='button';serverModeButton.textContent='Server';serverModeButton.setAttribute('aria-pressed','true');serverModeButton.title='Open a root Shell inside the running game server container.';
const maintenanceModeButton=document.createElement('button');maintenanceModeButton.type='button';maintenanceModeButton.textContent='Maintenance';maintenanceModeButton.setAttribute('aria-pressed','false');maintenanceModeButton.title='Open or resume the separate maintenance environment.';
modeToggle.append(serverModeButton,maintenanceModeButton);
const stopButton=document.createElement('button');stopButton.type='button';stopButton.textContent='Save & Stop';stopButton.title='Save installed applications, packages and system changes to a Docker image, then stop maintenance.';
const clearButton=document.createElement('button');clearButton.type='button';clearButton.textContent='Clear';
const closeButton=document.createElement('button');closeButton.type='button';closeButton.textContent='Close Shell';
tools.append(badge,modeToggle,stopButton,clearButton,closeButton);shellBar.append(toolbar,tools);
const panel=document.createElement('section');panel.id=PANEL_ID;panel.setAttribute('role','tabpanel');
const header=document.createElement('div');header.className='falix-shell-head';
const status=document.createElement('div');status.className='falix-shell-status';status.textContent='Shell closed';header.append(status);
const host=document.createElement('div');host.className='falix-shell-host';panel.append(header,host);
const layout=document.createElement('div');layout.className='falix-shell-layout';consoleRoot.parentElement.insertBefore(layout,consoleRoot);layout.append(shellBar,consoleRoot,panel);

let terminalInstance=null,fitAddon=null,socket=null,controlSocket=null,opening=false,currentMode=null,preferredMode='live',maintenanceRunning=false;
function setTab(active){consoleTab.setAttribute('aria-selected',active?'false':'true');shellTab.setAttribute('aria-selected',active?'true':'false');consoleRoot.style.display=active?'none':'';panel.style.display=active?'block':'none';tools.style.display='flex';clearButton.style.display=active?'':'none';closeButton.style.display=active?'':'none';}
function showStatus(message,error){status.textContent=message;status.style.color=error?'#fca5a5':'#94a3b8';}
function setMaintenanceRunning(running){maintenanceRunning=Boolean(running);}
function setPreferredMode(mode){preferredMode=mode;serverModeButton.setAttribute('aria-pressed',mode==='live'?'true':'false');maintenanceModeButton.setAttribute('aria-pressed',mode==='maintenance'?'true':'false');}
function resizeTerminal(){if(fitAddon&&terminalInstance){try{fitAddon.fit();}catch(_){}}}
function disconnectShell(message){
const old=socket;socket=null;currentMode=null;
if(old){old.onclose=null;old.onerror=null;try{old.close(1000,'Shell view detached');}catch(_){}}
if(terminalInstance){terminalInstance.dispose();terminalInstance=null;fitAddon=null;}
window.removeEventListener('resize',resizeTerminal);if(message)showStatus(message,false);
}
async function requestToken(mode){
const response=await fetch('/api/client/falix/terminal/'+encodeURIComponent(identifier)+'/token',{method:'POST',credentials:'same-origin',headers:Object.assign(xsrfHeaders(),{'Content-Type':'application/json'}),body:JSON.stringify({mode})});
let credentials;try{credentials=await response.json();}catch(_){credentials={};}
if(!response.ok)throw new Error(credentials.message||'The panel refused Shell access ('+response.status+').');
if(!credentials.token||!credentials.socket_url)throw new Error('The panel returned incomplete Shell connection details.');
return credentials;
}
async function openShell(mode){
if(opening||socket||terminalInstance)return;opening=true;serverModeButton.disabled=true;maintenanceModeButton.disabled=true;
showStatus(mode==='maintenance'?'Opening persistent maintenance container…':'Authenticating root Shell session…');host.replaceChildren();
try{
await loadXterm();const credentials=await requestToken(mode);
terminalInstance=new window.Terminal({cursorBlink:true,convertEol:true,fontSize:13,fontFamily:'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',theme:{background:'#080d18',foreground:'#dbeafe',cursor:'#60a5fa',selectionBackground:'#1e40af'},scrollback:3000});
fitAddon=new window.FitAddon.FitAddon();terminalInstance.loadAddon(fitAddon);terminalInstance.open(host);fitAddon.fit();
terminalInstance.writeln('\x1b[1;34mFalix Shell\x1b[0m');
terminalInstance.writeln(mode==='maintenance'?'Persistent maintenance container: the game server can remain running.':'Commands run as root inside the running server container.');
terminalInstance.writeln('Root access is confined to the container, not the Wings node.');
terminalInstance.writeln('Maintenance shares /home/container with the game server.\r\n');
terminalInstance.writeln('Saved files folder: /home/container/maintenance-files (also /mnt/falix-maintenance).\r\n');
terminalInstance.writeln('Files there remain available after Stop/Resume and helper rebuilds.\r\n');
terminalInstance.writeln('Switching to Console or closing Shell keeps maintenance running. Save & Stop snapshots installed apps and packages before pausing it.\r\n');
const connection=new WebSocket(credentials.socket_url+'?token='+encodeURIComponent(credentials.token));socket=connection;currentMode=mode;connection.binaryType='arraybuffer';
connection.onopen=()=>{showStatus(mode==='maintenance'?'Maintenance container · persistent · game server may stay online':'Running server container · root · closes after 30 minutes without input');if(terminalInstance)terminalInstance.focus();try{if(fitAddon)fitAddon.fit();}catch(_){}};
connection.onmessage=event=>{
if(socket!==connection||!terminalInstance)return;
if(typeof event.data==='string'){try{const msg=JSON.parse(event.data);if(typeof msg.maintenanceRunning==='boolean')setMaintenanceRunning(msg.maintenanceRunning);if(msg.message){terminalInstance.writeln('\r\n\x1b[33m'+msg.message.replace(/[\x00-\x1f\x7f]/g,'')+'\x1b[0m');showStatus(msg.message,msg.type==='error');}}catch(_){terminalInstance.write(event.data);}}
else terminalInstance.write(new Uint8Array(event.data));
};
connection.onerror=()=>{if(socket===connection)showStatus('Could not connect to the node Shell service. Check port 8090 and its TLS certificate.',true);};
connection.onclose=event=>{
if(socket!==connection)return;socket=null;currentMode=null;
if(terminalInstance){terminalInstance.writeln('\r\n\x1b[90m[Shell connection closed]\x1b[0m');terminalInstance.dispose();terminalInstance=null;fitAddon=null;}
window.removeEventListener('resize',resizeTerminal);
if(mode==='maintenance'&&maintenanceRunning)showStatus('Maintenance is still running. Select Resume maintenance to reconnect.',event.code!==1000);
else showStatus('Shell disconnected (code '+event.code+'). Click Shell to reconnect.',event.code!==1000);
};
terminalInstance.onData(data=>{if(socket===connection&&connection.readyState===WebSocket.OPEN)connection.send(data);});
terminalInstance.onResize(size=>{if(socket===connection&&connection.readyState===WebSocket.OPEN)connection.send(JSON.stringify({type:'resize',cols:size.cols,rows:size.rows}));});
window.addEventListener('resize',resizeTerminal);
}catch(error){host.replaceChildren();const msg=document.createElement('div');msg.className='falix-shell-message';msg.textContent=error&&error.message?error.message:'Unable to open Shell.';host.appendChild(msg);showStatus(msg.textContent,true);}
finally{opening=false;serverModeButton.disabled=false;maintenanceModeButton.disabled=false;}
}
async function refreshMaintenanceStatus(){
try{
const credentials=await requestToken('maintenance-status');
const connection=new WebSocket(credentials.socket_url+'?token='+encodeURIComponent(credentials.token));
connection.onmessage=event=>{if(typeof event.data!=='string')return;try{const msg=JSON.parse(event.data);if(typeof msg.maintenanceRunning==='boolean')setMaintenanceRunning(msg.maintenanceRunning);if(msg.message)showStatus(msg.message,false);}catch(_){}};
connection.onerror=()=>{};
}catch(_){}
}
async function stopMaintenance(){
if(controlSocket)return;stopButton.disabled=true;
if(currentMode==='maintenance'){disconnectShell('Stopping maintenance container…');host.replaceChildren();}
try{
const credentials=await requestToken('maintenance-stop');const connection=new WebSocket(credentials.socket_url+'?token='+encodeURIComponent(credentials.token));controlSocket=connection;let gotResult=false;
connection.onmessage=event=>{if(typeof event.data!=='string')return;try{const msg=JSON.parse(event.data);if(msg.type==='error')gotResult=true;if(typeof msg.maintenanceRunning==='boolean'){setMaintenanceRunning(msg.maintenanceRunning);gotResult=true;}if(msg.message)showStatus(msg.message,msg.type==='error');}catch(_){}};
connection.onerror=()=>showStatus('Could not send the maintenance stop request to the node.',true);
connection.onclose=()=>{if(controlSocket===connection)controlSocket=null;stopButton.disabled=false;if(!gotResult)showStatus('No stop confirmation was received from the node.',true);};
showStatus('Saving installed apps and packages, then stopping maintenance…');
}catch(error){stopButton.disabled=false;showStatus(error&&error.message?error.message:'Could not stop maintenance.',true);}
}
setPreferredMode('live');
setTab(false);
refreshMaintenanceStatus();
consoleTab.addEventListener('click',()=>{setTab(false);disconnectShell(maintenanceRunning?'Console selected. The maintenance container is still running in the background.':'Shell closed');});
shellTab.addEventListener('click',()=>{setTab(true);openShell(preferredMode);});
async function switchShellMode(mode){
setPreferredMode(mode);setTab(true);
if(opening)return;
if(currentMode===mode&&socket&&socket.readyState===WebSocket.OPEN){terminalInstance&&terminalInstance.focus();return;}
const hadConnection=Boolean(socket||terminalInstance);disconnectShell('Switching to '+(mode==='live'?'Server':'Maintenance')+' Shell…');
if(hadConnection)await new Promise(resolve=>setTimeout(resolve,200));
openShell(mode);
}
serverModeButton.addEventListener('click',()=>switchShellMode('live'));
maintenanceModeButton.addEventListener('click',()=>switchShellMode('maintenance'));
stopButton.addEventListener('click',stopMaintenance);
clearButton.addEventListener('click',()=>{if(terminalInstance)terminalInstance.clear();});
closeButton.addEventListener('click',()=>{disconnectShell(maintenanceRunning?'Shell closed. The maintenance container remains running; use Stop maintenance to pause it.':'Shell closed');host.replaceChildren();});
const cleanupTimer=window.setInterval(()=>{if(!shellBar.isConnected){disconnectShell('Shell view detached');if(controlSocket){try{controlSocket.close();}catch(_){}controlSocket=null;}window.clearInterval(cleanupTimer);}},1000);
}
const start=()=>{attachShellTabs();if(!observer&&document.body){observer=new MutationObserver(()=>attachShellTabs());observer.observe(document.body,{childList:true,subtree:true});}};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start();
})();