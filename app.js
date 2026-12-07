// MusicRank — static app, no build step. Catalog data from the iTunes Search API (JSONP, no key needed).
// You listen wherever you like; here you rate each song S–F. Album ratings are computed from your
// song ratings, and you can override any album you disagree with. Everything else is automatic.
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const art = (url, size = 600) => (url || '').replace(/\d+x\d+bb/, `${size}x${size}bb`);
const year = d => (d || '').slice(0, 4);
const fmt = ms => ms ? `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}` : '';
const TIERS = ['S', 'A', 'B', 'C', 'D', 'F'];
const SCORE = { S: 6, A: 5, B: 4, C: 3, D: 2, F: 1 };
const scoreTier = s => s == null ? null : TIERS[Math.min(5, Math.max(0, Math.round(6 - s)))];

// ---------- storage ----------
// Songs are keyed by normalized title and albums by base title, so a rating carries over between
// the standard and deluxe editions of the same album.
const KEY = 'musicrank:v1';
let store;
try { store = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { store = {}; }
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch {} if (typeof onSaved === 'function') onSaved(); }; // onSaved: sync.js
const prefs = (store._prefs ||= { deluxe: false });
MR.migrateHidden(store); // hidden albums now live on each artist so they back up and sync
function artistState(id) {
  const s = (store[id] ||= {});
  s.name ||= ''; s.art ||= ''; s.tiers ||= {};
  for (const k of ['albums', 'songs']) { s.tiers[k] ||= {}; TIERS.forEach(t => s.tiers[k][t] ||= []); }
  return s;
}
const tierOf = (st, kind, id) => TIERS.find(t => st.tiers[kind][t].includes(String(id))) || null;
function setTier(st, kind, id, tier) {
  id = String(id);
  const prev = tierOf(st, kind, id);
  TIERS.forEach(t => { const a = st.tiers[kind][t]; const i = a.indexOf(id); if (i >= 0) a.splice(i, 1); });
  if (tier) st.tiers[kind][tier].push(id);
  save();
  if (typeof onGrade === 'function') onGrade(st, kind, id, prev, tier); // defined by extras.js in the browser
}
const baseTitle = MR.baseTitle;
const songKey = t => 's:' + t.trackName.toLowerCase()
  .replace(/\s*[\(\[](feat|with|ft)\.?[^\)\]]*[\)\]]/g, '').replace(/\s+-\s+.*remaster.*$/, '')
  .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
const albumKey = a => 'a:' + (a.groupKey || baseTitle(a.collectionName));
// One-time move of ratings saved under the old numeric ids.
function migrate(st, kind, item, oldId, key) {
  const t = tierOf(st, kind, oldId);
  if (t) { setTier(st, kind, oldId, null); if (!tierOf(st, kind, key)) setTier(st, kind, key, t); }
}

// ---------- api ----------
let cb = 0;
function itunes(path, params) {
  return new Promise((resolve, reject) => {
    const name = `__it${++cb}`;
    const s = document.createElement('script');
    const t = setTimeout(() => { cleanup(); reject(new Error('timeout')); }, 15000);
    const cleanup = () => { clearTimeout(t); delete window[name]; s.remove(); };
    window[name] = d => { cleanup(); resolve(d); };
    s.onerror = () => { cleanup(); reject(new Error('network')); };
    s.src = `https://itunes.apple.com/${path}?${new URLSearchParams({ ...params, callback: name })}`;
    document.body.appendChild(s);
  });
}
// Artist photos: iTunes has none, so ask Deezer's keyless public API (JSONP). Exact-name matches only;
// the answer (even "none") is cached for a month, and callers fall back to the album cover.
function jsonp(url, ms = 8000) {
  return new Promise((resolve, reject) => {
    const name = `__jp${++cb}`, sc = document.createElement('script');
    const t = setTimeout(() => { done(); reject(new Error('timeout')); }, ms);
    const done = () => { clearTimeout(t); delete window[name]; sc.remove(); };
    window[name] = d => { done(); resolve(d); };
    sc.onerror = () => { done(); reject(new Error('network')); };
    sc.src = `${url}${url.includes('?') ? '&' : '?'}output=jsonp&callback=${name}`;
    document.body.appendChild(sc);
  });
}
async function artistPhoto(name) {
  const key = 'photo:' + (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!key.slice(6)) return '';
  const hit = pget(key, 30 * DAY); if (hit) return hit.u || '';
  try {
    const d = await jsonp(`https://api.deezer.com/search/artist?q=${encodeURIComponent(name)}&limit=5`);
    const n = x => (x || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
    const m = (d.data || []).find(a => n(a.name) === n(name) && a.picture_xl && !/\/images\/artist\/\//.test(a.picture_xl)); // blank placeholders have an empty hash
    const u = m?.picture_xl || '';
    pset(key, { u }); return u;
  } catch { return ''; }
}
const cache = {};
// Catalog responses also persist in localStorage (one key per entry, trimmed to the fields we use),
// so revisits skip the network. Ratings live under KEY and are never touched by eviction.
const CK = 'musicrank:c1:';
const FIELDS = ['wrapperType', 'artistId', 'artistName', 'primaryGenreName', 'collectionId', 'collectionName', 'collectionViewUrl',
  'artworkUrl100', 'releaseDate', 'trackCount', 'trackId', 'trackName', 'trackNumber', 'discNumber', 'trackTimeMillis', 'previewUrl'];
const trim = r => Object.fromEntries(FIELDS.filter(f => r[f] != null).map(f => [f, r[f]]));
const DAY = 864e5;
function pget(key, ttl) {
  if (cache[key]) return cache[key];
  try {
    const e = JSON.parse(localStorage.getItem(CK + key));
    if (e && Date.now() - e.t < ttl) return (cache[key] = e.d);
  } catch {}
}
function pset(key, data) {
  cache[key] = data;
  const v = JSON.stringify({ t: Date.now(), d: data });
  for (let i = 0; i < 3; i++) {
    try { localStorage.setItem(CK + key, v); return data; } catch {
      // Full: drop the oldest half of cached entries and try again.
      try {
        const ks = Object.keys(localStorage).filter(k => k.startsWith(CK))
          .map(k => [k, JSON.parse(localStorage.getItem(k))?.t || 0]).sort((a, b) => a[1] - b[1]);
        if (!ks.length) return data;
        ks.slice(0, Math.ceil(ks.length / 2)).forEach(([k]) => localStorage.removeItem(k));
      } catch { return data; }
    }
  }
  return data;
}
// iTunes has no album-type field, so classify by name + size.
function kindOf(a) {
  const n = a.collectionName;
  if (/\b(live|unplugged)\b|in concert|greatest hits|best of|the essential|anthology|collection|remix|\bmix\)|\bRMX\b|\bdis[ck] \d|instrumentals?\b|karaoke|tribute|b-sides|rarities|a cappella/i.test(n)) return 'other';
  if (/ - single$/i.test(n) || a.trackCount <= 3) return 'single';
  if (/ - ep$|\bEP\b/i.test(n) || a.trackCount <= 6) return 'ep';
  return 'album';
}
const KINDS = [['album', 'Albums'], ['ep', 'EPs'], ['single', 'Singles'], ['other', 'Live & other']];
async function getDiscography(artistId) {
  const ck = artistId + (prefs.deluxe ? ':dlx' : ':std');
  if (cache[ck]) return cache[ck];
  const d = pget('raw' + artistId, DAY) || pset('raw' + artistId, { results: (await itunes('lookup', { id: artistId, entity: 'album', limit: 200 })).results.map(trim) });
  const artist = d.results.find(r => r.wrapperType === 'artist');
  const all = d.results.filter(r => r.wrapperType === 'collection' && String(r.artistId) === String(artistId))
    .map(r => ({ ...r, kind: kindOf(r) }))
    .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));
  // Group editions of the same release: "(Deluxe)", "(Bonus)", clean/explicit, and
  // reissues named after the original ("OK Computer OKNOTOK", "KID A MNESIA").
  const groups = new Map();
  for (const a of all) {
    let base = baseTitle(a.collectionName);
    if (a.kind === 'album') {
      const orig = [...groups.values()].find(g => g.kind === 'album' && base !== g.base && base.startsWith(g.base + ' '));
      if (orig) base = orig.base;
    }
    const gk = a.kind === 'other' ? 'o' + a.collectionId : (a.kind === 'album' || a.kind === 'ep' ? 'r' : a.kind) + ':' + base;
    if (!groups.has(gk)) groups.set(gk, { base, kind: a.kind, items: [] });
    groups.get(gk).items.push(a);
  }
  const albums = [...groups.values()].map(g => {
    const byTracks = [...g.items].sort((a, b) => a.trackCount - b.trackCount || a.collectionName.length - b.collectionName.length);
    const pick = prefs.deluxe ? byTracks.at(-1) : byTracks[0];
    const kind = g.items.some(x => x.kind === 'album') ? 'album' : g.kind;
    return { ...pick, kind, groupKey: g.base, firstDate: g.items[0].releaseDate, eds: g.items };
  }).sort((a, b) => a.firstDate.localeCompare(b.firstDate));
  const main = albums.filter(a => a.kind === 'album');
  return (cache[ck] = { artist, albums, all, main: main.length ? main : albums });
}
const byTrackOrder = (a, b) => a.discNumber - b.discNumber || a.trackNumber - b.trackNumber;
async function getTracks(collectionId) {
  const hit = pget('c' + collectionId, 7 * DAY);
  if (hit) return hit;
  const d = await itunes('lookup', { id: collectionId, entity: 'song', limit: 200 });
  return pset('c' + collectionId, d.results.filter(r => r.wrapperType === 'track').map(trim).sort(byTrackOrder));
}
// Fetch many albums' tracks in a few batched lookups (the API takes comma-separated ids)
// instead of one request per album, which is slow and trips iTunes rate limiting.
async function tracksFor(albums) {
  const ids = [...new Set(albums.map(a => String(a.collectionId)))].filter(id => !pget('c' + id, 7 * DAY));
  const chunks = [];
  for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(i, i + 20));
  await Promise.all(chunks.map(async chunk => {
    try {
      const d = await itunes('lookup', { id: chunk.join(','), entity: 'song', limit: 200 });
      const by = Object.fromEntries(chunk.map(id => [id, []]));
      d.results.forEach(r => { if (r.wrapperType === 'track' && by[r.collectionId]) by[r.collectionId].push(trim(r)); });
      chunk.forEach(id => pset('c' + id, by[id].sort(byTrackOrder)));
    } catch {}
  }));
  return albums.map(a => pget('c' + a.collectionId, 7 * DAY) || []);
}
function uniqueSongs(trackLists) {
  const seen = new Set();
  return trackLists.flat().filter(t => { const k = songKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
}
// Albums only by default; the toggle adds EPs and singles to the review flow and rankings.
const scopeOf = (st, d) => (st.withSingles ? d.albums.filter(a => a.kind !== 'other') : d.main).filter(a => !st.hidden?.[albumKey(a)]);

// ---------- album rating: auto from songs, optional override ----------
function albumRating(st, a, tracks) {
  const vals = (tracks || []).map(t => tierOf(st, 'songs', songKey(t))).filter(Boolean).map(x => SCORE[x]);
  const avg = vals.length ? vals.reduce((p, q) => p + q, 0) / vals.length : null;
  const auto = scoreTier(avg), mine = tierOf(st, 'albums', albumKey(a));
  const total = (tracks || []).length || a.trackCount;
  return { avg, auto, mine, final: mine || auto, value: mine ? SCORE[mine] : avg, rated: vals.length, total, done: !!mine || (total > 0 && vals.length >= total) };
}
function rankAlbums(st, albums, trackLists) {
  return albums.map((a, i) => ({ a, tracks: trackLists[i], ...albumRating(st, a, trackLists[i]) }))
    .filter(r => r.value != null)
    .sort((x, y) => y.value - x.value || (y.avg ?? 0) - (x.avg ?? 0) || x.a.firstDate.localeCompare(y.a.firstDate));
}
// Keep one snapshot per day of the album ranking so you can see how it shifts.
function snapshot(st, ranked) {
  const order = ranked.map(r => albumKey(r.a));
  st.history ||= [];
  const day = new Date().toISOString().slice(0, 10);
  const last = st.history.at(-1);
  if (last?.day === day) last.order = order;
  else if (!last || last.order.join() !== order.join()) st.history.push({ day, order });
  save();
}

const listenLinks = (artistName, title, appleUrl) => {
  const q = encodeURIComponent(`${artistName} ${title}`);
  return `<div class="links"><span class="muted">Listen on</span>
    <a target="_blank" rel="noopener" href="https://open.spotify.com/search/${q}">Spotify</a>
    ${appleUrl ? `<a target="_blank" rel="noopener" href="${esc(appleUrl)}">Apple Music</a>` : ''}
    <a target="_blank" rel="noopener" href="https://music.youtube.com/search?q=${q}">YouTube Music</a></div>`;
};

// ---------- optional preview player ----------
const audio = $('#audio');
let playing = null;
function play(track) {
  if (playing === track.trackId && !audio.paused) { audio.pause(); return; }
  if (playing !== track.trackId) {
    audio.src = track.previewUrl; playing = track.trackId;
    $('#pArt').src = art(track.artworkUrl100, 100);
    $('#pTitle').textContent = track.trackName;
    $('#pSub').textContent = `${track.artistName} — ${track.collectionName} (30s preview)`;
    $('#player').classList.remove('hidden');
  }
  audio.play()?.catch(() => {});
}
audio.onplay = audio.onpause = () => {
  $('#pToggle').textContent = audio.paused ? '▶' : '❚❚';
  document.querySelectorAll('.play').forEach(b => b.classList.toggle('on', !audio.paused && +b.dataset.id === playing));
};
audio.ontimeupdate = () => { $('#pProg').style.width = (audio.currentTime / (audio.duration || 30)) * 100 + '%'; };
$('#pToggle').onclick = () => audio.paused ? audio.play() : audio.pause();

// ---------- tier buttons ----------
const tbadge = t => `<span class="tbadge ${t ? 't-' + t : ''}">${t || '–'}</span>`;
const tierBtns = (st, kind, id) => `<div class="tierbtns" data-kind="${kind}" data-id="${esc(id)}">${TIERS.map(t =>
  `<button class="t-${t} ${tierOf(st, kind, id) === t ? 'on' : ''}" data-tier="${t}">${t}</button>`).join('')}</div>`;
function wireTierBtns(root, st, after) {
  root.addEventListener('click', e => {
    const b = e.target.closest('.tierbtns button'); if (!b) return;
    const box = b.parentNode, { kind, id } = box.dataset;
    const t = tierOf(st, kind, id) === b.dataset.tier ? null : b.dataset.tier; // tap again to clear
    setTier(st, kind, id, t);
    box.querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.tier === t));
    const badge = box.closest('.row')?.querySelector('.tbadge');
    if (badge) badge.outerHTML = tbadge(t);
    after?.(kind, id, t);
  });
}
function songRow(t, st, lead, sub) {
  const k = songKey(t);
  return `<li class="row" data-id="${esc(k)}">
    <span class="rk">${lead}</span>
    ${sub ? `<img loading="lazy" src="${esc(art(t.artworkUrl100, 100))}" alt="">` : ''}
    <div class="info"><div>${esc(t.trackName)}</div><div class="s">${sub ? esc(sub) + ' · ' : ''}${fmt(t.trackTimeMillis)}</div></div>
    ${t.previewUrl ? `<button class="play" data-id="${t.trackId}" title="30s preview">▶</button>` : ''}
    ${tierBtns(st, 'songs', k)}${tbadge(tierOf(st, 'songs', k))}</li>`;
}
function wireSongRows(ul, tracks, st, after) {
  ul.addEventListener('click', e => { const p = e.target.closest('.play'); if (p) play(tracks.find(t => t.trackId === +p.dataset.id)); });
  wireTierBtns(ul, st, after);
}

