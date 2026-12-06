// MusicRank — feature layer: undo, quick rate, head to head, images, backup, sharing, stats, compare, shortcuts.
// Loaded before app.js; everything here runs on demand, after app.js has defined store/view/play/etc.
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

// ---------- toast + undo ----------
const undo = MR.createUndo(50);
let undoing = false, silent = false, toastT;
function toast(msg, action) {
  let t = document.querySelector('.toast'); t?.remove();
  t = el('div', 'toast', `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`);
  if (action) t.querySelector('button').onclick = () => { action.fn(); t.remove(); };
  document.body.appendChild(t); requestAnimationFrame(() => t.classList.add('on'));
  clearTimeout(toastT); toastT = setTimeout(() => { t.classList.remove('on'); setTimeout(() => t.remove(), 300); }, 6000);
}
// Called by setTier on every grade change.
function onGrade(st, kind, id, prev, tier) {
  if (undoing || silent || prev === tier) return;
  undo.push({ many: [{ st, kind, id, prev }] });
  toast(tier ? `Graded ${tier}` : 'Grade cleared', { label: 'Undo', fn: undoLast });
}
function undoLast() {
  const e = undo.pop(); if (!e) { toast('Nothing to undo'); return; }
  undoing = true;
  try { e.many.forEach(x => setTier(x.st, x.kind, x.id, x.prev)); } finally { undoing = false; }
  toast(e.many.length > 1 ? `Undid ${e.many.length} grades` : 'Undone');
  document.querySelector('.qr, .h2h')?.dispatchEvent(new Event('refresh'));
  if (!document.querySelector('.qr, .h2h')) route();
}
function gradeMany(entries) { // [{st, kind, id, tier}] as one undoable step
  const many = entries.map(x => ({ st: x.st, kind: x.kind, id: x.id, prev: tierOf(x.st, x.kind, x.id) }));
  silent = true; try { entries.forEach(x => setTier(x.st, x.kind, x.id, x.tier)); } finally { silent = false; }
  undo.push({ many }); toast(`Applied ${entries.length} grades`, { label: 'Undo', fn: undoLast });
}

// ---------- quick rate: one big card per song, press S–F ----------
function quickRate({ tracks, st, artistId, album, onDone }) {
  const unrated = tracks.filter(t => !tierOf(st, 'songs', songKey(t)));
  const queue = unrated.length ? unrated : [...tracks];
  let i = 0;
  const o = el('div', 'qr'); o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Quick rate');
  document.body.appendChild(o); document.body.classList.add('modal-open'); inertBg(true, o);
  o.addEventListener('click', e => { if (e.target === o) onKey({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); });
  const close = done => { document.removeEventListener('keydown', onKey, true); o.remove(); inertBg(false); document.body.classList.remove('modal-open'); audio.pause(); if (done) onDone?.(); };
  const grade = tier => {
    const t = queue[i]; setTier(st, 'songs', songKey(t), tier);
    prefs.last = { artistId, cid: album.collectionId, name: album.collectionName }; save();
    i++; draw();
  };
  const draw = () => {
    if (i >= queue.length) { close(true); toast('All songs on this album are rated'); return; }
    const t = queue[i], cur = tierOf(st, 'songs', songKey(t));
    o.innerHTML = `<div class="qr-top"><button type="button" class="qr-x" aria-label="Close">✕</button><span>${i + 1} of ${queue.length}</span><span class="qr-bar"><i style="width:${(i / queue.length) * 100}%"></i></span></div>
      <div class="qr-card"><img src="${esc(art(t.artworkUrl100, 600))}" alt=""><h2>${esc(t.trackName)}</h2><p>${esc(t.artistName)} · ${esc(album.collectionName)}</p>
        <div class="qr-tiers">${TIERS.map((T, n) => `<button type="button" class="t-${T} ${cur === T ? 'on' : ''}" data-t="${T}">${T}<kbd>${n + 1}</kbd></button>`).join('')}</div></div>
      <div class="qr-hint"><kbd>S</kbd>–<kbd>F</kbd> or <kbd>1</kbd>–<kbd>6</kbd> to grade · <kbd>←</kbd> back · <kbd>→</kbd> skip · <kbd>Space</kbd> play/pause · <kbd>Esc</kbd> close</div>`;
    o.querySelector('.qr-x').onclick = () => close(true);
    o.querySelectorAll('[data-t]').forEach(b => b.onclick = () => grade(b.dataset.t));
    if (t.previewUrl) { if (playing === t.trackId) audio.play()?.catch(() => {}); else play(t); }
  };
  const onKey = e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toUpperCase(), n = '123456'.indexOf(e.key);
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    else if (TIERS.includes(k)) { e.preventDefault(); grade(k); }
    else if (n >= 0) { e.preventDefault(); grade(TIERS[n]); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); i++; draw(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); i = Math.max(0, i - 1); draw(); }
    else if (e.key === ' ') { e.preventDefault(); audio.paused ? audio.play()?.catch(() => {}) : audio.pause(); }
    else return;
    e.stopPropagation();
  };
  document.addEventListener('keydown', onKey, true);
  o.addEventListener('refresh', () => draw());
  draw();
}

