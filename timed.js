function parseSrt(text) {
  const cues = [];
  const stamp = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;
  const secs = (h, m, s, ms) => (+h) * 3600 + (+m) * 60 + (+s) + (+ms) / 1000;

  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n').filter(l => l.trim() !== '');
    if (!lines.length) continue;
    const idx = lines.findIndex(l => stamp.test(l));
    if (idx < 0) continue;
    const m = lines[idx].match(stamp);
    const body = lines.slice(idx + 1).join('\n').trim();
    if (!body) continue;
    cues.push({ start: secs(m[1], m[2], m[3], m[4]), end: secs(m[5], m[6], m[7], m[8]), text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function parseLrc(text) {
  const cues = [];
  const tag = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const stamps = [];
    let m;
    tag.lastIndex = 0;
    while ((m = tag.exec(line)) !== null) {
      const frac = m[3] ? Number('0.' + m[3]) : 0;
      stamps.push((+m[1]) * 60 + (+m[2]) + frac);
    }
    if (!stamps.length) continue;                 // metadata line like [ar:...]
    const body = line.slice(tag.lastIndex).replace(tag, '').trim();
    if (!body) continue;
    for (const s of stamps) cues.push({ start: s, end: null, text: body });
  }
  cues.sort((a, b) => a.start - b.start);
  // LRC only marks starts; a line runs until the next one begins.
  for (let i = 0; i < cues.length; i++) {
    if (cues[i].end === null) cues[i].end = i + 1 < cues.length ? cues[i + 1].start : cues[i].start + 6;
  }
  return cues;
}

function parseTimedLyrics(text, format) {
  if (!text) return [];
  const looksLrc = format === 'lrc' || /^\s*\[\d{1,3}:\d{2}/m.test(text);
  return looksLrc ? parseLrc(text) : parseSrt(text);
}
