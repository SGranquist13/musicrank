// MusicRank — pure logic for the extra features (no DOM), shared by the browser and the node tests.
(function (root) {
  const TIERS = ['S', 'A', 'B', 'C', 'D', 'F'];
  const SCORE = { S: 6, A: 5, B: 4, C: 3, D: 2, F: 1 };

  // ---- album titles: standard / deluxe / remaster / anniversary editions collapse to one base title ----
  const baseTitle = n => String(n || '').toLowerCase()
    .replace(/\s*[\(\[][^\)\]]*[\)\]]/g, '').replace(/ - (single|ep)$/, '')
    .replace(/\s*[-–:]\s*(super |ultra )?(deluxe|expanded|remastered|remaster|bonus track|anniversary|special|collector'?s|\d+(st|nd|rd|th) anniversary)( edition| version| remaster(ed)?)?$/, '')
    .replace(/\s+(super |ultra )?(deluxe|expanded|anniversary|bonus track)( edition| version)$/, '').replace(/\s+remaster(ed)?$/, '')
    .replace(/&/g, 'and').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

  // ---- undo ----
  function createUndo(limit = 50) {
    const stack = [];
    return {
      push(e) { stack.push(e); if (stack.length > limit) stack.shift(); },
      pop() { return stack.pop(); },
      get size() { return stack.length; },
    };
  }

  // ---- head to head (Elo) ----
  const newRatings = keys => Object.fromEntries(keys.map(k => [k, 1000]));
  function applyResult(r, winner, loser, k = 32) {
    const ew = 1 / (1 + 10 ** ((r[loser] - r[winner]) / 400));
    r[winner] += k * (1 - ew); r[loser] -= k * (1 - ew);
    return r;
  }
  const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
  // Prefer songs that share a grade (ties to break), then the closest current ratings; never repeat a pair.
  function nextPair(keys, asked, ratings, tierOfKey = () => null) {
    let best = null, bs = Infinity;
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i], b = keys[j]; if (asked.has(pairKey(a, b))) continue;
      const same = tierOfKey(a) && tierOfKey(a) === tierOfKey(b) ? 0 : 400;
      const s = same + Math.abs(ratings[a] - ratings[b]);
      if (s < bs) { bs = s; best = [a, b]; }
    }
    return best;
  }
  const rankFrom = ratings => Object.keys(ratings).sort((a, b) => ratings[b] - ratings[a]);
  // Spread a ranking of n items over S..F: 10% S, 25% A, 25% B, 20% C, 12% D, rest F.
  function tiersFromRank(n) {
    const cuts = [.10, .35, .60, .80, .92, 1], out = [];
    for (let i = 0; i < n; i++) out.push(TIERS[cuts.findIndex(c => i / n < c)]);
    return out;
  }

  // ---- backup ----
  const isRatingKey = k => k !== '_prefs';
  function makeBackup(store, now = new Date()) {
    const data = {};
    for (const [k, v] of Object.entries(store || {})) if (isRatingKey(k) && v && typeof v === 'object') data[k] = v;
    return { app: 'musicrank', version: 1, exported: now.toISOString(), data };
  }
  function validateBackup(o) {
    if (!o || o.app !== 'musicrank' || typeof o.data !== 'object' || o.data === null) return { ok: false, error: 'This is not a MusicRank backup file.' };
    for (const [id, st] of Object.entries(o.data)) {
      if (!st || typeof st !== 'object' || (st.tiers && typeof st.tiers !== 'object')) return { ok: false, error: `Artist ${id} looks damaged.` };
    }
    return { ok: true, artists: Object.keys(o.data).length };
  }
  // Non-destructive merge: ratings already here win; anything new in the file is added.
  function mergeStores(base, incoming) {
    const out = JSON.parse(JSON.stringify(base || {}));
    for (const [id, st] of Object.entries(incoming || {})) {
      if (!isRatingKey(id)) continue;
      const cur = (out[id] ||= {});
      for (const f of ['name', 'art']) if (!cur[f] && st[f]) cur[f] = st[f];
      for (const [k, v] of Object.entries(st.hidden || {})) if (k.startsWith('a:') && v && typeof v === 'object' && !(cur.hidden ||= {})[k]) cur.hidden[k] = { n: String(v.n || '').slice(0, 120), a: String(v.a || '').slice(0, 120) };
      for (const [k, v] of Object.entries(st.notes || {})) if (k.startsWith('a:') && typeof v === 'string' && cleanNote(v) && !(cur.notes ||= {})[k]) cur.notes[k] = cleanNote(v);
      cur.tiers ||= {};
      for (const kind of ['albums', 'songs']) {
        cur.tiers[kind] ||= {}; TIERS.forEach(t => cur.tiers[kind][t] ||= []);
        const have = new Set(TIERS.flatMap(t => cur.tiers[kind][t]));
        for (const t of TIERS) for (const key of st.tiers?.[kind]?.[t] || []) if (!have.has(String(key))) { cur.tiers[kind][t].push(String(key)); have.add(String(key)); }
      }
    }
    return out;
  }

  // ---- hidden albums + notes (kept per artist, so they back up, merge and sync with the ratings) ----
  const NOTE_MAX = 600;
  const cleanNote = t => String(t == null ? '' : t).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, NOTE_MAX);
  const isHiddenIn = (store, artistId, base) => !!store?.[artistId]?.hidden?.['a:' + base];
  // Older builds kept hidden albums in prefs.hidden ("artistId|base title"); move them onto the artist.
  function migrateHidden(store) {
    const old = store?._prefs?.hidden; if (!old || typeof old !== 'object') return false;
    for (const [k, v] of Object.entries(old)) {
      const i = k.indexOf('|'); if (i < 1) continue;
      const aid = k.slice(0, i), base = k.slice(i + 1), st = (store[aid] ||= {});
      (st.hidden ||= {})['a:' + base] = { n: String(v?.n || base).slice(0, 120), a: String(v?.a || '').slice(0, 120) };
    }
    delete store._prefs.hidden; return true;
  }

  // ---- taste match: how alike two collections are (both lists of { artist, name, tier }) ----
  const albumId = x => String(x.artist || '').toLowerCase().trim() + '|' + baseTitle(x.name);
  function tasteMatch(mine, theirs) {
    const m = new Map(mine.map(x => [albumId(x), x])), shared = [];
    for (const t of theirs) { const a = m.get(albumId(t)); if (a && SCORE[a.tier] && SCORE[t.tier]) shared.push({ name: a.name, artist: a.artist, img: a.img || t.img, mine: a.tier, theirs: t.tier, diff: Math.abs(SCORE[a.tier] - SCORE[t.tier]) }); }
    if (!shared.length) return { shared: [], score: null, agree: [], differ: [] };
    // 100 = identical grades on everything shared, 0 = always opposite ends (5 tiers apart).
    const score = Math.round(100 * (1 - shared.reduce((s, x) => s + x.diff, 0) / (shared.length * 5)));
    const sorted = [...shared].sort((a, b) => a.diff - b.diff || SCORE[b.mine] - SCORE[a.mine]);
    return { shared, score, agree: sorted.filter(x => x.diff === 0), differ: [...shared].sort((a, b) => b.diff - a.diff).filter(x => x.diff >= 2) };
  }

  // Cover URLs coming from other people are never trusted: only Apple's artwork host, rebuilt from a compact path.
  const IMG_BASE = 'https://is1-ssl.mzstatic.com/image/thumb/';
  function safeImg(img) {
    let p = String(img || '');
    if (p.startsWith('~')) p = p.slice(1);
    else if (/^https:\/\/is\d-ssl\.mzstatic\.com\/image\/thumb\//.test(p)) p = p.replace(/^https:\/\/is\d-ssl\.mzstatic\.com\/image\/thumb\//, '').replace(/\/\d+x\d+bb\.jpg$/, '');
    else return '';
    return /^[A-Za-z0-9_\-\/.]{1,255}$/.test(p) && !p.includes('..') ? IMG_BASE + p + '/100x100bb.jpg' : '';
  }
  const compactImg = img => safeImg(img).slice(IMG_BASE.length).replace(/\/100x100bb\.jpg$/, '');

  // ---- public profile (account) ----
  // What gets published is an explicit snapshot: [{ a: artist, n: album, t: grade, i: cover path, x?: note }].
  const HANDLE_RE = /^[a-z0-9_]{3,20}$/;
  const RESERVED = ['admin', 'support', 'musicrank', 'root', 'api', 'www', 'about', 'help', 'me', 'people', 'settings', 'official', 'staff', 'mod', 'null', 'undefined'];
  const validHandle = h => { h = String(h || '').trim().toLowerCase().replace(/^@/, ''); return HANDLE_RE.test(h) && !RESERVED.includes(h) ? h : null; };
  const MAX_PUBLISHED = 1500;
  function packPublished(items, notes = null) {
    return items.slice(0, MAX_PUBLISHED).map(x => {
      const o = { a: String(x.artist || '').slice(0, 120), n: String(x.name || '').slice(0, 160), t: x.tier, i: compactImg(x.img) };
      const note = notes && cleanNote((typeof notes === 'function' ? notes(x) : notes[x.key]) || ''); if (note) o.x = note;
      return o;
    }).filter(o => o.a && o.n && TIERS.includes(o.t));
  }
  function cleanPublished(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.slice(0, MAX_PUBLISHED).filter(o => o && typeof o === 'object' && typeof o.a === 'string' && typeof o.n === 'string' && TIERS.includes(o.t))
      .map(o => ({ artist: o.a.slice(0, 120), name: o.n.slice(0, 160), tier: o.t, img: safeImg('~' + (o.i || '')), note: typeof o.x === 'string' ? cleanNote(o.x) : '' }));
  }

  // ---- public profile link ----
  // items: [{ artist, artistId, name, id, img, tier }] -> compact JSON, grouped by artist.
  function packProfile(items, title = '') {
    const by = new Map();
    for (const x of items) {
      if (!by.has(x.artist)) by.set(x.artist, []);
      by.get(x.artist).push([x.name, x.tier, String(x.img || '').replace(/^https:\/\/is\d-ssl\.mzstatic\.com\/image\/thumb\//, '~').replace(/\/\d+x\d+bb\.jpg$/, '')]);
    }
    return { v: 1, t: title, a: [...by].map(([n, al]) => [n, al]) };
  }
  function unpackProfile(p) {
    if (!p || p.v !== 1 || !Array.isArray(p.a)) return null;
    const items = [];
    for (const [artist, albums] of p.a) for (const [name, tier, img] of albums) {
      if (!TIERS.includes(tier)) continue;
      items.push({ artist: String(artist).slice(0, 120), name: String(name).slice(0, 160), tier, img: safeImg(img) });
    }
    return { title: p.t || '', items };
  }
  const toB64url = s => (typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(s)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64url = b => { b = b.replace(/-/g, '+').replace(/_/g, '/'); b += '='.repeat((4 - b.length % 4) % 4); return typeof Buffer !== 'undefined' ? Buffer.from(b, 'base64').toString('utf8') : decodeURIComponent(escape(atob(b))); };

  // ---- stats ----
  // items: rated albums [{ artist, artistId, year, tier }]; store: ratings (for songs).
  function computeStats(store, items) {
    const dist = { albums: Object.fromEntries(TIERS.map(t => [t, 0])), songs: Object.fromEntries(TIERS.map(t => [t, 0])) };
    items.forEach(x => dist.albums[x.tier]++);
    const artists = [];
    for (const [id, st] of Object.entries(store || {})) {
      if (!isRatingKey(id) || !st?.tiers) continue;
      let n = 0, sum = 0;
      for (const t of TIERS) { const c = st.tiers.songs?.[t]?.length || 0; dist.songs[t] += c; n += c; sum += c * SCORE[t]; }
      if (n) artists.push({ id, name: st.name || id, songs: n, avg: sum / n });
    }
    const topArtists = [...artists].sort((a, b) => b.songs - a.songs).slice(0, 5);
    const bestArtists = artists.filter(a => a.songs >= 5).sort((a, b) => b.avg - a.avg).slice(0, 5);
    const dec = {};
    items.forEach(x => { const y = parseInt(x.year, 10); if (!y) return; const d = Math.floor(y / 10) * 10; (dec[d] ||= []).push(SCORE[x.tier]); });
    const decades = Object.entries(dec).map(([d, v]) => ({ decade: +d, n: v.length, avg: v.reduce((a, b) => a + b, 0) / v.length }))
      .sort((a, b) => b.avg - a.avg || b.n - a.n);
    const totalSongs = Object.values(dist.songs).reduce((a, b) => a + b, 0);
    const favorite = TIERS.find(t => items.some(x => x.tier === t)) || null;
    return { dist, topArtists, bestArtists, bestDecade: decades[0] || null, decades, totalSongs, totalAlbums: items.length, artists: artists.length, favorite };
  }

  const api = { TIERS, SCORE, baseTitle, createUndo, newRatings, applyResult, pairKey, nextPair, rankFrom, tiersFromRank, makeBackup, validateBackup, mergeStores, NOTE_MAX, cleanNote, isHiddenIn, migrateHidden, tasteMatch, safeImg, validHandle, packPublished, cleanPublished, MAX_PUBLISHED, packProfile, unpackProfile, toB64url, fromB64url, computeStats };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MR = api;
})(typeof window !== 'undefined' ? window : globalThis);