// ---------- head to head: pick the better song; Elo builds the ranking ----------
function headToHead({ tracks, st, artistId, album, onDone }) {
  const byKey = new Map(tracks.map(t => [songKey(t), t])), keys = [...byKey.keys()];
  if (keys.length < 2) { toast('Need at least two songs'); return; }
  const ratings = MR.newRatings(keys), asked = new Set();
  const total = Math.min(keys.length * (keys.length - 1) / 2, Math.max(8, Math.min(30, keys.length * 2)));
  let n = 0, pair = null;
  const o = el('div', 'qr h2h'); o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Head to head');
  document.body.appendChild(o); document.body.classList.add('modal-open'); inertBg(true, o);
  o.addEventListener('click', e => { if (e.target === o) onKey({ key: 'Escape', preventDefault() {}, stopPropagation() {} }); });
  const close = () => { document.removeEventListener('keydown', onKey, true); o.remove(); inertBg(false); document.body.classList.remove('modal-open'); audio.pause(); onDone?.(); };
  const pick = (w, l) => { if (w) MR.applyResult(ratings, w, l); asked.add(MR.pairKey(...pair)); n++; draw(); };
  const card = (k, side) => { const t = byKey.get(k); return `<button type="button" class="h2h-card" data-side="${side}"><img src="${esc(art(t.artworkUrl100, 400))}" alt=""><b>${esc(t.trackName)}</b><span>${tierOf(st, 'songs', k) ? 'Graded ' + tierOf(st, 'songs', k) : 'Not graded'}</span><kbd>${side ? '→' : '←'}</kbd></button>`; };
  const draw = () => {
    pair = n < total ? MR.nextPair(keys, asked, ratings, k => tierOf(st, 'songs', k)) : null;
    if (!pair) return results();
    o.innerHTML = `<div class="qr-top"><button type="button" class="qr-x" aria-label="Close">✕</button><span>Which is better? ${n + 1} of ${total}</span><span class="qr-bar"><i style="width:${(n / total) * 100}%"></i></span></div>
      <div class="h2h-pair">${card(pair[0], 0)}<span class="h2h-vs">vs</span>${card(pair[1], 1)}</div>
      <div class="qr-hint"><kbd>←</kbd> / <kbd>→</kbd> pick · <kbd>↓</kbd> too close to call · <kbd>Esc</kbd> finish</div>`;
    o.querySelector('.qr-x').onclick = results;
    o.querySelectorAll('.h2h-card').forEach(b => b.onclick = () => { const w = pair[+b.dataset.side], l = pair[1 - +b.dataset.side]; pick(w, l); });
  };
  const results = () => {
    const order = MR.rankFrom(ratings), tiers = MR.tiersFromRank(order.length);
    o.innerHTML = `<div class="qr-top"><button type="button" class="qr-x" aria-label="Close">✕</button><span>Your ranking</span><span></span></div>
      <div class="h2h-res"><ol>${order.map((k, i) => `<li><em>${i + 1}</em><span>${esc(byKey.get(k).trackName)}</span><b class="tbadge t-${tiers[i]}">${tiers[i]}</b></li>`).join('')}</ol>
        <div class="h2h-act"><button type="button" class="ap-primary" data-apply>Apply as grades</button><button type="button" class="hp-link" data-close>Done</button></div>
        <p class="muted small">Grades are spread S to F by rank. You can undo it.</p></div>`;
    o.querySelector('.qr-x').onclick = close; o.querySelector('[data-close]').onclick = close;
    o.querySelector('[data-apply]').onclick = () => {
      gradeMany(order.map((k, i) => ({ st, kind: 'songs', id: k, tier: tiers[i] })));
      prefs.last = { artistId, cid: album.collectionId, name: album.collectionName }; save(); close();
    };
  };
  const onKey = e => {
    if (e.metaKey || e.ctrlKey || e.altKey || !pair) { if (e.key === 'Escape') close(); return; }
    if (e.key === 'ArrowLeft') pick(pair[0], pair[1]);
    else if (e.key === 'ArrowRight') pick(pair[1], pair[0]);
    else if (e.key === 'ArrowDown') pick(null);
    else if (e.key === 'Escape') results();
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  document.addEventListener('keydown', onKey, true);
  draw();
}

// ---------- tier-list image (PNG) ----------
const GRAY = { S: '#ffffff', A: '#d8d8dc', B: '#b4b4b9', C: '#909095', D: '#6b6b70', F: '#4a4a4e' };
async function tierImage(title, subtitle, rows, filename) {
  const W = 1400, PAD = 56, LAB = 104, GAP = 14, SZ = 104;
  const load = u => new Promise(r => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => r(i); i.onerror = () => r(null); i.src = u; });
  const withImgs = rows.some(r => r.items.some(x => x.img));
  const imgs = withImgs ? await Promise.all(rows.map(r => Promise.all(r.items.map(x => x.img ? load(art(x.img, 200)) : null)))) : null;
  const render = useImgs => {
    const c = document.createElement('canvas'), x = c.getContext('2d');
    const per = Math.floor((W - PAD * 2 - LAB - 24) / (SZ + GAP));
    const rh = r => withImgs ? Math.max(SZ, Math.ceil(r.items.length / per) * (SZ + GAP) - GAP) : Math.max(SZ, Math.ceil(r.items.length / 3) * 44 + 8);
    const H = 190 + rows.reduce((a, r) => a + rh(r) + 18, 0) + 70;
    c.width = W; c.height = H;
    x.fillStyle = '#09090b'; x.fillRect(0, 0, W, H);
    const g = x.createLinearGradient(0, 0, 0, 260); g.addColorStop(0, 'rgba(255,255,255,.09)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, W, 260);
    x.fillStyle = '#f5f5f7'; x.font = '700 54px -apple-system, "SF Pro Display", Inter, "Segoe UI", sans-serif'; x.fillText(title, PAD, 100);
    x.fillStyle = 'rgba(245,245,247,.58)'; x.font = '500 24px -apple-system, Inter, "Segoe UI", sans-serif'; x.fillText(subtitle, PAD, 142);
    let y = 190;
    rows.forEach((r, ri) => {
      const h = rh(r);
      x.fillStyle = 'rgba(255,255,255,.05)'; x.beginPath(); x.roundRect(PAD, y, W - PAD * 2, h, 22); x.fill();
      x.fillStyle = GRAY[r.tier]; x.beginPath(); x.roundRect(PAD, y, LAB, h, 22); x.fill();
      x.fillStyle = r.tier === 'D' || r.tier === 'F' ? '#fff' : '#0a0a0a'; x.font = '800 56px -apple-system, Inter, sans-serif'; x.textAlign = 'center'; x.fillText(r.tier, PAD + LAB / 2, y + h / 2 + 20); x.textAlign = 'left';
      r.items.forEach((it, i) => {
        if (withImgs) {
          const cx = PAD + LAB + 24 + (i % per) * (SZ + GAP), cy = y + Math.floor(i / per) * (SZ + GAP);
          x.save(); x.beginPath(); x.roundRect(cx, cy, SZ, SZ, 12); x.clip();
          const im = useImgs && imgs?.[ri]?.[i];
          if (im) x.drawImage(im, cx, cy, SZ, SZ); else { x.fillStyle = '#2a2a2e'; x.fillRect(cx, cy, SZ, SZ); x.fillStyle = '#aaa'; x.font = '600 13px sans-serif'; x.fillText(String(it.label).slice(0, 14), cx + 8, cy + SZ / 2); }
          x.restore();
        } else {
          const cx = PAD + LAB + 24 + (i % 3) * ((W - PAD * 2 - LAB - 24) / 3), cy = y + Math.floor(i / 3) * 44 + 34;
          x.fillStyle = '#f5f5f7'; x.font = '500 22px -apple-system, Inter, sans-serif'; x.fillText(String(it.label).slice(0, 30), cx, cy);
        }
      });
      y += h + 18;
    });
    x.fillStyle = 'rgba(245,245,247,.4)'; x.font = '500 20px -apple-system, Inter, sans-serif'; x.fillText('MusicRank', PAD, H - 28);
    return c;
  };
  const toBlob = c => new Promise((res, rej) => { try { c.toBlob(b => b ? res(b) : rej(new Error('blob')), 'image/png'); } catch (e) { rej(e); } });
  let blob; try { blob = await toBlob(render(true)); } catch { blob = await toBlob(render(false)); } // tainted canvas: fall back to labels
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Image saved');
}

// ---------- backup ----------
function exportBackup() {
  const b = MR.makeBackup(store), blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = `musicrank-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000); toast(`Backup saved (${Object.keys(b.data).length} artists)`);
}
function importBackup(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const o = JSON.parse(r.result), v = MR.validateBackup(o);
      if (!v.ok) { toast(v.error); return; }
      const m = MR.mergeStores(store, o.data);
      Object.keys(m).forEach(k => { if (k !== '_prefs') store[k] = m[k]; });
      save(); toast(`Imported ${v.artists} artist${v.artists === 1 ? '' : 's'}`); home();
    } catch { toast('Could not read that file'); }
  };
  r.readAsText(file);
}

// ---------- public profile link: the collection lives in the URL ----------
const bytesToB64 = u => { let s = ''; u.forEach(b => s += String.fromCharCode(b)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const b64ToBytes = b => { b = b.replace(/-/g, '+').replace(/_/g, '/'); b += '='.repeat((4 - b.length % 4) % 4); return Uint8Array.from(atob(b), c => c.charCodeAt(0)); };
async function pipe(bytes, stream) { const s = new Blob([bytes]).stream().pipeThrough(stream); return new Uint8Array(await new Response(s).arrayBuffer()); }
async function encodeProfile(items) {
  const json = JSON.stringify(MR.packProfile(items, 'My collection')), raw = new TextEncoder().encode(json);
  if (typeof CompressionStream !== 'undefined') return 'z' + bytesToB64(await pipe(raw, new CompressionStream('deflate-raw')));
  return 'p' + MR.toB64url(json);
}
async function decodeProfile(code) {
  try {
    const json = code[0] === 'z' ? new TextDecoder().decode(await pipe(b64ToBytes(code.slice(1)), new DecompressionStream('deflate-raw'))) : MR.fromB64url(code.slice(1));
    return MR.unpackProfile(JSON.parse(json));
  } catch { return null; }
}
async function shareProfile() {
  const items = collection(); if (!items.length) { toast('Rate some albums first'); return; }
  const url = `${location.origin}${location.pathname}#/u/${await encodeProfile(items)}`;
  try { await navigator.clipboard.writeText(url); toast('Profile link copied'); } catch { prompt('Copy your profile link', url); }
}
// "You and them": how alike two collections are, from the albums you both graded.
function tasteCard(theirs) {
  const mine = collection().map(x => ({ artist: x.artist, name: x.name, tier: x.tier, img: x.img }));
  const m = MR.tasteMatch(mine, theirs);
  if (!mine.length) return `<section class="hp-card taste"><h2>Taste match</h2><p class="muted small">Grade a few albums and you’ll see how your taste lines up with this collection.</p></section>`;
  if (!m.shared.length) return `<section class="hp-card taste"><h2>Taste match</h2><p class="muted small">No albums in common yet.</p></section>`;
  const row = x => `<li><img src="${esc(art(x.img, 100))}" alt=""><span><b>${esc(x.name)}</b>${esc(x.artist)}</span><i class="tbadge t-${x.mine}" title="You">${x.mine}</i><i class="tbadge t-${x.theirs}" title="Them">${x.theirs}</i></li>`;
  return `<section class="hp-card taste"><h2>Taste match</h2>
    <div class="tm-top"><b class="tm-score">${m.score}%</b><span class="muted">${m.shared.length} album${m.shared.length === 1 ? '' : 's'} graded by you both</span></div>
    ${m.agree.length ? `<h3>You agree</h3><ul class="tm-list">${m.agree.slice(0, 6).map(row).join('')}</ul>` : ''}
    ${m.differ.length ? `<h3>You differ</h3><ul class="tm-list">${m.differ.slice(0, 6).map(row).join('')}</ul>` : ''}
    <p class="muted small">Left badge is your grade, right is theirs.</p></section>`;
}
async function profilePage(code) {
  bgSet(null, 'ambient'); view.innerHTML = '<p class="muted">Opening collection…</p>';
  const p = await decodeProfile(code || '');
  if (!p || !p.items.length) { view.innerHTML = `<div class="panel"><h1>This link doesn’t open</h1><p class="muted">It may be cut off. Ask for it again.</p><p><a class="ap-primary" href="#/">Open MusicRank</a></p></div>`; return; }
  const by = TIERS.map(T => [T, p.items.filter(x => x.tier === T)]).filter(([, l]) => l.length);
  view.innerHTML = `<div class="panel profile"><a class="eyebrow" href="#/">MusicRank</a><h1>${esc(p.title || 'Shared collection')}</h1>
    <p class="ap-sub">${p.items.length} albums ranked · read-only</p>
    ${by.map(([T, l]) => `<div class="hp-tier t-${T}"><span class="hp-glyph">${T}</span><div class="hp-covers">${l.map(x => `<div title="${esc(x.name)} · ${esc(x.artist)}"><img src="${esc(art(x.img, 200))}" alt="${esc(x.name)}" loading="lazy"></div>`).join('')}</div></div>`).join('')}
    ${tasteCard(p.items)}
    <p style="margin-top:22px"><a class="ap-primary" href="#/">Rank your own</a></p></div>`;
}

// ---------- stats ----------
function statsPage() {
  bgSet(null, 'ambient');
  const items = collection(), s = MR.computeStats(store, items);
  const bars = (d, total) => TIERS.map(T => `<div class="st-row t-${T}"><b>${T}</b><span class="st-bar"><i style="width:${total ? (d[T] / total) * 100 : 0}%"></i></span><em>${d[T]}</em></div>`).join('');
  const none = !s.totalAlbums && !s.totalSongs;
  view.innerHTML = `<div class="panel"><a class="eyebrow" href="#/">← Collection</a><h1 style="margin:8px 0 4px">Your stats</h1>
    ${none ? '<p class="muted">Grade some songs and your stats show up here.</p>' : `
    <div class="st-cards"><div><b>${s.totalSongs}</b><span>songs graded</span></div><div><b>${s.totalAlbums}</b><span>albums ranked</span></div><div><b>${s.artists}</b><span>artists</span></div>${s.bestDecade ? `<div><b>${s.bestDecade.decade}s</b><span>best decade · avg ${scoreTier(s.bestDecade.avg)}</span></div>` : ''}</div>
    <div class="st-grid"><section class="hp-card"><h2>Album grades</h2>${bars(s.dist.albums, s.totalAlbums)}</section><section class="hp-card"><h2>Song grades</h2>${bars(s.dist.songs, s.totalSongs)}</section>
    <section class="hp-card"><h2>Most graded artists</h2><ol class="st-list">${s.topArtists.map(a => `<li><a href="#/artist/${a.id}">${esc(a.name)}</a><span>${a.songs} songs</span></li>`).join('')}</ol></section>
    <section class="hp-card"><h2>Highest rated artists</h2>${s.bestArtists.length ? `<ol class="st-list">${s.bestArtists.map(a => `<li><a href="#/artist/${a.id}">${esc(a.name)}</a><span class="tbadge t-${scoreTier(a.avg)}">${scoreTier(a.avg)}</span></li>`).join('')}</ol>` : '<p class="muted small">Grade 5+ songs by an artist to see them here.</p>'}</section></div>`}
    <p style="margin-top:20px"><a class="hp-link" href="#/compare">Compare two artists →</a></p></div>`;
}

// ---------- compare two artists ----------
function comparePage(a, b) {
  bgSet(null, 'ambient');
  const artists = Object.entries(store).filter(([id, st]) => id !== '_prefs' && st?.name).map(([id, st]) => ({ id, name: st.name }));
  const items = collection();
  const col = id => {
    const list = items.filter(x => String(x.artistId) === String(id)).sort((x, y) => TIERS.indexOf(x.tier) - TIERS.indexOf(y.tier));
    const avg = list.length ? list.reduce((s, x) => s + SCORE[x.tier], 0) / list.length : null;
    return { name: store[id]?.name || '', list, avg };
  };
  const sel = (n, v) => `<select data-sel="${n}" aria-label="Artist ${n + 1}"><option value="">Choose artist</option>${artists.map(x => `<option value="${x.id}" ${String(x.id) === String(v) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const side = id => { if (!id) return '<div class="cp-col empty">Pick an artist</div>'; const c = col(id); return `<div class="cp-col"><h2>${esc(c.name)}</h2><p class="ap-sub">${c.list.length} albums ranked${c.avg ? ` · average <b class="tbadge t-${scoreTier(c.avg)}">${scoreTier(c.avg)}</b>` : ''}</p>
    ${c.list.map((x, i) => `<a class="cp-row" href="#/album/${x.artistId}/${x.id}"><em>${i + 1}</em><img src="${esc(art(x.img, 100))}" alt=""><span>${esc(x.name)}</span><b class="tbadge t-${x.tier}">${x.tier}</b></a>`).join('') || '<p class="muted small">No albums ranked yet.</p>'}</div>`; };
  view.innerHTML = `<div class="panel"><a class="eyebrow" href="#/">← Collection</a><h1 style="margin:8px 0 14px">Compare artists</h1>
    ${artists.length < 2 ? '<p class="muted">Open and grade songs for two artists to compare them.</p>' : `<div class="cp-pick">${sel(0, a)}<span>vs</span>${sel(1, b)}</div><div class="cp-grid">${side(a)}${side(b)}</div>`}</div>`;
  view.querySelectorAll('[data-sel]').forEach(s => s.onchange = () => { const v = [...view.querySelectorAll('[data-sel]')].map(x => x.value); location.hash = `#/compare/${v[0] || ''}/${v[1] || ''}`; });
}

// ---------- sheet tools + keyboard shortcuts ----------
function wireTools(root) {
  root.querySelector('[data-tool=export]')?.addEventListener('click', exportBackup);
  root.querySelector('[data-tool=share]')?.addEventListener('click', shareProfile);
  const f = root.querySelector('[data-tool=importfile]');
  root.querySelector('[data-tool=import]')?.addEventListener('click', () => f.click());
  f?.addEventListener('change', () => { if (f.files[0]) importBackup(f.files[0]); f.value = ''; });
}
function showShortcuts() {
  if (document.querySelector('.kbd-help')) { document.querySelector('.kbd-help').remove(); inertBg(false); return; }
  const o = el('div', 'kbd-help', `<div><h2>Keyboard shortcuts</h2><dl>
    <dt><kbd>/</kbd></dt><dd>Search</dd><dt><kbd>Ctrl</kbd> <kbd>Z</kbd></dt><dd>Undo last grade</dd>
    <dt><kbd>R</kbd></dt><dd>Quick rate this album</dd><dt><kbd>H</kbd></dt><dd>Head to head this album</dd>
    <dt><kbd>[</kbd> <kbd>]</kbd></dt><dd>Previous / next album</dd><dt><kbd>G</kbd> then <kbd>S</kbd></dt><dd>Stats</dd><dt><kbd>?</kbd></dt><dd>This list</dd></dl></div>`);
  o.onclick = () => { inertBg(false); o.remove(); }; document.body.appendChild(o); inertBg(true, o);
}
let gPending = 0;
function installShortcuts() {
  addEventListener('keydown', e => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (e.key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey && tag !== 'input') { e.preventDefault(); undoLast(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey || tag === 'input' || tag === 'textarea' || tag === 'select' || document.body.classList.contains('modal-open')) return;
    if (e.key === '/') { e.preventDefault(); (document.querySelector('.hero-search input') || document.querySelector('#q')).focus(); }
    else if (e.key === '?') showShortcuts();
    else if (e.key === 'Escape') { document.querySelector('.kbd-help')?.remove(); inertBg(false); }
    else if (e.key === 'g') gPending = Date.now();
    else if (e.key === 's' && Date.now() - gPending < 1200) { gPending = 0; location.hash = '#/stats'; }
    else if (e.key === 'r') document.querySelector('[data-act=qr]')?.click();
    else if (e.key === 'h') document.querySelector('[data-act=h2h]')?.click();
    else if (e.key === '[') document.querySelector('.nav a[data-nav=prev]')?.click();
    else if (e.key === ']') document.querySelector('.nav a[data-nav=next]')?.click();
  });
}
installShortcuts();
