'use strict';
/* Standalone VORTEX for iPhone: runs entirely on the phone. Registers the service
   worker that serves the player's data from IndexedDB, adds Import from Files,
   then starts the shared phone player (phone.js). */
(async () => {
  const AUDIO = /\.(mp3|m4a|m4b|aac|mp4|flac|wav|aiff?|aifc|caf|ogg|oga|opus|webm)$/i;
  const LYRICS = /\.(lrc|srt)$/i;
  const status = document.getElementById('status');
  const say = text => { if (status) status.textContent = text; };
  let importing = false, booted = false;

  function boot() {
    if (booted) return;
    booted = true;
    const s = document.createElement('script');
    s.src = 'phone.js';
    document.body.append(s);
  }

  const hosted = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (hosted) document.getElementById('openInSafari')?.remove();
  else return say('Open the web address');
  if (!('serviceWorker' in navigator) || !window.indexedDB) {
    say('Unsupported');
    document.getElementById('tracks').textContent = 'Open this page in Safari on iOS 16 or later.';
    return;
  }
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    let hadController = !!navigator.serviceWorker.controller;
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !importing) reg.update().catch(() => {}); });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) { hadController = true; return; } // first install, handled below
      // Never reload in the middle of an import or a song: that is what made VORTEX
      // "forget" an import after the screen went dark and an update arrived.
      const audio = document.querySelector('audio');
      const apply = () => {
        if (importing) return window.addEventListener('vortex-import-done', apply, { once: true });
        if (audio && !audio.paused) return audio.addEventListener('pause', apply, { once: true });
        location.reload();
      };
      if (importing || (audio && !audio.paused)) window.app?.toast?.('VORTEX updated. It will reload when it is idle.');
      apply();
    });
    if (!navigator.serviceWorker.controller) {
      // First visit: wait until the worker controls this page, so data routes go to the phone's storage.
      await new Promise(ok => {
        navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true });
        setTimeout(ok, 4000);
      });
      if (!navigator.serviceWorker.controller) {
        // Reload once to let the worker take over; never loop (Private Browsing, storage off).
        const tries = Number(sessionStorage.getItem('vortex-sw-reload') || 0);
        if (tries < 2) { sessionStorage.setItem('vortex-sw-reload', String(tries + 1)); location.reload(); return; }
        say('Offline setup failed');
        document.getElementById('tracks').textContent = 'VORTEX could not start its storage. Turn off Private Browsing, then close and reopen VORTEX.';
        return;
      }
    }
    sessionStorage.removeItem('vortex-sw-reload');
  } catch (e) {
    say('Offline setup failed');
    document.getElementById('tracks').textContent = 'Could not start offline storage: ' + (e.message || e);
    return;
  }
  navigator.storage?.persist?.().catch(() => {});

  // Songs play from blob URLs made straight from IndexedDB, not through the service
  // worker: iOS can freeze the worker while the screen is off, which cut playback.
  // Blob handles load in the background so a large library never holds up startup.
  // Songs still in the import queue play straight from the file that was picked.
  const blobs = new Map(), urls = new Map(), loading = new Map(), picked = new Map(), finished = new Set();
  function load(id) {
    if (blobs.has(id)) return Promise.resolve(blobs.get(id));
    if (!loading.has(id)) loading.set(id, VortexDB.audioBlob(id).then(b => { loading.delete(id); if (b) blobs.set(id, b); return b; }));
    return loading.get(id);
  }
  function audioUrl(id) {
    if (urls.has(id)) return urls.get(id);
    const blob = blobs.get(id) || picked.get(id);
    if (!blob) { load(id); return null; } // phone.js falls back to the service-worker route
    if (picked.has(id)) bump(id); // you want it now: copy it next
    const url = URL.createObjectURL(blob);
    urls.set(id, url);
    return url;
  }
  function forget(ids) {
    for (const id of ids) { if (urls.has(id)) URL.revokeObjectURL(urls.get(id)); urls.delete(id); blobs.delete(id); finished.delete(id); lostIds.delete(id); picked.delete(id); remoteIds?.delete(id); extIds?.delete(id); }
    queue = queue.filter(id => !ids.includes(id));
    updateBar();
  }
  async function warm() {
    try {
      const db = await VortexDB.open();
      await new Promise((ok, fail) => {
        const req = db.transaction('audio').objectStore('audio').openCursor();
        req.onsuccess = () => { const c = req.result; if (!c) return ok(); if (!blobs.has(c.key)) blobs.set(c.key, c.value); c.continue(); };
        req.onerror = () => fail(req.error);
      });
    } catch {}
  }

  const toast = msg => window.app?.toast ? window.app.toast(msg) : say(msg);
  const sizeText = n => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : (n / 1e6).toFixed(0) + ' MB';
  const base = name => name.replace(/\.[^.]+$/, '').toLowerCase();
  const pause = ms => new Promise(ok => setTimeout(ok, ms));
  const refresh = () => document.getElementById('refresh').click();
  // A picked file that iOS took back (screen locked, app suspended, iCloud evicted it).
  const lostFile = e => e && ['NotReadableError', 'NotFoundError', 'NotAllowedError'].includes(e.name);

  // Instant id from name and size, so a picked folder lists at once without reading any file.
  async function quickId(file) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(file.size + ':' + file.name)));
    return 'q' + [...digest.slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // Fallback only, for files whose headers gave no duration: ask the phone's decoder,
  // briefly. iOS often ignores preload without a tap, so a timeout means "unknown", not "broken".
  function probe(blob, ms = 4000) {
    return new Promise(ok => {
      const a = new Audio(), url = URL.createObjectURL(blob);
      const finish = d => { clearTimeout(t); a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); ok(d); };
      const t = setTimeout(() => finish(0), ms);
      a.preload = 'metadata';
      a.onloadedmetadata = () => finish(Number.isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => finish(-1);
      a.src = url;
      a.load();
    });
  }
  // Formats some iPhones cannot play at all: reject them up front instead of storing dead files.
  const tester = document.createElement('audio');
  const NEEDS_CHECK = { ogg: 'audio/ogg; codecs="vorbis"', oga: 'audio/ogg; codecs="vorbis"', opus: 'audio/ogg; codecs="opus"', webm: 'audio/webm' };
  const unplayable = ext => NEEDS_CHECK[ext] && !tester.canPlayType(NEEDS_CHECK[ext]) && !(ext === 'opus' && tester.canPlayType('audio/webm; codecs="opus"'));
  const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', caf: 'audio/x-caf', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' };

  function guess(name) {
    const stem = name.replace(/\.[^.]+$/, '').replace(/^\d+[\s.\-_]+/, '');
    const parts = stem.split(/\s+-\s+/);
    return parts.length > 1 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { title: stem.trim() };
  }

  // --- Keep the screen awake while the queue runs --------------------------------
  let wakeLock = null;
  async function stayAwake() {
    try { if (navigator.wakeLock && !document.hidden && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {}
  }
  async function sleepOk() { try { await wakeLock?.release(); } catch {} wakeLock = null; }

  // --- Progress bar: small, out of the way; the library stays usable -------------
  const bar = document.createElement('div');
  bar.id = 'importing'; bar.hidden = true; bar.setAttribute('role', 'status');
  bar.innerHTML = '<div class="top"><b></b><button type="button" class="hide" aria-label="Hide">⌄</button></div><progress max="1" value="0"></progress>' +
    '<p class="hint"></p><div class="acts"><button type="button" class="pause"></button><button type="button" class="drop">Remove unfinished</button><button type="button" class="pick">Pick files</button></div>';
  const $b = sel => bar.querySelector(sel);
  document.body.append(bar);
  let queue = [], running = false, paused = false, total = 0, copied = 0, failed = [], lostIds = new Set(), barHidden = false;
  // Songs queued from the PC (Import → From my PC): local id → PC id. They need no picked file,
  // so they resume by themselves after iOS closes VORTEX.
  const remoteIds = new Map();
  let pcLink = null, pcWaiting = false, pcRetry = null;
  // Cloud folders (Google Drive, drive.js): local id → {kind, ref, name, size}. Like PC songs they
  // need no picked file, so the queue resumes after iOS closes VORTEX. A source registers
  // fetch(item) → File and authorize() (needs a tap: sign-in popups require one).
  const extIds = new Map(), sources = {};
  let needsAuth = null; // kind waiting for a sign-in tap
  const lyricsByName = new Map();
  let staging = 0, writes = Promise.resolve();
  function stage(fn) {
    return (...args) => {
      staging++; updateBar();
      const task = writes.then(() => fn(...args));
      writes = task.catch(() => {});
      return task.finally(() => { staging--; updateBar(); });
    };
  }
  function updateBar() {
    const wasBusy = importing;
    importing = staging > 0 || running || picked.size > 0 || ((remoteIds?.size > 0 || extIds?.size > 0) && !paused);
    window.vortexImporting = importing;
    if (wasBusy && !importing) window.dispatchEvent(new Event('vortex-import-done'));
    const left = queue.length, waiting = lostIds.size;
    const show = !barHidden && (running || left > 0 || waiting > 0);
    bar.hidden = !show;
    importBtn.textContent = left ? '＋ ' + (total - left) + '/' + total : '＋ Import';
    if (!show) return;
    if (left || running) {
      const fromPC = queue.some(id => remoteIds.has(id));
      const cloud = queue.map(id => extIds.get(id)).find(Boolean);
      if (needsAuth) {
        $b('b').textContent = 'Sign in to keep downloading · ' + Math.min(total, total - left) + ' of ' + total;
        $b('progress').value = total ? (total - left) / total : 0; $b('progress').hidden = false;
        $b('.hint').textContent = (sources[needsAuth]?.label || 'The cloud') + ' sign-in expired. Tap Continue to pick up where it stopped.';
        $b('.pause').hidden = false; $b('.pause').textContent = 'Continue';
        $b('.drop').hidden = $b('.pick').hidden = true;
        return;
      }
      $b('b').textContent = (paused ? 'Paused · ' : pcWaiting ? (cloud && !fromPC ? 'Waiting for a connection · ' : 'Waiting for your PC · ') : fromPC ? 'Downloading from PC · ' : cloud ? 'Downloading from ' + (sources[cloud.kind]?.label || 'the cloud') + ' · ' : 'Copying into VORTEX · ') + Math.min(total, total - left) + ' of ' + total;
      $b('progress').value = total ? (total - left) / total : 0;
      $b('progress').hidden = false;
      $b('.hint').textContent = pcWaiting ? (cloud && !fromPC ? 'No internet right now. Downloads continue by themselves when it’s back.' : 'Can’t reach the PC. Keep Tailscale on here and VORTEX running on the PC; downloads continue by themselves.') :
        fromPC || cloud ? 'Browse and play while this runs. If iOS closes VORTEX, downloads pick up again next time you open it.' :
        'You can browse and play while this runs, even songs still waiting. Keep VORTEX open: if iOS closes it, the rest wait for you to pick them again.';
      $b('.pause').hidden = false; $b('.pause').textContent = paused ? 'Resume' : pcWaiting ? 'Retry now' : 'Pause';
      $b('.drop').hidden = $b('.pick').hidden = true;
    } else {
      $b('b').textContent = waiting + ' song' + (waiting === 1 ? '' : 's') + ' still need their file';
      $b('progress').hidden = true;
      $b('.hint').textContent = 'iOS closed VORTEX before they were copied. Pick the same songs again and only these finish; the rest are skipped.';
      $b('.pause').hidden = true; $b('.drop').hidden = $b('.pick').hidden = false;
    }
  }
  $b('.hide').onclick = () => { barHidden = true; updateBar(); };
  $b('.pause').onclick = () => {
    if (needsAuth) {
      // Must run inside this tap: the sign-in popup is blocked otherwise.
      const kind = needsAuth;
      Promise.resolve(sources[kind]?.authorize()).then(() => { needsAuth = null; paused = false; work(); updateBar(); })
        .catch(e => toast('Sign-in didn’t finish: ' + (e?.message || e)));
      return;
    }
    if (pcWaiting && !paused) { clearTimeout(pcRetry); pcWaiting = false; work(); return updateBar(); }
    paused = !paused; if (!paused) work(); updateBar();
  };
  $b('.pick').onclick = () => picker.click();
  $b('.drop').onclick = async () => {
    if (!confirm('Remove the ' + lostIds.size + ' unfinished songs from VORTEX?')) return;
    const ids = [...lostIds]; lostIds.clear();
    await VortexDB.remove(ids).catch(() => {}); forget(ids); updateBar(); refresh();
  };
  document.addEventListener('visibilitychange', () => { if (running && !document.hidden) stayAwake(); });

  function bump(id) {
    const i = queue.indexOf(id);
    if (i > 0) { queue.splice(i, 1); queue.unshift(id); }
  }

  async function store(meta, file, type, art, lyr) {
    const blob = file.type ? file : new Blob([file], { type });
    try { return await VortexDB.addTrack(meta, blob, art, lyr); }
    catch (e) {
      if (e && e.name === 'QuotaExceededError') throw e;
      // iOS sometimes refuses to store a File straight from the Files picker
      // ("Error preparing Blob/File data"). Copying the bytes first works around it.
      if (file.size > 400e6) throw e;
      const copy = new Blob([await file.arrayBuffer()], { type });
      return VortexDB.addTrack(meta, copy, art, lyr);
    }
  }

  // Copy one queued song into storage: real length, tags, cover, lyrics.
  async function copyOne(id, file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (unplayable(ext)) return 'unplayable';
    let duration = await VortexTags.readDuration(file);
    if (!duration) {
      const d = await probe(file);
      if (d < 0) { await file.slice(0, 1).arrayBuffer(); return 'unplayable'; }
      duration = d;
    }
    const tags = await VortexTags.readTags(file);
    const g = guess(file.name);
    const type = file.type || TYPES[ext] || 'audio/mpeg';
    const art = tags.picture?.data?.length ? new Blob([tags.picture.data], { type: tags.picture.type }) : null;
    const cur = await VortexDB.get('tracks', id).catch(() => null);
    let meta = VortexDB.withFileTags({
      id, file: file.name, size: file.size, added: cur?.added || Date.now(), duration: duration || 0,
      title: tags.title || g.title || file.name, artist: tags.artist || g.artist || 'Unknown Artist',
      album: tags.album || 'Unknown Album', albumArtist: tags.albumArtist || '', genre: tags.genre || '',
      year: tags.year || '', track: (tags.track || '').split('/')[0], disc: (tags.disc || '').split('/')[0],
      codec: ext.toUpperCase(), bitrate: duration > 0 ? Math.round(file.size * 8 / duration / 1000) : '', art: !!art
    }, tags.extra);
    if (cur?.edited && !cur.pendingChanges) {
      // You edited it while it was waiting: your changes win over the file's tags.
      for (const k of ['title', 'artist', 'albumArtist', 'album', 'genre', 'year', 'track', 'disc', 'bpm', 'comment']) if (k in cur) meta[k] = cur[k];
      meta = { ...meta, tags: { ...meta.tags, ...(cur.tags || {}) }, edited: true };
    }
    for (const k of ['plays', 'lastPlayed']) if (cur && k in cur) meta[k] = cur[k];
    if (cur?.art) meta.art = true; // a cover you set while waiting
    const lyr = lyricsByName.get(base(file.name)) || (tags.lyrics ? { format: /^\s*\[\d{1,3}:\d{2}/m.test(tags.lyrics) ? 'lrc' : 'txt', text: tags.lyrics } : null);
    if (!await store(meta, file, type, cur?.art ? null : art, lyr)) return 'gone';
    return 'ok';
  }

  // --- From my PC ----------------------------------------------------------------
  const pcError = (name, message) => Object.assign(Error(message), { name });
  async function pcFetch(path, options = {}) {
    if (!pcLink) throw pcError('Unpaired', 'Not linked to a PC');
    let r;
    try { r = await fetch(pcLink.base + path, { ...options, cache: 'no-store', headers: { ...(options.headers || {}), Authorization: 'Bearer ' + pcLink.token } }); }
    catch { throw pcError('Offline', 'Can’t reach the PC'); }
    if (r.status >= 500 || r.status === 408 || r.status === 429) throw pcError('Offline', 'PC unavailable');
    if (r.status === 401) throw pcError('Unpaired', 'The PC no longer knows this iPhone. Pair again.');
    if (!r.ok) throw pcError('PCError', 'The PC answered ' + r.status);
    return r;
  }
  const pcHost = address => String(address || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  async function pcPair(address, code) {
    const host = pcHost(address);
    if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) throw Error('Enter the PC address shown in VORTEX on the PC.');
    // Always https (Tailscale serve); plain http only for a PC server on this same device (testing).
    const base = (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'http://' : 'https://') + host;
    let r;
    try { r = await fetch(base + '/pair', { method: 'POST', headers: { 'X-Pair': String(code || '').trim() }, cache: 'no-store' }); }
    catch { throw Error('Can’t reach ' + host + '. Is Tailscale on here, VORTEX sharing on the PC, and “tailscale serve” set up?'); }
    if (r.status === 403) throw Error('That code didn’t work. Codes last two minutes and work once: make a new one on the PC.');
    if (!r.ok) throw Error('The PC answered ' + r.status + '.');
    const { token, name } = await r.json();
    pcLink = { base, token, name: name || host, paired: Date.now() };
    await VortexDB.put('meta', pcLink, 'pcLink');
    return pcLink;
  }
  async function pcUnlink() {
    clearTimeout(pcRetry); pcWaiting = false;
    pcLink = null; await VortexDB.put('meta', null, 'pcLink').catch(() => {});
    for (const [id] of remoteIds) { lostIds.add(id); queue = queue.filter(q => q !== id); }
    remoteIds.clear(); updateBar(); refresh();
  }
  const pcLibrary = async () => (await pcFetch('/library')).json();
  const localId = rid => 'r' + String(rid).replace(/[^\w-]/g, '');
  // Queue PC songs: they are listed at once with their real titles, then download in turn.
  async function queueRemote(tracks, playlistName) {
    const known = new Map((await VortexDB.all('tracks').catch(() => [])).map(t => [t.id, t]));
    const songKey = t => [t.title, t.artist, t.album].join('|').toLowerCase();
    const local = new Map([...known.values()].filter(t => !t.pending && !t.remote).map(t => [songKey(t), t.id]));
    const fresh = [], ids = [], pending = new Map();
    for (const r of tracks) {
      const id = localId(r.id), have = known.get(id);
      if (playlistName && !have && local.has(songKey(r))) { ids.push(local.get(songKey(r))); continue; }
      ids.push(id);
      if (have && !have.pending) continue;
      if (!have) fresh.push({ id, file: (r.title || r.id) + '', size: 0, added: Date.now(), duration: r.duration || 0, pending: true, remote: r.id,
        title: r.title || 'Untitled', artist: r.artist || 'Unknown Artist', album: r.album || 'Unknown Album', albumArtist: r.albumArtist || '',
        genre: r.genre || '', year: r.year ? String(r.year) : '', track: r.track ? String(r.track) : '', disc: r.disc ? String(r.disc) : '',
        bpm: r.bpm ? String(r.bpm) : '', codec: r.codec || '', bitrate: r.bitrate || '', art: false });
      if (!remoteIds.has(id)) pending.set(id, r.id);
    }
    if (fresh.length) await VortexDB.putTracks(fresh);
    for (const [id, rid] of pending) {
      remoteIds.set(id, rid); lostIds.delete(id); queue.push(id); total++;
    }
    const playlist = playlistName && VortexDB.upsertPlaylist(playlistName, ids);
    barHidden = false; paused = false; updateBar(); refresh();
    work();
    if (playlist) { await playlist; refresh(); }
    return { queued: pending.size, have: ids.length - pending.size };
  }
  async function copyRemote(id, rid) {
    const cur = await VortexDB.get('tracks', id).catch(() => null);
    if (!cur) return 'gone';
    const res = await pcFetch('/audio/' + encodeURIComponent(rid));
    const type = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0];
    let blob = await res.blob();
    if (!blob.type) blob = new Blob([blob], { type });
    let fields = null, art = null, lyr = null;
    try { fields = (await (await pcFetch('/tags/' + encodeURIComponent(rid))).json()).fields; } catch (e) { if (e.name === 'Offline' || e.name === 'Unpaired') throw e; }
    try { art = await (await pcFetch('/art/' + encodeURIComponent(rid))).blob(); if (!art.size) art = null; } catch (e) { if (e.name === 'Offline' || e.name === 'Unpaired') throw e; }
    try { const l = await (await pcFetch('/lyrics/' + encodeURIComponent(rid))).json(); if (l && l.text) lyr = { format: l.format || 'lrc', text: l.text }; } catch (e) { if (e.name === 'Offline' || e.name === 'Unpaired') throw e; }
    if (!lyr && fields?.lyrics) lyr = { format: /^\s*\[\d{1,3}:\d{2}/m.test(fields.lyrics) ? 'lrc' : 'txt', text: fields.lyrics };
    const duration = cur.duration > 0 ? cur.duration : await VortexTags.readDuration(blob);
    let meta = { ...cur, size: blob.size, duration: duration || 0, art: !!art || !!cur.art,
      bitrate: cur.bitrate || (duration > 0 ? Math.round(blob.size * 8 / duration / 1000) : '') };
    delete meta.pending;
    if (fields && (!cur.edited || cur.pendingChanges)) meta = VortexDB.withDesktopFields(meta, fields);
    if (remoteIds.get(id) !== rid || !await VortexDB.addTrack(meta, blob, cur.art ? null : art, lyr)) return 'gone';
    return 'ok';
  }

  // Queue songs from a cloud folder: listed at once (from their file names), downloaded in turn.
  async function queueExternal(kind, items) {
    const known = await VortexDB.all('tracks').catch(() => []);
    const byId = new Map(known.map(t => [t.id, t])), byFile = new Set(known.filter(t => !t.pending).map(t => t.file + '|' + t.size));
    const fresh = [], pending = new Map();
    let queued = 0, have = 0;
    for (const it of items) {
      const cur = byId.get(it.id);
      if ((cur && !cur.pending) || byFile.has(it.name + '|' + it.size)) { have++; continue; } // already on the iPhone
      if (!cur) {
        const g = guess(it.name), ext = it.name.split('.').pop().toLowerCase();
        fresh.push({ id: it.id, file: it.name, size: it.size || 0, added: Date.now(), duration: 0, pending: true, ext: { kind, ref: it.ref, name: it.name, size: it.size || 0 },
          title: g.title || it.name, artist: g.artist || 'Unknown Artist', album: it.album || 'Unknown Album', albumArtist: '', genre: '',
          year: '', track: '', disc: '', codec: ext.toUpperCase(), bitrate: '', art: false });
      }
      if (!extIds.has(it.id)) pending.set(it.id, { kind, ref: it.ref, name: it.name, size: it.size || 0 });
    }
    if (fresh.length) await VortexDB.putTracks(fresh);
    for (const [id, item] of pending) {
      extIds.set(id, item); lostIds.delete(id); queue.push(id); total++; queued++;
    }
    if (queued) { barHidden = false; paused = false; needsAuth = null; updateBar(); refresh(); work(); }
    return { queued, have };
  }

  // The queue: one song at a time in the background, as fast as storage allows.
  async function work() {
    if (running) return;
    clearTimeout(pcRetry); pcWaiting = false;
    running = true; updateBar(); await stayAwake();
    let lastRefresh = Date.now(), quota = false;
    try {
      while (queue.length && !paused) {
        const id = picked.size ? queue.find(q => picked.has(q)) || queue[0] : queue[0], file = picked.get(id), rid = remoteIds.get(id), ext = extIds.get(id);
        if (!file && !rid && !ext) { queue.shift(); continue; }
        try {
          if (ext) {
            const src = sources[ext.kind];
            if (!src) throw pcError('Offline', 'source not ready');
            const got = await src.fetch(ext);
            const r = await copyOne(id, got);
            if (r === 'unplayable') { failed.push(ext.name); await VortexDB.remove([id]).catch(() => {}); forget([id]); }
            else if (r === 'ok') { copied++; finished.add(id); window.dispatchEvent(new CustomEvent('vortex-track-ready', { detail: id })); }
            extIds.delete(id); pcWaiting = false;
          } else if (rid) {
            const r = await copyRemote(id, rid);
            if (r === 'ok') { copied++; finished.add(id); window.dispatchEvent(new CustomEvent('vortex-track-ready', { detail: id })); }
            remoteIds.delete(id); pcWaiting = false;
          } else {
            const r = await copyOne(id, file);
            if (r === 'unplayable') { failed.push(file.name); await VortexDB.remove([id]).catch(() => {}); forget([id]); }
            else if (r === 'ok') {
              copied++;
              const url = urls.get(id), player = document.querySelector('audio');
              if (url && player?.src === url) player.addEventListener('emptied', () => URL.revokeObjectURL(url), { once: true });
              else if (url) URL.revokeObjectURL(url);
              urls.delete(id); blobs.delete(id); picked.delete(id);
              finished.add(id); window.dispatchEvent(new CustomEvent('vortex-track-ready', { detail: id }));
            }
            picked.delete(id);
          }
        } catch (e) {
          if (e && e.name === 'QuotaExceededError') { quota = true; paused = true; break; }
          if (ext && e && e.name === 'NeedsAuth') { needsAuth = ext.kind; barHidden = false; updateBar(); break; }
          if (ext && e && e.name === 'Gone') { failed.push(ext.name); extIds.delete(id); await VortexDB.remove([id]).catch(() => {}); forget([id]); continue; }
          if ((rid || ext) && e && (e.name === 'Offline' || e.name === 'TypeError')) {
            // PC asleep, VORTEX closed there, or Tailscale off: wait and try again by itself.
            if (picked.size) continue;
            pcWaiting = true; updateBar();
            clearTimeout(pcRetry); pcRetry = setTimeout(() => { pcWaiting = false; work(); }, 15000);
            break;
          }
          if (rid && e && e.name === 'Unpaired') { await pcUnlink(); toast('The PC no longer knows this iPhone. Import → From my PC to pair again.'); continue; }
          if (rid) { failed.push(id); remoteIds.delete(id); await VortexDB.remove([id]).catch(() => {}); forget([id]); continue; } // gone from the PC
          if (ext) { failed.push(ext.name); extIds.delete(id); await VortexDB.remove([id]).catch(() => {}); forget([id]); continue; }
          if (lostFile(e)) {
            // A lost picker handle says nothing about other files or PC downloads.
            forget([id]); lostIds.add(id); updateBar();
            continue;
          }
          failed.push(file.name); picked.delete(id);
          await VortexDB.remove([id]).catch(() => {}); forget([id]);
        }
        const at = queue.indexOf(id); if (at >= 0) queue.splice(at, 1);
        updateBar();
        if (Date.now() - lastRefresh > 5000) { lastRefresh = Date.now(); refresh(); }
        await pause(0);
      }
    } finally {
      running = false; await sleepOk(); updateBar();
    }
    refresh();
    if (running || (paused && !quota) || pcWaiting || needsAuth) return;
    if (quota) return toast('iPhone storage is full for VORTEX. ' + queue.length + ' songs were not copied.');
    if (lostIds.size) return toast('iOS took back the picked files. ' + lostIds.size + ' songs still need them: tap Pick files.');
    const { used } = await VortexDB.usage().catch(() => ({ used: 0 }));
    if (running || queue.length) return;
    if (copied || failed.length) toast('Added ' + copied + ' songs' + (failed.length ? ', ' + failed.length + ' couldn’t be added' : '') + (used ? ' · ' + sizeText(used) + ' used' : ''));
    copied = 0; failed = []; total = 0; barHidden = false;
  }

  // Picking songs: list them all at once, then copy in the background.
  const importFiles = stage(addFiles);
  async function addFiles(files) {
    files = [...files];
    const audio = files.filter(f => AUDIO.test(f.name) || f.type.startsWith('audio/'));
    const lyricFiles = files.filter(f => LYRICS.test(f.name));
    for (const f of lyricFiles) {
      try { lyricsByName.set(base(f.name), { format: f.name.split('.').pop().toLowerCase(), text: await f.text() }); } catch {}
    }
    if (!audio.length) return toast(lyricFiles.length ? 'Pick lyrics together with their songs.' : 'No music files selected.');
    const known = await VortexDB.all('tracks').catch(() => []);
    const byFile = new Map(known.map(t => [t.file + '|' + t.size, t]));
    const fresh = [], pending = new Map();
    let skipped = 0, queued = 0;
    for (const file of audio) {
      const have = byFile.get(file.name + '|' + file.size);
      if (have && !have.pending) { skipped++; continue; } // already copied
      const id = have?.id || await quickId(file);
      if (picked.has(id) || pending.has(id) || extIds.has(id) || remoteIds.has(id)) continue; // already in the queue
      if (!have) {
        const g = guess(file.name), ext = file.name.split('.').pop().toLowerCase();
        fresh.push({ id, file: file.name, size: file.size, added: Date.now(), duration: 0, pending: true,
          title: g.title || file.name, artist: g.artist || 'Unknown Artist', album: 'Unknown Album', albumArtist: '', genre: '',
          year: '', track: '', disc: '', codec: ext.toUpperCase(), bitrate: '', art: false });
        byFile.set(file.name + '|' + file.size, fresh[fresh.length - 1]);
      }
      pending.set(id, file);
    }
    if (fresh.length) await VortexDB.putTracks(fresh);
    for (const [id, file] of pending) {
      picked.set(id, file); lostIds.delete(id); queue.push(id); queued++;
    }
    total += queued; barHidden = false;
    updateBar(); refresh();
    if (!queued) return toast(skipped ? 'All ' + skipped + ' songs are already in VORTEX.' : 'Nothing new to add.');
    toast(queued + ' songs added' + (skipped ? ' (' + skipped + ' already here)' : '') + '. They play now and copy into VORTEX in the background.');
    paused = false; work();
  }

  // Header: Import button next to refresh.
  const picker = Object.assign(document.createElement('input'), {
    type: 'file', multiple: true, hidden: true,
    accept: '.mp3,.m4a,.m4b,.aac,.flac,.wav,.aif,.aiff,.caf,.ogg,.opus,.lrc,.srt,audio/*'
  });
  picker.onchange = () => {
    const f = [...(picker.files || [])];
    if (f.length) importFiles(f).catch(e => toast('Import stopped: ' + (e?.message || e))).finally(() => { picker.value = ''; });
  };
  const importBtn = Object.assign(document.createElement('button'), { textContent: '＋ Import', id: 'import' });
  importBtn.setAttribute('aria-label', 'Import music from Files');
  // Files or the PC: the chooser lives in pcsync.js.
  importBtn.onclick = () => (queue.length || lostIds.size) && bar.hidden ? (barHidden = false, updateBar()) :
    window.vortexSync ? window.vortexSync.chooser(() => picker.click()) : picker.click();
  document.getElementById('refresh').before(importBtn);
  document.body.append(picker);

  window.vortexLocal = {
    remove: ids => VortexDB.remove(ids).then(() => { for (const id of ids) lostIds.delete(id); forget(ids); }),
    audioUrl,
    prefetch: ids => ids.forEach(id => picked.has(id) ? bump(id) : load(id)),
    // false for a song still waiting: for its file (iOS closed VORTEX) or its download from the PC.
    playable: t => !t?.pending || picked.has(t.id) || blobs.has(t.id) || finished.has(t.id),
    // '' | 'copying' | 'downloading' | 'needs-file'
    stateOf: t => !t?.pending || finished.has(t.id) ? '' : picked.has(t.id) ? 'copying' : remoteIds.has(t.id) || extIds.has(t.id) ? 'downloading' : 'needs-file',
    // Move a waiting PC song to the front of the queue (you tapped it).
    hurry: t => { if (remoteIds.has(t?.id) || extIds.has(t?.id)) { bump(t.id); if (pcWaiting) { clearTimeout(pcRetry); pcWaiting = false; } work(); return true; } return false; },
    // Cloud folders (drive.js).
    registerSource: (kind, src) => { sources[kind] = src; if ([...extIds.values()].some(x => x.kind === kind)) setTimeout(work, 500); },
    queueExternal: stage(queueExternal),
    pc: { pair: pcPair, unlink: pcUnlink, library: pcLibrary, queue: stage(queueRemote), link: () => pcLink, localId },
    importFiles,
    importing: () => importing
  };
  warm();
  await VortexDB.put('meta', null, 'importSession').catch(() => {}); // older builds' marker
  pcLink = await VortexDB.get('meta', 'pcLink').catch(() => null) || null;
  // Songs from an import iOS cut short: they are listed but have no audio yet. PC downloads
  // simply carry on; picked files need picking again.
  for (const t of await VortexDB.all('tracks').catch(() => [])) {
    if (!t.pending) continue;
    if (t.remote && pcLink) { remoteIds.set(t.id, t.remote); queue.push(t.id); total++; }
    else if (t.ext) { extIds.set(t.id, t.ext); queue.push(t.id); total++; }
    else lostIds.add(t.id);
  }
  updateBar();
  boot();
  if (queue.length) setTimeout(work, 1500);
  // Build number at the bottom of the library, so it's easy to tell which version is running.
  const build = document.createElement('p');
  build.id = 'build'; build.style.cssText = 'text-align:center;margin:28px 0 8px;font-size:12px';
  build.textContent = 'VORTEX for iPhone · build aa45f7c0fb11';
  document.getElementById('library').append(build);
})();