// ---------- views ----------
// ---------- infinite gallery ----------
// A draggable, throwable, endlessly wrapping field of covers: arc tilt, cursor spotlight, click to focus.
// Steven's own picks only show on localhost. The live site defaults to what's charting on Apple Music, and falls back
// to a neutral list of hugely popular artists if the chart feed can't be reached.
const IS_LOCAL = typeof location === 'undefined' || /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname);
const PERSONAL_SEEDS = ['mf doom', 'post malone', 'jon bellion', 'justin bieber', 'drake', 'the weeknd', 'travis scott', 'kanye west', 'kendrick lamar', 'j cole', 'ed sheeran', 'billie eilish'];
const POPULAR_SEEDS = ['taylor swift', 'drake', 'the weeknd', 'bad bunny', 'kendrick lamar', 'billie eilish', 'sza', 'olivia rodrigo', 'ed sheeran', 'travis scott', 'morgan wallen', 'sabrina carpenter', 'beyonce', 'dua lipa', 'harry styles', 'post malone'];
const SEEDS = IS_LOCAL ? PERSONAL_SEEDS : POPULAR_SEEDS;
// Apple's marketing RSS: the 25 most-played albums right now (full albums only; singles are filtered by kind below).
async function chartCovers() {
  const hit = pget('chart1', DAY / 4); if (hit) return hit;
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://rss.marketingtools.apple.com/api/v2/us/music/most-played/50/albums.json', { signal: ctl.signal });
    const feed = (await r.json()).feed?.results || [];
    const out = feed.filter(x => x.artistId && x.id && x.artworkUrl100 && !/\s-\s(single|ep)$/i.test(x.name || '') && (x.kind || 'albums') === 'albums')
      .slice(0, 25).map(x => ({ name: x.name, artist: x.artistName, artistId: +x.artistId, id: +x.id, img: x.artworkUrl100, year: year(x.releaseDate) }));
    return out.length >= 8 ? pset('chart1', out) : [];
  } catch { return []; } finally { clearTimeout(t); }
}
const asItem = r => ({ name: r.collectionName, artist: r.artistName, artistId: r.artistId, id: r.collectionId, img: r.artworkUrl100, year: year(r.releaseDate) });
function ownCovers() {
  const out = [];
  try {
    Object.keys(localStorage).filter(k => k.startsWith(CK + 'raw')).forEach(k => {
      (JSON.parse(localStorage.getItem(k))?.d?.results || []).filter(r => r.wrapperType === 'collection' && r.artworkUrl100 && kindOf(r) === 'album').forEach(r => out.push(asItem(r)));
    });
  } catch {}
  return out;
}
async function seedCovers() {
  // Keep only albums by the seed artist itself, so search noise from other artists stays out.
  const norm = x => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const parts = await Promise.all(SEEDS.map(async t => {
    let rs = pget('seed3:' + t, 7 * DAY);
    if (!rs) try { rs = pset('seed3:' + t, (await itunes('search', { term: t, entity: 'album', limit: 100 })).results.map(trim)); } catch { rs = []; }
    // Full albums only: singles, EPs, remixes and live sets stay out of the gallery.
    // The artist must be the seed itself (or a credited co-artist), not a lookalike like "Drake Milligan".
    return rs.filter(r => (r.artistName || '').split(/,|&|\/|\bfeat\.?\s|\bwith\b|\sx\s/i).some(n => norm(n) === norm(t)) && kindOf(r) === 'album');
  }));
  return parts.flat().filter(r => r.artworkUrl100 && r.collectionId);
}
async function galleryCovers() {
  // One cover per album: editions, remixes and acoustic singles of the same title collapse to one.
  const base = x => x.artistId + ':' + (x.name || '').toLowerCase().replace(/\s*[([].*?[)\]]/g, '').replace(/\s*-\s*(single|ep)$/, '').trim();
  const seen = new Set(), pick = list => list.filter(x => x.img && !seen.has(base(x)) && seen.add(base(x)));
  const own = pick(ownCovers());
  const mix = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
  if (own.length >= 24) return mix(own);
  const chart = IS_LOCAL ? [] : await chartCovers();
  return mix([...own, ...pick(chart), ...pick((await seedCovers()).map(asItem))].filter(x => x.artistId));
}
// The rail: a frosted scroll indicator on the right edge. The gallery owns it on the home screen and the
// home panel owns it while open; each passes its position (0..1), visible share (0..1) and a seek handler.
const rail = (() => {
  if (typeof document === 'undefined') return { show() {}, hide() {} };
  const el = document.createElement('div'); el.className = 'rail'; el.setAttribute('aria-hidden', 'true');
  // Two thumbs: in wrap mode the second trails one track-length behind, so the thumb slides off one end
  // and back in at the other with no jump.
  el.innerHTML = '<div class="rail-track"><i class="rail-thumb"></i><i class="rail-thumb"></i></div>';
  document.body.appendChild(el);
  const track = el.firstChild, [thumb, twin] = track.children;
  let seek = null, held = false, live;
  const at = e => { const b = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientY - b.top) / b.height)); };
  track.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); held = true; track.setPointerCapture(e.pointerId); el.classList.add('held'); seek?.(at(e)); });
  track.addEventListener('pointermove', e => { if (held) seek?.(at(e)); });
  const up = () => { held = false; el.classList.remove('held'); };
  track.addEventListener('pointerup', up); track.addEventListener('pointercancel', up);
  return {
    show(pos, size, onSeek, moving, wrap) {
      seek = onSeek; el.classList.add('on'); el.classList.toggle('wrap', !!wrap);
      size = Math.min(wrap ? .5 : 1, Math.max(.08, size));
      thumb.style.height = twin.style.height = (size * 100).toFixed(2) + '%';
      if (wrap) { thumb.style.top = (pos * 100).toFixed(3) + '%'; twin.style.top = ((pos - 1) * 100).toFixed(3) + '%'; }
      else { thumb.style.top = (pos * (1 - size) * 100).toFixed(2) + '%'; twin.style.top = '-200%'; }
      if (moving) { el.classList.add('live'); clearTimeout(live); live = setTimeout(() => el.classList.remove('live'), 900); }
    },
    hide() { el.classList.remove('on', 'live'); seek = null; },
  };
})();
// Albums you've hidden: gone from the gallery, your rankings, stats, shared profile and the artist's pages.
// Stored on the artist (st.hidden, keyed by base title so every edition goes together), so backups and sync carry them.
const hideKeyOf = it => it.key || 'a:' + baseTitle(it.name);
const isHidden = it => !!store[it.artistId]?.hidden?.[hideKeyOf(it)];
function setHidden(artistId, k, name, artist, on) {
  const st = artistState(artistId);
  if (on) (st.hidden ||= {})[k] = { n: String(name).slice(0, 120), a: String(artist || st.name || '').slice(0, 120) };
  else if (st.hidden) { delete st.hidden[k]; if (!Object.keys(st.hidden).length) delete st.hidden; }
  save();
}
const hiddenList = () => Object.entries(store).flatMap(([id, st]) => id === '_prefs' ? [] : Object.entries(st?.hidden || {}).map(([k, v]) => ({ id, k, n: v.n, a: v.a || st.name || '' })));
function mountGallery(root, all, onPick) {
  let items = all.filter(x => !isHidden(x));
  root.innerHTML = '<div class="g-stage"></div><div class="g-glow"></div>';
  const stage = root.children[0], glow = root.children[1];
  // The field repeats the whole collection as a G x GR block, so every album shows once per block
  // and the side bar can say where in the collection you are.
  let G = 1, GR = 1;
  const layout = () => { G = Math.max(1, Math.ceil(Math.sqrt(items.length))); GR = Math.max(1, Math.ceil(items.length / G)); };
  layout();
  let explore = true, W, H, cell, cols, rows, slots = [], ox = Math.random() * 400, oy = Math.random() * 300, vx = 0, vy = 0, drag = null, moved = 0, mx = null, my = 0;
  const mod = (n, m) => ((n % m) + m) % m;
  const rmq = matchMedia('(prefers-reduced-motion: reduce)');
  const calm = () => prefs.calm ?? rmq.matches; // user setting wins; otherwise follow the OS
  let touched = -1e9; const poke = () => { touched = performance.now(); };
  // Look-and-feel variants (1 mosaic, 2 depth, 3 float, 4 breathe). Every one keeps a fixed gutter between
  // tiles so nothing ever overlaps; there is no cursor spotlight.
  // Classic only: a soft size nudge by grade. Base scale tops out at .92, so even an S (x1.1) stays inside its cell's gutter.
  const TIER_SIZE = { S: 1.1, A: 1.05, B: 1, C: .95, D: .9, F: .86 };
  const SMALL = 6; // only genuinely tiny sets (1-5 covers) get a finite centered layout instead of an endless tiling
  const galPick = () => { const v = parseInt(new URLSearchParams(location.search).get('gallery') ?? prefs.galv ?? 0, 10); return Number.isFinite(v) ? Math.min(6, Math.max(0, v)) : 0; };
  let variant = galPick(); // 0 Classic (default), 1 Mosaic, 2 Depth, 3 Float, 4 Breathe
  const sw = () => document.querySelector('.gal-switch');
  const isSmall = () => items.length > 0 && items.length < SMALL;
  const margin = () => variant === 1 ? 2.5 : 1.5;
  const rnd = (a, b, c) => { const h = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453; return h - Math.floor(h); };
  function build() {
    W = root.clientWidth; H = root.clientHeight;
    cell = Math.max(150, Math.min(250, W / 5)) + 34;
    const M = margin();
    cols = Math.ceil(W / cell) + Math.ceil(M * 2); rows = Math.ceil(H / cell) + Math.ceil(M * 2);
    stage.innerHTML = ''; slots = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const el = document.createElement('button'); el.className = 'g-tile'; el.tabIndex = -1;
      const img = new Image(); img.alt = ''; img.draggable = false; img.onload = () => el.classList.add('in');
      const badge = document.createElement('i'); badge.className = 'g-badge';
      el.append(img, badge); stage.appendChild(el); slots.push({ el, img, badge, r, c, key: null });
    }
  }
  function setItem(s, it) {
    if (s.item === it && s.set) return; s.item = it; s.set = true;
    s.el.classList.remove('in');
    if (it) { s.img.src = art(it.img, 400); s.el.setAttribute('aria-label', `${it.name} by ${it.artist}`); }
    s.badge.textContent = it?.tier || ''; s.badge.className = 'g-badge' + (it?.tier ? ' t-' + it.tier : '');
    s.el.style.visibility = it ? '' : 'hidden';
  }
  // Few albums (say, filtering to your one S): show them once, large and centered, not tiled endlessly.
  function layoutSmall() {
    const N = items.length, cc = N <= 3 ? N : Math.ceil(Math.sqrt(N * 1.5)), rr = Math.ceil(N / cc), gap = 30;
    const size = Math.max(90, Math.min((W * .78 - (cc - 1) * gap) / cc, (H * .56 - (rr - 1) * gap) / rr, N === 1 ? 460 : 340));
    const totalH = rr * size + (rr - 1) * gap, y0 = H * .46 - totalH / 2;
    slots.forEach((s, i) => {
      if (i >= N) { s.key = null; s.set = false; s.item = null; s.el.style.visibility = 'hidden'; return; }
      s.key = 'small'; setItem(s, items[i]);
      const r = Math.floor(i / cc), c = i % cc, rowN = r < rr - 1 ? cc : N - (rr - 1) * cc;
      const x = (W - (rowN * size + (rowN - 1) * gap)) / 2 + c * (size + gap), y = y0 + r * (size + gap);
      s.el.style.width = s.el.style.height = size + 'px'; s.el.style.opacity = 1; s.el.className = 'g-tile in';
      s.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    });
  }

  // ---- Shelf views (5 vinyl, 6 CDs): records stand spine-out; hover or focus pulls one out to show its cover.
  const shelf = document.createElement('div'); shelf.className = 'g-shelf'; shelf.hidden = true; root.appendChild(shelf);
  let shelfSig = '', shelfItems = [], ver = 0, shelfS = 200, prev = null;
  const isShelf = () => variant >= 5;
  const chunk = (a, k) => Array.from({ length: Math.ceil(a.length / k) }, (_, i) => a.slice(i * k, i * k + k));
  // ---- Vinyl spines: colour from the cover art ----
  const FAMS = ['"Helvetica Neue",Helvetica,Arial,sans-serif', '"Arial Narrow","Helvetica Neue",Arial,sans-serif', 'Georgia,"Times New Roman",serif', '"Helvetica Neue",Arial,sans-serif'];
  // Text measurement, so lettering can be sized to fit and never has to be cut.
  const mctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  const emW = (str, wt) => { if (!mctx) return str.length * .62; mctx.font = `${wt} 100px "Helvetica Neue",Helvetica,Arial,sans-serif`; return mctx.measureText(str).width / 100; };
  function fitPair(title, artist, room, maxF, gap, upT, upA, track) {
    const wT = emW(upT ? title.toUpperCase() : title, 700) + title.length * track, wA = emW(upA ? artist.toUpperCase() : artist, 600) + artist.length * track;
    return Math.max(4, Math.min(maxF, (room - gap) / ((wT + wA) * 1.08)));
  }
  const swatch = new Map();
  // Dominant colour of a cover: a small canvas, a coarse colour histogram weighted toward saturated pixels.
  // If the image host doesn't allow canvas reads (CORS), this resolves null and the placeholder colour stays.
  function sampleCover(url) {
    const key = art(url, 100);
    if (!swatch.has(key)) swatch.set(key, new Promise(res => {
      const im = new Image(); im.crossOrigin = 'anonymous';
      im.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = c.height = 24; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(im, 0, 0, 24, 24);
          const d = x.getImageData(0, 0, 24, 24).data, bins = new Map();
          for (let p = 0; p < d.length; p += 4) {
            const r = d[p], g = d[p + 1], b = d[p + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0;
            const k = (r >> 5) << 6 | (g >> 5) << 3 | (b >> 5), e = bins.get(k) || [0, 0, 0, 0], w = .25 + sat;
            bins.set(k, [e[0] + r * w, e[1] + g * w, e[2] + b * w, e[3] + w]);
          }
          const top = [...bins.values()].sort((a, b) => b[3] - a[3])[0];
          res(top ? [top[0] / top[3], top[1] / top[3], top[2] / top[3]] : null);
        } catch { res(null); }
      };
      im.onerror = () => res(null); im.src = key;
    }));
    return swatch.get(key);
  }
  const fallbackRGB = i => { const h = rnd(i, 60, 9) * 360, s = .35 + rnd(i, 61, 9) * .3, l = .4, a = s * Math.min(l, 1 - l), f = n => { const k = (n + h / 30) % 12; return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }; return [f(0), f(8), f(4)]; };
  const lum = ([r, g, b]) => (.2126 * r + .7152 * g + .0722 * b) / 255;
  // Turns the cover colour into a printed sleeve spine: solid colour, cream with a colour band, or black with a colour band.
  function tone(b, c, wear) {
    const kind = b.dataset.k, mix = (a, z, t) => a.map((v, n) => Math.round(v * (1 - t) + z[n] * t));
    const gray = Math.round(.3 * c[0] + .59 * c[1] + .11 * c[2]);
    // Printed ink is never neon: pull saturation down, darken a touch, then age it toward warm paper.
    const ink = mix(mix(c, [gray, gray, gray], .3 + wear * .15), [0, 0, 0], .1);
    const aged = mix(ink, [176, 162, 136], wear * .2);
    const paper = kind === 'solid' ? aged : kind === 'cream' ? mix([239, 233, 216], [208, 192, 146], wear * .75) : mix([30, 29, 28], [62, 57, 50], wear * .5);
    const band = aged, css = a => `rgb(${a[0]},${a[1]},${a[2]})`;
    // lettering is whichever of near-black / cream reads better on this paper (WCAG contrast)
    const rl = a => { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(a[0]) + .7152 * f(a[1]) + .0722 * f(a[2]); };
    const cr = (a, z) => (Math.max(rl(a), rl(z)) + .05) / (Math.min(rl(a), rl(z)) + .05), L = [20, 18, 16], D = [244, 238, 222];
    b.style.setProperty('--paper', css(paper)); b.style.setProperty('--band', css(band));
    b.style.setProperty('--pink', css(cr(paper, L) >= cr(paper, D) ? L : D));
  }
  function renderShelf() {
    const cd = variant === 6, n = items.length;
    shelf.className = 'g-shelf ' + (cd ? 'cd' : 'vinyl'); shelf.innerHTML = ''; shelfItems = []; prev = null;
    if (!n) return;
    let S, groups, w, F = Math.round(Math.max(220, Math.min(380, H * .5)));
    const phone = W < 600, P = Math.round(Math.min(F, 300)), bayR = Math.round(P * 1.28 + 70); // P: cover size in the fixed preview spot
    shelf.style.paddingLeft = W >= 1000 ? '40px' : ''; shelf.style.paddingRight = W >= 1000 ? bayR + 'px' : ''; shelf.style.paddingTop = W >= 1000 ? '' : '170px';
    if (!cd) {
      // One or more stacks of records lying on their sides, spines out. Bands are identical; they grow to use the screen.
      const bay = W >= 1000, availW = Math.min(W - (bay ? bayR + 100 : 40), 1500), availH = H - (phone ? 330 : 270) - (bay ? 0 : 100); // 'bay': a column on the right is kept for the one fixed cover spot
      let best = null;
      for (let k = 1; k <= (phone ? 1 : 3); k++) {
        const per = Math.ceil(n / k), band = Math.min(40, Math.floor(availH / per)), sw = Math.min(980, Math.floor((availW - (k - 1) * 56) / k));
        if (k > 1 && sw < (n > 80 ? 270 : 400)) continue;
        if (!best || Math.max(10, band) > Math.max(10, best.band) + 3 || (Math.max(10, best.band) <= 12 && Math.max(10, band) >= Math.max(10, best.band))) best = { per, band, sw }; // at the floor, more stacks mean less scrolling
      }
      w = Math.max(10, best.band); S = phone ? Math.min(W - 56, 560) : best.sw; groups = chunk(items, best.per);
    } else {
      // Jewel cases on their sides in as many columns as fit, as large as the screen allows.
      const bay = W >= 1000, availW = Math.min(W - (bay ? bayR + 100 : phone ? 36 : 40), 1500), availH = H - (phone ? 330 : 300) - (bay ? 0 : 100);
      let best = null;
      for (let c = 1; c <= (phone ? 1 : 4); c++) {
        const per = Math.ceil(n / c), ch = Math.min(phone ? 44 : 64, Math.floor((availH - 24) / per)), rl = Math.min(560, Math.floor((availW - (c - 1) * 56) / c) - 24);
        if (c > 1 && rl < (n > 80 ? 250 : 300)) continue;
        if (!best || ch > best.ch + 3 || (Math.max(26, best.ch) <= 28 && Math.max(26, ch) >= Math.max(26, best.ch))) best = { per, ch, rl: phone ? Math.min(W - 70, 330) : rl };
      }
      w = Math.max(26, best.ch); S = best.rl; groups = chunk(items, best.per);
    }
    shelfS = F; shelf.style.setProperty('--rs', S + 'px'); shelf.style.setProperty('--fs', F + 'px'); shelf.style.setProperty('--rw', w + 'px'); shelf.style.setProperty('--rl', S + 'px');
    // Uniform lettering: most spines share one size (the median of what each needs); only the longest names go smaller.
    let uni = 0;
    if (!cd) { const fs_ = items.map(it => fitPair(it.name, it.artist, S - w * (phone ? 3.4 : 6.8), Math.min(17, w * .5), 20, true, true, .09)).sort((a, b) => a - b); uni = fs_[Math.floor(fs_.length * .5)]; }
    const inner = document.createElement('div'); inner.className = 'g-in';
    let idx = 0;
    for (const g of groups) {
      const row = document.createElement('div'); row.className = 'tower' + (cd ? '' : ' vstack');
      for (const it of g) {
        const i = idx++, b = document.createElement('button'); b.type = 'button'; b.className = 'rec'; b.dataset.i = i; shelfItems.push(it);
        b.setAttribute('aria-label', `${it.name} by ${it.artist}${it.tier ? ', graded ' + it.tier : ''}`);
        const url = esc(art(it.img, 300));
        b.style.setProperty('--cv', `url("${url}")`);
        if (cd) {
          // Jewel case on its side: staggered a little, paper spine in its own ink colour and lettering style.
          const INK = ['#ffd84a', '#ffffff', '#ff8a4c', '#62e3ff', '#ff6aa8', '#a6ff7e', '#f4f1e8'];
          b.style.setProperty('--ink', INK[Math.floor(rnd(i, 21, 9) * INK.length)]);
          b.style.setProperty('--sx', ((rnd(i, 22, 9) - .5) * 20).toFixed(1) + 'px');
          b.style.setProperty('--rot', ((rnd(i, 23, 9) - .5) * .9).toFixed(2) + 'deg');
          b.dataset.f = Math.floor(rnd(i, 24, 9) * 3);
        } else b.dataset.s = Math.floor(rnd(i, 26, 9) * 5);
        if (!cd) {
          // Real records are all the same size and the spines are thin. Colour comes from the album's own cover.
          const room = S - w * (phone ? 3.4 : 6.8); // symmetric side space, so the lettering sits dead centre
          b.style.setProperty('--vh', w + 'px'); b.style.setProperty('--vw', S + 'px');
          b.style.setProperty('--sx', ((rnd(i, 29, 9) - .5) * Math.min(17, w * .6)).toFixed(1) + 'px');
          // Title and artist are both shown in full: one size, shrunk until the pair fits the spine.
          const f = Math.min(uni, fitPair(it.name, it.artist, room, Math.min(17, w * .5), 20, true, true, .09));
          b.style.setProperty('--tf', f.toFixed(1) + 'px'); b.style.setProperty('--af', (f * .94).toFixed(1) + 'px');
          const yr = parseInt(it.year, 10), age = Number.isFinite(yr) ? Math.min(1, Math.max(0, (new Date().getFullYear() - yr) / 55)) : .35;
          const wear = Math.min(1, age * .8 + rnd(i, 33, 9) * .2);
          b.dataset.l = 1; b.dataset.k = 'solid'; // one uniform style: cover colour, centred title • artist, same font on every record
          if (wear > .5 && rnd(i, 36, 9) < .35) b.classList.add('split');
          b.style.setProperty('--wear', wear.toFixed(2)); b.style.setProperty('--rot', ((rnd(i, 37, 9) - .5) * .12).toFixed(2) + 'deg');
          b.style.setProperty('--fam', FAMS[0]);
          ['a', 'b', 'c', 'd'].forEach((k, n) => b.style.setProperty('--cj-' + k, (rnd(i, 43 + n, 9) * 1.4).toFixed(1) + 'px'));
          const cat = ['SD', 'LP', 'ST', 'XL', 'MS'][Math.floor(rnd(i, 50, 9) * 5)] + ' ' + (1000 + Math.floor(rnd(i, 51, 9) * 8999));
          queueMicrotask(() => { // runs once the spine markup below exists
            b.querySelector('.rec-cat').textContent = cat;
            tone(b, fallbackRGB(i), wear); // placeholder colour until the cover has been sampled
            sampleCover(it.img).then(c => { if (c) tone(b, c, wear); });
          });
        } else {
          const room = S - (w * .6 + 6) - (w * .8 + 6) - 24, f1 = Number(b.dataset.f) === 1;
          const f = fitPair(it.name, it.artist, room, Math.min(22, w * .34), 14, false, !f1, .07);
          b.style.setProperty('--tf', f.toFixed(1) + 'px'); b.style.setProperty('--af', (f * .96).toFixed(1) + 'px');
          // A flat case shows no artwork: just a block of the cover's colour (muted), with the artist and title.
          const flat = c => { const g = Math.round(.3 * c[0] + .59 * c[1] + .11 * c[2]), m = c.map(v => Math.round((v * .65 + g * .35) * .85)); b.style.setProperty('--cc', `rgb(${m[0]},${m[1]},${m[2]})`); };
          flat(fallbackRGB(i)); sampleCover(it.img).then(c => { if (c) flat(c); });
        }
        b.innerHTML = `${cd ? '' : '<i class="rec-disc"></i>'}<span class="rec-spine">${cd ? '<i class="rec-hinge"></i>' : `<img class="rec-chip" alt="" src="${url}">`}${cd ? '' : '<i class="rec-wear"></i>'}<span class="rec-t">${cd ? `<b>${esc(it.artist)}</b><i>${esc(it.name)}</i>` : `<b>${esc(it.name)}</b><i>${esc(it.artist)}</i>`}</span>${cd ? '' : '<em class="rec-cat"></em>'}${it.tier ? `<i class="g-badge rec-tier t-${it.tier}">${it.tier}</i>` : ''}</span><span class="rec-face"><img alt="" src="${url}"><b>${esc(it.name)}</b><em>${esc(it.artist)}</em></span>`;
        row.appendChild(b);
      }
      inner.appendChild(row);
    }
    shelf.appendChild(inner);
    // One fixed spot for the pulled-out cover: it never moves, never overlaps the stack and never takes the pointer.
    prev = document.createElement('div'); prev.className = 'vprev'; prev.setAttribute('aria-hidden', 'true');
    prev.innerHTML = '<i class="vp-disc"></i><div class="vp-cv"><img alt=""></div><div class="vp-t"><b></b><em></em><span class="vp-g"></span></div>';
    if (W >= 1000) { prev.classList.add('bay'); prev.style.setProperty('--p', P + 'px'); prev.style.left = (W - bayR + 8) + 'px'; prev.style.top = Math.max(96, Math.round((H - P - 110) / 2)) + 'px'; }
    shelf.appendChild(prev);
  }
  // Place the pulled-out cover so it stays on screen, and say where it grows from.
  function aim(rec) {
    const it = shelfItems[+rec.dataset.i]; if (!it || !prev) return;
    rec.style.setProperty('--side', 1); rec.style.setProperty('--slide', '22px'); // the record slides out toward the cover
    if (prev.dataset.i === rec.dataset.i && prev.classList.contains('show')) return;
    prev.dataset.i = rec.dataset.i;
    const img = prev.querySelector('img'); img.src = art(it.img, 600); prev.style.setProperty('--cv', `url("${art(it.img, 300)}")`);
    prev.querySelector('b').textContent = it.name; prev.querySelector('em').textContent = it.artist + (it.year ? ' · ' + it.year : '');
    const g = prev.querySelector('.vp-g'); g.textContent = it.tier || ''; g.hidden = !it.tier;
    prev.classList.remove('swap'); void prev.offsetWidth; prev.classList.add('show', 'swap');
  }
  const hidePrev = () => prev?.classList.remove('show');
  shelf.addEventListener('pointerover', e => { const r = e.target.closest('.rec'); if (r && !r.contains(e.relatedTarget)) aim(r); });
  shelf.addEventListener('focusin', e => { const r = e.target.closest('.rec'); if (r) aim(r); });
  const noHover = matchMedia('(hover: none)');
  const unpull = () => { shelf.querySelectorAll('.rec.on').forEach(r => r.classList.remove('on')); hidePrev(); };
  shelf.addEventListener('pointerleave', () => { if (!noHover.matches && !shelf.querySelector('.rec.on')) hidePrev(); });
  shelf.addEventListener('click', e => {
    const b = e.target.closest('.rec');
    if (!b) { unpull(); return; }
    // Touch has no hover: the first tap pulls the record out, the second opens it.
    if (noHover.matches && !b.classList.contains('on')) { unpull(); aim(b); b.classList.add('on'); return; }
    if (shelfItems[+b.dataset.i]) onPick(shelfItems[+b.dataset.i], prev?.classList.contains('show') ? prev.querySelector('img') : b);
  });
  // Scroll-driven reveal: with the pointer over a stack, the wheel walks the pulled-out record up and down it, like a carousel.
  let wacc = 0, wheelAt = 0;
  shelf.addEventListener('wheel', e => {
    if (variant !== 5 || shelf.scrollHeight > shelf.clientHeight + 4) return; // a tall collection scrolls normally
    const t = [...shelf.querySelectorAll('.vstack')].find(v => { const r = v.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
    if (!t) return;
    const recs = [...t.querySelectorAll('.rec')];
    let cur = recs.findIndex(r => r.classList.contains('on'));
    if (cur < 0) { const hit = document.elementFromPoint(e.clientX, e.clientY)?.closest('.rec'); cur = hit ? recs.indexOf(hit) : -1; }
    wacc += e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    if (Math.abs(wacc) < 36) { e.preventDefault(); return; }
    const dir = Math.sign(wacc); wacc = 0;
    const nx = cur < 0 ? (dir > 0 ? 0 : recs.length - 1) : cur + dir;
    if (nx < 0 || nx >= recs.length) return; // end of the stack: let the page scroll
    e.preventDefault(); wheelAt = performance.now();
    unpull(); shelf.classList.add('wheeling'); aim(recs[nx]); recs[nx].classList.add('on');
  }, { passive: false });
  shelf.addEventListener('pointermove', e => { if (performance.now() - wheelAt > 250 && shelf.classList.contains('wheeling')) { shelf.classList.remove('wheeling'); unpull(); } });
  function frame() {
    if (!root.isConnected) return;
    const still = calm(), now = performance.now(), idle = now - touched;
    const sh = isShelf(); shelf.hidden = !sh; stage.style.display = sh ? 'none' : '';
    if (sh) { const sig = variant + '|' + W + '|' + H + '|' + ver; if (sig !== shelfSig) { shelfSig = sig; renderShelf(); } sw()?.classList.remove('na'); rail.hide(); requestAnimationFrame(frame); return; }
    const sm = isSmall(); sw()?.classList.toggle('na', sm);
    if (sm) { layoutSmall(); rail.hide(); requestAnimationFrame(frame); return; }
    if (!drag) { ox += vx; oy += vy; const fr = still ? .8 : .9; vx *= fr; vy *= fr;
      // Drift only after a few seconds without input, easing in; never when motion is calmed.
      if (!still && idle > 2000 && Math.abs(vx) + Math.abs(vy) < .08) ox -= (explore ? .25 : .12) * Math.min(1, (idle - 2000) / 1000); }
    const M = margin(), spanX = cols * cell, spanY = rows * cell, T = cell - 34;
    const stride = items.length < 24 ? Math.max(2, Math.round(items.length * .43)) : G;
    const pick = (k, rr) => items[(mod(k, G) + mod(rr, GR) * stride) % items.length] || null;
    if (variant === 2 && mx != null && !still) stage.style.transform = `translate3d(${((W / 2 - mx) * .02).toFixed(1)}px,${((H / 2 - my) * .02).toFixed(1)}px,0)`; else stage.style.transform = '';
    for (const s of slots) {
      const sx = mod(s.c * cell + ox, spanX) - cell * M, sy = mod(s.r * cell + oy, spanY) - cell * M;
      const k = Math.round((sx + cell * M - ox) / cell), rr = Math.round((sy + cell * M - oy) / cell);
      const key = variant + ':' + k + ',' + rr;
      if (s.key !== key) {
        s.key = key; s.set = false; s.role = 'tile'; s.big = false;
        const r1 = rnd(k, rr, 1), r2 = rnd(k, rr, 2), r3 = rnd(k, rr, 3);
        if (variant === 1) {
          // Bento: one 2x2 feature per 4x4 block, rest single tiles; a feature's other cells stay empty.
          const bx = Math.floor(k / 4), by = Math.floor(rr / 4), ax = bx * 4 + (rnd(bx, by, 7) < .5 ? 0 : 2), ay = by * 4 + (rnd(bx, by, 8) < .5 ? 0 : 2);
          const inF = k >= ax && k < ax + 2 && rr >= ay && rr < ay + 2;
          if (inF) { s.role = k === ax && rr === ay ? 'feature' : 'void'; s.big = s.role === 'feature'; }
          s.sc = 1; s.jx = s.jy = 0; s.depth = s.big ? 2 : 1;
        } else if (variant === 0) {
          s.sc = .8 + r3 * .12; s.jx = (r1 - .5) * 12; s.jy = (r2 - .5) * 12; s.depth = 1;
          s.coff = rnd(k, 0, 11) * cell * .5; // whole columns sit at different heights: a staggered wall that can never collide
        } else if (variant === 2) {
          s.depth = r3 < .34 ? 0 : r3 < .68 ? 1 : 2; s.sc = [.62, .8, 1][s.depth];
          const m = 13 + (T - T * s.sc) / 4; s.jx = (r1 - .5) * 2 * m; s.jy = (r2 - .5) * 2 * m;
        } else if (variant === 3) {
          s.sc = .9 + r3 * .1; s.jx = (r1 - .5) * 8; s.jy = (r2 - .5) * 8;
        } else {
          s.sc = r3 < .3 ? .8 : r3 < .62 ? .9 : 1; s.jx = (r1 - .5) * 8; s.jy = (r2 - .5) * 8;
        }
        s.ph = r1 * 6.28;
        if (s.role === 'void') { s.item = null; s.el.style.visibility = 'hidden'; }
        else setItem(s, pick(k, rr));
        s.el.className = 'g-tile' + (s.img.complete && s.img.naturalWidth && s.item ? ' in' : '') + (variant === 2 ? ' d' + s.depth : '');
      }
      if (s.role === 'void') continue;
      const stag = variant <= 1 ? 0 : (mod(rr, 2) ? cell / 2 : 0);
      let x = sx + stag + s.jx, y = sy + s.jy + (variant === 0 ? s.coff : 0);
      let sz = (s.big ? 2 * cell - 34 : T) * s.sc * (variant === 0 ? TIER_SIZE[s.item?.tier] || 1 : 1), cx = x + (s.big ? cell : cell / 2), cy = y + (s.big ? cell : cell / 2);
      if (!still) {
        if (variant === 3) cy += Math.sin(now / 1200 + s.ph) * 3;
        if (variant === 4) sz *= .94 + .06 * Math.sin(now / 1700 + (k + rr) * .55);
      }
      s.el.style.width = s.el.style.height = sz.toFixed(1) + 'px';
      s.el.style.opacity = variant === 2 ? [.55, .78, 1][s.depth] : 1;
      s.el.style.transform = `translate3d(${(cx - sz / 2).toFixed(1)}px,${(cy - sz / 2).toFixed(1)}px,0)`;
    }
    if (explore && root.classList.contains('bg') && !document.body.classList.contains('panel-open')) {
      const span = GR * cell;
      rail.show(mod(-oy, span) / span, H / span, f => { oy = -f * span + H / 2; vx = vy = 0; }, !!drag || Math.abs(vy) > .4, true);
    } else if (!document.body.classList.contains('panel-open')) rail.hide();
    requestAnimationFrame(frame);
  }
  root.addEventListener('pointerdown', e => { if (isShelf()) return; poke(); drag = { x: e.clientX, y: e.clientY }; moved = 0; vx = vy = 0; root.setPointerCapture(e.pointerId); root.classList.add('grab'); });
  root.addEventListener('pointermove', e => {
    const b = root.getBoundingClientRect(); mx = e.clientX - b.left; my = e.clientY - b.top;
    if (!drag) return; poke();
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY };
    ox += dx; oy += dy; vx = dx; vy = dy; moved += Math.abs(dx) + Math.abs(dy);
  });
  const end = e => {
    if (!drag) return; drag = null; root.classList.remove('grab');
    if (moved < 6) { const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.g-tile'); const s = slots.find(q => q.el === t); if (s?.item) onPick(s.item, t); }
  };
  root.addEventListener('pointerup', end); root.addEventListener('pointercancel', () => { drag = null; root.classList.remove('grab'); });
  root.addEventListener('pointerleave', () => { if (!drag) mx = null; glow.style.background = 'none'; });
  // Wheel feeds momentum instead of jumping, so notched mouse wheels glide like a trackpad.
  root.addEventListener('wheel', e => {
    if (!explore || isShelf()) return; e.preventDefault(); poke();
    const u = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1, c = v => Math.max(-40, Math.min(40, v));
    vx = c(vx - e.deltaX * u * .1); vy = c(vy - e.deltaY * u * .1);
  }, { passive: false });
  root.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('g-tile')) { const s = slots.find(q => q.el === e.target); if (s?.item) onPick(s.item, e.target); } });
  new ResizeObserver(build).observe(root);
  build(); frame();
  return { variant: () => variant, style(n) { variant = n; shelfSig = ''; build(); }, refresh() { this.set(all); }, set(list) { all = list; items = list.filter(x => !isHidden(x)); ver++; layout(); slots.forEach(s => { s.key = null; s.set = false; }); }, mode(m) { explore = m === 'explore'; root.classList.toggle('ambient', !explore); if (!explore) mx = null; } };
}
// Everything behind an open modal is inert: no clicks, no focus, no screen-reader reach.
function inertBg(on, keep) { [...document.body.children].forEach(n => { if (n === keep || n.matches('script,.toast')) return; n.toggleAttribute('inert', on); }); }
// Focus mode: the picked cover flies to the center, caption types out.
function openFocus(it, from) {
  document.querySelector('.g-focus')?.remove();
  const o = document.createElement('div'); o.className = 'g-focus'; o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', it.name);
  o.innerHTML = `<div class="gf-scrim"></div><figure><img src="${esc(art(it.img, 600))}" alt=""></figure>
    <div class="gf-cap"><h3></h3><p>${it.tier ? `<span class="badge t-${it.tier}">${it.tier}</span> ` : ''}${esc(it.artist)}${it.year ? ' · ' + it.year : ''}</p>
    <div class="gf-btns"><a class="gf-primary" href="#/album/${it.artistId}/${it.id}">Open album</a><a href="#/artist/${it.artistId}">Artist page</a><button type="button" data-hide>Hide album</button><button type="button" data-close>Close</button></div></div>`;
  document.body.appendChild(o); inertBg(true, o);
  const img = o.querySelector('img'), h3 = o.querySelector('h3'), close = () => { document.removeEventListener('keydown', esc_); inertBg(false); o.classList.add('out'); setTimeout(() => o.remove(), 250); };
  const esc_ = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', esc_);
  o.querySelector('.gf-scrim').onclick = o.querySelector('[data-close]').onclick = close;
  o.querySelector('[data-hide]').onclick = () => {
    setHidden(it.artistId, hideKeyOf(it), it.name, it.artist, true); bg?.refresh(); close();
    toast(`Hidden “${it.name}”`, { label: 'Undo', fn: () => { setHidden(it.artistId, hideKeyOf(it), it.name, it.artist, false); bg?.refresh(); home(); } });
  };
  o.querySelectorAll('a').forEach(a => a.onclick = () => { inertBg(false); o.remove(); document.removeEventListener('keydown', esc_); });
  requestAnimationFrame(() => {
    o.classList.add('on');
    if (from && img.animate) { const a = from.getBoundingClientRect(), b = img.getBoundingClientRect();
      img.animate([{ transform: `translate(${a.left - b.left}px,${a.top - b.top}px) scale(${a.width / b.width})` }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.32,.72,0,1)' }); }
    let i = 0; const t = setInterval(() => { h3.textContent = it.name.slice(0, ++i); if (i >= it.name.length) clearInterval(t); }, 32);
  });
}

// The gallery is the app: one persistent full-screen field behind every page.
const HAS_DOM = typeof requestAnimationFrame === 'function';
if (HAS_DOM) {
  // One rule for every transient layer (menus, popovers): a press outside closes it and goes no further,
  // so it can never also activate whatever sits behind. Escape closes the top layer too.
  const layers = [
    { el: () => document.querySelector('.gal-switch.open'), close: n => { n.classList.remove('open'); n.querySelector('.gs-cur')?.setAttribute('aria-expanded', 'false'); } },
    { el: () => document.querySelector('details.pop[open], details.override[open]'), close: n => n.removeAttribute('open') },
  ];
  let eat = 0;
  const outside = e => { for (const L of layers) { const n = L.el(); if (n && !n.contains(e.target)) return [L, n]; } };
  document.addEventListener('pointerdown', e => { const h = outside(e); if (!h) return; h[0].close(h[1]); eat = Date.now(); e.stopImmediatePropagation(); }, true);
  document.addEventListener('click', e => { if (Date.now() - eat < 700) { eat = 0; e.stopImmediatePropagation(); e.preventDefault(); } }, true);
  document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; for (const L of layers) { const n = L.el(); if (n) { L.close(n); e.stopImmediatePropagation(); return; } } }, true);
}
const bg = HAS_DOM ? mountGallery($('#bg'), [], openFocus) : null;
function bgSet(items, mode) {
  if (items) bg?.set(items);
  bg?.mode(mode);
  document.body.classList.toggle('explore', mode === 'explore');
}
const itemOf = (a, tier) => ({ name: a.collectionName.replace(/ - (Single|EP)$/i, ''), artist: a.artistName, artistId: a.artistId, id: a.collectionId, img: a.artworkUrl100, year: year(a.firstDate || a.releaseDate), tier });
// Every album you've graded, across all artists, from the local ratings and cached catalog.
function collection() {
  const out = [];
  for (const [id, st] of Object.entries(store)) {
    if (id === '_prefs' || !st?.tiers) continue;
    const raw = pget('raw' + id, 365 * DAY); if (!raw) continue;
    const seen = new Set(), hid = st.hidden || {};
    raw.results.filter(r => r.wrapperType === 'collection' && String(r.artistId) === String(id) && kindOf(r) !== 'other').forEach(a => {
      const key = albumKey(a); if (seen.has(key) || hid[key]) return; seen.add(key);
      const eds = raw.results.filter(r => r.wrapperType === 'collection' && albumKey(r) === key);
      const tracks = (eds.map(e => pget('c' + e.collectionId, 365 * DAY)).find(Boolean)) || [];
      const r = albumRating(artistState(id), a, tracks);
      if (r.final) out.push({ ...itemOf(a, r.final), key });
    });
  }
  if (IS_LOCAL) out.push(...devAlbums([...out, ...ownCovers()].map(x => x.img)));
  return out.sort((x, y) => TIERS.indexOf(x.tier) - TIERS.indexOf(y.tier));
}
// Developer test data (localhost only, never saved to the account): N generated albums to see the shelves at their worst.
const devN = () => { try { return IS_LOCAL ? Math.max(0, +localStorage.getItem('mr-dev-n') || 0) : 0; } catch { return 0; } };
function devAlbums(covers) {
  const n = devN(); if (!n) return [];
  const A = ['Neon', 'Velvet', 'Hollow', 'Golden', 'Midnight', 'Paper', 'Static', 'Glass', 'Salt', 'Electric', 'Quiet', 'Wild', 'Slow', 'Burning', 'Pale', 'Distant'], B = ['Hearts', 'Hours', 'Rivers', 'Machines', 'Summer', 'Echoes', 'Ghosts', 'Weather', 'Gardens', 'Signals', 'Mirrors', 'Roads', 'Teeth', 'Skies', 'Orchard', 'Letters'];
  const names = ['The Marlowe Collective', 'Nia Okonkwo', 'Dust & Ember', 'Los Hermanos del Sol', 'Kid Parallax', 'Anna-Lena Vandenberghe-Whitcombe', 'Mono', 'Saint Cecilia and the Understudies', 'Juno Park', 'The Long Goodbyes', 'Tomasz Brzezinski', 'Orchard Kings'];
  let x = 7; const r = () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296, TW = [0, 0, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 5];
  const pool = covers.filter(Boolean), dot = c => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="hsl(${c} 45% 40%)"/></svg>`);
  return Array.from({ length: n }, (_, i) => {
    const t = TIERS[TW[Math.floor(r() * TW.length)]], nm = r() < .15 ? `${A[Math.floor(r() * 16)]} ${B[Math.floor(r() * 16)]}: The Complete Sessions (Deluxe Edition)` : `${A[Math.floor(r() * 16)]} ${B[Math.floor(r() * 16)]}`;
    return { name: nm, artist: names[Math.floor(r() * names.length)], artistId: 9e8 + (i % 40), id: 9e8 + i, img: pool.length ? pool[i % pool.length] : dot(Math.floor(r() * 360)), year: String(1965 + Math.floor(r() * 60)), tier: t, key: 'dev' + i };
  });
}
let gradeFilter = null;
const GALS = [['0', 'Classic', 'Staggered wall'], ['1', 'Mosaic', 'Bento tiles'], ['2', 'Depth', 'Layered sizes'], ['3', 'Float', 'Gentle bob'], ['4', 'Breathe', 'Slow swell'], ['5', 'Vinyl shelf', 'Pull out a record'], ['6', 'CD rack', 'Pull out a case']];
function home() {
  const mine = collection();
  const shown = () => gradeFilter ? mine.filter(x => x.tier === gradeFilter) : mine;
  const counts = Object.fromEntries(TIERS.map(t => [t, mine.filter(x => x.tier === t).length]));
  view.innerHTML = `<section class="overlay home-ui">
    ${mine.length ? '' : `<div class="hero">
      <span class="hero-kick">MusicRank</span>
      <h1>Rank every song.<br><em>Collect every album.</em></h1>
      <p>Grade an artist's songs from S to F and watch their albums sort themselves.</p>
      <form class="hero-search" role="search"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
        <input type="search" placeholder="Search any artist" autocomplete="off" required role="combobox" aria-autocomplete="list" aria-expanded="false">
        <ul class="suggest" role="listbox" hidden></ul></form>
      <div class="hero-chips">${SUGGESTED.slice(0, 5).map(t => `<a href="#/search/${encodeURIComponent(t)}">${esc(t)}</a>`).join('')}</div></div>`}
    <div class="home-bar">
      ${mine.length ? `<div class="hb-l"><div class="hb-t"><b>Your collection</b><span class="hb-sub">${mine.length} graded album${mine.length === 1 ? '' : 's'} · <i class="hb-hint">drag to explore</i></span></div>${prefs.last ? `<a class="hb-resume" href="#/album/${prefs.last.artistId}/${prefs.last.cid}/resume">Resume · ${esc(prefs.last.name)}</a>` : ''}</div>
      <nav class="gfilter" aria-label="Filter by grade"><button data-g="" class="on">All</button>${TIERS.filter(t => counts[t]).map(t => `<button data-g="${t}" class="t-${t}">${t}<span>${counts[t]}</span></button>`).join('')}</nav>` : '<div></div><div></div>'}
      <div class="gal-switch" role="group" aria-label="Gallery style"><button type="button" class="gs-cur" aria-haspopup="true" aria-expanded="false"><span>View</span><b class="gs-name">Classic</b><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 7.5 3-3 3 3"/></svg></button><div class="gs-menu" role="menu">${GALS.map(([n, l, d]) => `<button type="button" role="menuitem" data-gal="${n}">${l}<small>${d}</small></button>`).join('')}</div></div>
    </div>
  </section><button type="button" class="more-hint" aria-label="Open your music"><i class="mh-grab"></i><span>Your music</span></button>
  ${homePanel(mine)}<section id="playlists" hidden></section><!-- Reserved: "Your playlists" for a future Spotify connection. -->`;
  if (IS_LOCAL) {
    const d = document.createElement('div'); d.className = 'devbar';
    d.innerHTML = `<span>Dev</span><button type="button" data-n="500">Load 500 test albums</button>${devN() ? `<button type="button" data-n="0">Clear ${devN()}</button>` : ''}`;
    d.onclick = e => { const b = e.target.closest('button'); if (!b) return; try { +b.dataset.n ? localStorage.setItem('mr-dev-n', String(devN() + +b.dataset.n)) : localStorage.removeItem('mr-dev-n'); } catch {} home(); };
    view.appendChild(d);
  }
  const curGal = () => bg?.variant?.() ?? 0;
  const markGal = () => {
    const v = curGal(), g = view.querySelector('.gal-switch');
    view.querySelectorAll('[data-gal]').forEach(b => b.classList.toggle('on', +b.dataset.gal === v));
    g.querySelector('.gs-name').textContent = GALS[v][1];
    const h = view.querySelector('.hb-hint'); if (h) h.textContent = v === 5 ? 'hover or scroll to pull one out' : v >= 5 ? 'hover to pull one out' : 'drag to explore';
  };
  markGal();
  view.querySelector('.gal-switch').onclick = e => {
    const g = e.currentTarget;
    if (e.target.closest('.gs-cur')) { const o = g.classList.toggle('open'); g.querySelector('.gs-cur').setAttribute('aria-expanded', o); return; }
    const b = e.target.closest('[data-gal]'); if (!b) return;
    prefs.galv = +b.dataset.gal; save(); history.replaceState(null, '', location.pathname + location.hash); bg?.style(prefs.galv); markGal(); g.classList.remove('open');
  };
  const setFilter = g => { gradeFilter = g || null; view.querySelectorAll('.gfilter button').forEach(b => b.classList.toggle('on', (b.dataset.g || null) === gradeFilter)); bg?.set(shown()); };
  view.querySelector('.gfilter')?.addEventListener('click', e => { const b = e.target.closest('button'); if (b) setFilter(b.dataset.g); });
  if (gradeFilter && !counts[gradeFilter]) gradeFilter = null;
  view.querySelectorAll('.gfilter button').forEach(b => b.classList.toggle('on', (b.dataset.g || null) === gradeFilter));
  bgSet(mine.length ? shown() : ownCovers(), 'explore');
  if (!mine.length) galleryCovers().then(list => { if (list.length && location.hash.length < 3) bg?.set(list); });
  wirePanel(location.hash === '#/home');
}

// ---------- home panel ----------
// Scrolling down on the gallery builds up a pull; past a threshold the gallery blurs back and this panel
// rises with search, recent artists and your rankings. Scrolling up from the panel's top returns.
const SUGGESTED = IS_LOCAL ? ['MF DOOM', 'Post Malone', 'Jon Bellion', 'Justin Bieber', 'Kendrick Lamar', 'The Weeknd', 'J. Cole', 'Billie Eilish'] : ['Taylor Swift', 'Drake', 'The Weeknd', 'Kendrick Lamar', 'Billie Eilish', 'Sabrina Carpenter', 'Bad Bunny', 'SZA'];
function recentArtists() {
  return Object.entries(store).filter(([id, st]) => id !== '_prefs' && st?.name)
    .map(([id, st]) => ({ id, name: st.name, art: st.art, seen: st.seen || 0, n: TIERS.reduce((t, k) => t + (st.tiers?.songs?.[k]?.length || 0), 0) }))
    .sort((a, b) => b.seen - a.seen).slice(0, 12);
}
function homePanel(mine) {
  const recent = recentArtists(), searches = prefs.recent || [];
  const byTier = TIERS.map(t => [t, mine.filter(x => x.tier === t)]).filter(([, l]) => l.length);
  return `<section class="home-panel" aria-label="Your home" aria-hidden="true">
    <button type="button" class="hp-grab" aria-label="Back to gallery"></button>
    <button type="button" class="hp-close" aria-label="Back to gallery"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m3 3 6 6M9 3 3 9"/></svg></button>
    <div class="hp-inner">
      <header class="hp-head"><h1>${mine.length ? 'Your music' : 'Find your music'}</h1>
        <p>${mine.length ? `${mine.length} album${mine.length === 1 ? '' : 's'} ranked across ${new Set(mine.map(x => x.artistId)).size} artist${new Set(mine.map(x => x.artistId)).size === 1 ? '' : 's'}` : 'Search an artist to start grading their songs'}</p></header>
      <form class="hp-search" role="search">
        <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></svg>
        <input type="search" placeholder="Search any artist" autocomplete="off" required role="combobox" aria-autocomplete="list" aria-expanded="false">
        <ul class="suggest" role="listbox" hidden></ul>
      </form>
      <div class="hp-chips"><span>${searches.length ? 'Recent' : 'Try'}</span>${(searches.length ? searches : SUGGESTED).map(t => `<a href="#/search/${encodeURIComponent(t)}">${esc(t)}</a>`).join('')}</div>

      ${recent.length ? `<section class="hp-card"><h2>Recent artists</h2>
      <div class="hp-row">${recent.map(a => `<a class="hp-artist" href="#/artist/${a.id}">
        <figure>${a.art ? `<img src="${esc(a.art)}" alt="" loading="lazy">` : ''}</figure>
        <div class="t">${esc(a.name)}</div><div class="s">${a.n ? `${a.n} song${a.n === 1 ? '' : 's'} graded` : 'Not started'}</div></a>`).join('')}</div>
      </section>` : ''}

      <section class="hp-card"><h2>Your rankings</h2>
      ${byTier.length ? byTier.map(([t, l]) => `<div class="hp-tier t-${t}"><span class="hp-glyph">${t}</span><div class="hp-covers">${l.map(x => `
        <a href="#/album/${x.artistId}/${x.id}" title="${esc(x.name)} · ${esc(x.artist)}"><img src="${esc(art(x.img, 200))}" alt="${esc(x.name)}" loading="lazy"></a>`).join('')}</div></div>`).join('')
        : `<div class="hp-empty">Nothing ranked yet. Grade an artist's songs and their albums sort into S through F here.
            <button type="button" class="hp-demo" data-demo="load">Load sample ratings</button></div>`}</section>
      ${hiddenList().length ? `<section class="hp-card"><h2>Hidden albums</h2><ul class="hp-hidden">${hiddenList().map(h => `<li><span><b>${esc(h.n)}</b>${esc(h.a)}</span><button type="button" data-unhide="${esc(h.id + '|' + h.k)}">Show again</button></li>`).join('')}</ul></section>` : ''}
      ${prefs.last ? `<a class="hp-resume" href="#/album/${prefs.last.artistId}/${prefs.last.cid}/resume"><span>Resume</span><b>${esc(prefs.last.name)}</b><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 3 3 3-3 3"/></svg></a>` : ''}
      <div class="hp-tools"><a href="#/stats">Stats</a><a href="#/compare">Compare artists</a>${window.MR_CONFIG?.supabaseUrl ? '<a href="#/people">People</a><a href="#/me">My profile</a>' : ''}<button type="button" data-tool="share">Share profile</button><button type="button" data-tool="export">Export backup</button><button type="button" data-tool="import">Import backup</button><input type="file" accept="application/json,.json" data-tool="importfile" hidden></div>
      <p class="hp-foot"><label class="switch"><input type="checkbox" data-calm ${(prefs.calm ?? matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'checked' : ''}><span></span>Reduce motion</label></p>
      ${prefs.demo?.length ? `<p class="hp-foot"><button type="button" class="hp-link" data-demo="clear">Remove sample ratings</button></p>` : ''}
    </div>
  </section>`;
}
// Sample ratings: real catalog data for a few artists with made-up grades, so the home has something to show.
// Each album gets a base grade and its songs land near it. Marked in prefs.demo so they can be removed.
const DEMO = !IS_LOCAL ? [['Taylor Swift', ['A', 'B', 'S']], ['Drake', ['B', 'A', 'C']], ['The Weeknd', ['S', 'A']], ['Kendrick Lamar', ['S', 'S', 'A']], ['Billie Eilish', ['A', 'B']]] : [['MF DOOM', ['S', 'A', 'B']], ['Post Malone', ['A', 'B', 'C']], ['Jon Bellion', ['S', 'A']], ['Justin Bieber', ['B', 'C', 'D']], ['Kendrick Lamar', ['S', 'S', 'A']]];
async function seedDemo() {
  const ids = [];
  await Promise.all(DEMO.map(async ([name, grades], n) => {
    const hit = (await itunes('search', { term: name, entity: 'musicArtist', limit: 1 })).results[0]; if (!hit) return;
    const id = String(hit.artistId), d = await getDiscography(id), st = artistState(id);
    const albums = d.main.slice().sort((a, b) => b.releaseDate.localeCompare(a.releaseDate)).slice(0, grades.length);
    const lists = await tracksFor(albums);
    albums.forEach((a, i) => lists[i].forEach((t, j) => {
      const b = TIERS.indexOf(grades[i]), jit = [0, 0, 1, -1, 0, 1, 0, 2][(j * 5 + i * 3 + n) % 8];
      setTier(st, 'songs', songKey(t), TIERS[Math.max(0, Math.min(5, b + jit))]);
    }));
    st.name = d.artist?.artistName || name; st.art = art(albums[0]?.artworkUrl100, 300); st.seen = Date.now() - n * 6e4;
    ids.push(id);
  }));
  prefs.demo = ids; save();
}
function clearDemo() { (prefs.demo || []).forEach(id => delete store[id]); delete prefs.demo; save(); }
let panelOff = null;
function wirePanel(startOpen) {
  panelOff?.();
  const panel = view.querySelector('.home-panel'), inner = panel.querySelector('.hp-inner'), hint = view.querySelector('.more-hint');
  const BACK = 220;
  const scrim = document.createElement('div'); scrim.className = 'hp-scrim'; view.appendChild(scrim); scrim.onclick = () => setOpen(false);
  let up = 0, open = false, idle;
  const setOpen = (o, quiet) => {
    open = o; up = 0;
    panel.classList.toggle('open', o); panel.setAttribute('aria-hidden', String(!o));
    document.body.classList.toggle('panel-open', o);
    $('#bg').inert = o; view.querySelector('.home-ui')?.toggleAttribute('inert', o);
    bgSet(null, o ? 'ambient' : 'explore');
    if (!quiet) history.replaceState(null, '', o ? '#/home' : location.pathname + location.search);
    // Once you close the sheet, scrolling goes back to the gallery for the rest of the visit.
    if (o) { inner.scrollTop = 0; inner.focus({ preventScroll: true }); requestAnimationFrame(() => railPanel(false)); }
  };
  // Scrolling never opens the sheet; it only closes it when you scroll up past its top.
  const onWheel = e => {
    if (!open) return;
    const dy = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
    clearTimeout(idle);
    if (inner.scrollTop <= 0 && dy < 0) {
      up -= dy; if (up >= BACK) setOpen(false);
      idle = setTimeout(() => up = 0, 300);
    } else up = 0;
  };
  const onKey = e => { if (e.key === 'Escape' && open && !document.activeElement?.closest('.suggest, .hp-search')) setOpen(false); };
  addEventListener('wheel', onWheel, { passive: true });
  addEventListener('keydown', onKey);
  // The tab opens on a click or a short upward drag.
  let tug = null;
  hint.onpointerdown = e => { tug = e.clientY; hint.setPointerCapture(e.pointerId); };
  hint.onpointermove = e => { if (tug != null && tug - e.clientY > 24) { tug = null; setOpen(true); } };
  hint.onpointerup = () => { tug = null; };
  // A tap opens on click, not pointerup: opening on pointerup put the scrim under the finger and its click closed it again.
  hint.onclick = () => { if (!open) setOpen(true); };
  hint.onpointercancel = () => { tug = null; };
  panel.querySelectorAll('.hp-grab, .hp-close').forEach(b => b.onclick = () => setOpen(false));
  const railPanel = moving => {
    const max = inner.scrollHeight - inner.clientHeight;
    if (max < 4) return rail.hide();
    rail.show(inner.scrollTop / max, inner.clientHeight / inner.scrollHeight, f => inner.scrollTop = f * max, moving);
  };
  inner.addEventListener('scroll', () => open && railPanel(true), { passive: true });
  panel.querySelector('[data-calm]').onchange = e => { prefs.calm = e.target.checked; save(); document.body.classList.toggle('calm', e.target.checked); };
  wireTools(panel);
  panel.querySelectorAll('[data-unhide]').forEach(b => b.onclick = () => { const [id, ...k] = b.dataset.unhide.split('|'), st = store[id]; delete st?.hidden?.[k.join('|')]; if (st && !Object.keys(st.hidden || {}).length) delete st.hidden; save(); bg?.refresh(); home(); });
  const hs = view.querySelector('.hero-search'); if (hs) attachSuggest(hs, hs.querySelector('input'), hs.querySelector('.suggest'));
  const f = panel.querySelector('.hp-search');
  attachSuggest(f, f.querySelector('input'), f.querySelector('.suggest'));
  panel.querySelectorAll('[data-demo]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = b.dataset.demo === 'load' ? 'Loading…' : 'Removing…';
    try { b.dataset.demo === 'load' ? await seedDemo() : clearDemo(); } catch (e) { console.error(e); }
    home();
  });
  inner.tabIndex = -1;
  panelOff = () => { removeEventListener('wheel', onWheel); removeEventListener('keydown', onKey); clearTimeout(idle); document.body.classList.remove('panel-open'); $('#bg').inert = false; panelOff = null; };
  if (startOpen) setOpen(true, true);
}

async function search(q) {
  prefs.recent = [q, ...(prefs.recent || []).filter(x => x.toLowerCase() !== q.toLowerCase())].slice(0, 8); save();
  bgSet(null, 'ambient');
  view.innerHTML = `<section class="sr" aria-busy="true"><p class="sr-eyebrow">Results for “${esc(q)}”</p>
    <div class="sr-top sk"><i class="sr-art"></i><div><i class="sk-line w40"></i><i class="sk-line w70 big"></i><i class="sk-line w30"></i></div></div></section>`;
  const d = await itunes('search', { term: q, entity: 'musicArtist', limit: 15 });
  // One batched lookup for every artist's latest cover. Results come as artist, album, artist, album…;
  // an album's own artistId can differ (collabs), so go by order. Artists with no albums are dropped:
  // there is nothing to rank, and they are usually lookalike accounts.
  const cover = {};
  if (d.results.length) {
    const r = await itunes('lookup', { id: d.results.map(a => a.artistId).join(','), entity: 'album', limit: 1 }).catch(() => ({ results: [] }));
    let who; r.results.forEach(x => { if (x.wrapperType === 'artist') who = x.artistId; else if (who && !cover[who] && x.artworkUrl100) cover[who] = art(x.artworkUrl100, 400); });
  }
  const norm = x => (x || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');
  const want = norm(q);
  const list = d.results.filter(a => cover[a.artistId]);
  // Best match: how many of the catalog's album hits for this query belong to each artist is a good
  // popularity signal ("kendrick" -> Kendrick Lamar, not an obscure exact "Kendrick"). Name match breaks ties.
  const pop = {};
  try { (await itunes('search', { term: q, entity: 'album', limit: 60 })).results.forEach(x => { if (x.artistId) pop[x.artistId] = (pop[x.artistId] || 0) + 1; }); } catch {}
  const score = a => (pop[a.artistId] || 0) * 10 + (norm(a.artistName) === want ? 6 : norm(a.artistName).startsWith(want) ? 3 : 0);
  list.sort((x, y) => score(y) - score(x));
  const top = list[0];
  // With an exact match, lookalikes ("Post Malone Zombie", "FencePost Malone") are noise: keep only
  // names that are the query plus one word at most, and cap them. Otherwise show the catalog's runners-up.
  const exact = top && (norm(top.artistName) === want || (pop[top.artistId] || 0) >= 4);
  const words = x => (x || '').toLowerCase().replace(/&/g, 'and').split(/[^a-z0-9]+/).filter(Boolean);
  const qw = words(q);
  const near = a => { const w = words(a.artistName); return w.length <= qw.length + 1 && qw.every((t, i) => w[i] === t); };
  const rest = exact ? [] : list.filter(a => a !== top).slice(0, 6); // a clear match stands alone; lookalikes are noise
  if (!top) {
    view.innerHTML = `<section class="sr"><p class="sr-eyebrow">Results for “${esc(q)}”</p><p class="sr-none">No artists found. Check the spelling or try a shorter name.</p></section>`;
    return;
  }
  const st = store[top.artistId], graded = st?.tiers ? TIERS.reduce((n, t) => n + (st.tiers.songs?.[t]?.length || 0), 0) : 0;
  view.innerHTML = `<section class="sr"><p class="sr-eyebrow">Results for “${esc(q)}”</p>
    <a class="sr-top" href="#/artist/${top.artistId}">
      <img class="sr-art" src="${esc(cover[top.artistId])}" alt="">
      <div><span class="sr-kicker">Top result</span><h1>${esc(top.artistName)}</h1>
        <p>${esc(top.primaryGenreName || 'Artist')}${graded ? ` · ${graded} song${graded === 1 ? '' : 's'} graded` : ''}</p>
        <span class="sr-go">${graded ? 'Keep ranking' : 'Start ranking'}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 3 3 3-3 3"/></svg></span></div>
    </a>
    ${rest.length ? `<h2>Other artists</h2><ul class="sr-list">${rest.map(a => `<li><a href="#/artist/${a.artistId}">
      <img src="${esc(art(cover[a.artistId], 120))}" alt="" loading="lazy">
      <div><b>${esc(a.artistName)}</b><span>${esc(a.primaryGenreName || 'Artist')}</span></div>
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 3 3 3-3 3"/></svg></a></li>`).join('')}</ul>` : ''}
  </section>`;
  artistPhoto(top.artistName).then(u => { const im = view.querySelector('.sr-top .sr-art'); if (u && im) { im.onerror = () => { im.onerror = null; im.src = cover[top.artistId]; }; im.src = u; } });
  // Fill the page with what matters: the best match's full albums, newest first, each linking to its page.
  try {
    const { albums } = await getDiscography(top.artistId);
    const full = albums.filter(x => x.kind === 'album' && !isHidden({ artistId: top.artistId, key: albumKey(x) })).sort((x, y) => (y.firstDate || '').localeCompare(x.firstDate || '')).slice(0, 12);
    const sec = view.querySelector('.sr');
    if (full.length && sec && view.querySelector('.sr-top')?.getAttribute('href') === `#/artist/${top.artistId}`) {
      const box = document.createElement('div');
      box.innerHTML = `<h2>Albums</h2><div class="sr-albums">${full.map(x => `<a href="#/album/${top.artistId}/${x.collectionId}"><img loading="lazy" src="${esc(art(x.artworkUrl100, 300))}" alt=""><b>${esc(x.collectionName.replace(/ - (Single|EP)$/i, ''))}</b><span>${year(x.firstDate || x.releaseDate)}</span></a>`).join('')}</div>`;
      sec.querySelector('.sr-top').after(...box.childNodes);
    }
  } catch {}
}

