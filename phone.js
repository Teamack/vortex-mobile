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
  toastTimer = setTimeout(()=>box.hidden=true,Math.min(12000,3000+String(message).length*45));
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
// Standalone app: a song from an import still in progress, or one waiting for its file.
const playable=t=>!window.vortexLocal?.playable||window.vortexLocal.playable(t);
function describe(node,t) {
  const info = el('span');
  const st=t.pending?(window.vortexLocal?.stateOf?.(t)??''):'';
  const state={copying:' · Copying…',downloading:' · Downloading…','needs-file':' · Needs file: Import again'}[st]||'';
  info.append(el('b',t.title),el('small',t.artist+' · '+t.album+state));
  node.replaceChildren(image(t),info);
  node.classList.toggle('waiting',!!t.pending&&!playable(t));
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
let loadVersion=0;
async function load() {
  const version=++loadVersion;
  try {
    const code = location.hash.slice(1);
    history.replaceState(null,'',location.pathname);
    if (code) await fetch('pair',{method:'POST',headers:{'X-Pair':code}});
    await pending;
    const data = await request('library');
    if(version!==loadVersion)return;
    ({tracks,favorites,playlists,recent}=data);
    const old=byId;
    tracks=tracks.map(t=>old.has(t.id)?Object.assign(old.get(t.id),{pending:false},t):t);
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
  selecting=false;selected.clear();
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
  updateSelect();
  visible.slice(0,limit).forEach((t,i)=>{
    const row=el('div',null,'row');
    const track=button('',()=>{
      if(!selecting)return start(i,false);
      if(selected.has(t.id))selected.delete(t.id);else selected.add(t.id);
      row.classList.toggle('selected',selected.has(t.id));updateSelect();
    },'track');
    describe(track,t);
    track.classList.toggle('playing',t.id===current()?.id);
    row.classList.toggle('selected',selecting&&selected.has(t.id));
    const options=button('•••',()=>menu(t));
    options.setAttribute('aria-label','Options for '+t.title);
    row.append(track,el('time',t.duration>0?time(t.duration):'–:––'),options);
    list.append(row);
  });
  more(list,visible.length);
}
// Select mode: tap tracks to pick them, then edit them together (or edit the whole list).
let selecting=false;
const selected=new Set();
const selectBtn=button('Select',()=>{selecting=!selecting;selected.clear();render();});
const editBtn=button('Edit',()=>{
  const list=selecting?visible.filter(t=>selected.has(t.id)):visible;
  if(!list.length)return toast('Tap tracks to select them first.');
  if(!selecting&&list.length>1&&!confirm('Edit all '+list.length+' tracks in this list?'))return;
  editInfo(list);
});
const allBtn=button('All',()=>{
  const every=visible.every(t=>selected.has(t.id));
  for(const t of visible)every?selected.delete(t.id):selected.add(t.id);
  render();
});
editBtn.setAttribute('aria-label','Edit track info');
$('tools').append(selectBtn,allBtn,editBtn);
function updateSelect(){
  selectBtn.textContent=selecting?'Done':'Select';
  selectBtn.classList.toggle('active',selecting);
  allBtn.hidden=!selecting;
  allBtn.textContent=visible.length&&visible.every(t=>selected.has(t.id))?'None':'All';
  const n=visible.filter(t=>selected.has(t.id)).length;
  editBtn.textContent=selecting?'Edit '+n:'✎ Edit list';
  editBtn.disabled=selecting?!n:!visible.length;
  editBtn.classList.toggle('accent',selecting&&!!n);
  $('tracks').classList.toggle('selecting',selecting);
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
  box.replaceChildren(option('Edit info',()=>editInfo(t)),option('Play next',()=>enqueue(t,true)),option('Add to queue',()=>enqueue(t,false)),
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

/* --- Tag editor: the desktop editor's fields, groups and rules. Over the PC link it writes
   into the files on the PC; in the standalone app it updates VORTEX's copy on the iPhone.
   Several tracks at once, like the desktop: a field that differs across them shows as
   "Mixed" and is left alone unless you type in it. --- */
const MIXED=Symbol('mixed');
const asText=(f,v)=>f.type==='bool'?!!v:Array.isArray(v)?v.join('; '):String(v??'');
async function editInfo(list) {
  list=[].concat(list).filter(Boolean);
  if(!list.length)return;
  if(list.length>500)return toast('Edit up to 500 tracks at a time. Narrow the list with search or Select.');
  const multi=list.length>1;
  if(multi)toast('Reading '+list.length+' tracks…');
  const all=[];
  try{
    for(let i=0;i<list.length;i+=6) all.push(...await Promise.all(list.slice(i,i+6).map(t=>request('tags/'+t.id))));
  }catch(e){return toast(e.message||'Could not read this track’s info.');}
  const data=all[0];
  const box=$('editDialog'), inputs=new Map();
  const head=el('div',null,'line');
  head.append(el('h2',multi?'Edit '+list.length+' tracks':'Edit info'),button('×',()=>box.close()));
  const note=el('p',(data.writesFile?'Saves into the files on your PC, like the desktop editor.':'Saves in VORTEX on this iPhone. The audio files themselves are not changed.')+
    (multi?' Fields marked Mixed differ between tracks and stay as they are unless you change them.':''));
  const coverRow=el('div',null,'cover'), coverImg=el('img');
  const t0=list[0];
  coverImg.src=data.art?artSrc(t0.id):'icon.ico';coverImg.alt='';
  const pick=Object.assign(el('input'),{type:'file',accept:'image/*',hidden:true});
  pick.onchange=async()=>{
    const file=pick.files?.[0]; if(!file)return;
    try{
      // Re-encode to JPEG (handles HEIC from Photos) and keep it a sensible size.
      const bmp=await createImageBitmap(file), scale=Math.min(1,1400/Math.max(bmp.width,bmp.height));
      const c=Object.assign(document.createElement('canvas'),{width:Math.round(bmp.width*scale),height:Math.round(bmp.height*scale)});
      c.getContext('2d').drawImage(bmp,0,0,c.width,c.height);
      const jpg=await new Promise(ok=>c.toBlob(ok,'image/jpeg',.9));
      for(const t of list){
        const res=await fetch('cover/'+t.id,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:jpg});
        if(!res.ok)throw Error();
        artVersion.set(t.id,Date.now());t.art=true;
      }
      coverImg.src=artSrc(t0.id);
      toast(multi?'Cover saved to '+list.length+' tracks':'Cover saved');render();
      if(list.some(t=>t.id===current()?.id))$('cover').src=artSrc(current().id);
    }catch{toast('Could not save that picture.');}
    pick.value='';
  };
  coverRow.append(coverImg,button(multi?'Change cover for all':'Change cover',()=>pick.click()),pick);
  const form=el('form');
  form.onsubmit=e=>e.preventDefault();
  // Number the tracks in list order (sets Track # and "of"), like the desktop's auto-numbering.
  let numberBox=null;
  if(multi){
    const label=el('label',null,'check');
    numberBox=Object.assign(el('input'),{type:'checkbox'});
    label.append(numberBox,el('span','Number these tracks 1–'+list.length+' in list order'));
    form.append(label);
  }
  for(const g of data.groups){
    const fields=data.schema.filter(f=>f.group===g.key);
    if(!fields.length)continue;
    const section=el('details');section.open=g.key==='core';
    section.append(el('summary',g.label));
    for(const f of fields){
      const values=all.map(d=>asText(f,d.fields[f.key]));
      const mixed=values.some(v=>v!==values[0]);
      const v=all[0].fields[f.key];
      const label=el('label',null,f.type==='bool'?'check':'');
      let input;
      if(f.type==='multiline'){input=el('textarea');input.rows=f.rows||4;input.value=mixed?'':v||'';}
      else{
        input=el('input');
        if(f.type==='bool'){input.type='checkbox';input.checked=!mixed&&!!v;input.indeterminate=mixed;}
        else if(f.type==='date'){input.type='date';input.value=mixed?'':v||'';}
        else{
          input.value=mixed?'':asText(f,v);
          if(f.type==='number'){input.inputMode='numeric';input.pattern='[0-9]*';}
          if(f.type==='float')input.inputMode='decimal';
          if(f.type==='list'&&!mixed)input.placeholder='Separate several with ;';
        }
      }
      if(mixed&&f.type!=='bool')input.placeholder='Mixed · leave to keep each track’s own';
      let touched=false;
      input.addEventListener('input',()=>{touched=true;label.classList.add('changed');});
      input.addEventListener('change',()=>{touched=true;label.classList.add('changed');});
      if(mixed)label.classList.add('mixed');
      inputs.set(f.key,{f,input,original:mixed?MIXED:values[0],touched:()=>touched});
      const name=f.label==='of'?(f.key==='trackCount'?'Track count':'Disc count'):f.label;
      if(f.type==='bool')label.append(input,el('span',name));
      else label.append(el('span',name+(f.hint?' · '+f.hint:'')+(mixed?' · Mixed':'')),input);
      section.append(label);
    }
    form.append(section);
  }
  const save=button('Save',async()=>{
    const changes={};
    for(const [key,{f,input,original,touched}] of inputs){
      if(original===MIXED&&!touched())continue;
      const now=f.type==='bool'?input.checked:input.value.trim();
      if(original!==MIXED&&(now===original||(f.type!=='bool'&&now===String(original).trim())))continue;
      if(f.type==='list')changes[key]=now.split(';').map(s=>s.trim()).filter(Boolean);
      else if(f.type==='number'||f.type==='float'){
        if(now!==''&&!Number.isFinite(Number(now)))return toast(f.label+' must be a number.');
        changes[key]=now===''?(f.type==='float'?'':0):Number(now);
      }
      else changes[key]=f.type==='multiline'?input.value:now;
    }
    const numbering=numberBox?.checked;
    if(!Object.keys(changes).length&&!numbering)return box.close();
    save.disabled=true;
    let done=0;
    try{
      for(const [i,t] of list.entries()){
        save.textContent=multi?'Saving '+(i+1)+'/'+list.length+'…':'Saving…';
        const c=numbering?{...changes,track:i+1,trackCount:list.length}:changes;
        const res=await request('action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'edit',id:t.id,changes:c})});
        if(res.track)Object.assign(t,res.track);
        done++;
      }
      box.close();toast(multi?'Saved '+done+' tracks':'Saved');
    }catch{
      toast((done?'Saved '+done+' of '+list.length+'. ':'')+(LOCAL?'Could not save. Try again.':'Could not save. Is the file open or read-only on the PC?'));
      save.disabled=false;save.textContent='Save';
    }
    if(done){
      render();
      const t=current();
      if(t&&list.some(x=>x.id===t.id)){$('title').textContent=t.title;$('artist').textContent=t.artist+' · '+t.album;describe($('open'),t);setMeta(t);if(panel==='lyrics')loadLyrics();}
    }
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
  if(context)route();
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
  const items=visible.slice(), order=items.slice();
  if(random) mix(items);
  playAt(i,0,()=>{
    queue=items;original=order;shuffle=random;queueLimit=60;
  },items);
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
{const edit=button('✎',()=>editInfo(current()));edit.id='editNow';edit.setAttribute('aria-label','Edit track info');$('heart').before(edit);}
let waitingFor=null;
window.addEventListener('vortex-track-ready',e=>{
  if(e.detail!==waitingFor?.id)return;
  const {items,commit,offset}=waitingFor;
  waitingFor=null;
  const i=items.findIndex(t=>t.id===e.detail);
  if(i>=0)playAt(i,offset,commit,items);
});
function playAt(i,offset=0,commit=null,items=queue) {
  if(!items[i]) return;
  waitingFor=null;
  if(!playable(items[i])&&window.vortexLocal?.hurry?.(items[i])){
    // Still downloading from the PC: fetch it next and start it the moment it lands.
    waitingFor={id:items[i].id,items,commit,offset};
    toast('Downloading “'+items[i].title+'” first. It starts as soon as it’s on your iPhone.');
    return;
  }
  if(!playable(items[i])){
    // Waiting for its file (iOS closed VORTEX mid-import): skip ahead instead of stalling.
    const j=items.findIndex((t,k)=>k>i&&(playable(t)||window.vortexLocal?.stateOf(t)==='downloading'));
    toast('“'+items[i].title+'” still needs its file. Tap Import and pick it again.');
    if(j>=0)playAt(j,0,commit,items);
    return;
  }
  commit?.();lockArt=null;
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
  setMeta(t);
}
// Lock screen / Control Center. iOS shows a still picture there and freezes the page while
// locked, so a live visualizer is impossible; instead, when you lock the phone with the
// visualizer open, its current frame becomes the lock-screen artwork.
let lockArt=null;
function setMeta(t){
  if(!t||!('mediaSession' in navigator)||!window.MediaMetadata)return;
  const artwork=document.hidden&&lockArt&&panel==='vizPanel'?[{src:lockArt,sizes:'512x512',type:'image/jpeg'}]:t.art?[{src:new URL(artSrc(t.id),location.href).href}]:[];
  try{navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.album,artwork});}catch{}
}
$('cover').onerror=()=>{if(!$('cover').src.endsWith('icon.ico')) $('cover').src='icon.ico';};
// Standalone app: play straight from phone storage (blob URL) so background playback
// never depends on the service worker, which iOS may freeze while the screen is off.
const srcFor=id=>window.vortexLocal?.audioUrl?.(id)||'audio/'+id;
function resume() {
  context?.resume().catch(()=>{});
  audio.play().catch(e=>{if(e.name!=='AbortError') toast('Tap play or check the connection and format.');});
}
function toggle() { waitingFor=null; if(audio.paused) resume(); else audio.pause(); }
$('play').onclick=$('miniPlay').onclick=toggle;
function next(auto=false) {
  if(!queue.length) return;
  if(auto&&repeat===2) {audio.currentTime=0;resume();return;}
  if(index+1<queue.length) playAt(index+1);
  else if(!auto||repeat===1) playAt(0);
}
$('next').onclick=$('skip').onclick=()=>next();
$('prev').onclick=()=>{if(audio.currentTime>3)audio.currentTime=0;else playAt((index-1+queue.length)%queue.length);};
audio.onended=()=>{if(!waitingFor || window.vortexLocal?.stateOf(waitingFor.items.find(t=>t.id===waitingFor.id))!=='downloading')next(true);};
// Songs whose length could not be read at import get it the first time they load.
audio.addEventListener('loadedmetadata',()=>{
  const t=current(),d=audio.duration;
  if(!LOCAL||!t||t.duration>0||!(d>0&&Number.isFinite(d)))return;
  t.duration=d;
  request('action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'duration',id:t.id,seconds:d})}).catch(()=>{});
  if(page==='library')render();
});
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
  audio.volume=v;
  applyMute();
  if(!fxAudible()&&Math.abs(audio.volume-v)>.01) toast('Use your phone’s volume buttons.');
};
if('mediaSession' in navigator) {
  for(const [action,fn] of Object.entries({play:resume,pause:()=>audio.pause(),nexttrack:()=>next(),previoustrack:$('prev').onclick})) {
    try{navigator.mediaSession.setActionHandler(action,fn);}catch{}
  }
}

let context, analyser, gain, filters=[], enabled=false, frame, activeCue;
const motion=createMusicMotion(), motionBins=new Float32Array(512);
const frequencies=[31,62,125,250,500,1000,2000,4000,8000,16000];
function effects() {
  if(!context){
    context=new (window.AudioContext||window.webkitAudioContext)();
    analyser=context.createAnalyser();
    analyser.fftSize=1024;
    gain=context.createGain();
    gain.gain.value=0; // silent until the EQ needs it (see applyMute)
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
// The visualizer normally needs no mirror at all (see "Visualizer analysis" below); it only
// falls back to listening to one for songs it cannot analyse ahead of time.
const vizNeedsLive=()=>page==='now'&&panel==='vizPanel'&&vizLive.has(current()?.id);
const wantFx=()=>!!context&&!document.hidden&&(enabled||vizNeedsLive())&&!!current()&&!audio.paused;
/* When the mirror is used for the visualizer it only LISTENS (output gain 0): what you hear
   stays the plain <audio> element. Only the EQ makes the mirror audible. */
const fxAudible=()=>fxLive&&enabled;
function applyMute(){
  audio.muted=fxAudible()||userMuted;
  if(gain)gain.gain.value=fxAudible()&&!userMuted?Number($('volume').value)/100:0;
}
function dropFx(){fxLive=false;fx.pause();applyMute();}
function route(){
  if(!wantFx()){if(fxLive||!fx.paused)dropFx();return;}
  const id=current().id;
  if(fx.dataset.id!==id){fx.dataset.id=id;fx.src=srcFor(id);}
  if(Math.abs(fx.currentTime-audio.currentTime)>(fxAudible()?.6:.2)){try{fx.currentTime=audio.currentTime;}catch{}}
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
// Re-sync the mirror when it drifts. Inaudible for the visualizer; with the EQ on (mirror is
// what you hear) only correct a clearly audible drift, since every seek is a small skip.
audio.addEventListener('timeupdate',()=>{if(fxLive&&Math.abs(fx.currentTime-audio.currentTime)>(fxAudible()?.6:.2)){try{fx.currentTime=audio.currentTime;}catch{}}});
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

/* --- Visualizer analysis --------------------------------------------------------------
   Live analysis meant playing a second hidden copy of the song through Web Audio and
   constantly re-syncing it to the real one: on iPhone that stuttered the music and made the
   picture jump. Instead each song is decoded once, in the background, into a small table of
   spectrum frames, and the visualizer reads the frame for audio.currentTime. Playback itself
   is never touched, and the picture stays locked to the music through seeks and pauses. */
const vizCache=new Map(), vizPending=new Map(), vizLive=new Set();
let vizChain=Promise.resolve();
const FFT=512, HALF=256;
const blackman=new Float32Array(FFT).map((_,n)=>.42-.5*Math.cos(2*Math.PI*n/FFT)+.08*Math.cos(4*Math.PI*n/FFT));
const fftRev=new Uint16Array(FFT), fftCos=new Float32Array(HALF), fftSin=new Float32Array(HALF);
for(let i=0;i<FFT;i++){let r=0;for(let b=0;b<9;b++)r|=((i>>b)&1)<<(8-b);fftRev[i]=r;}
for(let i=0;i<HALF;i++){fftCos[i]=Math.cos(-2*Math.PI*i/FFT);fftSin[i]=Math.sin(-2*Math.PI*i/FFT);}
function fft(re,im){
  for(let i=0;i<FFT;i++){const j=fftRev[i];if(j>i){let x=re[i];re[i]=re[j];re[j]=x;x=im[i];im[i]=im[j];im[j]=x;}}
  for(let size=2;size<=FFT;size*=2){
    const half=size/2,step=FFT/size;
    for(let i=0;i<FFT;i+=size)for(let k=0;k<half;k++){
      const c=fftCos[k*step],s=fftSin[k*step],a=i+k,b=a+half;
      const tr=re[b]*c-im[b]*s,ti=re[b]*s+im[b]*c;
      re[b]=re[a]-tr;im[b]=im[a]-ti;re[a]+=tr;im[a]+=ti;
    }
  }
}
const SKIPPED=Symbol('skipped');
async function analyze(t){
  const Off=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  const seconds=t.duration>0?t.duration:(current()?.id===t.id&&audio.duration>0&&Number.isFinite(audio.duration)?audio.duration:0);
  // Very long mixes would need too much memory to decode on a phone: those use live analysis.
  if(!Off||!(seconds>0)||seconds>900||t.size>64e6)throw Error('live');
  const rate=Math.max(8000,Math.min(22050,Math.floor(80e6/(seconds*2*4))));
  const res=await fetch(srcFor(t.id));
  if(!res.ok)throw Error('fetch');
  if(Number(res.headers.get('content-length'))>64e6){res.body?.cancel();throw Error('live');}
  const encoded=await res.arrayBuffer();
  if(current()?.id!==t.id)throw SKIPPED;
  if(encoded.byteLength>64e6)throw Error('live');
  const buf=await new Promise((ok,fail)=>{const p=new Off(1,1,rate).decodeAudioData(encoded,ok,fail);p?.then?.(ok,fail);});
  const chans=[];for(let c=0;c<buf.numberOfChannels;c++)chans.push(buf.getChannelData(c));
  const len=buf.length,sr=buf.sampleRate,dur=len/sr;
  const fps=Math.max(20,Math.min(60,Math.floor(60000/dur))), hop=sr/fps, frames=Math.max(1,Math.floor(len/hop));
  const tau=Math.pow(.8,60/fps); // same smoothing an AnalyserNode applies at 60 fps
  const data=new Uint8Array(frames*HALF), re=new Float32Array(FFT), im=new Float32Array(FFT), smooth=new Float32Array(HALF);
  for(let f=0;f<frames;f++){
    const start=Math.round(f*hop)-FFT; // window ends at the frame's time, like a live analyser
    for(let n=0;n<FFT;n++){
      const i=start+n;let v=0;
      if(i>=0&&i<len){for(const ch of chans)v+=ch[i];v/=chans.length;}
      re[n]=v*blackman[n];im[n]=0;
    }
    fft(re,im);
    for(let k=0;k<HALF;k++){
      smooth[k]=tau*smooth[k]+(1-tau)*Math.hypot(re[k],im[k])/FFT;
      const db=20*Math.log10(smooth[k]||1e-12);
      data[f*HALF+k]=Math.max(0,Math.min(255,Math.round((db+130)*2))); // −130…−2.5 dB, ½ dB steps
    }
    if(f%300===299){await new Promise(ok=>setTimeout(ok,0));if(current()?.id!==t.id)throw SKIPPED;}
  }
  return {data,frames,fps,hz:sr/FFT};
}
// Analysis data for a track, 'live' for the fallback, or null while it is being prepared.
function vizSource(t){
  if(!t)return null;
  if(vizCache.has(t.id))return vizCache.get(t.id);
  if(vizLive.has(t.id))return 'live';
  if(!vizPending.has(t.id)){
    // One song at a time, so skipping through tracks never stacks up decodes in memory.
    const job=vizChain.then(()=>current()?.id===t.id?analyze(t):Promise.reject(SKIPPED)).then(env=>{
      vizCache.set(t.id,env);
      while(vizCache.size>3)vizCache.delete(vizCache.keys().next().value);
    },e=>{
      if(e===SKIPPED)return;
      vizLive.add(t.id);
      if(vizNeedsLive())try{effects();}catch{}
    }).finally(()=>{vizPending.delete(t.id);draw();});
    vizPending.set(t.id,job);vizChain=job;
  }
  return null;
}
function vizFrame(env,time){
  const f=Math.min(env.frames-1,Math.max(0,Math.floor(time*env.fps)));
  for(let k=0;k<HALF;k++){
    const db=env.data[f*HALF+k]/2-130;
    motionBins[k]=db;
    bins[k]=Math.max(0,Math.min(255,Math.round(255*(db+100)/70))); // AnalyserNode byte scale
  }
  motionBins.fill(-200,HALF);bins.fill(0,HALF);
}
let vizErrors=0, lastDraw=0, lastLevels={time:0,bass:0,mid:0,high:0,hit:0};
function snapshotViz(){
  if(page!=='now'||panel!=='vizPanel'||!current())return null;
  try{
    // Render a fresh frame and copy it in the same task, before WebGL clears its buffer.
    const scene=window.vortexScenes($('mode').value,lastLevels);
    const src=scene?$('scene'):$('bars');
    if(!scene)drawBars();
    if(!src.width||!src.height)return null;
    const out=Object.assign(document.createElement('canvas'),{width:512,height:512}),side=Math.min(src.width,src.height);
    out.getContext('2d').drawImage(src,(src.width-side)/2,(src.height-side)/2,side,side,0,0,512,512);
    return out.toDataURL('image/jpeg',.85);
  }catch{return null;}
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){lockArt=snapshotViz();if(lockArt)setMeta(current());}
  else if(lockArt){lockArt=null;setMeta(current());}
});
const finite=(v,max=1.25)=>Number.isFinite(v)?Math.min(max,Math.max(0,v)):0;
function drawBars(){
  const bars=$('bars'),c=bars.getContext('2d');
  if(!c)return;
  const w=Math.max(1,Math.round(bars.clientWidth*Math.min(2,devicePixelRatio))),h=Math.max(1,Math.round(bars.clientHeight*Math.min(2,devicePixelRatio)));
  if(bars.width!==w||bars.height!==h){bars.width=w;bars.height=h;}else c.clearRect(0,0,w,h);
  for(let i=0;i<40;i++){
    c.fillStyle='hsl('+(182+2*i)+' 95% 60%)';
    c.fillRect(i*w/40,h,w/48,-Math.max(2,bins[i*3]/255*h));
  }
}
function draw() {
  cancelAnimationFrame(frame);frame=0;
  if(panel!=='vizPanel'||page!=='now'||document.hidden)return;
  const now=performance.now();
  // ~60 fps cap: ProMotion screens would otherwise render 120 heavy frames a second.
  if(audio.paused||now-lastDraw>=15){
    lastDraw=now;
    try{
      const src=vizSource(current());
      let hz=43;
      if(src&&src!=='live'){vizFrame(src,audio.currentTime);hz=src.hz;}
      else if(src==='live'&&!context){effects();motionBins.fill(-200);bins.fill(0);}
      else if(src==='live'&&analyser&&fxLive){
        analyser.getByteFrequencyData(bins);
        analyser.getFloatFrequencyData(motionBins);
        hz=context.sampleRate/analyser.fftSize;
      }else{motionBins.fill(-200);bins.fill(0);} // still preparing: calm, not frozen garbage
      // Scenes take bass/mid/high/hit/time (same as the desktop), not raw bins.
      const m=motion(motionBins,hz,now);
      // Never hand the GPU NaN/Infinity, and keep time small enough for float precision.
      const levels=lastLevels={time:Number.isFinite(m.time)?m.time%4096:0,bass:finite(m.bass),mid:finite(m.mid),high:finite(m.high),hit:finite(m.hit,1)};
      const bars=$('bars');
      bars.hidden=window.vortexScenes($('mode').value,levels);
      if(!bars.hidden)drawBars();
      vizErrors=0;
    }catch(e){
      // One bad frame should not freeze the visualizer; repeated failures fall back to Bars.
      console.warn(e);
      if(++vizErrors>5&&$('mode').value!=='bars'){vizErrors=0;$('mode').value='bars';toast('Visualizer hit a problem. Switched to Bars.');}
    }
  }
  if(!audio.paused) frame=requestAnimationFrame(draw);
}
$('mode').onchange=()=>{vizErrors=0;draw();};
// Coming back from the lock screen or another app: start drawing again.
document.addEventListener('visibilitychange',()=>{if(!document.hidden)draw();});
window.addEventListener('pageshow',draw);
window.app.resizeCanvas=draw;
$('expandViz').hidden=!(document.fullscreenEnabled||document.webkitFullscreenEnabled);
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
  // Only the EQ needs Web Audio up front; the visualizer analyses songs on its own.
  if(panel==='eq'){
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