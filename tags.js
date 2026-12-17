'use strict';
/* Minimal tag reader for the standalone app: ID3v2.2/2.3/2.4 + ID3v1 (MP3),
   FLAC and Ogg Vorbis/Opus comments, and MP4/M4A ilst atoms. Returns
   {title, artist, album, albumArtist, genre, year, track, disc, lyrics, picture:{type,data}}. */
(function (root) {
  const read = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());
  const u32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];
  const le32 = (b, o) => b[o] + (b[o + 1] << 8) + (b[o + 2] << 16) + ((b[o + 3] << 24) >>> 0);
  const be16 = (b, o) => (b[o] << 8) | b[o + 1];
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

  // Extra fields for the editor, named like the desktop schema (src/main/metadata.js).
  const setX = (tags, key, val) => { val = clean(String(val ?? '')); if (val && !(tags.extra ||= {})[key]) tags.extra[key] = val; };
  const ID3X = { TCOM: 'composers', TCM: 'composers', TPE3: 'conductor', TP3: 'conductor', TPE4: 'remixedBy', TP4: 'remixedBy',
    TPUB: 'publisher', TPB: 'publisher', TCOP: 'copyright', TCR: 'copyright', TIT3: 'subtitle', TT3: 'subtitle', TIT1: 'grouping', TT1: 'grouping',
    GRP1: 'grouping', TBPM: 'beatsPerMinute', TBP: 'beatsPerMinute', TKEY: 'initialKey', TKE: 'initialKey', TSRC: 'isrc', TRC: 'isrc',
    TSOT: 'titleSort', TSOA: 'albumSort', TSOP: 'performersSort', TSO2: 'albumArtistsSort', TSOC: 'composersSort', TCMP: 'isCompilation', TCP: 'isCompilation' };
  // TXXX descriptions (MusicBrainz Picard, ReplayGain) and Vorbis comment names.
  const NAMED = { 'MUSICBRAINZ RELEASE TRACK ID': 'musicBrainzTrackId', 'MUSICBRAINZ_RELEASETRACKID': 'musicBrainzTrackId', 'MUSICBRAINZ_TRACKID': 'musicBrainzTrackId',
    'MUSICBRAINZ ALBUM ID': 'musicBrainzReleaseId', 'MUSICBRAINZ_ALBUMID': 'musicBrainzReleaseId',
    'MUSICBRAINZ RELEASE GROUP ID': 'musicBrainzReleaseGroupId', 'MUSICBRAINZ_RELEASEGROUPID': 'musicBrainzReleaseGroupId',
    'MUSICBRAINZ ARTIST ID': 'musicBrainzArtistId', 'MUSICBRAINZ_ARTISTID': 'musicBrainzArtistId',
    'MUSICBRAINZ ALBUM ARTIST ID': 'musicBrainzReleaseArtistId', 'MUSICBRAINZ_ALBUMARTISTID': 'musicBrainzReleaseArtistId',
    'MUSICBRAINZ DISC ID': 'musicBrainzDiscId', 'MUSICBRAINZ_DISCID': 'musicBrainzDiscId',
    'MUSICBRAINZ ALBUM STATUS': 'musicBrainzReleaseStatus', 'RELEASESTATUS': 'musicBrainzReleaseStatus', 'MUSICBRAINZ_ALBUMSTATUS': 'musicBrainzReleaseStatus',
    'MUSICBRAINZ ALBUM TYPE': 'musicBrainzReleaseType', 'RELEASETYPE': 'musicBrainzReleaseType', 'MUSICBRAINZ_ALBUMTYPE': 'musicBrainzReleaseType',
    'MUSICBRAINZ ALBUM RELEASE COUNTRY': 'musicBrainzReleaseCountry', 'RELEASECOUNTRY': 'musicBrainzReleaseCountry',
    'MUSICIP PUID': 'musicIpId', 'ACOUSTID ID': 'musicIpId', 'ACOUSTID_ID': 'musicIpId', 'ASIN': 'amazonId',
    'REPLAYGAIN_TRACK_GAIN': 'replayGainTrackGain', 'REPLAYGAIN_TRACK_PEAK': 'replayGainTrackPeak',
    'REPLAYGAIN_ALBUM_GAIN': 'replayGainAlbumGain', 'REPLAYGAIN_ALBUM_PEAK': 'replayGainAlbumPeak',
    COMPOSER: 'composers', CONDUCTOR: 'conductor', REMIXER: 'remixedBy', LABEL: 'publisher', PUBLISHER: 'publisher', ORGANIZATION: 'publisher',
    COPYRIGHT: 'copyright', SUBTITLE: 'subtitle', DESCRIPTION: 'description', GROUPING: 'grouping', BPM: 'beatsPerMinute',
    INITIALKEY: 'initialKey', KEY: 'initialKey', ISRC: 'isrc', COMMENT: 'comment', TITLESORT: 'titleSort', ALBUMSORT: 'albumSort',
    ARTISTSORT: 'performersSort', ALBUMARTISTSORT: 'albumArtistsSort', COMPOSERSORT: 'composersSort', COMPILATION: 'isCompilation',
    TRACKTOTAL: 'trackCount', TOTALTRACKS: 'trackCount', DISCTOTAL: 'discCount', TOTALDISCS: 'discCount' };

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
      else if (ID3X[id]) setX(tags, ID3X[id], decodeText(f[0], f.subarray(1)).replace(/\u0000/g, '; '));
      else if (id === 'TXXX' || id === 'TXX') {
        const enc = f[0], at = skipString(enc, f, 1);
        const key = NAMED[decodeText(enc, f.subarray(1, at)).toUpperCase()];
        if (key) setX(tags, key, decodeText(enc, f.subarray(at)));
      } else if ((id === 'COMM' || id === 'COM') && !tags.extra?.comment) {
        const enc = f[0], at = skipString(enc, f, 4);
        if (!decodeText(enc, f.subarray(4, at))) setX(tags, 'comment', decodeText(enc, f.subarray(at))); // skip iTunNORM etc.
      }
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
      else if (NAMED[key]) setX(tags, NAMED[key], val);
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
    const MP4X = { '©wrt': 'composers', '©grp': 'grouping', cprt: 'copyright', '©cmt': 'comment', desc: 'description', sonm: 'titleSort',
      soal: 'albumSort', soar: 'performersSort', soaa: 'albumArtistsSort', soco: 'composersSort', '©st3': 'subtitle' };
    const map = { '©nam': 'title', '©ART': 'artist', '©alb': 'album', 'aART': 'albumArtist', '©gen': 'genre', '©day': 'year', '©lyr': 'lyrics' };
    for (const item of await atoms(ilst.start, ilst.end)) {
      const dataBox = (await atoms(item.start, item.end)).find(a => a.type === 'data'); if (!dataBox) continue;
      const b = await read(blob, dataBox.start + 8, dataBox.end);
      const type = item.type;
      if (map[type]) tags[map[type]] ||= utf8(b).trim();
      else if (type === 'trkn' && b.length >= 4) { tags.track ||= String((b[2] << 8) | b[3]); if (b.length >= 6 && be16(b, 4)) setX(tags, 'trackCount', be16(b, 4)); }
      else if (type === 'disk' && b.length >= 4) { tags.disc ||= String((b[2] << 8) | b[3]); if (b.length >= 6 && be16(b, 4)) setX(tags, 'discCount', be16(b, 4)); }
      else if (type === 'tmpo' && b.length >= 2) setX(tags, 'beatsPerMinute', be16(b, 0));
      else if (type === 'cpil' && b.length >= 1) setX(tags, 'isCompilation', b[0] ? '1' : '');
      else if (MP4X[type]) setX(tags, MP4X[type], utf8(b));
      else if (type === 'gnre' && b.length >= 2) tags.genre ||= genreNames[((b[0] << 8) | b[1]) - 1] || '';
      else if (type === 'covr' && !tags.picture) tags.picture = { type: b[0] === 0x89 ? 'image/png' : 'image/jpeg', data: b.slice() };
    }
    return true;
  }

  /* Duration straight from the file headers. On iOS a hidden <audio> often never reports
     its metadata (no user tap), so importing used to wait out a long timeout per song. */
  async function mp4Duration(blob) {
    let o = 0, moov = null;
    while (o + 8 <= blob.size) {
      const h = await read(blob, o, o + 16);
      let size = u32(h, 0), hdr = 8;
      if (size === 1) { size = u32(h, 8) * 4294967296 + u32(h, 12); hdr = 16; }
      if (size === 0) size = blob.size - o;
      if (size < hdr) return 0;
      if (ascii(h, 4, 4) === 'moov') { moov = { start: o + hdr, end: o + size }; break; }
      o += size;
    }
    if (!moov) return 0;
    for (let p = moov.start; p + 8 <= moov.end;) {
      const h = await read(blob, p, p + 8), size = u32(h, 0);
      if (size < 8) return 0;
      if (ascii(h, 4, 4) === 'mvhd') {
        const b = await read(blob, p + 8, p + Math.min(size, 40));
        const v1 = b[0] === 1;
        const scale = u32(b, v1 ? 20 : 12);
        const len = v1 ? u32(b, 24) * 4294967296 + u32(b, 28) : u32(b, 16);
        return scale ? len / scale : 0;
      }
      p += size;
    }
    return 0;
  }
  async function flacDuration(blob) {
    const b = await read(blob, 0, 42);
    if (ascii(b, 0, 4) !== 'fLaC' || (b[4] & 0x7F) !== 0) return 0;
    const s = b.subarray(8), rate = (s[10] << 12) | (s[11] << 4) | (s[12] >> 4);
    const total = (s[13] & 0x0F) * 4294967296 + u32(s, 14);
    return rate ? total / rate : 0;
  }
  async function riffDuration(blob) {
    const head = await read(blob, 0, 12), kind = ascii(head, 0, 4);
    const wav = kind === 'RIFF' && ascii(head, 8, 4) === 'WAVE', aiff = kind === 'FORM' && /^AIF[FC]$/.test(ascii(head, 8, 4));
    if (!wav && !aiff) return 0;
    let byteRate = 0;
    for (let o = 12, n = 0; o + 8 <= blob.size && n < 64; n++) {
      const h = await read(blob, o, o + 8), id = ascii(h, 0, 4), size = wav ? le32(h, 4) : u32(h, 4);
      if (wav && id === 'fmt ') byteRate = le32(await read(blob, o + 16, o + 20), 0);
      if (wav && id === 'data') return byteRate ? size / byteRate : 0;
      if (aiff && id === 'COMM') {
        const c = await read(blob, o + 8, o + 26), frames = u32(c, 2);
        const exp = (be16(c, 8) & 0x7FFF) - 16383, mant = u32(c, 10) * 4294967296 + u32(c, 14);
        const rate = mant * Math.pow(2, exp - 63);
        return rate ? frames / rate : 0;
      }
      o += 8 + size + (size & 1);
    }
    return 0;
  }
  async function mp3Duration(blob) {
    let start = 0;
    const id = await read(blob, 0, 10);
    if (ascii(id, 0, 3) === 'ID3') start = 10 + syncsafe(id, 6) + (id[5] & 0x10 ? 10 : 0);
    const b = await read(blob, start, start + 65536);
    for (let i = 0; i + 4 < b.length; i++) {
      if (b[i] !== 0xFF || (b[i + 1] & 0xE0) !== 0xE0) continue;
      const ver = (b[i + 1] >> 3) & 3, layer = (b[i + 1] >> 1) & 3, br = b[i + 2] >> 4, sr = (b[i + 2] >> 2) & 3;
      if (ver === 1 || layer !== 1 || br === 0 || br === 15 || sr === 3) continue; // Layer III only
      const mpeg1 = ver === 3;
      const kbps = (mpeg1 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[br];
      const rate = [[11025,12000,8000],null,[22050,24000,16000],[44100,48000,32000]][ver][sr];
      const spf = mpeg1 ? 1152 : 576, mono = (b[i + 3] >> 6) === 3;
      const side = mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17);
      const x = i + 4 + side;
      if (x + 12 <= b.length && /^(Xing|Info)$/.test(ascii(b, x, 4)) && (b[x + 7] & 1)) return u32(b, x + 8) * spf / rate;
      const v = i + 36;
      if (v + 18 <= b.length && ascii(b, v, 4) === 'VBRI') return u32(b, v + 14) * spf / rate;
      return (blob.size - start - i) * 8 / (kbps * 1000); // constant bitrate
    }
    return 0;
  }
  async function oggDuration(blob) {
    const head = await read(blob, 0, Math.min(blob.size, 4096));
    if (ascii(head, 0, 4) !== 'OggS') return 0;
    let rate = 0, skip = 0;
    const v = head.findIndex((x, i) => x === 1 && ascii(head, i + 1, 6) === 'vorbis');
    if (v >= 0) rate = le32(head, v + 12);
    else {
      const o = head.findIndex((x, i) => x === 0x4F && ascii(head, i, 8) === 'OpusHead');
      if (o >= 0) { rate = 48000; skip = head[o + 10] | (head[o + 11] << 8); }
    }
    if (!rate) return 0;
    const from = Math.max(0, blob.size - 65536), tail = await read(blob, from, blob.size);
    for (let i = tail.length - 14; i >= 0; i--) {
      if (tail[i] !== 0x4F || ascii(tail, i, 4) !== 'OggS') continue;
      const granule = le32(tail, i + 6) + le32(tail, i + 10) * 4294967296;
      return granule > skip ? (granule - skip) / rate : 0;
    }
    return 0;
  }
  async function readDuration(blob) {
    for (const fn of [mp4Duration, flacDuration, riffDuration, oggDuration, mp3Duration]) {
      try { const d = await fn(blob); if (Number.isFinite(d) && d > 0 && d < 360000) return d; } catch {}
    }
    return 0;
  }

  async function readTags(blob) {
    const tags = {};
    try {
      if (await id3v2(blob, tags)) await id3v1(blob, tags);
      else if (!(await flac(blob, tags)) && !(await mp4(blob, tags)) && !(await ogg(blob, tags))) await id3v1(blob, tags);
    } catch {}
    if (tags.genre) tags.genre = genre(tags.genre);
    if (tags.year) tags.year = String(tags.year).slice(0, 4);
    // "3/12" in the track or disc field carries the total too.
    for (const [k, total] of [['track', 'trackCount'], ['disc', 'discCount']]) {
      const m = /^\s*\d+\s*\/\s*(\d+)/.exec(tags[k] || '');
      if (m) setX(tags, total, m[1]);
    }
    return tags;
  }
  root.VortexTags = { readTags, readDuration };
})(globalThis);
