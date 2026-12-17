'use strict';
/* Minimal tag reader for the standalone app: ID3v2.2/2.3/2.4 + ID3v1 (MP3),
   FLAC and Ogg Vorbis/Opus comments, and MP4/M4A ilst atoms. Returns
   {title, artist, album, albumArtist, genre, year, track, disc, lyrics, picture:{type,data}}. */
(function (root) {
  const read = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const le32 = (b, o) => b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + ((b[o + 3] << 24) >>> 0);
  const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const utf8 = b => new TextDecoder('utf-8').decode(b);
  const clean = s => (s || '').replace(/\u0000+$/g, '').replace(/^﻿/, '').trim();

  function decodeText(enc, b) {
    try {
      if (enc === 0) return clean(new TextDecoder('latin1').decode(b));
      if (enc === 3) return clean(utf8(b));
      if (enc === 1) {
        if (b[0] === 0xFE && b[1] === 0xFF) return clean(new TextDecoder('utf-16be').decode(b.subarray(2)));
        if (b[0] === 0xFF && b[1] === 0xFE) b = b.subarray(2);
        return clean(new TextDecoder('utf-16le').decode(b));
      }
      if (enc === 2) return clean(new TextDecoder('utf-16be').decode(b));
    } catch {}
    return '';
  }
  // Index just past a text terminator for the given encoding.
  function skipString(enc, b, o) {
    if (enc === 1 || enc === 2) { while (o + 1 < b.length && (b[o] || b[o + 1])) o += 2; return o + 2; }
    while (o < b.length && b[o]) o++; return o + 1;
  }
  const genreNames = ['Blues','Classic Rock','Country','Dance','Disco','Funk','Grunge','Hip-Hop','Jazz','Metal','New Age','Oldies','Other','Pop','R&B','Rap','Reggae','Rock','Techno','Industrial','Alternative','Ska','Death Metal','Pranks','Soundtrack','Euro-Techno','Ambient','Trip-Hop','Vocal','Jazz+Funk','Fusion','Trance','Classical','Instrumental','Acid','House','Game','Sound Clip','Gospel','Noise','AlternRock','Bass','Soul','Punk','Space','Meditative','Instrumental Pop','Instrumental Rock','Ethnic','Gothic','Darkwave','Techno-Industrial','Electronic','Pop-Folk','Eurodance','Dream','Southern Rock','Comedy','Cult','Gangsta','Top 40','Christian Rap','Pop/Funk','Jungle','Native American','Cabaret','New Wave','Psychadelic','Rave','Showtunes','Trailer','Lo-Fi','Tribal','Acid Punk','Acid Jazz','Polka','Retro','Musical','Rock & Roll','Hard Rock'];
  const genre = g => { const m = /^\(?(\d+)\)?$/.exec(g || ''); return m && genreNames[+m[1]] ? genreNames[+m[1]] : g; };

  async function id3v2(blob, tags) {
    const head = await read(blob, 0, 10);
    if (ascii(head, 0, 3) !== 'ID3') return false;
    const ver = head[3], flags = head[5], size = syncsafe(head, 6);
    let b = await read(blob, 10, 10 + size);
    if (flags & 0x80 && ver < 4) { // whole-tag unsynchronisation
      const out = []; for (let i = 0; i < b.length; i++) { out.push(b[i]); if (b[i] === 0xFF && b[i + 1] === 0) i++; } b = Uint8Array.from(out);
    }
    let o = 0;
    if (flags & 0x40) o += ver === 4 ? syncsafe(b, 0) : u32(b, 0) + 4; // extended header
    const idLen = ver === 2 ? 3 : 4, hdr = ver === 2 ? 6 : 10;
    const map = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album', TPE2: 'albumArtist', TP2: 'albumArtist',
      TCON: 'genre', TCO: 'genre', TYER: 'year', TYE: 'year', TDRC: 'year', TRCK: 'track', TRK: 'track', TPOS: 'disc', TPA: 'disc' };
    while (o + hdr <= b.length) {
      const id = ascii(b, o, idLen);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      const fsize = ver === 2 ? (b[o + 3] << 16) | (b[o + 4] << 8) | b[o + 5] : ver === 4 ? syncsafe(b, o + 4) : u32(b, o + 4);
      const fflags = ver === 4 ? b[o + 9] : 0;
      let f = b.subarray(o + hdr, o + hdr + fsize);
      o += hdr + fsize;
      if (!fsize) continue;
      if (fflags & 0x01) f = f.subarray(4); // data length indicator (v2.4)
      if (map[id]) { if (!tags[map[id]]) tags[map[id]] = decodeText(f[0], f.subarray(1)); }
      else if ((id === 'USLT' || id === 'ULT') && !tags.lyrics) {
        const enc = f[0], textAt = skipString(enc, f, 4);
        tags.lyrics = decodeText(enc, f.subarray(textAt));
      } else if ((id === 'APIC' || id === 'PIC') && !tags.picture) {
        const enc = f[0]; let p = 1, mime;
        if (id === 'PIC') { mime = 'image/' + ascii(f, 1, 3).toLowerCase().replace('jpg', 'jpeg'); p = 4; }
        else { const e = f.indexOf(0, 1); mime = ascii(f, 1, e - 1) || 'image/jpeg'; p = e + 1; }
        p = skipString(enc, f, p + 1); // picture type byte, then description
        if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
        tags.picture = { type: mime, data: f.slice(p) };
      }
    }
    return true;
  }

  async function id3v1(blob, tags) {
    if (blob.size < 128) return;
    const b = await read(blob, blob.size - 128, blob.size);
    if (ascii(b, 0, 3) !== 'TAG') return;
    const s = (o, n) => clean(new TextDecoder('latin1').decode(b.subarray(o, o + n)));
    tags.title ||= s(3, 30); tags.artist ||= s(33, 30); tags.album ||= s(63, 30); tags.year ||= s(93, 4);
    if (b[125] === 0 && b[126]) tags.track ||= String(b[126]);
    if (b[127] < genreNames.length) tags.genre ||= genreNames[b[127]];
  }

  function vorbis(b, tags) {
    let o = 0; const vlen = le32(b, o); o += 4 + vlen;
    const n = le32(b, o); o += 4;
    const map = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', 'ALBUM ARTIST': 'albumArtist', GENRE: 'genre',
      DATE: 'year', YEAR: 'year', TRACKNUMBER: 'track', DISCNUMBER: 'disc', LYRICS: 'lyrics', UNSYNCEDLYRICS: 'lyrics' };
    for (let i = 0; i < n && o + 4 <= b.length; i++) {
      const len = le32(b, o); o += 4;
      const s = utf8(b.subarray(o, o + len)); o += len;
      const eq = s.indexOf('='); if (eq < 0) continue;
      const key = s.slice(0, eq).toUpperCase(), val = s.slice(eq + 1).trim();
      if (map[key] && !tags[map[key]]) tags[map[key]] = val;
      if (key === 'METADATA_BLOCK_PICTURE' && !tags.picture) { try { flacPicture(Uint8Array.from(atob(val), c => c.charCodeAt(0)), tags); } catch {} }
    }
  }
  function flacPicture(b, tags) {
    let o = 4; const ml = u32(b, o); o += 4; const mime = ascii(b, o, ml); o += ml;
    const dl = u32(b, o); o += 4 + dl + 16; const len = u32(b, o); o += 4;
    tags.picture = { type: mime || 'image/jpeg', data: b.slice(o, o + len) };
  }
  async function flac(blob, tags) {
    const head = await read(blob, 0, 4);
    if (ascii(head, 0, 4) !== 'fLaC') return false;
    let o = 4;
    for (let last = false; !last && o < blob.size;) {
      const h = await read(blob, o, o + 4);
      last = !!(h[0] & 0x80); const type = h[0] & 0x7F, len = (h[1] << 16) | (h[2] << 8) | h[3];
      if (type === 4) vorbis(await read(blob, o + 4, o + 4 + len), tags);
      if (type === 6 && !tags.picture) flacPicture(await read(blob, o + 4, o + 4 + len), tags);
      o += 4 + len;
    }
    return true;
  }
  async function ogg(blob, tags) {
    const b = await read(blob, 0, Math.min(blob.size, 1 << 20));
    if (ascii(b, 0, 4) !== 'OggS') return false;
    // Join packet data across the first pages, then find the comment header.
    const data = []; let o = 0;
    while (o + 27 < b.length && ascii(b, o, 4) === 'OggS' && data.length < (1 << 20)) {
      const segs = b[o + 26]; let len = 0;
      for (let i = 0; i < segs; i++) len += b[o + 27 + i];
      const start = o + 27 + segs;
      for (let i = start; i < start + len && i < b.length; i++) data.push(b[i]);
      o = start + len;
    }
    const d = Uint8Array.from(data);
    const find = sig => { outer: for (let i = 0; i < d.length - sig.length; i++) { for (let j = 0; j < sig.length; j++) if (d[i + j] !== sig[j]) continue outer; return i; } return -1; };
    let at = find([3, 118, 111, 114, 98, 105, 115]); // \x03vorbis
    if (at >= 0) vorbis(d.subarray(at + 7), tags);
    else if ((at = find([79, 112, 117, 115, 84, 97, 103, 115])) >= 0) vorbis(d.subarray(at + 8), tags); // OpusTags
    return true;
  }
  async function mp4(blob, tags) {
    const head = await read(blob, 0, 12);
    if (ascii(head, 4, 4) !== 'ftyp') return false;
    // Walk top level to moov (often at the end), then moov/udta/meta/ilst.
    async function atoms(start, end) {
      const list = [];
      for (let o = start; o + 8 <= end;) {
        const h = await read(blob, o, o + 16);
        let size = u32(h, 0), hdr = 8; const type = ascii(h, 4, 4);
        if (size === 1) { size = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16; }
        if (size === 0) size = end - o;
        if (size < hdr) break;
        list.push({ type, start: o + hdr, end: o + size }); o += size;
      }
      return list;
    }
    const child = async (box, type, skip = 0) => (await atoms(box.start + skip, box.end)).find(a => a.type === type);
    const moov = (await atoms(0, blob.size)).find(a => a.type === 'moov');
    if (!moov) return true;
    const udta = await child(moov, 'udta'); if (!udta) return true;
    const meta = await child(udta, 'meta', 4); if (!meta) return true;
    const ilst = await child(meta, 'ilst', 4); if (!ilst) return true;
    const map = { '©nam': 'title', '©ART': 'artist', '©alb': 'album', 'aART': 'albumArtist', '©gen': 'genre', '©day': 'year', '©lyr': 'lyrics' };
    for (const item of await atoms(ilst.start, ilst.end)) {
      const dataBox = (await atoms(item.start, item.end)).find(a => a.type === 'data'); if (!dataBox) continue;
      const b = await read(blob, dataBox.start + 8, dataBox.end);
      const type = item.type;
      if (map[type]) tags[map[type]] ||= utf8(b).trim();
      else if (type === 'trkn' && b.length >= 4) tags.track ||= String((b[2] << 8) | b[3]);
      else if (type === 'disk' && b.length >= 4) tags.disc ||= String((b[2] << 8) | b[3]);
      else if (type === 'gnre' && b.length >= 2) tags.genre ||= genreNames[((b[0] << 8) | b[1]) - 1] || '';
      else if (type === 'covr' && !tags.picture) tags.picture = { type: b[0] === 0x89 ? 'image/png' : 'image/jpeg', data: b.slice() };
    }
    return true;
  }

  async function readTags(blob) {
    const tags = {};
    try {
      if (await id3v2(blob, tags)) await id3v1(blob, tags);
      else if (!(await flac(blob, tags)) && !(await mp4(blob, tags)) && !(await ogg(blob, tags))) await id3v1(blob, tags);
    } catch {}
    if (tags.genre) tags.genre = genre(tags.genre);
    if (tags.year) tags.year = String(tags.year).slice(0, 4);
    return tags;
  }
  root.VortexTags = { readTags };
})(globalThis);
