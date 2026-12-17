'use strict';
const $ = id => document.getElementById(id);
const audio = document.querySelector('audio'), dialog = document.querySelector('dialog');
const main = document.querySelector('main');
let tracks = [], byId = new Map(), favorites = [], playlists = [], recent = [];
let view = 'All Tracks', group = null, visible = [], limit = 60, ascending = true;
let queue = [], index = -1, repeat = 0, shuffle = false, page = 'library', scroll = 0;
let panel = '', cues = [], toastTimer, played = false;
const current = () => queue[index];
const time = seconds => Number.isFinite(seconds) ? Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0') : '–:––';
function toast(message) {
  const box = document.querySelector('output');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=>box.hidden=true,3000);
}
window.app = {toast,resizeCanvas(){}};
function el(tag,text,cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(label, action, cls) {
  const node = el('button',label,cls);
  node.onclick = action;
  return node;
}
const artVersion=new Map();
const artSrc=id=>'art/'+id+(artVersion.has(id)?'?v='+artVersion.get(id):'');
function image(t) {
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.onerror = () => { img.onerror=null; img.src='icon.ico'; };
  img.src = t.art ? artSrc(t.id) : 'icon.ico';
  return img;
}
function describe(node,t) {
  const info = el('span');
  info.append(el('b',t.title),el('small',t.artist+' · '+t.album));
  node.replaceChildren(image(t),info);
}
const tailnet=/^100\./.test(location.hostname);
// Standalone iPhone app: music lives on the phone, served by the service worker (web/local.js).
const LOCAL=!!window.vortexLocal;
const unreachable=()=>LOCAL?'Storage unavailable. Reopen VORTEX.':tailnet?'Reconnecting… keep Tailscale on and VORTEX running on your PC.':
  'This is a Wi-Fi link: it only works on the same Wi-Fi as your PC. Pair with Tailscale to listen anywhere.';
async function request(url, options) {
  let response;
  try { response = await fetch(url,options); }
  catch { offline(); throw Error(unreachable()); }
  if (!response.ok) throw Error(response.status===401 ? 'Scan a new code on your PC.' : 'Check VORTEX on your PC.');
  online();
  return response.json();
}
let pending = Promise.resolve();
function sync(payload) {
  pending = pending.then(async () => {
    const data = payload ? await request('action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}) : await request('collections');
    ({favorites,playlists,recent}=data);
    heart();
    if (payload?.action !== 'played' || view === 'Recently Played') render();
    if (payload?.action === 'create' || payload?.action === 'add') toast('Saved to playlist');
  }).catch(()=>toast('Could not sync. Check your connection.'));
  return pending;
}
async function load() {
  try {
    const code = location.hash.slice(1);
    history.replaceState(null,'',location.pathname);
    if (code) await fetch('pair',{method:'POST',headers:{'X-Pair':code}});
    await pending;
    const data = await request('library');
    ({tracks,favorites,playlists,recent}=data);
    byId = new Map(tracks.map(t=>[t.id,t]));
    online();
    render();
  } catch(e) {
    $('status').textContent='Offline';
    toast(e.message);
    if(!tracks.length) $('tracks').textContent=LOCAL?'Tap Import to add music from Files.':'Open Connect on the PC and scan a fresh code.';
  }
}
$('refresh').onclick=load;
const groups = { Albums:t=>t.album+' · '+(t.albumArtist||t.artist), Artists:t=>t.artist, Genres:t=>t.genre||'Unknown' };
for (const name of ['All Tracks','Albums','Artists','Favorites','Recently Played','Playlists','Genres']) {
  $('views').append(button(name,()=> {
    view=name; group=null; $('search').value=''; reset();
    if (['Favorites','Recently Played','Playlists'].includes(view)) sync();
  }));
}
function reset() {
  limit=60; ascending=true; $('sort').value=''; main.scrollTop=0; render();
}
$('back').onclick=()=>{group=null;reset();};
$('search').oninput=()=>{limit=60;render();};
$('sort').onchange=()=>{ascending=!['added','year'].includes($('sort').value);render();};
$('direction').onclick=()=>{ascending=!ascending;render();};
function render() {
  const list=$('tracks');
  list.replaceChildren();
  for(const b of $('views').children) b.classList.toggle('active',b.textContent===view);
  const grouped = !!groups[view] || view==='Playlists';
  const grid = grouped && !group;
  $('bundle').hidden=true;
  list.classList.toggle('grid',grid);
  $('tools').hidden=grid;
  $('back').hidden=!group;
  $('heading').textContent=group?.label||view;
  const term=$('search').value.trim().toLowerCase();
  const matches=t=>!term||[t.title,t.artist,t.album,t.genre,t.year].join(' ').toLowerCase().includes(term);
  const lookup=ids=>ids.map(id=>byId.get(id)).filter(Boolean);
  let source=tracks;
  if(view==='Favorites') source=lookup(favorites);
  if(view==='Recently Played') source=lookup(recent);
  if(grid) {
    const buckets=new Map();
    if(view==='Playlists') {
      for(const p of playlists) buckets.set(p.id,{key:p.id,label:p.name,items:lookup(p.trackIds)});
    } else {
      for(const t of tracks) {
        const key=groups[view](t);
        if(!buckets.has(key)) buckets.set(key,{key,label:key,items:[]});
        buckets.get(key).items.push(t);
      }
    }
    const items=[...buckets.values()].filter(g=>g.label.toLowerCase().includes(term)||g.items.some(matches))
      .sort((a,b)=>a.label.localeCompare(b.label));
    $('count').textContent=items.length;
    for(const g of items.slice(0,limit)) {
      const tile=button('',()=>{group={key:g.key,label:g.label};$('search').value='';reset();},'tile');
      tile.append(image(g.items.find(t=>t.art)||{}),el('b',g.label),el('small',g.items.length+' tracks'));
      list.append(tile);
    }
    more(list,items.length);
    return;
  }
  if(group) {
    source=view==='Playlists' ? lookup(playlists.find(p=>p.id===group.key)?.trackIds||[]) :
      tracks.filter(t=>groups[view](t)===group.key);
  }
  if(!term&&source.length&&(view==='Favorites'||view==='Albums'||view==='Playlists')){
    const route=view==='Favorites'?'favorites/all':view==='Albums'?'album/'+source[0].id:'playlist/'+group.key;
    $('bundle').href='bundle/'+route;
    $('bundle').hidden=LOCAL;
  }
  visible=source.filter(matches);
  const key=$('sort').value;
  if(key) visible.sort((a,b)=>String(a[key]||'').localeCompare(String(b[key]||''),undefined,{numeric:true,sensitivity:'base'}));
  else if(view==='Albums') visible.sort((a,b)=>(+a.disc||0)-(+b.disc||0)||parseInt(a.track)-parseInt(b.track));
  else if(view==='All Tracks') visible.sort((a,b)=>b.added-a.added);
  if(!ascending) visible.reverse();
  $('direction').textContent=ascending?'↑':'↓';
  $('count').textContent=visible.length+' tracks';
  $('all').disabled=$('mix').disabled=$('allPC').disabled=!visible.length;
  visible.slice(0,limit).forEach((t,i)=>{
    const row=el('div',null,'row');
    const track=button('',()=>start(i,false),'track');
    describe(track,t);
    track.classList.toggle('playing',t.id===current()?.id);
    const options=button('•••',()=>menu(t));
    options.setAttribute('aria-label','Options for '+t.title);
    row.append(track,el('time',time(t.duration)),options);
    list.append(row);
  });
  more(list,visible.length);
}
function more(list,n) {
  if(!n) list.append(el('p',view==='Playlists'?'Use ••• on a track to create a playlist.':'No tracks here.'));
  if(n>limit) list.append(button('Show more',()=>{limit+=60;render();}));
}
function favorite(t) {
  sync({action:favorites.includes(t.id)?'unfavorite':'favorite',id:t.id});
}
function menu(t) {
  if(!t) return;
  $('name').textContent=t.title;
  $('meta').textContent=[t.artist,t.album,t.genre,t.year,t.codec,t.bitrate&&t.bitrate+' kbps',t.bpm&&t.bpm+' BPM'].filter(Boolean).join(' · ');
  const box=$('actions');
  const option=(label,fn)=>button(label,()=>{dialog.close();fn();});
  box.replaceChildren(option('Play next',()=>enqueue(t,true)),option('Add to queue',()=>enqueue(t,false)),
    option('Edit info',()=>editInfo(t)),
    option(favorites.includes(t.id)?'Remove from favorites':'Add to favorites',()=>favorite(t)),
    ...(LOCAL?[option('Remove from iPhone',()=>{if(confirm('Remove “'+t.title+'” from this iPhone?'))window.vortexLocal.remove([t.id]).then(load);})]:[option('Play on PC',()=>{
      const list=visible.some(v=>v.id===t.id)?visible.map(v=>v.id):[t.id];
      remote({action:'playList',ids:list,id:t.id}).then(()=>{audio.pause();show('remote');}).catch(remoteError);
    }),
    option('Add to PC queue',()=>remote({action:'enqueue',id:t.id}).then(()=>toast('Added to PC queue')).catch(remoteError)),
    option('Play next on PC',()=>remote({action:'playNext',id:t.id}).then(()=>toast('Playing next on PC')).catch(remoteError)),
    option('Download to Files',()=>{
      const a=el('a');a.href='download/'+t.id;a.download='';document.body.append(a);a.click();a.remove();
    })]),
    button('Add to playlist',()=>{
      const field=el('input');field.placeholder='New playlist name';field.maxLength=80;
      box.replaceChildren(field,button('Create and add',()=>{
        if(!field.value.trim()) return field.focus();
        dialog.close();sync({action:'create',id:t.id,name:field.value.trim()});
      }));
      for(const p of playlists.filter(p=>!p.smart)) box.append(option(p.name,()=>sync({action:'add',id:t.id,playlist:p.id})));
    }));
  dialog.showModal();
}
$('close').onclick=()=>dialog.close();

/* --- Tag editor: same fields as the desktop editor. Over the PC link it writes into the
   file on the PC; in the standalone app it updates VORTEX's copy on the iPhone. --- */
async function editInfo(t) {
  let data;
  try { data = await request('tags/'+t.id); } catch(e) { return toast(e.message||'Could not read this track’s info.'); }
  const box=$('editDialog'), inputs=new Map();
  const head=el('div',null,'line');
  head.append(el('h2','Edit info'),button('×',()=>box.close()));
  const note=el('p',data.writesFile?'Saves into the file on your PC, like the desktop editor.':'Saves in VORTEX on this iPhone. The audio file itself is not changed.');
  const coverRow=el('div',null,'cover'), coverImg=el('img');
  coverImg.src=data.art?artSrc(t.id):'icon.ico';coverImg.alt='';
  const pick=Object.assign(el('input'),{type:'file',accept:'image/*',hidden:true});
  pick.onchange=async()=>{
    const file=pick.files?.[0]; if(!file)return;
    try{
      // Re-encode to JPEG (handles HEIC from Photos) and keep it a sensible size.
      const bmp=await createImageBitmap(file), scale=Math.min(1,1400/Math.max(bmp.width,bmp.height));
      const c=Object.assign(document.createElement('canvas'),{width:Math.round(bmp.width*scale),height:Math.round(bmp.height*scale)});
      c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);
      const jpg=await new Promise(ok=>c.toBlob(ok,'image/jpeg',.9));
      const res=await fetch('cover/'+t.id,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:jpg});
      if(!res.ok)throw Error();
      artVersion.set(t.id,Date.now());t.art=true;coverImg.src=artSrc(t.id);
      toast('Cover saved');render();if(current()?.id===t.id)$('cover').src=artSrc(t.id);
    }catch{toast('Could not save that picture.');}
    pick.value='';
  };
  coverRow.append(coverImg,button('Change cover',()=>pick.click()),pick);
  const form=el('form');
  form.onsubmit=e=>e.preventDefault();
  for(const g of data.groups){
    const fields=data.schema.filter(f=>f.group===g.key);
    if(!fields.length)continue;
    const section=el('details');section.open=g.key==='core';
    section.append(el('summary',g.label));
    for(const f of fields){
      const v=data.fields[f.key];
      const label=el('label',null,f.type==='bool'?'check':'');
      let input;
      if(f.type==='multiline'){input=el('textarea');input.rows=f.rows||4;input.value=v||'';}
      else{
        input=el('input');
        if(f.type==='bool'){input.type='checkbox';input.checked=!!v;}
        else if(f.type==='date'){input.type='date';input.value=v||'';}
        else{
          input.value=Array.isArray(v)?v.join('; '):(v??'');
          if(f.type==='number'){input.inputMode='numeric';input.pattern='[0-9]*';}
          if(f.type==='float')input.inputMode='decimal';
          if(f.type==='list')input.placeholder='Separate several with ;';
        }
      }
      inputs.set(f.key,{f,input,original:f.type==='bool'?!!v:Array.isArray(v)?v.join('; '):String(v??'')});
      if(f.type==='bool')label.append(input,el('span',f.label));
      else label.append(el('span',f.label+(f.hint?' · '+f.hint:'')),input);
      section.append(label);
    }
    form.append(section);
  }
  const save=button('Save',async()=>{
    const changes={};
    for(const [key,{f,input,original}] of inputs){
      const now=f.type==='bool'?input.checked:input.value.trim();
      if(now===original||(f.type!=='bool'&&now===original.trim()))continue;
      if(f.type==='list')changes[key]=now.split(';').map(s=>s.trim()).filter(Boolean);
      else if(f.type==='number'||f.type==='float'){
        if(now!==''&&!Number.isFinite(Number(now)))return toast(f.label+' must be a number.');
        changes[key]=now===''?0:Number(now);
      }
      else changes[key]=now;
    }
    if(!Object.keys(changes).length)return box.close();
    save.disabled=true;save.textContent='Saving…';
    try{
      const res=await request('action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'edit',id:t.id,changes})});
      if(res.track)Object.assign(t,res.track);
      box.close();toast('Saved');
      const playing=current()?.id===t.id;
      render();
      if(playing){$('title').textContent=t.title;$('artist').textContent=t.artist+' · '+t.album;describe($('open'),t);if(panel==='lyrics')loadLyrics();}
    }catch{toast('Could not save. Is the file open or read-only on the PC?');save.disabled=false;save.textContent='Save';}
  },'accent');
  save.type='button';
  const bar=el('div',null,'bar');bar.append(button('Cancel',()=>box.close()),save);
  box.replaceChildren(head,note,coverRow,form,bar);
  box.showModal();
}
$('editDialog').addEventListener('click',e=>{if(e.target===$('editDialog'))$('editDialog').close();});
function enqueue(t,next) {
  queue.splice(next?index+1:queue.length,0,t);
  renderQueue();toast(next?'Playing next':'Added to queue');
}
let queueLimit=60;
function renderQueue() {
  const list=$('upcoming');
  list.replaceChildren();
  if(!queue.length) list.append(el('p','Choose a track in Library to start listening.'));
  const start=Math.max(0,index);
  queue.slice(start,start+queueLimit).forEach((t,n)=>{
    const i=start+n,row=el('div',null,'row');
    const item=button('',()=>playAt(i),'track');
    describe(item,t);item.classList.toggle('playing',index===i);
    row.append(item);
    if(i>index) {
      if(i>index+1) row.append(button('↑',()=>{queue.splice(i-1,0,...queue.splice(i,1));renderQueue();}));
      row.append(button('×',()=>{queue.splice(i,1);renderQueue();}));
    }
    list.append(row);
  });
  if(start+queueLimit<queue.length) list.append(button('Show more',()=>{queueLimit+=60;renderQueue();}));
}
$('clear').onclick=()=>{queue.splice(index+1);renderQueue();};
function show(name) {
  if(page==='library') scroll=main.scrollTop;
  page=name;
  for(const tab of $('tabs').children) {
    const active=tab.dataset.page===page;
    tab.classList.toggle('active',active);
    $(tab.dataset.page).hidden=!active;
  }
  $('mini').hidden=page==='now'||!current();
  if(page==='remote')pollPC();
  if(page==='queue') renderQueue();
  if(page==='library') render();
  main.scrollTop=page==='library'?scroll:0;
  draw();
}
for(const tab of $('tabs').children) tab.onclick=()=>show(tab.dataset.page);
$('open').onclick=()=>show('now');
function mix(items) {
  for(let i=items.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [items[i],items[j]]=[items[j],items[i]];
  }
  return items;
}
function start(i,random) {
  if(!visible.length) return;
  queue=visible.slice();shuffle=random;queueLimit=60;
  original=queue.slice();
  if(random) mix(queue);
  playAt(i);
}
$('all').onclick=()=>start(0,false);
$('mix').onclick=()=>start(0,true);
function heart() {
  const active=favorites.includes(current()?.id);
  $('heart').textContent=active?'♥':'♡';
  $('heart').classList.toggle('active',active);
}
$('heart').onclick=()=>favorite(current());
$('details').onclick=()=>menu(current());
function playAt(i,offset=0) {
  if(!queue[i]) return;
  index=i;
  const t=current();
  played=false;resumeAt=offset||null;
  audio.src=srcFor(t.id);window.vortexLocal?.prefetch?.(queue.slice(i+1,i+3).map(x=>x.id));
  if(offset>0)audio.currentTime=offset;
  resume();
  $('tabs').children[1].disabled=false;
  $('mini').hidden=page==='now';
  $('title').textContent=t.title;
  $('artist').textContent=t.artist+' · '+t.album;
  $('cover').src=image(t).src;
  describe($('open'),t);
  $('shuffle').classList.toggle('active',shuffle);
  heart();cues=[];
  if(panel==='lyrics') loadLyrics();
  if(page==='queue') renderQueue();
  if(page==='library') render();
  if('mediaSession' in navigator && window.MediaMetadata) navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork:t.art?[{src:'art/'+t.id}]:[]});
}
$('cover').onerror=()=>{if(!$('cover').src.endsWith('icon.ico')) $('cover').src='icon.ico';};
// Standalone app: play straight from phone storage (blob URL) so background playback
// never depends on the service worker, which iOS may freeze while the screen is off.
const srcFor=id=>window.vortexLocal?.audioUrl?.(id)||'audio/'+id;
function resume() {
  context?.resume().catch(()=>{});
  audio.play().catch(e=>{if(e.name!=='AbortError') toast('Tap play or check the connection and format.');});
}
function toggle() { if(audio.paused) resume(); else audio.pause(); }
$('play').onclick=$('miniPlay').onclick=toggle;
function next(auto=false) {
  if(!queue.length) return;
  if(auto&&repeat===2) {audio.currentTime=0;resume();return;}
  if(index+1<queue.length) playAt(index+1);
  else if(!auto||repeat===1) playAt(0);
}
$('next').onclick=$('skip').onclick=()=>next();
$('prev').onclick=()=>{if(audio.currentTime>3)audio.currentTime=0;else playAt((index-1+queue.length)%queue.length);};
audio.onended=()=>next(true);
audio.onplaying=()=>{
  if(!played){played=true;sync({action:'played',id:current().id});}
  draw();
};
audio.onplay=audio.onpause=()=>{
  for(const id of ['play','miniPlay']){
    $(id).textContent=audio.paused?'▶':'Ⅱ';
    $(id).setAttribute('aria-label',audio.paused?'Play':'Pause');
  }
};
$('repeat').onclick=()=>{
  repeat=(repeat+1)%3;
  $('repeat').textContent=['Repeat','All ↻','One ↻'][repeat];
  $('repeat').classList.toggle('active',!!repeat);
};
let original=[];
$('shuffle').onclick=()=>{
  shuffle=!shuffle;
  const rest=queue.splice(index+1);
  if(shuffle){original=rest.slice();mix(rest);}
  else {
    const order=new Map(original.map((t,i)=>[t,i]));
    rest.sort((a,b)=>(order.get(a)??Infinity)-(order.get(b)??Infinity));
  }
  queue=queue.concat(rest);
  $('shuffle').classList.toggle('active',shuffle);
  toast(shuffle?'Shuffle on':'Shuffle off');
};
$('seek').oninput=()=>{if(Number.isFinite(audio.duration))audio.currentTime=audio.duration*$('seek').value/1000;};
audio.ontimeupdate=()=>{
  $('elapsed').textContent=time(audio.currentTime);
  $('duration').textContent=time(audio.duration);
  $('seek').value=audio.duration?audio.currentTime/audio.duration*1000:0;
  if(panel==='lyrics') highlight();
};
$('mute').onclick=()=>{userMuted=!userMuted;applyMute();$('mute').textContent=userMuted?'Unmute':'Mute';};
$('volume').oninput=()=>{
  const v=$('volume').value/100;
  if(gain) gain.gain.value=userMuted?0:v;
  audio.volume=v;
  if(!fxLive&&Math.abs(audio.volume-v)>.01) toast('Use your phone’s volume buttons.');
};
if('mediaSession' in navigator) {
  for(const [action,fn] of Object.entries({play:resume,pause:()=>audio.pause(),nexttrack:()=>next(),previoustrack:$('prev').onclick})) {
    try{navigator.mediaSession.setActionHandler(action,fn);}catch{}
  }
}