const toggles = st => `<div class="toggles">
  <label class="switch"><input type="checkbox" data-pref="withSingles" ${st.withSingles ? 'checked' : ''}><span></span>Include EPs &amp; singles</label>
  <label class="switch"><input type="checkbox" data-pref="deluxe" ${prefs.deluxe ? 'checked' : ''}><span></span>Prefer deluxe editions</label></div>`;
function wireToggles(st, rerender) {
  view.querySelectorAll('[data-pref]').forEach(c => c.onchange = () => {
    if (c.dataset.pref === 'deluxe') prefs.deluxe = c.checked; else st.withSingles = c.checked;
    save(); rerender();
  });
}

const TABS = [['albums', 'Discography'], ['rank', 'Album ranking'], ['songs', 'Song ranking'], ['time', 'Over time']];

async function artistPage(id, tab = 'albums', sub) {
  view.innerHTML = `<p class="muted">Loading discography…</p>`;
  const disco = await getDiscography(id);
  const { artist, albums } = disco;
  if (!artist) { view.innerHTML = `<p class="muted">Artist not found.</p>`; return; }
  const st = artistState(id);
  disco.all.forEach(a => migrate(st, 'albums', a, a.collectionId, albumKey(albums.find(x => x.groupKey === baseTitle(a.collectionName)) || a)));
  const main = scopeOf(st, disco);
  const unit = st.withSingles ? 'releases' : 'albums';
  const latest = main.at(-1);
  st.name = artist.artistName; st.art = art(latest?.artworkUrl100, 300); st.seen = Date.now(); save();
  const lists = await tracksFor(main);
  lists.flat().forEach(t => migrate(st, 'songs', t, t.trackId, songKey(t)));
  const ratings = main.map((a, i) => albumRating(st, a, lists[i]));
  const done = ratings.filter(r => r.done).length;
  const pct = main.length ? Math.round((done / main.length) * 100) : 0;
  const nextUp = main.find((a, i) => !ratings[i].done);

  const nextHref = nextUp ? `#/album/${id}/${nextUp.collectionId}` : `#/artist/${id}/rank`;
  const nextLabel = nextUp ? (done ? 'Continue with ' : 'Start with ') + nextUp.collectionName.replace(/ - (Single|EP)$/i, '') : 'See your ranking';
  view.innerHTML = `<div class="album-bg" style="background-image:url('${esc(art((nextUp || latest)?.artworkUrl100, 300))}')"></div>
    <div class="panel artist-page">
      <header class="ap-hero">
        <img class="ap-art" src="${esc(art((nextUp || latest)?.artworkUrl100, 400))}" alt="">
        <a class="eyebrow" href="#/">← Collection</a>
        <h1>${esc(artist.artistName)}</h1>
        <p class="ap-sub">${done} of ${main.length} ${unit} fully rated</p>
        <div class="bar"><div style="width:${pct}%"></div></div>
        <div class="ap-actions">
          <a class="ap-primary" href="${nextHref}">${esc(nextLabel)} <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 3 3 3-3 3"/></svg></a>
          <details class="opts pop"><summary>Options</summary><div class="pop-body">${toggles(st)}</div></details>
        </div>
      </header>
      <nav class="tabs seg">${TABS.map(([k, l]) => `<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav>
      <div id="chips" class="chips"></div>
      <div id="tab"></div>
    </div>`;
  wireToggles(st, () => artistPage(id, tab, sub));
  view.querySelector('.tabs').onclick = e => { const t = e.target.dataset.tab; if (t) location.hash = `#/artist/${id}/${t}`; };
  artistPhoto(artist.artistName).then(u => { const im = view.querySelector('.ap-art'); if (u && im) { im.onerror = () => { im.onerror = null; }; im.src = u; } });
  const el = $('#tab');
  const tierFor = a => { const i = main.indexOf(a); return i >= 0 ? ratings[i].final : tierOf(st, 'albums', albumKey(a)); };

  if (tab === 'albums') {
    const kind = sub || 'album', isHid = a => !!st.hidden?.[albumKey(a)], hid = albums.filter(isHid), vis = albums.filter(a => !isHid(a));
    const counts = Object.fromEntries(KINDS.map(([k]) => [k, vis.filter(a => a.kind === k).length]));
    $('#chips').innerHTML = KINDS.filter(([k]) => counts[k]).map(([k, l]) =>
      `<a class="chipf ${k === kind ? 'on' : ''}" href="#/artist/${id}/albums/${k}">${l} <span>${counts[k]}</span></a>`).join('')
      + (hid.length ? `<a class="chipf ${kind === 'hidden' ? 'on' : ''}" href="#/artist/${id}/albums/hidden">Hidden <span>${hid.length}</span></a>` : '');
    const shown = kind === 'hidden' ? hid : vis.filter(a => a.kind === kind);
    el.innerHTML = shown.length ? `<div class="grid">${shown.map(a => { const t = tierFor(a); return `<a class="card ${isHid(a) ? 'is-hidden' : ''}" href="#/album/${id}/${a.collectionId}"><figure>
      <img loading="lazy" src="${esc(art(a.artworkUrl100, 300))}" alt=""></figure><div class="cap"><div><div class="t">${esc(a.collectionName.replace(/ - (Single|EP)$/i, ''))}</div><div class="s">${isHid(a) ? 'Hidden' : year(a.firstDate || a.releaseDate)}</div></div>${t ? `<span class="badge2 t-${t}">${t}</span>` : ''}</div></a>`; }).join('')}</div>` : '<p class="muted">Nothing here yet.</p>';
    bgSet(null, 'ambient');
  } else bgSet(albums.filter(a => a.kind === 'album' && !st.hidden?.[albumKey(a)]).map(a => itemOf(a, tierFor(a))), 'ambient');

  if (tab === 'rank') {
    const ranked = rankAlbums(st, main, lists);
    snapshot(st, ranked);
    const unrated = main.filter(a => !ranked.some(r => r.a === a));
    el.innerHTML = `<div class="tools"><button id="share">Copy ranking as text</button> <button id="img">Save as image</button></div>
      <p class="muted">Ranked automatically from your song ratings. Open an album to override its rating.</p>
      ${ranked.length ? `<div class="tile"><ol class="rlist">${ranked.map((r, i) => `<li>
        <span class="rk">${i + 1}</span><img src="${esc(art(r.a.artworkUrl100, 100))}" alt="">
        <a href="#/album/${id}/${r.a.collectionId}"><div>${esc(r.a.collectionName)}</div>
          <div class="s muted">${year(r.a.firstDate)} · ${r.mine ? `your call (auto ${r.auto || '–'})` : `auto · ${r.rated}/${r.total} songs`}</div></a>
        <span class="badge2 t-${r.final}">${r.final}</span></li>`).join('')}</ol></div>` : '<p class="muted">Rate some songs to see your ranking.</p>'}
      ${unrated.length ? `<h2>Not rated yet</h2><div class="grid small-grid">${unrated.map(a => `<a class="card" href="#/album/${id}/${a.collectionId}"><figure>
        <img loading="lazy" src="${esc(art(a.artworkUrl100, 300))}" alt=""></figure><div class="cap"><div class="t">${esc(a.collectionName)}</div></div></a>`).join('')}</div>` : ''}`;
    $('#img').onclick = () => tierImage(`${artist.artistName}: album ranking`, `${ranked.length} albums ranked`, TIERS.map(T => ({ tier: T, items: ranked.filter(r => r.final === T).map(r => ({ label: r.a.collectionName, img: r.a.artworkUrl100 })) })).filter(r => r.items.length), `${artist.artistName}-albums.png`);
    $('#share').onclick = () => copyText(`My ${artist.artistName} album ranking\n` + ranked.map((r, i) => `${i + 1}. ${r.a.collectionName} (${r.final})`).join('\n'));
  }

  if (tab === 'songs') {
    const albumOf = new Map(), songs = [];
    main.forEach((a, i) => lists[i].forEach(t => { const k = songKey(t); if (!albumOf.has(k)) { albumOf.set(k, a); songs.push(t); } }));
    const rated = songs.filter(t => tierOf(st, 'songs', songKey(t)));
    const byTier = TIERS.map(T => [T, rated.filter(t => tierOf(st, 'songs', songKey(t)) === T)]).filter(([, xs]) => xs.length);
    el.innerHTML = `<div class="tools"><button id="share">Copy as tier list</button> <button id="img">Save as image</button></div>
      <p class="muted">${rated.length} of ${songs.length} songs rated, grouped by tier. Tap a song to change its rating.</p>
      ${byTier.map(([T, xs]) => `<div class="tile tier-tile"><div class="tile-head"><h2 class="tierhead"><span class="badge2 t-${T}">${T}</span></h2><span class="eyebrow">${xs.length} songs</span></div>
        <ul class="list">${xs.map(t => songRow(t, st, '', albumOf.get(songKey(t)).collectionName)).join('')}</ul></div>`).join('') || '<p class="muted">No songs rated yet.</p>'}`;
    el.querySelectorAll('.list').forEach(ul => wireSongRows(ul, songs, st));
    $('#img').onclick = () => tierImage(`${artist.artistName}: song ranking`, `${rated.length} songs graded`, byTier.map(([T, xs]) => ({ tier: T, items: xs.map(t => ({ label: t.trackName })) })), `${artist.artistName}-songs.png`);
    $('#share').onclick = () => copyText(`My ${artist.artistName} songs\n` + byTier.map(([T, xs]) => `${T}: ${xs.map(t => t.trackName).join(', ')}`).join('\n'));
  }

  if (tab === 'time') {
    const ranked = rankAlbums(st, main, lists);
    snapshot(st, ranked);
    const prev = st.history.length > 1 ? st.history.at(-2) : null;
    const byKey = new Map(main.map(a => [albumKey(a), a]));
    const pts = main.map((a, i) => ({ a, ...ratings[i] }));
    el.innerHTML = `
      <div class="tile"><div class="tile-head"><h2>Career arc</h2><span class="eyebrow">Final rating per album</span></div>
      ${arcChart(pts, id)}</div>
      ${prev ? `<div class="tile"><div class="tile-head"><h2>Movement</h2><span class="eyebrow">since ${prev.day}</span></div><ol class="rlist">${ranked.map((r, i) => {
        const was = prev.order.indexOf(albumKey(r.a));
        const mv = was < 0 ? '<span class="mv new">new</span>' : was > i ? `<span class="mv up">▲${was - i}</span>` : was < i ? `<span class="mv down">▼${i - was}</span>` : '<span class="mv">–</span>';
        return `<li><span class="rk">${i + 1}</span><img src="${esc(art(r.a.artworkUrl100, 100))}" alt=""><a href="#/album/${id}/${r.a.collectionId}">${esc(r.a.collectionName)}</a>
          <span class="badge2 t-${r.final}">${r.final}</span>${mv}</li>`;
      }).join('')}</ol></div>` : ''}
      ${st.history.length > 1 ? `<h2>Your ranking by day</h2><div class="hist">${[...st.history].reverse().map(h => `
        <div class="hrow"><span class="muted">${h.day}</span><div class="hcovers">${h.order.slice(0, 10).map((k, i) => byKey.get(k) ? `<img title="${i + 1}. ${esc(byKey.get(k).collectionName)}" src="${esc(art(byKey.get(k).artworkUrl100, 100))}" alt="">` : '').join('')}</div></div>`).join('')}</div>`
        : '<p class="muted small">Come back on another day to see how your ranking moves.</p>'}`;
    wireArc(el);
  }
}

