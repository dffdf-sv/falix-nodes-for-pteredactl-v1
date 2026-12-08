(() => {
'use strict';
if (window.__falixModrinthManager) return;
window.__falixModrinthManager = true;
const API='/api/client/falix/modrinth', MAX=100*1024*1024;
const getServer=()=>{const m=location.pathname.match(/\/server\/([a-z0-9]+)(?:\/|$)/i);return m?m[1]:null;};
const css = ':host{all:initial;color-scheme:dark;font-family:Inter,system-ui,sans-serif}*{box-sizing:border-box}.launcher{position:fixed;right:22px;bottom:22px;z-index:99990;border:0;border-radius:999px;padding:13px 19px;color:white;background:linear-gradient(135deg,#3987f6,#2563eb);font:700 14px inherit;box-shadow:0 10px 32px #0008;cursor:pointer}.shade{position:fixed;inset:0;z-index:99991;display:none;align-items:stretch;justify-content:stretch;padding:0;background:#080d18}.shade.open{display:flex}.panel{width:100%;height:100%;max-height:100vh;overflow:auto;border:0;border-radius:0;background:#0c1524;color:#e8eef8;box-shadow:none}.head{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:20px 24px;background:#0c1524ee;border-bottom:1px solid #26354a}.brand{display:flex;align-items:center;gap:12px;font-size:19px;font-weight:800}.logo{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;background:#1b3d68;color:#8fc4ff;font-weight:900}.close{border:0;color:#aebdd0;background:transparent;font-size:25px;cursor:pointer}.body{padding:22px 24px 26px}.intro{margin:0 0 18px;color:#9fb0c6;font-size:13px;line-height:1.55}.filters{display:grid;grid-template-columns:190px minmax(180px,1fr) 150px 170px auto;gap:10px}input,select{width:100%;min-width:0;padding:11px 12px;color:#e8eef8;background:#101e31;border:1px solid #30435d;border-radius:9px;font:inherit;outline:none}input:focus,select:focus{border-color:#3987f6;box-shadow:0 0 0 3px #3987f633}button.action{border:0;border-radius:9px;padding:10px 15px;color:white;background:#347ff0;font:700 13px inherit;cursor:pointer}button.action:disabled{opacity:.5;cursor:wait}.results{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:18px}.project{display:flex;gap:13px;min-width:0;padding:14px;border:1px solid #26384f;border-radius:12px;background:#111e30}.icon{width:54px;height:54px;flex:0 0 54px;border-radius:10px;object-fit:cover;background:#1c2a3e}.info{min-width:0;flex:1}.name{color:#f3f7ff;font-size:14px;font-weight:750}.meta{margin-top:4px;color:#91a4bc;font-size:11px}.desc{margin:7px 0 10px;color:#b5c3d5;font-size:12px;line-height:1.45}.project .action{padding:7px 11px}.toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:20px 0 10px}.section{font-size:14px;font-weight:750}.muted{color:#91a4bc;font-size:12px}.versions{display:grid;grid-template-columns:1fr auto;gap:10px;margin-top:14px;padding:14px;border:1px solid #2b405b;border-radius:12px;background:#101d2e}.versions select{grid-column:1/-1}.status{margin-top:14px;padding:11px 13px;border:1px solid #29415e;border-radius:9px;color:#c7d7ea;background:#10233a;font-size:12px;line-height:1.5;white-space:pre-wrap}.status.error{border-color:#713b48;color:#ffc5cc;background:#321923}.status.good{border-color:#24634e;color:#b4f2d5;background:#102d25}.empty{grid-column:1/-1;padding:28px;text-align:center;color:#91a4bc;border:1px dashed #30435d;border-radius:12px;font-size:13px}.disclaimer{margin-top:18px;color:#71849d;font-size:11px;line-height:1.5}@media(max-width:700px){.filters{grid-template-columns:1fr 1fr}.filters #server{grid-column:1/-1}.filters input:first-child{grid-column:1/-1}.results{grid-template-columns:1fr}.body{padding:16px}.head{padding:16px}.shade{padding:8px}}';
const host=document.createElement('div');host.id='falix-modrinth-manager';const root=host.attachShadow({mode:'open'});
root.innerHTML='<style>'+css+'</style><button class="launcher" type="button">⬡ Modrinth Mods</button><div class="shade" role="dialog" aria-modal="true" aria-label="Modrinth mod manager"><section class="panel"><header class="head"><div class="brand"><span class="logo">M</span><span>Modrinth Mod Manager</span></div><button class="close" aria-label="Close">×</button></header><div class="body"><p class="intro">Browse Modrinth and install compatible Minecraft Java mods directly into a selected server’s <b>/mods</b> folder. Select a server, Minecraft version and loader first.</p><div class="filters"><select id="server" aria-label="Select server"><option value="">Loading servers…</option></select><input id="query" type="search" placeholder="Search mods, e.g. Sodium" maxlength="100"><select id="loader"><option value="fabric">Fabric</option><option value="forge">Forge</option><option value="neoforge">NeoForge</option><option value="quilt">Quilt</option></select><input id="game" type="text" placeholder="Minecraft version" value="1.21.1" maxlength="20"><button class="action" id="search">Search</button></div><div class="toolbar"><span class="section">Modrinth projects</span><span class="muted" id="count"></span></div><div class="results" id="results"><div class="empty">Search for a mod to get started.</div></div><div id="version-area"></div><div id="status" aria-live="polite"></div><p class="disclaimer">Only install mods from authors you trust. This uses the official Modrinth API and your existing Panel permissions. It does not restart the server. Back up important server data first.</p></div></section></div>';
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
 const id=$('#server').value||getServer(),v=versions[Number($('#version').value)];if(!id){message('Open a server page before installing a mod.','error');return;}if(!v)return;
 const file=v.files.find(f=>f.primary&&f.filename?.toLowerCase().endsWith('.jar'))||v.files.find(f=>f.filename?.toLowerCase().endsWith('.jar'));
 if(!file||!file.filename?.toLowerCase().endsWith('.jar')){message('This release does not contain a JAR file.','error');return;}
 if(!/^https:\/\/cdn\.modrinth\.com\//i.test(file.url)){message('Modrinth returned an unexpected download address. Installation stopped.','error');return;}
 if(file.size&&file.size>MAX){message('This mod is larger than the 100 MB safety limit.','error');return;}
 const button=$('#install');button.disabled=true;button.textContent='Installing…';message('Checking server access and preparing /mods…');
 try{
  await ensureMods(id);
  const list=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/list?directory=%2Fmods');
  if((list.data||[]).some(x=>x.attributes?.name===file.filename))throw new Error('A file named '+file.filename+' already exists in /mods. Remove or rename it before installing this version.');
  message('Downloading the selected mod from Modrinth…');
  const download=await fetch(file.url,{mode:'cors',credentials:'omit'});if(!download.ok)throw new Error('Modrinth could not provide this file. Try another release.');
  const blob=await download.blob();if(blob.size>MAX)throw new Error('This mod is larger than the 100 MB safety limit.');
  const jar=new File([blob],file.filename,{type:'application/java-archive'});
  const upload=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/files/upload?directory=%2Fmods');
  const url=upload?.attributes?.url;if(!url||!/^https:\/\//i.test(url))throw new Error('The Panel did not return a valid upload address.');
  const form=new FormData();form.append('files',jar,jar.name);
  const sent=await fetch(url,{method:'POST',body:form});if(!sent.ok)throw new Error('Server upload failed ('+sent.status+'). Check node connectivity and try again.');
  message(file.filename+' was installed in /mods. Restart the server when ready to load it.','good');button.textContent='Installed';
 }catch(e){message(e.message||'Installation failed. Check your server permissions and try again.','error');button.disabled=false;button.textContent='Try again';}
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

const MC_MANIFEST='https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const VERSION_KEYS=['MINECRAFT_VERSION','MC_VERSION','SERVER_VERSION','PAPER_VERSION','PURPUR_VERSION','VANILLA_VERSION'];
let mcVersions=[], versionControl=null, versionLoading=false;
function addGameVersionControl(){
 const input=document.querySelector('#app input[placeholder="Type a command..."]');
 if(!input||!input.parentElement)return;
 const bar=input.parentElement;
 if(bar.querySelector('[data-falix-version-control]'))return;
 bar.style.display='flex';bar.style.alignItems='center';bar.style.gap='8px';bar.style.flexWrap='nowrap';
 input.style.flex='1 1 auto';input.style.width='1px';input.style.minWidth='0';
 const icon=Array.from(bar.children).find(x=>x!==input);
 if(icon)icon.style.display='none';
 const wrap=document.createElement('div');wrap.dataset.falixVersionControl='1';
 wrap.style.cssText='display:flex;align-items:center;gap:7px;flex:0 0 auto;padding-right:8px;max-width:55%';
 const select=document.createElement('select');select.setAttribute('aria-label','Minecraft game version');
 select.style.cssText='max-width:145px;min-width:105px;height:36px;padding:0 8px;border:1px solid #30435d;border-radius:8px;background:#101e31;color:#e8eef8;font-size:12px';
 select.innerHTML='<option value="">Game version</option>';
 const button=document.createElement('button');button.type='button';button.textContent='Change';button.style.cssText='height:36px;padding:0 11px;border:0;border-radius:8px;background:#347ff0;color:white;font-size:12px;font-weight:700;cursor:pointer';
 const status=document.createElement('span');status.style.cssText='display:none;max-width:190px;color:#91a4bc;font-size:11px;white-space:normal';
 wrap.append(select,button,status);bar.appendChild(wrap);
 versionControl={select,button,status};
 button.addEventListener('click',applyGameVersion);
 loadMinecraftVersions();
}
function setVersionStatus(text){if(!versionControl)return;versionControl.status.textContent=text;versionControl.status.style.display=text?'inline':'none';}
async function loadMinecraftVersions(){
 if(!versionControl||versionLoading)return;
 versionLoading=true;versionControl.button.disabled=true;versionControl.button.textContent='Loading';
 try{
  const r=await fetch(MC_MANIFEST,{credentials:'omit'});if(!r.ok)throw new Error('Minecraft version list could not be loaded.');
  const data=await r.json();mcVersions=(data.versions||[]).filter(v=>v.type==='release');
  versionControl.select.innerHTML='<option value="">Choose version…</option>'+mcVersions.map(v=>'<option value="'+esc(v.id)+'">'+esc(v.id)+'</option>').join('');
  await loadCurrentMinecraftVersion();
 }catch(e){setVersionStatus(e.message);}
 finally{versionLoading=false;if(versionControl){versionControl.button.disabled=false;versionControl.button.textContent='Change';}}
}
async function loadCurrentMinecraftVersion(){
 const id=getServer();if(!id||!versionControl)return;
 try{
  const data=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/startup');
  const vars=data?.data?.attributes?.variables||[];
  const variable=vars.find(v=>VERSION_KEYS.includes(String(v.env_variable||'').toUpperCase()));
  if(!variable){setVersionStatus('This server egg does not expose a supported Minecraft version setting.');versionControl.button.disabled=true;return;}
  const current=String(variable.server_value??variable.default_value??'');
  if(mcVersions.some(v=>v.id===current))versionControl.select.value=current;
  setVersionStatus('Current setting: '+(current||'not set'));
 }catch(e){setVersionStatus('Could not read startup settings. Check your permissions.');versionControl.button.disabled=true;}
}
async function applyGameVersion(){
 const id=getServer(),selected=versionControl?.select.value;
 if(!id){setVersionStatus('Open a server console first.');return;}
 if(!selected){setVersionStatus('Choose a Minecraft version first.');return;}
 if(!confirm('Set Minecraft to '+selected+' and run the server egg reinstall script to apply it? Stop the server and make a backup first.'))return;
 const button=versionControl.button;button.disabled=true;button.textContent='Applying…';
 try{
  const data=await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/startup');
  const vars=data?.data?.attributes?.variables||[];
  const variable=vars.find(v=>VERSION_KEYS.includes(String(v.env_variable||'').toUpperCase()));
  if(!variable)throw new Error('No supported Minecraft version variable was found. Nothing was changed.');
  if(variable.is_editable===false)throw new Error('The Minecraft version setting is locked by the server administrator.');
  await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/startup/variable',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:variable.env_variable,value:selected})});
  setVersionStatus('Version setting saved. Starting reinstall…');
  await panelRequest('/api/client/servers/'+encodeURIComponent(id)+'/settings/reinstall',{method:'POST'});
  setVersionStatus('Minecraft '+selected+' selected. The server reinstall has started. Wait for it to finish before starting the server.');
  button.textContent='Started';
 }catch(e){setVersionStatus(e.message||'Could not change the game version. Check startup and reinstall permissions.');button.textContent='Change';}
 finally{button.disabled=false;}
}

function addTopNavLink(){
 const app=document.querySelector('#app');
 const logo=app?.querySelector('#logo');
 const headerRow=logo?.parentElement;
 let nav=headerRow?Array.from(headerRow.children).find(el=>el!==logo):null;
 if(!nav) nav=app?.querySelector('#app nav, #app header nav, #app [role="navigation"]');
 if(!nav||nav.querySelector('[data-falix-modrinth-link]'))return;
 const link=document.createElement('a');
 link.href='/?modrinth=1';link.dataset.falixModrinthLink='1';link.textContent='Modrinth';
 link.style.cssText='display:inline-flex;align-items:center;justify-content:center;height:100%;padding:0 20px;margin:0 2px;color:#d1d5db;font-weight:600;text-decoration:none;white-space:nowrap;cursor:pointer;border-bottom:2px solid transparent';
 link.addEventListener('mouseenter',()=>{link.style.color='#fff';link.style.background='#000'});
 link.addEventListener('mouseleave',()=>{link.style.color='#d1d5db';link.style.background='transparent'});
 link.addEventListener('click',e=>{e.preventDefault();const url=new URL(location.href);url.searchParams.set('modrinth','1');history.pushState({falixModrinth:true},'',url.pathname+url.search+url.hash);open();});
 nav.insertBefore(link,nav.firstChild);
}
function init(){
 document.body.appendChild(host);$('.launcher').hidden=true;
 addTopNavLink();
 addGameVersionControl();
 $('.close').addEventListener('click',close);
 $('.shade').addEventListener('click',e=>{if(e.target===$('.shade'))close();});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
 $('#search').addEventListener('click',searchMods);$('#query').addEventListener('keydown',e=>{if(e.key==='Enter')searchMods();});
 let path=location.pathname+location.search;
 const routeOpen=()=>new URLSearchParams(location.search).get('modrinth')==='1';
 new MutationObserver(()=>{addTopNavLink();addGameVersionControl();const next=location.pathname+location.search;if(next!==path){path=next;if(routeOpen())open();else close();}}).observe(document.documentElement,{childList:true,subtree:true});
 window.addEventListener('popstate',()=>{if(routeOpen())open();else close();});
 if(routeOpen())open();
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();