let context, analyser, gain, filters=[], enabled=false, frame, activeCue, motion, motionBins;
const frequencies=[31,62,125,250,500,1000,2000,4000,8000,16000];
function effects() {
  if(!context){
    context=new (window.AudioContext||window.webkitAudioContext)();
    analyser=context.createAnalyser();
    analyser.fftSize=1024;
    motionBins=new Float32Array(analyser.frequencyBinCount);
    motion=createMusicMotion();
    gain=context.createGain();
    gain.gain.value=Number($('volume').value)/100;
    let output=context.createMediaElementSource(fx);
    filters=frequencies.map(hz=>{
      const band=context.createBiquadFilter();
      band.type='peaking';band.frequency.value=hz;band.Q.value=1.2;
      output.connect(band);output=band;
      return band;
    });
    output.connect(analyser).connect(gain).connect(context.destination);
  }
  context.resume().catch(()=>{});
  route();
}

/* iOS suspends Web Audio when the screen locks, and anything routed through it goes
   silent. So the main <audio> element is never connected to Web Audio. While the screen
   is on and EQ/visualizer are in use, a mirror element (fx) plays the same track in sync
   through the effects and the main element is muted. When the screen locks we just unmute
   the main element: it is already playing, so iOS keeps it going in the background. */
const fx=new Audio();fx.preload='auto';
let fxLive=false, userMuted=false, retryArmed=false;
const wantFx=()=>!!context&&!document.hidden&&(enabled||panel==='vizPanel')&&!!current()&&!audio.paused;
function applyMute(){audio.muted=fxLive||userMuted;if(gain)gain.gain.value=userMuted?0:Number($('volume').value)/100;}
function dropFx(){fxLive=false;fx.pause();applyMute();}
function route(){
  if(!wantFx()){if(fxLive||!fx.paused)dropFx();return;}
  const id=current().id;
  if(fx.dataset.id!==id){fx.dataset.id=id;fx.src=srcFor(id);}
  if(Math.abs(fx.currentTime-audio.currentTime)>.25){try{fx.currentTime=audio.currentTime;}catch{}}
  if(!fx.paused){fxLive=true;applyMute();return;}
  context.resume().catch(()=>{});
  fx.play().then(()=>{
    if(!wantFx()||fx.dataset.id!==current()?.id)return dropFx();
    try{fx.currentTime=audio.currentTime;}catch{}
    fxLive=true;applyMute();
  }).catch(()=>{
    dropFx();
    // Needs a tap after unlocking: retry effects on the next touch.
    if(!retryArmed){retryArmed=true;document.addEventListener('pointerdown',()=>{retryArmed=false;route();},{once:true});}
  });
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)dropFx();else route();});
window.addEventListener('pagehide',dropFx);
for(const ev of ['play','playing','seeked'])audio.addEventListener(ev,route);
audio.addEventListener('pause',dropFx);
audio.addEventListener('emptied',dropFx);
audio.addEventListener('timeupdate',()=>{if(fxLive&&Math.abs(fx.currentTime-audio.currentTime)>.25){try{fx.currentTime=audio.currentTime;}catch{}}});
fx.addEventListener('ended',()=>{if(fxLive)dropFx();});
// Keep playing with the silent switch on and in the background (Safari 16.4+).
try{if(navigator.audioSession)navigator.audioSession.type='playback';}catch{}
function updateEQ() {
  $('enable').textContent=enabled?'Enabled':'Enable';
  $('enable').classList.toggle('active',enabled);
  filters.forEach((band,i)=>band.gain.value=enabled?Number($('band'+i).value):0);
  if(context)route();
}
frequencies.forEach((hz,i)=>{
  const label=el('label'),slider=el('input'),value=el('span','0 dB');
  slider.type='range';slider.min=-12;slider.max=12;slider.value=0;slider.id='band'+i;
  slider.oninput=()=>{value.textContent=slider.value+' dB';enabled=true;updateEQ();};
  label.append(el('span',hz>=1000?hz/1000+'k':hz+' Hz'),slider,value);
  $('bands').append(label);
});
$('enable').onclick=()=>{enabled=!enabled;updateEQ();};
$('flat').onclick=()=>{for(const input of $('bands').querySelectorAll('input')){input.value=0;input.nextSibling.textContent='0 dB';}updateEQ();};
const bins=new Uint8Array(512);
function draw() {
  cancelAnimationFrame(frame);
  if(panel!=='vizPanel'||page!=='now'||!analyser)return;
  analyser.getByteFrequencyData(bins);
  analyser.getFloatFrequencyData(motionBins);
  // Scenes take bass/mid/high/hit/time (same as the desktop), not raw bins.
  const levels=motion(motionBins,context.sampleRate/analyser.fftSize,performance.now());
  const bars=$('bars');
  bars.hidden=window.vortexScenes($('mode').value,levels);
  if(!bars.hidden) {
    const c=bars.getContext('2d');
    bars.width=bars.clientWidth;bars.height=bars.clientHeight;
    for(let i=0;i<40;i++){
      c.fillStyle='hsl('+(182+2*i)+' 95% 60%)';
      c.fillRect(i*bars.width/40,bars.height,bars.width/48,-Math.max(2,bins[i*3]/255*bars.height));
    }
  }
  if(!audio.paused) frame=requestAnimationFrame(draw);
}
$('mode').onchange=draw;
$('expandViz').hidden=!document.fullscreenEnabled;
async function loadLyrics() {
  const t=current();
  cues=[];activeCue=null;
  $('lyrics').textContent='Loading…';
  try {
    const result=await request('lyrics/'+t.id);
    if(t!==current())return;
    cues=parseTimedLyrics(result.text,result.format);
    $('lyrics').replaceChildren(...cues.map(c=>button(c.text,()=>{audio.currentTime=c.start;})));
    if(!cues.length) $('lyrics').textContent='No timed lyrics found. Link an LRC or SRT file on your PC.';
    highlight();
  } catch { $('lyrics').textContent='Lyrics unavailable.'; }
}
function highlight() {
  const i=cues.findIndex(c=>audio.currentTime>=c.start&&(!c.end||audio.currentTime<c.end));
  const row=$('lyrics').children[i];
  if(row===activeCue)return;
  activeCue?.classList.remove('active');
  activeCue=row;
  if(row){
    row.classList.add('active');
    $('lyrics').scrollTop+=row.getBoundingClientRect().top-$('lyrics').getBoundingClientRect().top-$('lyrics').clientHeight/3;
  }
}
function openPanel(name) {
  panel=panel===name?'':name;
  if(panel==='eq'||panel==='vizPanel'){
    try {effects();}catch{panel='';toast('Audio effects unavailable in this browser.');}
  }
  for(const b of $('extras').children) {
    const selected=b.dataset.panel===panel;
    b.classList.toggle('active',selected);
    $(b.dataset.panel).hidden=!selected;
  }
  if(panel==='lyrics') loadLyrics();
  if(panel) $('extras').scrollIntoView({block:'start'});
  if(context)route();
  draw();
}
for(const b of $('extras').children) b.onclick=()=>openPanel(b.dataset.panel);
document.querySelector('.panel-close').onclick=()=>openPanel('');
$('tabs').children[1].disabled=true;
if(LOCAL){$('tabs').querySelector('[data-page=remote]').hidden=true;$('allPC').hidden=true;}
load();

