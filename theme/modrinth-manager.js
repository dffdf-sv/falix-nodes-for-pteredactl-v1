(() => {
'use strict';
if (window.__falixModrinthManager) return;
window.__falixModrinthManager = true;
const API='/api/client/falix/modrinth', MAX=100*1024*1024;
const getServer=()=>{const m=location.pathname.match(/\/server\/([a-z0-9]+)(?:\/|$)/i);return m?m[1]:null;};
const css = ':host{all:initial;color-scheme:dark;font-family:Inter,system-ui,sans-serif}*{box-sizing:border-box}.launcher{position:fixed;right:22px;bottom:22px;z-index:99990;border:0;border-radius:999px;padding:13px 19px;color:white;background:linear-gradient(135deg,#3987f6,#2563eb);font:700 14px inherit;box-shadow:0 10px 32px #0008;cursor:pointer}.shade{position:fixed;inset:0;z-index:99991;display:none;align-items:stretch;justify-content:stretch;padding:0;background:#080d18}.shade.open{display:flex}.panel{width:100%;height:100%;max-height:100vh;overflow:auto;border:0;border-radius:0;background:#0c1524;color:#e8eef8;box-shadow:none}.head{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:20px 24px;background:#0c1524ee;border-bottom:1px solid #26354a}.brand{display:flex;align-items:center;gap:12px;font-size:19px;font-weight:800}.logo{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;background:#1b3d68;color:#8fc4ff;font-weight:900}.close{border:0;color:#aebdd0;background:transparent;font-size:25px;cursor:pointer}.body{padding:22px 24px 26px}.intro{margin:0 0 18px;color:#9fb0c6;font-size:13px;line-height:1.55}.filters{display:grid;grid-template-columns:190px minmax(180px,1fr) 150px 170px auto;gap:10px}input,select{width:100%;min-width:0;padding:11px 12px;color:#e8eef8;background:#101e31;border:1px solid #30435d;border-radius:9px;font:inherit;outline:none}input:focus,select:focus{border-color:#3987f6;box-shadow:0 0 0 3px #3987f633}button.action{border:0;border-radius:9px;padding:10px 15px;color:white;background:#347ff0;font:700 13px inherit;cursor:pointer}button.action:disabled{opacity:.5;cursor:wait}.results{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:18px}.project{display:flex;gap:13px;min-width:0;padding:14px;border:1px solid #26384f;border-radius:12px;background:#111e30}.icon{width:54px;height:54px;flex:0 0 54px;border-radius:10px;object-fit:cover;background:#1c2a3e}.info{min-width:0;flex:1}.name{color:#f3f7ff;font-size:14px;font-weight:750}.meta{margin-top:4px;color:#91a4bc;font-size:11px}.desc{margin:7px 0 10px;color:#b5c3d5;font-size:12px;line-height:1.45}.project .action{padding:7px 11px}.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:20px 0 10px}.section{font-size:14px;font-weight:750}.muted{color:#91a4bc;font-size:12px}.versions{display:grid;grid-template-columns:1fr auto;gap:10px;margin-top:14px;padding:14px;border:1px solid #2b405b;border-radius:12px;background:#101d2e}.versions select{grid-column:1/-1}.status{margin-top:14px;padding:11px 13px;border:1px solid #29415e;border-radius:9px;color:#c7d7ea;background:#10233a;font-size:12px;line-height:1.5;white-space:pre-wrap}.status.error{border-color:#713b48;color:#ffc5cc;background:#321923}.status.good{border-color:#24634e;color:#b4f2d5;background:#102d25}.empty{grid-column:1/-1;padding:28px;text-align:center;color:#91a4bc;border:1px dashed #30435d;border-radius:12px;font-size:13px}.disclaimer{margin-top:18px;color:#71849d;font-size:11px;line-height:1.5}@media(max-width:700px){.filters{grid-template-columns:1fr 1fr}.filters #server{grid-column:1/-1}.filters input:first-child{grid-column:1/-1}.results{grid-template-columns:1fr}.body{padding:16px}.head{padding:16px}.shade{padding:8px}}';
const host=document.createElement('div');host.id='falix-modrinth-manager';const root=host.attachShadow({mode:'open'});
root.innerHTML='<style>'+css+'</style><button class="launcher" type="button">⬡ Modrinth Mods</button><div class="shade" role="dialog" aria-modal="true" aria-label="Modrinth mod manager"><section class="panel"><header class="head"><div class="brand"><span class="logo">M</span><span>Modrinth Mod Manager</span></div><button class="close" aria-label="Close">×</button></header><div class="body"><p class="intro">Browse Modrinth and install compatible Minecraft Java mods directly into a selected server’s <b>/mods</b> folder. Select a server, Minecraft version and loader first.</p><div class="filters"><select id="server" aria-label="Select server"><option value="">Loading servers…</option></select><input id="query" type="search" placeholder="Search mods, e.g. Sodium" maxlength="100"><select id="loader"><option value="fabric">Fabric</option><option value="forge">Forge</option><option value="neoforge">NeoForge</option><option value="quilt">Quilt</option></select><select id="game" aria-label="Minecraft version"><option value="">Loading versions…</option></select><button class="action" id="search">Search</button></div><div class="toolbar"><span class="section">Modrinth projects</span><span class="muted" id="count"></span></div><div class="results" id="results"><div class="empty">Search for a mod to get started.</div></div><div id="version-area"></div><div id="status" aria-live="polite"></div><p class="disclaimer">Only install mods from authors you trust. This uses the official Modrinth API and your existing Panel permissions. It does not restart the server. Back up important server data first.</p></div></section></div>';
const $=s=>root.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function message(t,type){$('#status').innerHTML=t?'<div class="status '+(type||'')+'">'+esc(t)+'</div>':'';}
function panelRequest(path,opts){opts=opts||{};const csrf=decodeURIComponent(document.cookie.split('; ').find(x=>x.startsWith('XSRF-TOKEN='))?.split('=').slice(1).join('=')||'');return fetch(path,{credentials:'same-origin',...opts,headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest','X-XSRF-TOKEN':csrf,...(opts.headers||{})}}).then(async r=>{if(!r.ok){let d='';try{let j=await r.json();d=j.errors?.[0]?.detail||j.message||'';}catch(e){}throw new Error(d||'Panel request failed ('+r.status+'). Check your server permissions and sign-in.');}return r.status===204?null:r.json();});}
function open(){ $('.shade').classList.add('open');loadServers();}function close(){
 $('.shade').classList.remove('open');
 const url=new URL(location.href);
 if(url.searchParams.has('modrinth')){url.searchParams.delete('modrinth');history.replaceState(history.state,'',url.pathname+url.search+url.hash);}
}
async function searchMods(){
 const query=$('#query').value.trim(),game=$('#game').value.trim();
 if(!game||!/^[0-9A-Za-z._-]{1,20}$/.test(game)){message('Enter a valid Minecraft version, for example 1.21.1.','error');return;}
 $('#search').disabled=true;$('#count').textContent='Searching…';$('#results').innerHTML='<div class="empty">Searching Modrinth…</div>';$('#version-area').innerHTML='';message('');
 try{
  const p=new URLSearchParams({query,limit:'20',facets:JSON.stringify([['project_type:mod']]),index:'relevance'});
  const r=await fetch(API+'/search?'+p,{credentials:'same-origin',headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'}});if(!r.ok){const detail=await r.text().catch(()=> '');throw new Error('Modrinth search failed ('+r.status+'). '+(detail.slice(0,180)||'Check that the panel can reach api.modrinth.com.'));}
  const data=await r.json(),projects=(data.hits||[]).filter(x=>x.server_side!=='unsupported');
  $('#count').textContent=projects.length+' results';
  if(!projects.length){$('#results').innerHTML='<div class="empty">No server-compatible mods found. Try another search or check your version and loader.</div>';return;}
  $('#results').innerHTML=projects.map((x,i)=>'<article class="project"><img class="icon" src="'+esc(x.icon_url||'')+'" alt="" loading="lazy"><div class="info"><div class="name">'+esc(x.title)+'</div><div class="meta">by '+esc(x.author||'Unknown')+' · '+Number(x.downloads||0).toLocaleString()+' downloads</div><p class="desc">'+esc(x.description||'No description available.')+'</p><button class="action choose" data-index="'+i+'">View versions</button></div></article>').join('');
  $('#results').querySelectorAll('.choose').forEach(b=>b.addEventListener('click',()=>loadVersions(projects[Number(b.dataset.index)],$('#loader').value,game)));
 }catch(e){$('#results').innerHTML='<div class="empty">Could not load mods.</div>';message(e.message,'error');}finally{$('#search').disabled=false;}
}
let versions=[];
async function loadVersions(project,loader,game){
 $('#version-area').innerHTML='<div class="status">Loading compatible versions…</div>';message('');
 try{
  const p=new URLSearchParams({loaders:JSON.stringify([loader]),game_versions:JSON.stringify([game])});
  const r=await fetch(API+'/project/'+encodeURIComponent(project.project_id)+'/version?'+p,{credentials:'same-origin',headers:{Accept:'application/json','X-Requested-With':'XMLHttpRequest'}});if(!r.ok){const detail=await r.text().catch(()=> '');throw new Error('Modrinth versions request failed ('+r.status+'). '+detail.slice(0,180));}
  versions=(await r.json()).filter(v=>Array.isArray(v.files)&&v.files.some(f=>f.primary||f.filename?.toLowerCase().endsWith('.jar')));
  if(!versions.length)throw new Error('No matching versions were found for this loader and Minecraft version.');
  $('#version-area').innerHTML='<div class="versions"><div><div class="section">'+esc(project.title)+'</div><div class="muted">Choose a compatible release</div></div><button class="action" id="install">Install selected</button><select id="version">'+versions.map((v,i)=>'<option value="'+i+'">'+esc(v.version_number)+' · '+esc(v.name||v.version_type||'Release')+'</option>').join('')+'</select></div>';
  $('#install').addEventListener('click',installSelected);
 }catch(e){$('#version-area').innerHTML='';message(e.message,'error');}
}
async function ensureMods(id){
 const root=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/list?directory=%2F');
 const hasMods=(root.data||[]).some(x=>x.attributes?.name==='mods'&&!x.attributes?.is_file);
 if(!hasMods) await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/create-folder',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({root:'/',name:'mods'})});
}
async function installSelected(){
 const id=$('#server').value||getServer(),v=versions[Number($('#version').value)];
 if(!id){message('Open a server page before installing a mod.','error');return;}
 if(!v)return;
 const file=v.files.find(f=>f.primary&&f.filename?.toLowerCase().endsWith('.jar'))||v.files.find(f=>f.filename?.toLowerCase().endsWith('.jar'));
 if(!file||!file.filename?.toLowerCase().endsWith('.jar')){message('This release does not contain a JAR file.','error');return;}
 if(!/^https:\/\/cdn\.modrinth\.com\//i.test(file.url)){message('Modrinth returned an unexpected download address. Installation stopped.','error');return;}
 if(file.size&&file.size>MAX){message('This mod is larger than the 100 MB safety limit.','error');return;}
 const button=$('#install');button.disabled=true;button.textContent='Installing…';message('Checking server access and preparing /mods…');
 try{
  await ensureMods(id);
  const list=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/list?directory=%2Fmods');
  if((list.data||[]).some(x=>x.attributes?.name===file.filename))throw new Error('A file named '+file.filename+' already exists in /mods. Remove or rename it before installing this version.');
  message('Asking the server node to download the mod directly from Modrinth…');
  await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/pull',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:file.url,directory:'/mods',filename:file.filename})});
  message(file.filename+' download was sent to the server. Check File Manager → mods; restart the server when ready.','good');
  button.textContent='Sent to server';
 }catch(e){message(e.message||'Installation failed. Check that the server is online and that you have file-create permission.','error');button.disabled=false;button.textContent='Try again';}
}
async function loadServers(){
 const select=$('#server');
 if(select.dataset.loaded==='yes')return;
 select.innerHTML='<option value="">Loading servers…</option>';
 try{
  const result=await panelRequest('/api/client');
  const servers=(result.data||[]).map(x=>x.attributes||{}).filter(x=>x.identifier);
  if(!servers.length){select.innerHTML='<option value="">No accessible servers found</option>';return;}
  const current=getServer();
  select.innerHTML=servers.map(s=>'<option value="'+esc(s.identifier)+'">'+esc(s.name||s.identifier)+'</option>').join('');
  if(current&&servers.some(s=>s.identifier===current))select.value=current;
  select.dataset.loaded='yes';
 }catch(e){select.innerHTML='<option value="">Could not load servers</option>';message('Could not load your server list: '+e.message,'error');}
}


const MC_MANIFEST_URL='https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const MC_VERSION_KEYS=['MINECRAFT_VERSION','MC_VERSION','MINECRAFTVERSION'];
let falixVersionList=[];
let falixVersionControl=null;
let falixVersionLoading=false;
function versionStatus(text,type){
 if(!falixVersionControl)return;
 falixVersionControl.status.textContent=text||'';
 falixVersionControl.status.dataset.type=type||'';
 falixVersionControl.status.style.display=text?'block':'none';
 falixVersionControl.status.style.color=type==='error'?'#ffb9c0':type==='good'?'#9ce8c4':'#91a4bc';
}
function addConsoleVersionControl(){
 const commandInput=document.querySelector('#app input[placeholder="Type a command..."]');
 if(!commandInput||!commandInput.parentElement)return;
 const bar=commandInput.parentElement;
 if(bar.querySelector('[data-falix-game-version]'))return;
 const wrap=document.createElement('div');
 wrap.dataset.falixGameVersion='1';
 wrap.style.cssText='display:flex;align-items:center;gap:7px;flex:0 0 auto;margin-left:8px;padding-right:8px;max-width:48%';
 const select=document.createElement('select');
 select.setAttribute('aria-label','Minecraft game version');
 select.style.cssText='width:132px;max-width:100%;height:36px;padding:0 8px;border:1px solid #30435d;border-radius:8px;background:#101e31;color:#e8eef8;font-size:12px';
 select.innerHTML='<option value="">Game version</option>';
 const button=document.createElement('button');
 button.type='button';button.textContent='Change';
 button.style.cssText='height:36px;padding:0 12px;border:0;border-radius:8px;background:#347ff0;color:white;font-size:12px;font-weight:700;cursor:pointer';
 const status=document.createElement('div');
 status.style.cssText='display:none;position:absolute;z-index:20;max-width:330px;margin-top:7px;padding:8px 10px;border:1px solid #30435d;border-radius:8px;background:#101e31;font-size:11px;line-height:1.45;white-space:normal';
 wrap.style.position='relative';
 wrap.append(select,button,status);
 commandInput.insertAdjacentElement('afterend',wrap);
 falixVersionControl={select,button,status};
 button.addEventListener('click',applyConsoleGameVersion);
 loadConsoleGameVersions();
}
async function loadConsoleGameVersions(){
 if(!falixVersionControl||falixVersionLoading)return;
 falixVersionLoading=true;
 falixVersionControl.button.disabled=true;
 falixVersionControl.button.textContent='Loading';
 try{
  const response=await fetch(MC_MANIFEST_URL,{credentials:'omit'});
  if(!response.ok)throw new Error('Could not load the official Minecraft version list.');
  const manifest=await response.json();
  falixVersionList=(manifest.versions||[]).filter(v=>v.type==='release');
  const options='<option value="">Choose version…</option>'+falixVersionList.map(v=>'<option value="'+esc(v.id)+'">'+esc(v.id)+'</option>').join('');
  falixVersionControl.select.innerHTML=options;
  $('#game').innerHTML=options;
  const preferred=['1.21.11','1.21.10','1.21.8','1.21.5','1.21.4','1.21.1'];
  const latest=preferred.find(v=>falixVersionList.some(x=>x.id===v))||falixVersionList[0]?.id;
  if(latest)$('#game').value=latest;
  $('#game').addEventListener('change',()=>{const v=$('#game').value;if(v&&falixVersionControl)falixVersionControl.select.value=v;});
  await readConsoleGameVersion();
 }catch(e){versionStatus(e.message,'error');}
 finally{falixVersionLoading=false;if(falixVersionControl){falixVersionControl.button.disabled=false;falixVersionControl.button.textContent='Change';}}
}
async function getStartupVariables(serverId){
 const result=await panelRequest('/api/client/servers/'+encodeURIComponent(serverId)+'/startup');
 return (result?.data||[]).map(item=>item.attributes||item);
}
async function readConsoleGameVersion(){
 const serverId=getServer();
 if(!serverId||!falixVersionControl)return;
 try{
  const vars=await getStartupVariables(serverId);
  const versionVar=vars.find(v=>MC_VERSION_KEYS.includes(String(v.env_variable||'').toUpperCase()));
  if(!versionVar){
   versionStatus('This egg does not expose a Minecraft version variable. The Panel administrator must add a user-viewable and editable MINECRAFT_VERSION variable and use it in the egg install script.','error');
   falixVersionControl.button.disabled=true;
   return;
  }
  if(versionVar.is_editable===false){
   versionStatus('The Minecraft version is locked by this server egg. Ask the Panel administrator to make MINECRAFT_VERSION editable.','error');
   falixVersionControl.button.disabled=true;
   return;
  }
  const current=String(versionVar.server_value??versionVar.default_value??'');
  if(falixVersionList.some(v=>v.id===current))falixVersionControl.select.value=current;
  versionStatus('Current version: '+(current||'not set'));
 }catch(e){versionStatus('Could not read this server’s startup settings: '+e.message,'error');falixVersionControl.button.disabled=true;}
}
async function applyConsoleGameVersion(){
 const serverId=getServer();
 const selected=falixVersionControl?.select.value;
 if(!serverId){versionStatus('Open a server console first.','error');return;}
 if(!selected){versionStatus('Choose a Minecraft version first.','error');return;}
 if(!confirm('Change this server to Minecraft '+selected+'? The server must be stopped. The egg install script will download the selected server version.'))return;
 const button=falixVersionControl.button;
 button.disabled=true;button.textContent='Applying…';
 try{
  const server=await panelRequest('/api/client/servers/'+encodeURIComponent(serverId));
  const state=server?.attributes?.status;
  if(state&&state!=='offline')throw new Error('Stop the server first. Its current status is '+state+'.');
  const vars=await getStartupVariables(serverId);
  const versionVar=vars.find(v=>MC_VERSION_KEYS.includes(String(v.env_variable||'').toUpperCase()));
  if(!versionVar)throw new Error('This egg has no MINECRAFT_VERSION variable. Ask the Panel administrator to update the egg first. No change was made.');
  if(versionVar.is_editable===false)throw new Error('This egg does not allow users to change the Minecraft version. Ask the Panel administrator to enable it.');
  await panelRequest('/api/client/servers/'+encodeURIComponent(serverId)+'/startup/variable',{
   method:'PUT',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({key:versionVar.env_variable,value:selected})
  });
  const buildVar=vars.find(v=>String(v.env_variable||'').toUpperCase()==='BUILD_NUMBER');
  if(buildVar&&buildVar.is_editable!==false){
   await panelRequest('/api/client/servers/'+encodeURIComponent(serverId)+'/startup/variable',{
    method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({key:buildVar.env_variable,value:'latest'})
   });
  }
  versionStatus('Saved Minecraft '+selected+'. Starting the egg reinstall so it downloads the selected server files…');
  await panelRequest('/api/client/servers/'+encodeURIComponent(serverId)+'/settings/reinstall',{method:'POST'});
  versionStatus('Minecraft '+selected+' selected. Reinstall started. Wait until installation finishes, then start the server.','good');
  button.textContent='Started';
 }catch(e){
  versionStatus(e.message||'Could not change the Minecraft version. Check startup and reinstall permissions.', 'error');
  button.textContent='Change';
 }finally{button.disabled=false;}
}

function addServerTab(){
 const app=document.querySelector('#app');
 const serverMatch=location.pathname.match(/\/server\/([a-z0-9]+)(?:\/|$)/i);
 if(!app||!serverMatch)return;
 const links=Array.from(app.querySelectorAll('a[href]'));
 const consoleLink=links.find(a=>/\/server\/[^/]+$/.test(new URL(a.href,location.origin).pathname)&&a.textContent.trim().toLowerCase()==='console');
 if(!consoleLink)return;
 const bar=consoleLink.parentElement;
 if(bar.querySelector('[data-falix-modrinth-tab]'))return;
 const link=document.createElement('a');
 link.href=location.pathname+'?modrinth=1';
 link.dataset.falixModrinthTab='1';
 link.textContent='Modrinth';
 link.className=consoleLink.className;
 link.style.cssText=consoleLink.style.cssText;
 link.style.cursor='pointer';
 link.addEventListener('click',e=>{
  e.preventDefault();
  const url=new URL(location.href);url.searchParams.set('modrinth','1');
  history.pushState({falixModrinth:true},'',url.pathname+url.search+url.hash);
  open();
 });
 consoleLink.insertAdjacentElement('afterend',link);
 if(routeOpen())link.classList.add('active');
}
function init(){
 document.body.appendChild(host);$('.launcher').hidden=true;
 addServerTab();
 addConsoleVersionControl();
 $('.close').addEventListener('click',close);
 $('.shade').addEventListener('click',e=>{if(e.target===$('.shade'))close();});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
 $('#search').addEventListener('click',searchMods);$('#query').addEventListener('keydown',e=>{if(e.key==='Enter')searchMods();});
 let path=location.pathname+location.search;
 const routeOpen=()=>new URLSearchParams(location.search).get('modrinth')==='1';
 new MutationObserver(()=>{addServerTab();addConsoleVersionControl();const next=location.pathname+location.search;if(next!==path){path=next;if(routeOpen())open();else close();}}).observe(document.documentElement,{childList:true,subtree:true});
 window.addEventListener('popstate',()=>{if(routeOpen())open();else close();});
 if(routeOpen())open();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();