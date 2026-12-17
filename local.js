'use strict';
/* Standalone VORTEX for iPhone: runs entirely on the phone. Registers the service
   worker that serves the player's data from IndexedDB, adds Import from Files,
   then starts the shared phone player (phone.js). */
(async () => {
  const AUDIO = /\.(mp3|m4a|m4b|aac|mp4|flac|wav|aiff?|aifc|caf|ogg|oga|opus|webm)$/i;
  const LYRICS = /\.(lrc|srt)$/i;
  const status = document.getElementById('status');
  const say = text => { if (status) status.textContent = text; };

  function boot() {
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
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return; // first install, handled below
      const audio = document.querySelector('audio');
      const apply = () => location.reload();
      if (!audio || audio.paused) apply();
      else { window.app?.toast?.('VORTEX updated. It will reload when you pause.'); audio.addEventListener('pause', apply, { once: true }); }
    });
    if (!navigator.serviceWorker.controller) {
      // First visit: wait until the worker controls this page, so data routes go to the phone's storage.
      await new Promise(ok => {
        navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true });
        setTimeout(ok, 4000);
      });
      if (!navigator.serviceWorker.controller) { location.reload(); return; }
    }
  } catch (e) {
    say('Offline setup failed');
    document.getElementById('tracks').textContent = 'Could not start offline storage: ' + (e.message || e);
    return;
  }
  navigator.storage?.persist?.().catch(() => {});

  // Songs play from blob URLs made straight from IndexedDB, not through the service
  // worker: iOS can freeze the worker while the screen is off, which cut playback.
  const blobs = new Map(), urls = new Map();
  try {
    const db = await VortexDB.open();
    await new Promise((ok, fail) => {
      const req = db.transaction('audio').objectStore('audio').openCursor();
      req.onsuccess = () => { const c = req.result; if (!c) return ok(); blobs.set(c.key, c.value); c.continue(); };
      req.onerror = () => fail(req.error);
    });
  } catch {}
  function audioUrl(id) {
    if (urls.has(id)) return urls.get(id);
    const blob = blobs.get(id);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    urls.set(id, url);
    return url;
  }
  function forget(ids) {
    for (const id of ids) { if (urls.has(id)) URL.revokeObjectURL(urls.get(id)); urls.delete(id); blobs.delete(id); }
  }

  const toast = msg => window.app?.toast ? window.app.toast(msg) : say(msg);
  const sizeText = n => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : (n / 1e6).toFixed(0) + ' MB';
  const base = name => name.replace(/\.[^.]+$/, '').toLowerCase();

  async function fingerprint(file) {
    const head = await file.slice(0, 262144).arrayBuffer();
    const sizeBytes = new TextEncoder().encode(file.size + ':' + file.name);
    const buf = new Uint8Array(sizeBytes.length + head.byteLength);
    buf.set(sizeBytes); buf.set(new Uint8Array(head), sizeBytes.length);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
    return 'p' + [...digest.slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // Ask the phone's own decoder: gives the duration and proves the format plays on this device.
  function probe(blob) {
    return new Promise(ok => {
      const a = new Audio(), url = URL.createObjectURL(blob);
      const finish = d => { clearTimeout(t); a.removeAttribute('src'); a.load(); URL.revokeObjectURL(url); ok(d); };
      const t = setTimeout(() => finish(0), 15000);
      a.preload = 'metadata';
      a.onloadedmetadata = () => finish(Number.isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => finish(-1);
      a.src = url;
    });
  }

  function guess(name) {
    const stem = name.replace(/\.[^.]+$/, '').replace(/^\d+[\s.\-_]+/, '');
    const parts = stem.split(/\s+-\s+/);
    return parts.length > 1 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { title: stem.trim() };
  }

  async function importFiles(files) {
    files = [...files];
    const lyrics = new Map();
    for (const f of files.filter(f => LYRICS.test(f.name)))
      lyrics.set(base(f.name), { format: f.name.split('.').pop().toLowerCase(), text: await f.text() });
    const audio = files.filter(f => AUDIO.test(f.name) || f.type.startsWith('audio/'));
    if (!audio.length) return toast(lyrics.size ? 'Pick lyrics together with their songs.' : 'No music files selected.');
    const existing = new Set((await VortexDB.all('tracks')).map(t => t.id));
    let added = 0, skipped = 0, failed = [];
    for (const [i, file] of audio.entries()) {
      say('Importing ' + (i + 1) + '/' + audio.length);
      try {
        const id = await fingerprint(file);
        if (existing.has(id)) { skipped++; continue; }
        const duration = await probe(file);
        if (duration < 0) { failed.push(file.name); continue; }
        const tags = await VortexTags.readTags(file);
        const g = guess(file.name);
        const ext = file.name.split('.').pop().toLowerCase();
        const type = file.type || ({ mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg' })[ext] || 'audio/mpeg';
        const blob = file.type ? file : new Blob([file], { type });
        const art = tags.picture?.data?.length ? new Blob([tags.picture.data], { type: tags.picture.type }) : null;
        const meta = {
          id, file: file.name, size: file.size, added: Date.now(), duration: duration || 0,
          title: tags.title || g.title || file.name, artist: tags.artist || g.artist || 'Unknown Artist',
          album: tags.album || 'Unknown Album', albumArtist: tags.albumArtist || '', genre: tags.genre || '',
          year: tags.year || '', track: (tags.track || '').split('/')[0], disc: (tags.disc || '').split('/')[0],
          codec: ext.toUpperCase(), bitrate: duration > 0 ? Math.round(file.size * 8 / duration / 1000) : '', art: !!art
        };
        const lyr = lyrics.get(base(file.name)) || (tags.lyrics ? { format: /^\s*\[\d{1,3}:\d{2}/m.test(tags.lyrics) ? 'lrc' : 'txt', text: tags.lyrics } : null);
        await VortexDB.addTrack(meta, blob, art, lyr);
        blobs.set(id, blob);
        existing.add(id); added++;
      } catch (e) {
        failed.push(file.name);
        if (e && e.name === 'QuotaExceededError') { toast('iPhone storage is full for VORTEX.'); break; }
      }
    }
    const { used } = await VortexDB.usage();
    document.getElementById('refresh').click();
    toast('Added ' + added + (skipped ? ', ' + skipped + ' already here' : '') + (failed.length ? ', ' + failed.length + ' can’t play on iPhone' : '') + ' · ' + sizeText(used) + ' used');
  }

  // Header: Import button next to refresh.
  const picker = Object.assign(document.createElement('input'), {
    type: 'file', multiple: true, hidden: true,
    accept: '.mp3,.m4a,.m4b,.aac,.flac,.wav,.aif,.aiff,.caf,.ogg,.opus,.lrc,.srt,audio/*'
  });
  picker.onchange = () => { const f = picker.files; if (f?.length) importFiles(f).finally(() => { picker.value = ''; }); };
  const importBtn = Object.assign(document.createElement('button'), { textContent: '＋ Import', id: 'import' });
  importBtn.setAttribute('aria-label', 'Import music from Files');
  importBtn.onclick = () => picker.click();
  document.getElementById('refresh').before(importBtn);
  document.body.append(picker);

  window.vortexLocal = {
    remove: ids => VortexDB.remove(ids).then(() => forget(ids)),
    audioUrl,
    prefetch: ids => ids.forEach(audioUrl),
    importFiles
  };
  boot();
  // Build number at the bottom of the library, so it's easy to tell which version is running.
  const build = document.createElement('p');
  build.id = 'build'; build.style.cssText = 'text-align:center;margin:28px 0 8px;font-size:12px';
  build.textContent = 'VORTEX for iPhone · build b33bef30c279';
  document.getElementById('library').append(build);
})();