// Career arc: one series, albums in release order on x, rating (F..S) on y.
function arcChart(pts, artistId) {
  const W = Math.max(340, Math.min(760, view.clientWidth - 16)), H = W < 500 ? 240 : 280, L = 34, R = 16, T = 16, B = 34;
  const n = pts.length, x = i => L + (n === 1 ? (W - L - R) / 2 : i * (W - L - R) / (n - 1));
  const y = v => T + (6 - v) * (H - T - B) / 5;
  const scored = pts.map((p, i) => ({ ...p, i })).filter(p => p.value != null);
  const path = scored.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
  const every = Math.ceil(n / 10);
  return `<div class="arc"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Album ratings over the artist's career">
    ${TIERS.map((t, k) => `<line x1="${L}" x2="${W - R}" y1="${y(6 - k)}" y2="${y(6 - k)}" class="grid"/><text x="${L - 10}" y="${y(6 - k) + 4}" class="ylab">${t}</text>`).join('')}
    ${pts.map((p, i) => i % every === 0 || i === n - 1 ? `<text x="${x(i)}" y="${H - 10}" class="xlab">${year(p.a.firstDate)}</text>` : '').join('')}
    <path d="${path}" class="line"/>
    ${pts.map((p, i) => p.value == null
      ? `<circle cx="${x(i)}" cy="${H - B}" r="4" class="todo"/>`
      : `<circle cx="${x(i)}" cy="${y(p.value)}" r="6" class="dot t-${p.final}"/>`).join('')}
    ${pts.map((p, i) => `<rect x="${x(i) - 14}" y="${T}" width="28" height="${H - T - 4}" class="hit" data-href="#/album/${artistId}/${p.a.collectionId}"
      data-tip="${esc(`<b>${p.a.collectionName}</b><br>${year(p.a.firstDate)} · ${p.final ? `${p.final}${p.mine ? ' (your call)' : ' (auto)'}` : 'Not rated yet'}${p.rated ? `<br>${p.rated}/${p.total} songs rated` : ''}`)}"/>`).join('')}
  </svg><div class="tip hidden"></div></div>
  <p class="muted small">Hollow dots on the baseline are albums you haven't rated yet. Tap a dot to open the album.</p>`;
}
function wireArc(el) {
  const box = $('.arc', el); if (!box) return;
  const tip = $('.tip', box);
  box.addEventListener('pointermove', e => {
    const h = e.target.closest('.hit'); if (!h) { tip.classList.add('hidden'); return; }
    tip.innerHTML = h.dataset.tip; tip.classList.remove('hidden');
    const r = box.getBoundingClientRect(), hr = h.getBoundingClientRect();
    tip.style.left = Math.min(r.width - 180, Math.max(0, hr.left - r.left - 80)) + 'px'; tip.style.top = '0px';
  });
  box.addEventListener('pointerleave', () => tip.classList.add('hidden'));
  box.addEventListener('click', e => { const h = e.target.closest('.hit'); if (h) location.hash = h.dataset.href; });
}

