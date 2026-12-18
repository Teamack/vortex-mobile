'use strict';
/* Import → From my PC: pair the standalone iPhone app with VORTEX on the PC (over Tailscale,
   through `tailscale serve`), browse the PC library, and queue songs, albums or playlists.
   The sheet closes at once; local.js downloads them in the background. */
(() => {
  const api = () => window.vortexLocal?.pc;
  const toast = m => window.app?.toast?.(m);
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
  const btn = (label, fn, cls) => { const b = el('button', label, cls); b.type = 'button'; b.onclick = fn; return b; };

  const sheet = el('dialog', null, 'editor sync');
  sheet.id = 'syncDialog';
  document.body.append(sheet);
  sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });
  const head = title => { const h = el('div', null, 'line'); h.append(el('h2', title), btn('×', () => sheet.close())); return h; };

  // Import chooser: Files (iCloud) or the PC.
  function chooser(pickFiles) {
    const files = btn('From Files (iCloud, On My iPhone)', () => { sheet.close(); pickFiles(); });
    const pc = btn('From my PC (VORTEX over Tailscale)', () => api()?.link() ? browse() : pairForm());
    files.className = pc.className = 'choice';
    const tip = el('p', 'Tip for iCloud: in the Files app, press and hold the folder and choose Keep Downloaded first. Then picking is instant.');
    sheet.replaceChildren(head('Add music'), files, pc, tip);
    if (!sheet.open) sheet.showModal();
  }

  function pairForm(message) {
    const address = Object.assign(el('input'), { placeholder: 'desktop-name.tailnet.ts.net', autocapitalize: 'none', autocomplete: 'off', spellcheck: false, inputMode: 'url' });
    address.value = localStorage.getItem('vortex.pcHost') || '';
    const code = Object.assign(el('input'), { placeholder: 'ABCD-1234', autocapitalize: 'characters', autocomplete: 'one-time-code', spellcheck: false });
    const status = el('p', message || '');
    const go = btn('Pair', async () => {
      go.disabled = true; status.textContent = 'Pairing…';
      try {
        localStorage.setItem('vortex.pcHost', address.value.trim());
        await api().pair(address.value, code.value);
        toast('Linked to your PC');
        browse();
      } catch (e) { status.textContent = e.message || String(e); go.disabled = false; }
    }, 'accent');
    const steps = el('ol', null, 'steps');
    for (const s of ['Keep Tailscale on, on this iPhone and the PC.',
      'On the PC: VORTEX → Connect → choose Tailscale → Create QR code.',
      'Type the iPhone app address and code shown under the QR code here.'])
      steps.append(el('li', s));
    const a = el('label'); a.append(el('span', 'PC address'), address);
    const c = el('label'); c.append(el('span', 'Code'), code);
    sheet.replaceChildren(head('Link your PC'), steps, a, c, status, go);
    if (!sheet.open) sheet.showModal();
    (address.value ? code : address).focus();
  }

  // Browse the PC library and queue downloads.
  async function browse() {
    const link = api().link();
    const status = el('p', 'Loading your PC library…');
    sheet.replaceChildren(head('From my PC'), status);
    if (!sheet.open) sheet.showModal();
    let data, local;
    try {
      [data, local] = await Promise.all([api().library(), VortexDB.all('tracks')]);
    } catch (e) {
      if (e.name === 'Unpaired') { await api().unlink(); return pairForm('The PC no longer knows this iPhone. Pair again.'); }
      status.textContent = e.name === 'Offline' ? 'Can’t reach ' + link.name + '. Keep Tailscale on here and VORTEX running on the PC.' : (e.message || String(e));
      sheet.append(btn('Try again', browse), btn('Pair again', () => pairForm()), btn('Unlink PC', unlink));
      return;
    }
    // Already on the iPhone: downloaded before, or the same song imported from Files.
    const have = new Set(local.filter(t => !t.pending).map(t => t.id));
    const sameSong = new Set(local.map(t => [t.title, t.artist, t.album].join('|').toLowerCase()));
    const isNew = r => !have.has(api().localId(r.id)) && !sameSong.has([r.title, r.artist, r.album].join('|').toLowerCase());
    const tracks = data.tracks || [], byId = new Map(tracks.map(t => [t.id, t]));
    const fresh = tracks.filter(isNew);
    const queue = async (list, label, playlist) => {
      const todo = list.filter(isNew);
      if (!todo.length && !playlist) return toast('Already on your iPhone.');
      await api().queue(playlist ? list : todo, playlist);
      sheet.close();
      toast(todo.length ? 'Downloading ' + todo.length + ' song' + (todo.length === 1 ? '' : 's') + (label ? ' · ' + label : '') + '. Keep listening; they appear as they land.' : 'Playlist updated.');
    };

    const search = Object.assign(el('input'), { type: 'search', placeholder: 'Search your PC library' });
    const list = el('div', null, 'synclist');
    const everything = btn('Download everything new (' + fresh.length + ')', () => {
      if (fresh.length > 50 && !confirm('Download ' + fresh.length + ' songs to this iPhone?')) return;
      queue(fresh, 'everything');
    }, 'accent');
    everything.disabled = !fresh.length;
    const row = (title, sub, count, fn) => {
      const r = el('div', null, 'row');
      const info = el('span', null, 'track'); const s = el('span'); s.append(el('b', title), el('small', sub)); info.append(s);
      const b = btn(count ? '↓ ' + count : '✓', fn); b.disabled = !count; b.setAttribute('aria-label', 'Download ' + title);
      r.append(info, b); return r;
    };
    let limit = 80;
    function render() {
      const term = search.value.trim().toLowerCase();
      list.replaceChildren();
      const match = t => !term || [t.title, t.artist, t.album, t.genre].join(' ').toLowerCase().includes(term);
      const rows = [];
      if (!term) for (const p of data.playlists || []) {
        const items = p.trackIds.map(id => byId.get(id)).filter(Boolean);
        if (items.length) rows.push(row('♫ ' + p.name, 'Playlist · ' + items.length + ' songs', items.filter(isNew).length, () => queue(items, p.name, p.name)));
      }
      const albums = new Map();
      for (const t of tracks) if (match(t)) {
        const key = t.album + '\u0000' + (t.albumArtist || t.artist);
        if (!albums.has(key)) albums.set(key, []);
        albums.get(key).push(t);
      }
      const sorted = [...albums.values()].sort((a, b) => (a[0].albumArtist || a[0].artist).localeCompare(b[0].albumArtist || b[0].artist) || a[0].album.localeCompare(b[0].album));
      if (term) {
        // Searching: show matching songs one by one too.
        for (const t of tracks.filter(match).slice(0, 60)) rows.push(row(t.title, t.artist + ' · ' + t.album, isNew(t) ? 1 : 0, () => queue([t], t.title)));
      }
      for (const items of sorted) {
        const a = items[0];
        rows.push(row(a.album, (a.albumArtist || a.artist) + ' · ' + items.length + ' songs', items.filter(isNew).length, () => queue(items, a.album)));
      }
      for (const r of rows.slice(0, limit)) list.append(r);
      if (rows.length > limit) list.append(btn('Show more', () => { limit += 80; render(); }));
      if (!rows.length) list.append(el('p', 'Nothing matches.'));
    }
    search.oninput = () => { limit = 80; render(); };
    const foot = el('p', 'Linked to ' + link.name + ' · ' + tracks.length + ' songs on the PC, ' + fresh.length + ' not on this iPhone yet. Downloads bring your desktop tags and edits.');
    const bar = el('div', null, 'bar');
    bar.append(btn('Unlink PC', unlink), btn('Done', () => sheet.close()));
    sheet.replaceChildren(head('From my PC'), foot, everything, search, list, bar);
    render();
  }

  async function unlink() {
    if (!confirm('Unlink this iPhone from the PC? Songs already downloaded stay.')) return;
    await api().unlink();
    sheet.close();
    toast('PC unlinked');
  }

  window.vortexSync = { chooser, browse, pairForm };
})();
