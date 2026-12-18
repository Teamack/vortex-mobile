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
    const [result] = await Promise.all([Promise.resolve().then(() => fn(...[].concat(stores).map(s => t.objectStore(s)))).catch(e => {
      try { t.abort(); } catch {}
      throw e;
    }), finished]);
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
    return tx(['tracks', 'audio', 'art', 'lyrics'], 'readwrite', async (tracks, audio, art, lyr) => {
      const cur = await done(tracks.get(meta.id));
      if (!cur?.pending) return false;
      if (cur.pendingChanges) {
        meta = applyFields(meta, cur.pendingChanges);
        if ('lyrics' in cur.pendingChanges) lyrics = null;
        meta.edited = true;
      }
      delete meta.pendingChanges;
      if (cur.art) { meta.art = true; artBlob = null; }
      if (!meta.duration && cur.duration) meta.duration = cur.duration;
      for (const k of ['plays', 'lastPlayed']) if (k in cur) meta[k] = cur[k];
      tracks.put(meta);
      audio.put(audioBlob, meta.id);
      if (artBlob) art.put(artBlob, meta.id);
      if (lyrics) lyr.put(lyrics, meta.id);
      return true;
    });
  }
  // Songs listed at once when a folder is picked; their audio is copied in afterwards.
  const putTracks = metas => tx('tracks', 'readwrite', s => { for (const m of metas) s.put(m); });
  // Stored audio for one song, or null. Blobs read back from IndexedDB are the phone's own
  // copy, so they keep working after the Files picker's temporary file is gone.
  const audioBlob = id => get('audio', id).catch(() => null);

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

  // Tag editor schema: the desktop editor's full field list (src/main/metadata.js FIELDS),
  // so the iPhone offers the same editorial control. Keep the two in step.
  const SCHEMA = [
    // --- Core -------------------------------------------------------------
    { key: 'title',        label: 'Title',         type: 'text',   group: 'core' },
    { key: 'performers',   label: 'Artist',        type: 'list',   group: 'core' },
    { key: 'albumArtists', label: 'Album Artist',  type: 'list',   group: 'core' },
    { key: 'album',        label: 'Album',         type: 'text',   group: 'core' },
    { key: 'genres',       label: 'Genre',         type: 'list',   group: 'core' },
    { key: 'year',         label: 'Year',          type: 'number', group: 'core', min: 0, max: 9999 },
    { key: 'track',        label: 'Track #',       type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'trackCount',   label: 'of',            type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'disc',         label: 'Disc #',        type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'discCount',    label: 'of',            type: 'number', group: 'core', min: 0, max: 65535 },
    { key: 'isCompilation',label: 'Part of a compilation', type: 'bool', group: 'core' },

    // --- Credits ----------------------------------------------------------
    { key: 'composers',      label: 'Composer',    type: 'list', group: 'credits' },
    { key: 'conductor',      label: 'Conductor',   type: 'text', group: 'credits' },
    { key: 'remixedBy',      label: 'Remixer',     type: 'text', group: 'credits' },
    { key: 'performersRole', label: 'Performer Roles', type: 'list', group: 'credits',
      hint: 'One role per artist, in the same order as Artist' },
    { key: 'publisher',      label: 'Publisher / Label', type: 'text', group: 'credits' },
    { key: 'copyright',      label: 'Copyright',   type: 'text', group: 'credits' },

    // --- Details ----------------------------------------------------------
    { key: 'subtitle',        label: 'Subtitle',    type: 'text',   group: 'details' },
    { key: 'description',     label: 'Description', type: 'text',   group: 'details' },
    { key: 'grouping',        label: 'Grouping',    type: 'text',   group: 'details' },
    { key: 'beatsPerMinute',  label: 'BPM',         type: 'number', group: 'details', min: 0, max: 999 },
    { key: 'initialKey',      label: 'Initial Key', type: 'text',   group: 'details' },
    { key: 'isrc',            label: 'ISRC',        type: 'text',   group: 'details' },
    { key: 'dateTagged',      label: 'Date Tagged', type: 'date',   group: 'details' },
    { key: 'comment',         label: 'Comment',     type: 'multiline', group: 'details' },

    // --- Lyrics -----------------------------------------------------------
    { key: 'lyrics', label: 'Lyrics', type: 'multiline', group: 'lyrics', rows: 14 },

    // --- Sort order -------------------------------------------------------
    { key: 'titleSort',        label: 'Title Sort',        type: 'text', group: 'sorting' },
    { key: 'albumSort',        label: 'Album Sort',        type: 'text', group: 'sorting' },
    { key: 'performersSort',   label: 'Artist Sort',       type: 'list', group: 'sorting' },
    { key: 'albumArtistsSort', label: 'Album Artist Sort', type: 'list', group: 'sorting' },
    { key: 'composersSort',    label: 'Composer Sort',     type: 'list', group: 'sorting' },

    // --- Identifiers ------------------------------------------------------
    { key: 'musicBrainzTrackId',         label: 'MB Track Id',          type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseId',       label: 'MB Release Id',        type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseGroupId',  label: 'MB Release Group Id',  type: 'text', group: 'ids' },
    { key: 'musicBrainzArtistId',        label: 'MB Artist Id',         type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseArtistId', label: 'MB Release Artist Id', type: 'text', group: 'ids' },
    { key: 'musicBrainzDiscId',          label: 'MB Disc Id',           type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseStatus',   label: 'MB Release Status',    type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseType',     label: 'MB Release Type',      type: 'text', group: 'ids' },
    { key: 'musicBrainzReleaseCountry',  label: 'MB Release Country',   type: 'text', group: 'ids' },
    { key: 'musicIpId',                  label: 'MusicIP / AcoustID',   type: 'text', group: 'ids' },
    { key: 'amazonId',                   label: 'Amazon ASIN',          type: 'text', group: 'ids' },

    // --- ReplayGain -------------------------------------------------------
    { key: 'replayGainTrackGain', label: 'Track Gain (dB)', type: 'float', group: 'gain' },
    { key: 'replayGainTrackPeak', label: 'Track Peak',      type: 'float', group: 'gain' },
    { key: 'replayGainAlbumGain', label: 'Album Gain (dB)', type: 'float', group: 'gain' },
    { key: 'replayGainAlbumPeak', label: 'Album Peak',      type: 'float', group: 'gain' }
  ];
  const GROUPS = [
    { key: 'core',    label: 'Core' },
    { key: 'credits', label: 'Credits' },
    { key: 'details', label: 'Details' },
    { key: 'lyrics',  label: 'Lyrics' },
    { key: 'sorting', label: 'Sorting' },
    { key: 'ids',     label: 'Identifiers' },
    { key: 'gain',    label: 'ReplayGain' }
  ];
  const FIELD = new Map(SCHEMA.map(f => [f.key, f]));
  // Several values are separated by ';' only, so names like AC/DC or Simon & Garfunkel stay whole.
  const list = v => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : String(v || '').split(';').map(x => x.trim()).filter(Boolean);
  const empty = f => f.type === 'list' ? [] : f.type === 'bool' ? false : '';
  // Library fields the player shows (title, artist…) live on the track itself; the rest in t.tags.
  const SHOWN = {
    title: t => t.title || '', performers: t => list(t.artist === 'Unknown Artist' ? '' : t.artist), albumArtists: t => list(t.albumArtist),
    album: t => t.album === 'Unknown Album' ? '' : t.album || '', genres: t => list(t.genre), year: t => +t.year || '',
    track: t => +t.track || '', disc: t => +t.disc || '', beatsPerMinute: t => +t.bpm || '', comment: t => t.comment || ''
  };
  async function readFields(id) {
    const t = await get('tracks', id);
    if (!t) return null;
    const lyr = await get('lyrics', id);
    const fields = {};
    for (const f of SCHEMA) fields[f.key] = SHOWN[f.key] ? SHOWN[f.key](t) : (t.tags && f.key in t.tags ? t.tags[f.key] : empty(f));
    fields.lyrics = lyr?.text || '';
    return { fields, schema: SCHEMA, groups: GROUPS, art: !!t.art, writesFile: false };
  }
  // Same validation as the desktop: unknown fields or wrong types are refused, not guessed.
  function clean(f, v) {
    if (f.type === 'list') { if (!Array.isArray(v) && typeof v !== 'string') throw 0; return list(v); }
    if (f.type === 'bool') { if (typeof v !== 'boolean') throw 0; return v; }
    if (f.type === 'number') {
      if (v === '' || v == null || Number(v) === 0) return ''; // 0 = cleared, as on the desktop
      const n = Number(v); if (!Number.isFinite(n)) throw 0;
      return Math.min(f.max ?? Infinity, Math.max(f.min ?? 0, Math.round(n)));
    }
    if (f.type === 'float') { if (v === '' || v == null) return ''; const n = Number(v); if (!Number.isFinite(n)) throw 0; return n; }
    if (typeof v !== 'string' && typeof v !== 'number') throw 0;
    const text = String(v);
    if (f.type === 'date' && text && !/^\d{4}-\d{2}-\d{2}$/.test(text)) throw 0;
    return f.type === 'multiline' ? text : text.trim();
  }
  // Fields read from the file at import (VortexTags extra) → typed values on the new track.
  function withFileTags(meta, extra) {
    const tags = {};
    for (const [k, raw] of Object.entries(extra || {})) {
      const f = FIELD.get(k); if (!f || SHOWN[k] && k !== 'beatsPerMinute' && k !== 'comment') continue;
      let v = String(raw).trim();
      if (f.type === 'bool') v = /^(1|true|yes)$/i.test(v);
      else if (f.type === 'number') { v = parseInt(v, 10); if (!Number.isFinite(v)) continue; }
      else if (f.type === 'float') { v = parseFloat(v); if (!Number.isFinite(v)) continue; }
      else if (f.type === 'list') v = list(v);
      else if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) continue;
      if (k === 'beatsPerMinute') meta.bpm = String(v);
      else if (k === 'comment') meta.comment = v;
      else tags[k] = v;
    }
    return { ...meta, tags };
  }
  // Read and write together so an older placeholder cannot replace a completed copy.
  function updateTrack(id, change) {
    return tx(['tracks', 'lyrics', 'art'], 'readwrite', async (tracks, lyrics, art) => {
      const t = await done(tracks.get(id));
      if (!t) return { status: 404 };
      const next = change(t, lyrics, art);
      if (!next) return { status: 400 };
      tracks.put(next);
      return { status: 200, body: { ok: true, track: next, art: !!next.art } };
    });
  }
  function edit(id, changes) {
    return updateTrack(id, (t, lyrics) => {
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return null;
      const c = {};
      try { for (const [k, v] of Object.entries(changes)) { const f = FIELD.get(k); if (!f) throw 0; c[k] = clean(f, v); } }
      catch { return null; }
      const next = { ...applyFields(t, c), edited: true }; // a background import won't overwrite this
      if (t.pending) next.pendingChanges = { ...t.pendingChanges, ...c };
      if ('lyrics' in c) {
        const text = c.lyrics;
        if (text.trim()) lyrics.put({ format: /^\s*\[\d{1,3}:\d{2}/m.test(text) ? 'lrc' : 'txt', text }, id);
        else lyrics.delete(id);
      }
      return next;
    });
  }
  // Cleaned editor fields → the track: shown fields on the track itself, the rest in t.tags.
  function applyFields(t, c) {
    const next = { ...t, tags: { ...(t.tags || {}) } };
    const str = v => v === '' ? '' : String(v);
    for (const [k, v] of Object.entries(c)) {
      if (k === 'title') next.title = v || t.file || 'Untitled';
      else if (k === 'performers') next.artist = v.join('; ') || 'Unknown Artist';
      else if (k === 'albumArtists') next.albumArtist = v.join('; ');
      else if (k === 'album') next.album = v || 'Unknown Album';
      else if (k === 'genres') next.genre = v.join('; ');
      else if (k === 'year') next.year = str(v);
      else if (k === 'track') next.track = str(v);
      else if (k === 'disc') next.disc = str(v);
      else if (k === 'beatsPerMinute') next.bpm = str(v);
      else if (k === 'comment') next.comment = v;
      else if (k !== 'lyrics') next.tags[k] = v;
    }
    return next;
  }
  // A song downloaded from the PC: take every tag the desktop editor knows (your desktop
  // edits included). Fields that don't validate are skipped rather than failing the song.
  function withDesktopFields(meta, fields) {
    const c = {};
    for (const [k, v] of Object.entries(fields || {})) {
      const f = FIELD.get(k); if (!f || k === 'lyrics') continue;
      try { const x = clean(f, v); if (x !== '' && !(Array.isArray(x) && !x.length)) c[k] = x; } catch {}
    }
    return applyFields(meta, c);
  }
  // Keep a PC playlist on the phone too (matched by name), adding the downloaded songs.
  async function upsertPlaylist(name, ids) {
    if (typeof name !== 'string' || !name.trim() || !ids.length) return;
    const playlists = (await get('meta', 'playlists')) || [];
    let p = playlists.find(x => x.name === name.trim());
    if (!p) playlists.push(p = { id: 'pl_' + Math.random().toString(36).slice(2, 12), name: name.trim().slice(0, 80), trackIds: [] });
    for (const id of ids) if (!p.trackIds.includes(id)) p.trackIds.push(id);
    await put('meta', playlists, 'playlists');
  }
  async function cover(id, blob) {
    return updateTrack(id, (t, lyrics, art) => {
      art.put(blob, id);
      return { ...t, art: true };
    });
  }

  // Same membership rules as the PC server's /action.
  async function action({ action, id, playlist, name, changes, seconds }) {
    if (action === 'edit') return edit(id, changes);
    const track = typeof id === 'string' && await get('tracks', id);
    if (!track) return { status: 404 };
    const { favorites, recent } = await collections();
    const playlists = (await get('meta', 'playlists')) || [];
    if (action === 'favorite' || action === 'unfavorite') {
      const ids = new Set(favorites);
      if (action === 'favorite') ids.add(id); else ids.delete(id);
      await put('meta', [...ids], 'favorites');
    } else if (action === 'duration') {
      // Filled in on first play when the file's headers did not say how long it is.
      const d = Number(seconds);
      if (!(d > 0 && d < 360000)) return { status: 400 };
      await updateTrack(id, t => t.duration > 0 ? t : { ...t, duration: d, bitrate: t.bitrate || Math.round(t.size * 8 / d / 1000) });
    } else if (action === 'played') {
      await put('meta', [id, ...recent.filter(x => x !== id)].slice(0, 100), 'recent');
      await updateTrack(id, t => ({ ...t, plays: (t.plays || 0) + 1, lastPlayed: Date.now() }));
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

  root.VortexDB = { open, get, all, put, putTracks, addTrack, withDesktopFields, upsertPlaylist, withFileTags, audioBlob, remove, collections, action, handle, ranged, usage };
})(globalThis);