async function albumPage(artistId, cid, resume) {
  view.innerHTML = `<p class="muted">Loading album…</p>`;
  const [disco, tracks] = await Promise.all([getDiscography(artistId), getTracks(cid)]);
  const { albums } = disco;
  const group = albums.find(a => a.eds.some(e => String(e.collectionId) === String(cid)));
  const raw = group?.eds.find(e => String(e.collectionId) === String(cid));
  const album = group ? { ...group, ...raw, kind: group.kind } : { ...tracks[0], kind: 'album', firstDate: tracks[0]?.releaseDate, eds: [] };
  const st = artistState(artistId);
  tracks.forEach(t => migrate(st, 'songs', t, t.trackId, songKey(t)));
  migrate(st, 'albums', album, album.collectionId, albumKey(album));
  const main = scopeOf(st, disco);
  const total = tracks.reduce((s, t) => s + (t.trackTimeMillis || 0), 0);
  const seq = main.some(a => a.groupKey === album.groupKey) ? main : albums.filter(a => a.kind === album.kind); // oldest → newest
  const i = seq.findIndex(a => a.groupKey === album.groupKey), prev = seq[i - 1], next = seq[i + 1];
  const pos = i >= 0 ? `${seq === main && !st.withSingles ? 'Album' : 'Release'} ${i + 1} of ${seq.length}` : '';
  const editions = [...album.eds].sort((a, b) => a.trackCount - b.trackCount);
  const edLabel = (e, n) => n === 0 ? `Standard · ${e.trackCount}` : `Deluxe · ${e.trackCount}`;
  const ak = albumKey(album), hiddenNow = !!st.hidden?.[ak];

  const editionChips = new Set(editions.map(e => e.trackCount)).size > 1
    ? `<div class="chips">${[...new Map(editions.map(e => [e.trackCount, e])).values()].map((e, n) => `<a class="chipf ${e.trackCount === album.trackCount ? 'on' : ''}" href="#/album/${artistId}/${e.collectionId}">${edLabel(e, n)}</a>`).join('')}</div>` : '';
  bgSet(albums.filter(a => a.kind === 'album').map(a => itemOf(a, tierOf(st, 'albums', albumKey(a)))), 'ambient');
  view.innerHTML = `<div class="album-bg" style="background-image:url('${esc(art(album.artworkUrl100, 300))}')"></div><div class="panel">
    <div class="nav"><a href="#/artist/${artistId}">← ${esc(album.artistName)}</a>
      <span>${prev ? `<a data-nav="prev" href="#/album/${artistId}/${prev.collectionId}">‹ Prev</a>` : ''}${next ? `<a data-nav="next" href="#/album/${artistId}/${next.collectionId}">Next ›</a>` : ''}</span></div>
    <section class="bento album-bento">
      <div class="tile b-cover"><img src="${esc(art(album.artworkUrl100, 600))}" alt=""></div>
      <div class="tile b-title">
        <div class="eyebrow">${pos}</div>
        <h1>${esc(album.collectionName)}</h1>
        <dl class="facts"><div><dt>Year</dt><dd>${year(album.firstDate)}</dd></div><div><dt>Songs</dt><dd>${tracks.length}</dd></div><div><dt>Length</dt><dd>${Math.round(total / 60000)}m</dd></div></dl>
        ${editionChips}
      </div>
      <div class="tile b-score" id="verdict"></div>
      <div class="tile b-progress" id="progress"></div>
      <div class="tile b-listen"><div class="eyebrow">Listen on</div>${listenLinks(album.artistName, album.collectionName, album.collectionViewUrl).replace('<span class="muted">Listen on</span>', '')}</div>
    </section>
    <div class="album-rest">
      ${hiddenNow ? `<div class="tile b-hidden"><span>This album is hidden from your collection.</span><button type="button" class="pill" data-act="unhide">Show again</button></div>` : ''}
      <div class="tile b-tracks"><div class="tile-head"><h2>Tracks</h2><span class="tile-tools"><button type="button" class="pill" data-act="qr">Quick rate</button><button type="button" class="pill" data-act="h2h">Head to head</button></span></div>
        <ul class="list">${tracks.map((t, n) => songRow(t, st, String(n + 1).padStart(2, '0'))).join('')}</ul></div>
      <div class="tile b-notes"><div class="tile-head"><h2>Your notes</h2><span class="eyebrow" id="nCount"></span></div>
        <textarea id="note" rows="3" maxlength="${MR.NOTE_MAX}" placeholder="A line or two on what this album means to you…" aria-label="Your notes on this album">${esc(st.notes?.[ak] || '')}</textarea>
        <p class="muted small">Private unless you publish a profile with notes included.</p></div>
      <div class="tile b-more"><button type="button" class="pill" data-act="${hiddenNow ? 'unhide' : 'hide'}">${hiddenNow ? 'Show in my collection' : 'Hide this album'}</button><span class="muted small">Hidden albums leave the gallery, rankings, stats and shared profiles. Nothing is deleted.</span></div>
      ${next ? `<a class="tile b-next" href="#/album/${artistId}/${next.collectionId}"><span class="eyebrow">Next album</span><b>${esc(next.collectionName)}</b><span class="arrow">→</span></a>`
        : `<a class="tile b-next" href="#/artist/${artistId}/rank"><span class="eyebrow">That's the latest</span><b>See your ranking</b><span class="arrow">→</span></a>`}
    </div></div>`;

  const renderVerdict = () => {
    const r = albumRating(st, album, tracks);
    // Nothing to show until there is a grade: no giant empty dash, just a quiet prompt.
    $('#verdict').classList.toggle('empty', !r.final);
    $('#verdict').innerHTML = r.final ? `
      <div class="eyebrow">${r.mine ? 'Your grade' : 'Album grade · from your songs'}</div>
      <div class="score t-${r.final}">${r.final}</div>
      <div class="small muted">${r.mine ? `Songs average ${r.auto || '–'}.` : `Average of ${r.rated} rated song${r.rated === 1 ? '' : 's'}.`}</div>
      <details class="override"><summary>${r.mine ? 'Change grade' : 'Disagree? Set your own'}</summary>${tierBtns(st, 'albums', ak)}</details>`
      : `<div class="small muted">Grade songs below and the album grade appears here.</div>`;
    const pct = r.total ? Math.round(r.rated / r.total * 100) : 0;
    $('#progress').innerHTML = `<div class="eyebrow">Rated</div>
      <div class="num">${r.rated}<span>/${r.total}</span></div>
      <div class="bar"><div style="width:${pct}%"></div></div>`;
  };
  renderVerdict();
  const afterGrade = () => { prefs.last = { artistId, cid: album.collectionId, name: album.collectionName }; save(); renderVerdict(); };
  const refresh = () => albumPage(artistId, cid);
  wireSongRows($('.list'), tracks, st, afterGrade);
  const note = $('#note'), cnt = $('#nCount'), showCnt = () => { cnt.textContent = note.value.trim() ? `${note.value.length}/${MR.NOTE_MAX}` : ''; };
  showCnt(); let nt;
  const saveNote = () => { const v = MR.cleanNote(note.value); if (v) (st.notes ||= {})[ak] = v; else if (st.notes) { delete st.notes[ak]; if (!Object.keys(st.notes).length) delete st.notes; } st.name ||= album.artistName; save(); };
  note.oninput = () => { showCnt(); clearTimeout(nt); nt = setTimeout(saveNote, 600); };
  note.onblur = () => { clearTimeout(nt); if (MR.cleanNote(note.value) !== (st.notes?.[ak] || '')) saveNote(); };
  addEventListener('pagehide', () => { clearTimeout(nt); saveNote(); }, { once: true });
  view.querySelectorAll('[data-act=hide],[data-act=unhide]').forEach(b => b.onclick = () => {
    const on = b.dataset.act === 'hide'; st.name ||= album.artistName; setHidden(artistId, ak, album.collectionName, album.artistName, on);
    toast(on ? `Hidden “${album.collectionName}”` : 'Shown again', { label: 'Undo', fn: () => { setHidden(artistId, ak, album.collectionName, album.artistName, !on); albumPage(artistId, cid); } });
    albumPage(artistId, cid);
  });
  view.querySelector('[data-act=qr]').onclick = () => quickRate({ tracks, st, artistId, album, onDone: refresh });
  view.querySelector('[data-act=h2h]').onclick = () => headToHead({ tracks, st, artistId, album, onDone: refresh });
  if (resume === 'resume') {
    const row = [...view.querySelectorAll('.list .row')].find(r => !r.querySelector('.tbadge[class*="t-"]'));
    if (row) { row.scrollIntoView({ block: 'center' }); row.classList.add('flash'); }
  }
  wireTierBtns($('#verdict'), st, renderVerdict);
}

// ---------- mobile: tap a song to open a rating sheet ----------
// The sheet drives the row's own (hidden) tier buttons, so saving logic stays in one place.
const isPhone = () => matchMedia('(max-width: 600px)').matches;
let sheetRow = null;
function openSheet(row) {
  sheetRow = row;
  const sheet = $('#sheet'), img = row.querySelector('img'), info = row.querySelector('.info');
  const box = row.querySelector('.tierbtns'), cur = box.querySelector('button.on')?.dataset.tier;
  sheet.querySelector('.sh-head').innerHTML = `${img ? `<img src="${img.src.replace('100x100', '300x300')}" alt="">` : ''}
    <div><div class="sh-title">${info.firstElementChild.innerHTML}</div><div class="muted">${info.lastElementChild.innerHTML}</div></div>`;
  sheet.querySelector('.sh-tiers').innerHTML = TIERS.map(t => `<button class="t-${t} ${cur === t ? 'on' : ''}" data-tier="${t}">${t}</button>`).join('');
  sheet.querySelector('[data-sh="play"]').hidden = !row.querySelector('.play');
  sheet.querySelector('[data-sh="prev"]').disabled = !row.previousElementSibling;
  sheet.querySelector('[data-sh="next"]').disabled = !row.nextElementSibling;
  sheet.classList.add('open'); $('#scrim').classList.add('open');
}
function closeSheet() { $('#sheet').classList.remove('open'); $('#scrim').classList.remove('open'); sheetRow = null; }
document.addEventListener('click', e => {
  if (!isPhone() || e.target.closest('a, .sheet, .tierbtns, .play')) return;
  const row = e.target.closest('.list .row'); if (row) openSheet(row);
});
$('#scrim').onclick = closeSheet;
$('#sheet').addEventListener('click', e => {
  if (!sheetRow) return;
  const row = sheetRow;
  const t = e.target.closest('.sh-tiers button');
  if (t) {
    row.querySelector(`.tierbtns button[data-tier="${t.dataset.tier}"]`).click();
    t.parentNode.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === t && !x.classList.contains('on')));
    const next = row.nextElementSibling;
    setTimeout(() => next ? (openSheet(next), next.scrollIntoView({ block: 'center', behavior: 'smooth' })) : closeSheet(), 220);
    return;
  }
  const a = e.target.closest('[data-sh]')?.dataset.sh;
  if (a === 'close') closeSheet();
  if (a === 'play') row.querySelector('.play')?.click();
  if (a === 'prev' && row.previousElementSibling) openSheet(row.previousElementSibling);
  if (a === 'next' && row.nextElementSibling) openSheet(row.nextElementSibling);
});

function copyText(t) {
  navigator.clipboard?.writeText(t).then(() => alert('Copied to clipboard!'), () => prompt('Copy:', t));
}

// ---------- search suggestions ----------
// Debounced artist lookups as you type; results are memoized per query and stale replies are dropped.
const sugCache = new Map();
let sugTimer, sugSeq = 0;
function attachSuggest(form, q, sug) {
let sugItems = [], sugOn = -1;
function hideSuggest() { sug.hidden = true; q.setAttribute('aria-expanded', 'false'); sugOn = -1; }
function renderSuggest(term, results) {
  sugItems = results.map(a => ({ href: `#/artist/${a.artistId}`, name: a.artistName, genre: a.primaryGenreName || '' }));
  sugItems.push({ href: `#/search/${encodeURIComponent(term)}`, all: true });
  const hl = n => { const i = n.toLowerCase().indexOf(term.toLowerCase()); return i < 0 ? esc(n) : `${esc(n.slice(0, i))}<b>${esc(n.slice(i, i + term.length))}</b>${esc(n.slice(i + term.length))}`; };
  sug.innerHTML = sugItems.map((x, i) => x.all
    ? `<li role="option" class="all" data-i="${i}">See all results for “${esc(term)}”</li>`
    : `<li role="option" data-i="${i}"><div>${hl(x.name)}</div><span>${esc(x.genre)}</span></li>`).join('');
  sugOn = -1; sug.hidden = false; q.setAttribute('aria-expanded', 'true');
}
function moveSuggest(d) {
  if (sug.hidden || !sugItems.length) return;
  const n = sugItems.length + 1; // positions -1 (input) through n-2
  sugOn = (sugOn + 1 + d + n) % n - 1;
  sug.querySelectorAll('li').forEach((li, i) => li.classList.toggle('on', i === sugOn));
  sug.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
}
function pickSuggest(i) { const x = sugItems[i]; if (!x) return; hideSuggest(); q.blur(); location.hash = x.href; }
q.addEventListener('input', () => {
  clearTimeout(sugTimer);
  const term = q.value.trim();
  if (term.length < 2) { hideSuggest(); return; }
  const key = term.toLowerCase();
  if (sugCache.has(key)) { renderSuggest(term, sugCache.get(key)); return; }
  // Show a placeholder right away so typing never looks dead, then fill it in (or say it failed).
  sug.innerHTML = '<li class="all" role="presentation">Searching…</li>'; sugItems = []; sug.hidden = false;
  const seq = ++sugSeq;
  sugTimer = setTimeout(async () => {
    try {
      // Rank by how many of the catalog's album hits belong to each artist, so "kend" offers
      // Kendrick Lamar before obscure lookalikes.
      const [d, al] = await Promise.all([itunes('search', { term, entity: 'musicArtist', limit: 20 }), itunes('search', { term, entity: 'album', limit: 50 }).catch(() => ({ results: [] }))]);
      const pop = {}; al.results.forEach(x => { if (x.artistId) pop[x.artistId] = (pop[x.artistId] || 0) + 1; });
      const ranked = d.results.map((a, i) => ({ a, s: (pop[a.artistId] || 0) * 10 - i * .1 })).sort((x, y) => y.s - x.s).slice(0, 6).map(x => x.a);
      sugCache.set(key, ranked);
      if (seq === sugSeq && q.value.trim() === term) renderSuggest(term, ranked);
    } catch {
      if (seq === sugSeq) { sug.innerHTML = '<li class="all" role="presentation">Couldn’t reach the catalog. Press Enter to search anyway.</li>'; sug.hidden = false; }
    }
  }, 200);
});
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') { e.preventDefault(); moveSuggest(1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); moveSuggest(-1); }
  else if (e.key === 'Escape') hideSuggest();
  else if (e.key === 'Enter' && !sug.hidden && sugOn >= 0) { e.preventDefault(); pickSuggest(sugOn); }
});
// Hover or focus with nothing typed: offer recent searches.
function showRecent() {
  if (q.value.trim().length >= 2) return;
  const rs = (prefs.recent || []).slice(0, 6); if (!rs.length) return;
  sugItems = rs.map(t => ({ href: `#/search/${encodeURIComponent(t)}`, name: t }));
  sug.innerHTML = '<li class="all" role="presentation">Recent searches</li>' + rs.map((t, i) => `<li role="option" data-i="${i}"><div>${esc(t)}</div></li>`).join('');
  sugOn = -1; sug.hidden = false; q.setAttribute('aria-expanded', 'true');
}
form.addEventListener('mouseenter', showRecent);
form.addEventListener('mouseleave', () => { if (document.activeElement !== q && q.value.trim().length < 2) hideSuggest(); });
q.addEventListener('focus', showRecent);
q.addEventListener('blur', () => setTimeout(hideSuggest, 100));
q.addEventListener('focus', () => { if (sugItems.length && q.value.trim().length >= 2 && sugCache.has(q.value.trim().toLowerCase())) renderSuggest(q.value.trim(), sugCache.get(q.value.trim().toLowerCase())); });
sug.addEventListener('mousedown', e => e.preventDefault()); // keep focus so the click lands
sug.addEventListener('click', e => { const li = e.target.closest('li'); if (li) pickSuggest(+li.dataset.i); });
sug.addEventListener('mousemove', e => { const li = e.target.closest('li'); if (li && +li.dataset.i !== sugOn) { sugOn = +li.dataset.i; sug.querySelectorAll('li').forEach((x, i) => x.classList.toggle('on', i === sugOn)); } });
form.onsubmit = e => { e.preventDefault(); clearTimeout(sugTimer); sugSeq++; hideSuggest(); location.hash = `#/search/${encodeURIComponent(q.value.trim())}`; };
}
attachSuggest($('#searchForm'), $('#q'), $('#suggest'));

