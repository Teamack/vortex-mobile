'use strict';
/* VORTEX standalone storage. Shared by the page (imports) and the service worker,
   which answers the same routes the PC server does: library, collections, action,
   audio/<id>, art/<id>, lyrics/<id>. Everything lives in IndexedDB on the phone. */
(function (root) {
  const NAME = 'vortex', VERSION = 1;
  let opening;
  function open() {
    if (opening) return opening;
    opening = new Promise((ok, fail) => {
      const req = indexedDB.open(NAME, VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const s of ['tracks', 'audio', 'art', 'lyrics', 'meta'])
          if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, s === 'tracks' ? { keyPath: 'id' } : undefined);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); opening = null; };
        db.onclose = () => { opening = null; };
        ok(db);
      };
      req.onerror = () => { opening = null; fail(req.error); };
    });
    return opening;
  }
  const done = r => new Promise((ok, fail) => { r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
  async function tx(stores, mode, fn) {
    const db = await open();
    const t = db.transaction(stores, mode);
    const finished = new Promise((ok, fail) => { t.oncomplete = ok; t.onerror = t.onabort = () => fail(t.error); });
    const result = await fn(...[].concat(stores).map(s => t.objectStore(s)));
    await finished;
    return result;
  }
  const get = (store, key) => tx(store, 'readonly', s => done(s.get(key)));
  const all = store => tx(store, 'readonly', s => done(s.getAll()));
  const put = (store, value, key) => tx(store, 'readwrite', s => done(key === undefined ? s.put(value) : s.put(value, key)));

  async function collections() {
    const [favorites, recent, playlists] = await Promise.all(['favorites', 'recent', 'playlists'].map(k => get('meta', k)));
    return { favorites: favorites || [], recent: recent || [],
      playlists: (playlists || []).map(({ id, name, trackIds }) => ({ id, name, trackIds, smart: false })) };
  }

  async function addTrack(meta, audioBlob, artBlob, lyrics) {
    await tx(['tracks', 'audio', 'art', 'lyrics'], 'readwrite', (tracks, audio, art, lyr) => {
      tracks.put(meta);
      audio.put(audioBlob, meta.id);
      if (artBlob) art.put(artBlob, meta.id);
      if (lyrics) lyr.put(lyrics, meta.id);
    });
  }

  async function remove(ids) {
    const gone = new Set(ids);
    await tx(['tracks', 'audio', 'art', 'lyrics', 'meta'], 'readwrite', async (tracks, audio, art, lyr, meta) => {
      for (const id of ids) { tracks.delete(id); audio.delete(id); art.delete(id); lyr.delete(id); }
      const [fav, rec, pls] = await Promise.all(['favorites', 'recent', 'playlists'].map(k => done(meta.get(k))));
      meta.put((fav || []).filter(x => !gone.has(x)), 'favorites');
      meta.put((rec || []).filter(x => !gone.has(x)), 'recent');
      meta.put((pls || []).map(p => ({ ...p, trackIds: p.trackIds.filter(x => !gone.has(x)) })), 'playlists');
    });
  }

  // Tag editor schema: the fields the standalone library keeps (same keys as the desktop editor).
  const SCHEMA = [
    { key: 'title', label: 'Title', type: 'text', group: 'core' },
    { key: 'performers', label: 'Artist', type: 'list', group: 'core' },
    { key: 'albumArtists', label: 'Album Artist', type: 'list', group: 'core' },
    { key: 'album', label: 'Album', type: 'text', group: 'core' },
    { key: 'genres', label: 'Genre', type: 'list', group: 'core' },
    { key: 'year', label: 'Year', type: 'number', group: 'core', min: 0, max: 9999 },
    { key: 'track', label: 'Track #', type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'disc', label: 'Disc #', type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'beatsPerMinute', label: 'BPM', type: 'number', group: 'details', min: 0, max: 999 },
    { key: 'comment', label: 'Comment', type: 'multiline', group: 'details' },
    { key: 'lyrics', label: 'Lyrics (plain or LRC with [mm:ss] times)', type: 'multiline', group: 'lyrics', rows: 12 }
  ];
  const GROUPS = [{ key: 'core', label: 'Core' }, { key: 'details', label: 'Details' }, { key: 'lyrics', label: 'Lyrics' }];
  const list = v => Array.isArray(v) ? v : String(v || '').split(/[;\/]|(?:\s+&\s+)/g).map(x => x.trim()).filter(Boolean);
  async function readFields(id) {
    const t = await get('tracks', id);
    if (!t) return null;
    const lyr = await get('lyrics', id);
    return { fields: {
      title: t.title || '', performers: list(t.artist === 'Unknown Artist' ? '' : t.artist), albumArtists: list(t.albumArtist),
      album: t.album === 'Unknown Album' ? '' : t.album || '', genres: list(t.genre), year: +t.year || '', track: +t.track || '',
      disc: +t.disc || '', beatsPerMinute: +t.bpm || '', comment: t.comment || '', lyrics: lyr?.text || ''
    }, schema: SCHEMA, groups: GROUPS, art: !!t.art, writesFile: false };
  }
  async function edit(id, changes) {
    const t = await get('tracks', id);
    if (!t || !changes || typeof changes !== 'object') return { status: 404 };
    const c = changes, n = v => v === '' || v == null ? '' : String(Math.max(0, Math.round(+v) || 0));
    const next = { ...t };
    if ('title' in c) next.title = String(c.title || '').trim() || t.file || 'Untitled';
    if ('performers' in c) next.artist = list(c.performers).join('; ') || 'Unknown Artist';
    if ('albumArtists' in c) next.albumArtist = list(c.albumArtists).join('; ');
    if ('album' in c) next.album = String(c.album || '').trim() || 'Unknown Album';
    if ('genres' in c) next.genre = list(c.genres).join('; ');
    if ('year' in c) next.year = n(c.year);
    if ('track' in c) next.track = n(c.track);
    if ('disc' in c) next.disc = n(c.disc);
    if ('beatsPerMinute' in c) next.bpm = n(c.beatsPerMinute);
    if ('comment' in c) next.comment = String(c.comment || '');
    await put('tracks', next);
    if ('lyrics' in c) {
      const text = String(c.lyrics || '');
      if (text.trim()) await put('lyrics', { format: /^\s*\[\d{1,3}:\d{2}/m.test(text) ? 'lrc' : 'txt', text }, id);
      else await tx('lyrics', 'readwrite', s => done(s.delete(id)));
    }
    return { status: 200, body: { ok: true, track: next } };
  }
  async function cover(id, blob) {
    const t = await get('tracks', id);
    if (!t) return { status: 404 };
    await put('art', blob, id);
    await put('tracks', { ...t, art: true });
    return { status: 200, body: { ok: true, art: true } };
  }

  // Same membership rules as the PC server's /action.
  async function action({ action, id, playlist, name, changes }) {
    if (action === 'edit') return edit(id, changes);
    const track = typeof id === 'string' && await get('tracks', id);
    if (!track) return { status: 404 };
    const { favorites, recent } = await collections();
    const playlists = (await get('meta', 'playlists')) || [];
    if (action === 'favorite' || action === 'unfavorite') {
      const ids = new Set(favorites);
      if (action === 'favorite') ids.add(id); else ids.delete(id);
      await put('meta', [...ids], 'favorites');
    } else if (action === 'played') {
      await put('meta', [id, ...recent.filter(x => x !== id)].slice(0, 100), 'recent');
      await put('tracks', { ...track, plays: (track.plays || 0) + 1, lastPlayed: Date.now() });
    } else if (action === 'create') {
      if (typeof name !== 'string' || !name.trim() || name.length > 80) return { status: 400 };
      playlists.push({ id: 'pl_' + Math.random().toString(36).slice(2, 12), name: name.trim(), trackIds: [id] });
      await put('meta', playlists, 'playlists');
    } else if (action === 'add') {
      const p = playlists.find(p => p.id === playlist);
      if (!p) return { status: 404 };
      if (!p.trackIds.includes(id)) p.trackIds.push(id);
      await put('meta', playlists, 'playlists');
    } else return { status: 400 };
    return { status: 200, body: await collections() };
  }

  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

  function ranged(blob, range, type, extra = {}) {
    const size = blob.size;
    const headers = { 'Content-Type': type || blob.type || 'application/octet-stream', 'Accept-Ranges': 'bytes', ...extra };
    if (!range) return new Response(blob, { status: 200, headers: { ...headers, 'Content-Length': String(size) } });
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    let start = 0, last = size - 1;
    if (m && m[1]) { start = Number(m[1]); if (m[2]) last = Math.min(last, Number(m[2])); }
    else if (m && m[2]) start = Math.max(0, size - Number(m[2]));
    else start = size;
    if (start > last) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
    return new Response(blob.slice(start, last + 1), { status: 206, headers: { ...headers,
      'Content-Range': 'bytes ' + start + '-' + last + '/' + size, 'Content-Length': String(last - start + 1) } });
  }

  // route: path relative to the app folder, e.g. "library" or "audio/abc".
  async function handle(route, request) {
    const method = request.method;
    if (route === 'pair') return new Response(null, { status: 204 });
    const coverRoute = /^cover\/([\w-]+)$/.exec(route);
    if (coverRoute && method === 'POST') {
      const type = request.headers.get('content-type');
      if (!['image/jpeg', 'image/png'].includes(type)) return new Response(null, { status: 403 });
      const r = await cover(coverRoute[1], new Blob([await request.arrayBuffer()], { type }));
      return r.body ? json(r.body) : new Response(null, { status: r.status });
    }
    const tagRoute = /^tags\/([\w-]+)$/.exec(route);
    if (tagRoute && method === 'GET') {
      const r = await readFields(tagRoute[1]);
      return r ? json(r) : new Response(null, { status: 404 });
    }
    if (route === 'action' && method === 'POST') {
      const r = await action(await request.json());
      return r.body ? json(r.body) : new Response(null, { status: r.status });
    }
    if (method !== 'GET' && method !== 'HEAD') return null;
    if (route === 'collections') return json(await collections());
    if (route === 'library') {
      const tracks = (await all('tracks')).map(t => ({ ...t }));
      return json({ tracks, ...(await collections()) });
    }
    const m = /^(audio|art|lyrics|download)\/([\w-]+)$/.exec(route);
    if (!m) return null;
    const [, kind, id] = m;
    if (kind === 'lyrics') return json((await get('lyrics', id)) || {});
    const blob = await get(kind === 'art' ? 'art' : 'audio', id);
    if (!blob) return new Response(null, { status: 404 });
    if (kind === 'download') {
      const t = await get('tracks', id);
      return ranged(blob, null, blob.type, { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(t?.file || id) });
    }
    return ranged(blob, kind === 'audio' ? request.headers.get('range') : null, blob.type, { 'Cache-Control': 'no-store' });
  }

  async function usage() {
    const est = navigator.storage?.estimate ? await navigator.storage.estimate() : {};
    return { used: est.usage || 0, quota: est.quota || 0 };
  }

  root.VortexDB = { open, get, all, put, addTrack, remove, collections, action, handle, ranged, usage };
})(globalThis);
