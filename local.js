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
    const hadController = !!navigator.serviceWorker.controller;
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !importing) reg.update().catch(() => {}); });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return; // first install, handled below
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
  const blobs = new Map(), urls = new Map(), loading = new Map();
  function load(id) {
    if (blobs.has(id)) return Promise.resolve(blobs.get(id));
    if (!loading.has(id)) loading.set(id, VortexDB.audioBlob(id).then(b => { loading.delete(id); if (b) blobs.set(id, b); return b; }));
    return loading.get(id);
  }
  function audioUrl(id) {
    if (urls.has(id)) return urls.get(id);
    const blob = blobs.get(id);
    if (!blob) { load(id); return null; } // phone.js falls back to the service-worker route
    const url = URL.createObjectURL(blob);
    urls.set(id, url);
    return url;
  }
  function forget(ids) {
    for (const id of ids) { if (urls.has(id)) URL.revokeObjectURL(urls.get(id)); urls.delete(id); blobs.delete(id); }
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
  // A picked file that iOS took back (screen locked, app suspended, iCloud evicted it).
  const lostFile = e => e && ['NotReadableError', 'NotFoundError', 'NotAllowedError'].includes(e.name);

  async function fingerprint(file) {
    const head = await file.slice(0, 262144).arrayBuffer();
    const sizeBytes = new TextEncoder().encode(file.size + ':' + file.name);
    const buf = new Uint8Array(sizeBytes.length + head.byteLength);
    buf.set(sizeBytes); buf.set(new Uint8Array(head), sizeBytes.length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return 'p' + [...digest.slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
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

  function guess(name) {
    const stem = name.replace(/\.[^.]+$/, '').replace(/^\d+[\s.\-_]+/, '');
    const parts = stem.split(/\s+-\s+/);
    return parts.length > 1 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { title: stem.trim() };
  }

  // --- Keep the screen awake and show progress while importing -----------------
  let wakeLock = null;
  async function stayAwake() {
    try { if (navigator.wakeLock && !document.hidden && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (importing && !document.hidden) stayAwake(); });
  const sheet = document.createElement('div');
  sheet.id = 'importing'; sheet.hidden = true; sheet.setAttribute('role', 'status');
  sheet.innerHTML = '<b>Importing</b><p class="what"></p><progress max="1" value="0"></progress><p class="hint">Keep VORTEX open until this finishes. If the screen locks or you switch apps, iOS can stop the import; anything already added stays.</p><button type="button">Stop</button>';
  const sheetWhat = sheet.querySelector('.what'), sheetBar = sheet.querySelector('progress');
  let stopRequested = false;
  sheet.querySelector('button').onclick = () => { stopRequested = true; sheetWhat.textContent = 'Stopping after this song…'; };
  document.body.append(sheet);

  // Remember an import in progress, so a reload can say what happened instead of starting blank.
  const session = {
    save: s => VortexDB.put('meta', s, 'importSession').catch(() => {}),
    read: () => VortexDB.get('meta', 'importSession').catch(() => null)
  };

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

  async function importFiles(files) {
    if (importing) return toast('Already importing. Wait for it to finish or tap Stop.');
    files = [...files];
    const audio = files.filter(f => AUDIO.test(f.name) || f.type.startsWith('audio/'));
    const lyricFiles = files.filter(f => LYRICS.test(f.name));
    if (!audio.length) return toast(lyricFiles.length ? 'Pick lyrics together with their songs.' : 'No music files selected.');
    importing = true; stopRequested = false;
    window.vortexImporting = true;
    sheet.hidden = false; sheetBar.value = 0; sheetWhat.textContent = 'Preparing ' + audio.length + ' songs…';
    await stayAwake();
    let added = 0, skipped = 0, failed = [], lost = 0, done = 0, lastRefresh = Date.now();
    const known = await VortexDB.all('tracks').catch(() => []);
    const existing = new Set(known.map(t => t.id));
    const sameFile = new Set(known.map(t => t.file + '|' + t.size));
    const info = { total: audio.length, added: 0, started: Date.now() };
    await session.save(info);
    try {
      const lyrics = new Map();
      for (const f of lyricFiles) {
        try { lyrics.set(base(f.name), { format: f.name.split('.').pop().toLowerCase(), text: await f.text() }); } catch {}
      }
      for (const file of audio) {
        if (stopRequested) break;
        done++;
        sheetWhat.textContent = done + ' of ' + audio.length + ' · ' + file.name;
        sheetBar.value = (done - 1) / audio.length;
        await pause(0); // let the progress paint
        // Re-picking the same folder: skip songs already here without reading them.
        if (sameFile.has(file.name + '|' + file.size)) { skipped++; continue; }
        try {
          const id = await fingerprint(file);
          if (existing.has(id)) { skipped++; continue; }
          const ext = file.name.split('.').pop().toLowerCase();
          if (unplayable(ext)) { failed.push(file.name); continue; }
          let duration = await VortexTags.readDuration(file);
          if (!duration) {
            const d = await probe(file);
            if (d < 0) { failed.push(file.name); continue; }
            duration = d;
          }
          const tags = await VortexTags.readTags(file);
          const g = guess(file.name);
          const type = file.type || ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', aifc: 'audio/aiff', caf: 'audio/x-caf', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm' })[ext] || 'audio/mpeg';
          const art = tags.picture?.data?.length ? new Blob([tags.picture.data], { type: tags.picture.type }) : null;
          const meta = VortexDB.withFileTags({
            id, file: file.name, size: file.size, added: Date.now(), duration: duration || 0,
            title: tags.title || g.title || file.name, artist: tags.artist || g.artist || 'Unknown Artist',
            album: tags.album || 'Unknown Album', albumArtist: tags.albumArtist || '', genre: tags.genre || '',
            year: tags.year || '', track: (tags.track || '').split('/')[0], disc: (tags.disc || '').split('/')[0],
            codec: ext.toUpperCase(), bitrate: duration > 0 ? Math.round(file.size * 8 / duration / 1000) : '', art: !!art
          }, tags.extra);
          const lyr = lyrics.get(base(file.name)) || (tags.lyrics ? { format: /^\s*\[\d{1,3}:\d{2}/m.test(tags.lyrics) ? 'lrc' : 'txt', text: tags.lyrics } : null);
          await store(meta, file, type, art, lyr);
          existing.add(id); sameFile.add(file.name + '|' + file.size); added++;
          info.added = added; session.save(info);
          // Show songs as they land, so progress is visible and nothing seems stuck.
          if (Date.now() - lastRefresh > 4000) { lastRefresh = Date.now(); document.getElementById('refresh').click(); }
        } catch (e) {
          if (e && e.name === 'QuotaExceededError') { toast('iPhone storage is full for VORTEX.'); break; }
          if (lostFile(e)) { lost = audio.length - done + 1; break; }
          failed.push(file.name);
        }
      }
    } finally {
      importing = false; window.vortexImporting = false;
      sheetBar.value = 1; sheet.hidden = true;
      try { await wakeLock?.release(); } catch {}
      wakeLock = null;
      await VortexDB.put('meta', null, 'importSession').catch(() => {});
      window.dispatchEvent(new Event('vortex-import-done'));
    }
    const { used } = await VortexDB.usage().catch(() => ({ used: 0 }));
    document.getElementById('refresh').click();
    const parts = ['Added ' + added];
    if (skipped) parts.push(skipped + ' already here');
    if (failed.length) parts.push(failed.length + ' can’t play on iPhone');
    let msg = parts.join(', ') + (used ? ' · ' + sizeText(used) + ' used' : '');
    if (lost) msg = 'iOS took back access to ' + lost + ' songs (the screen locked or you left VORTEX). ' + msg + '. Tap Import and pick them again; songs already added are skipped.';
    else if (stopRequested) msg = 'Stopped. ' + msg;
    toast(msg);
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
  importBtn.onclick = () => importing ? (sheet.hidden = false) : picker.click();
  document.getElementById('refresh').before(importBtn);
  document.body.append(picker);

  window.vortexLocal = {
    remove: ids => VortexDB.remove(ids).then(() => forget(ids)),
    audioUrl,
    prefetch: ids => ids.forEach(load),
    importFiles,
    importing: () => importing
  };
  boot();
  warm();
  // An import the page never finished (iOS reloaded VORTEX while the screen was dark).
  const left = await session.read();
  if (left && left.total) {
    await VortexDB.put('meta', null, 'importSession').catch(() => {});
    setTimeout(() => toast('The last import stopped after ' + left.added + ' of ' + left.total + ' songs, because iOS closed VORTEX in the background. Tap Import and pick the same songs: the ones already added are skipped.'), 1500);
  }
  // Build number at the bottom of the library, so it's easy to tell which version is running.
  const build = document.createElement('p');
  build.id = 'build'; build.style.cssText = 'text-align:center;margin:28px 0 8px;font-size:12px';
  build.textContent = 'VORTEX for iPhone · build 6db325a347da';
  document.getElementById('library').append(build);
})();