// ---------- router ----------
async function route() {
  const [, kind, a, b, c] = location.hash.split('/');
  document.body.classList.toggle('calm', prefs.calm ?? matchMedia('(prefers-reduced-motion: reduce)').matches);
  closeSheet(); panelOff?.(); getSelection?.()?.removeAllRanges(); document.querySelectorAll('.suggest').forEach(u => u.hidden = true);
  document.body.classList.toggle('is-home', !['search', 'artist', 'album', 'stats', 'compare', 'u', 'people', 'p', 'me'].includes(kind));
  $('#bg').inert = !document.body.classList.contains('is-home'); // the gallery belongs to the home screen: never reachable from any other page
  document.body.classList.toggle('on-artist', kind === 'artist');
  document.body.classList.toggle('on-search', ['search', 'artist', 'album', 'stats', 'compare', 'u', 'people', 'p', 'me'].includes(kind));
  if (!['artist', 'search', 'album', 'stats', 'compare', 'u', 'people', 'p', 'me'].includes(kind)) document.body.classList.add('explore');
  const render = async () => {
  try {
    if (kind === 'search') { $('#q').value = decodeURIComponent(a); await search(decodeURIComponent(a)); }
    else if (kind === 'artist') await artistPage(a, b || 'albums', c);
    else if (kind === 'album') await albumPage(a, b, c);
    else if (kind === 'stats') statsPage();
    else if (kind === 'compare') comparePage(a, b);
    else if (kind === 'u') await profilePage(a);
    else if (kind === 'people' && typeof peoplePage === 'function') await peoplePage(decodeURIComponent(a || ''));
    else if (kind === 'p' && typeof publicProfilePage === 'function') await publicProfilePage(decodeURIComponent(a || ''));
    else if (kind === 'me' && typeof myProfilePage === 'function') await myProfilePage();
    else home();
  } catch (e) { console.error(e); view.innerHTML = `<p class="muted">Couldn't reach the music catalog. Try again in a moment.</p>`; }
  };
  // Shared-element morph: the clicked cover flies into the next page's hero. Falls back to a plain swap
  // when View Transitions are unavailable or motion is reduced; capped so a slow network never freezes the screen.
  const calmNow = prefs.calm ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (document.startViewTransition && !calmNow) {
    const tag = () => { const h = document.querySelector('.b-cover img, .ap-art, .sr-top .sr-art'); if (h) h.style.viewTransitionName = 'cover'; };
    const t = document.startViewTransition(async () => { await Promise.race([render().then(tag), new Promise(r => setTimeout(r, 1000))]); });
    try { await t.finished; } catch {}
    document.querySelectorAll('[style*="view-transition-name"]').forEach(x => x.style.viewTransitionName = '');
  } else await render();
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const img = e.target.closest('.card, .sr-albums a, .hp-covers a, .sr-top')?.querySelector('img');
  if (!img) return;
  document.querySelectorAll('[style*="view-transition-name"]').forEach(x => x.style.viewTransitionName = '');
  img.style.viewTransitionName = 'cover';
}, true);
$('#home').onclick = e => { e.preventDefault(); location.hash = ''; };
let navs = 0; addEventListener('hashchange', () => navs++);
// A press on the empty frosted backdrop beside a page closes it: back where you came from, else home.
document.addEventListener('click', e => {
  const b = document.body.classList; if (b.contains('is-home') || b.contains('modal-open') || e.defaultPrevented) return;
  const t = e.target; if (!(t === document.body || t === document.documentElement || t === view || t.id === 'bg' || t.classList?.contains('overlay'))) return;
  navs > 0 ? history.back() : (location.hash = '');
});
addEventListener('hashchange', route);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', route); else route(); // later scripts (sync, people) register first