let desktop={}, polling=false;
const pcCmd=payload=>remote(payload).catch(remoteError);
function trackRow(id,i,extra){
  const t=byId.get(id); if(!t)return null;
  const row=el('div',null,'row');
  const item=button('',()=>pcCmd({action:'play',id}),'track');
  describe(item,t);row.append(item,...extra);return row;
}
async function remote(payload) {
  const result=await request('action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  if(result.error)throw Error('Playback failed');
  desktop=result;
  const t=byId.get(result.id);
  $('pcTitle').textContent=t?.title||'Nothing playing';
  $('pcArtist').textContent=t?(t.artist+' · '+t.album):'Pick a song: ••• → Play on PC, or ▶ PC on any list';
  const cover=t?.art?'art/'+t.id:'icon.ico';
  if($('pcArt').getAttribute('src')!==cover)$('pcArt').src=cover;
  $('pcPlay').textContent=result.playing?'Ⅱ':'▶';
  $('pcShuffle').classList.toggle('active',!!result.shuffle);
  $('pcRepeat').textContent=['↻','↻ All','↻ One'][result.repeat||0];
  $('pcRepeat').classList.toggle('active',!!result.repeat);
  $('pcMute').textContent=result.muted||!result.volume?'🔇':'🔊';
  $('pcElapsed').textContent=time(result.position);$('pcTotal').textContent=time(result.duration);
  $('take').disabled=!t;
  $('send').disabled=!current();
  if(!$('pcSeek').matches(':active'))$('pcSeek').value=result.duration?result.position*1000/result.duration:0;
  if(!$('pcLevel').matches(':active'))$('pcLevel').value=(result.muted?0:result.volume)*100;
  $('pcEq').textContent=result.eqEnabled?'EQ on':'EQ off';$('pcEq').classList.toggle('active',!!result.eqEnabled);
  const presets=$('pcPreset');
  if(presets.options.length-1!==(result.eqPresets||[]).length){
    presets.replaceChildren(new Option('Preset…',''),...(result.eqPresets||[]).map(n=>new Option(n,n)));
  }
  $('pcViz').textContent=result.vizOpen?'Hide on PC':'Show on PC';$('pcViz').classList.toggle('active',!!result.vizOpen);
  const modes=$('pcVizMode');
  if(modes.options.length!==(result.vizModes||[]).length)modes.replaceChildren(...(result.vizModes||[]).map(m=>new Option(m.name,m.id)));
  if(document.activeElement!==modes&&result.vizMode)modes.value=result.vizMode;
  const q=result.queue||[];
  const qKey=q.join(',');
  if($('pcQueue').dataset.key!==qKey){
    $('pcQueue').dataset.key=qKey;
    $('pcQueue').replaceChildren(...(q.length?q.map((id,i)=>trackRow(id,i,[
      ...(i?[button('↑',()=>pcCmd({action:'queueMove',index:i,to:i-1}))]:[]),
      button('×',()=>pcCmd({action:'queueRemove',index:i}))])).filter(Boolean):[el('p','Nothing queued. Use ••• → Play next on PC.')]));
  }
  const up=(result.upcoming||[]).join(',');
  if($('pcUpcoming').dataset.key!==up){
    $('pcUpcoming').dataset.key=up;
    $('pcUpcoming').replaceChildren(...(result.upcoming||[]).map((id,i)=>trackRow(id,i,[])).filter(Boolean));
  }
  $('pcClear').disabled=!q.length;
  return result;
}
const remoteError=()=>toast('Check the desktop player and network connection.');
async function pollPC(){
  if(polling||page!=='remote'||document.hidden)return;
  polling=true;
  try{await remote({action:'desktop'});}catch{$('pcTitle').textContent='PC unavailable';}
  finally{polling=false;}
}
setInterval(pollPC,1500);
for(const [id,action] of [['pcPrev','previous'],['pcNext','next'],['pcPlay','toggle'],['pcShuffle','shuffle'],['pcRepeat','repeat'],['pcMute','mute'],['pcClear','queueClear']]){
  $(id).onclick=()=>pcCmd({action});
}
$('pcLevel').onchange=()=>pcCmd({action:'volume',value:$('pcLevel').value/100});
$('pcSeek').onchange=()=>pcCmd({action:'seek',position:desktop.duration*$('pcSeek').value/1000});
$('pcEq').onclick=()=>pcCmd({action:'eq',value:!desktop.eqEnabled});
$('pcPreset').onchange=()=>{const name=$('pcPreset').value;$('pcPreset').value='';if(name)pcCmd({action:'eqPreset',name}).then(()=>toast(name+' EQ on PC'));};
$('pcViz').onclick=()=>pcCmd({action:'vizOpen',value:!desktop.vizOpen});
$('pcVizMode').onchange=()=>pcCmd({action:'viz',name:$('pcVizMode').value});
$('allPC').onclick=()=>{
  if(!visible.length)return;
  pcCmd({action:'playList',ids:visible.map(t=>t.id),shuffle:false}).then(()=>{toast('Playing on PC');show('remote');});
};
$('pcLink').textContent=tailnet?'via Tailscale':'via Wi-Fi';
$('send').onclick=async()=>{
  if(!current())return;
  try{
    const state=await remote({action:'handoff',id:current().id,position:audio.currentTime});
    if(state.playing)audio.pause();
  }catch{remoteError();}
};
$('take').onclick=()=>{
  const t=byId.get(desktop.id);
  if(!t)return;
  queue=[t];shuffle=false;
  const pausePC=()=>{if(current()===t)remote({action:'pause'}).catch(remoteError);};
  audio.addEventListener('playing',pausePC,{once:true});
  playAt(0,desktop.position);
  show('now');
};
$('drive').onclick=()=>{
  const on=document.body.classList.toggle('drive');
  $('drive').textContent=on?'Exit':'Drive';
  if(on&&current())show('now');
};
// --- Connection keeper ---------------------------------------------------
// Switching Wi-Fi <-> cellular (or Tailscale reconnecting) drops requests for a few
// seconds. Probe with backoff, then reload the library and resume audio by itself.
var isOffline=false, probeTimer, probeDelay=1500, unauthorized=false;
function online(){
  probeDelay=1500;
  $('status').textContent=LOCAL?'● On iPhone':tailnet?'● Tailnet':'● Wi-Fi';
  if(isOffline){isOffline=false;recoverAudio();}
}
function offline(){
  if(!isOffline){isOffline=true;$('status').textContent='Reconnecting…';}
  schedule(probeDelay);
}
function schedule(ms){clearTimeout(probeTimer);probeTimer=setTimeout(probe,ms);}
async function probe(){
  if(unauthorized)return;
  try{
    const res=await fetch('collections',{method:'HEAD',cache:'no-store'});
    if(res.status===401){unauthorized=true;$('status').textContent='Not paired';toast('Scan a new code on your PC.');return;}
    if(!res.ok)throw Error();
    const wasOffline=isOffline;
    online();
    if(wasOffline||!tracks.length)await load(); else sync();
    schedule(15000);
  }catch{
    isOffline=true;$('status').textContent='Reconnecting…';
    probeDelay=Math.min(probeDelay*1.6,15000);
    schedule(probeDelay);
  }
}
window.addEventListener('online',()=>{probeDelay=1500;probe();});
window.addEventListener('offline',offline);
window.addEventListener('pageshow',()=>probe());
document.addEventListener('visibilitychange',()=>{if(!document.hidden){probeDelay=1500;probe();}});
schedule(15000);

// Audio that survives a network switch: when the stream errors or stalls, reopen it at the
// same position once the PC is reachable again.
var resumeAt=null, wantPlay=false, stallTimer, retries=0;
audio.addEventListener('play',()=>{wantPlay=true;});
audio.addEventListener('pause',()=>{if(!audio.error&&!isOffline&&audio.readyState>2)wantPlay=false;});
audio.addEventListener('playing',()=>{retries=0;clearTimeout(stallTimer);});
audio.addEventListener('timeupdate',()=>{if(audio.currentTime>0)resumeAt=audio.currentTime;});
audio.addEventListener('error',()=>{
  // MEDIA_ERR_SRC_NOT_SUPPORTED with no progress = real format problem; anything else = network.
  if(audio.error?.code===4&&!resumeAt)return;
  streamLost();
});
for(const ev of ['stalled','waiting'])audio.addEventListener(ev,()=>{
  clearTimeout(stallTimer);
  stallTimer=setTimeout(()=>{if(audio.readyState<3&&wantPlay)streamLost();},8000);
});
function streamLost(){
  if(!current())return;
  if(retries>=8){toast('Playback lost. Tap play to retry.');retries=0;return;}
  retries++;
  probe().then(()=>{if(!isOffline)recoverAudio();});
}
function recoverAudio(){
  const t=current();
  if(!t||!wantPlay||(!audio.error&&audio.readyState>=3&&!audio.paused))return;
  const at=resumeAt||audio.currentTime||0;
  audio.src=srcFor(t.id);
  audio.addEventListener('loadedmetadata',()=>{try{audio.currentTime=at;}catch{}},{once:true});
  resume();
}