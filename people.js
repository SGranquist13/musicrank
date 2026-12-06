// MusicRank — people: opt-in public profiles, finding other collections, taste match. Loaded after sync.js.
// Needs accounts (see SUPABASE_SETUP.md). With config.js empty none of it shows up and the routes say so.
// Everything a stranger sees comes from three rate-limited, public-rows-only database functions (supabase/schema.sql);
// the profiles table itself is private. All text from other people is escaped, and covers are rebuilt from a compact path.
const PEOPLE_ON = !!(window.MR_CONFIG && MR_CONFIG.supabaseUrl && MR_CONFIG.supabaseAnonKey);
const niceErr = e => /too many|slow down/i.test(e?.message || '') ? e.message : /duplicate|23505/i.test((e?.code || '') + (e?.message || '')) ? 'That handle is taken. Try another.' : /check|23514|violates/i.test(e?.message || '') ? 'Check the handle: 3 to 20 letters, numbers or underscores.' : 'Something went wrong. Please try again.';
async function prpc(name, args) { const sb = await MRAuth.client(); const { data, error } = await sb.rpc(name, args); if (error) throw error; return data; }
const peopleOff = () => { bgSet(null, 'ambient'); view.innerHTML = `<div class="panel"><a class="eyebrow" href="#/">← Collection</a><h1 style="margin:8px 0 6px">Public profiles</h1><p class="muted">Public profiles and search aren’t switched on for this copy of MusicRank yet. You can still share a collection with the <b>Share profile</b> link on the home screen.</p></div>`; };
const pfRow = p => `<a class="pp-row" href="#/p/${esc(p.handle)}"><b>${esc(p.display_name || '@' + p.handle)}</b><span>@${esc(p.handle)} · ${+p.album_count || 0} albums</span>${p.bio ? `<em>${esc(p.bio)}</em>` : ''}</a>`;

async function peoplePage(q) {
  bgSet(null, 'ambient');
  if (!PEOPLE_ON || !window.MRAuth) return peopleOff();
  view.innerHTML = `<div class="panel"><a class="eyebrow" href="#/">← Collection</a><h1 style="margin:8px 0 6px">People</h1>
    <p class="muted">Collections people chose to make public. Find a handle or browse the newest.</p>
    <form class="pp-search" role="search"><input type="search" name="q" placeholder="Search by handle or name" minlength="2" maxlength="40" autocomplete="off" value="${esc(q)}" aria-label="Search people"><button class="ap-primary">Search</button></form>
    <div id="ppRes" aria-live="polite"></div></div>`;
  view.querySelector('.pp-search').onsubmit = e => { e.preventDefault(); const v = e.target.q.value.trim(); location.hash = v.length >= 2 ? `#/people/${encodeURIComponent(v)}` : '#/people'; };
  const box = $('#ppRes'); box.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const list = q.trim().length >= 2 ? await prpc('search_profiles', { p_q: q.trim() }) : await prpc('discover_profiles', { p_offset: 0 });
    const head = q.trim().length >= 2 ? `${list.length} result${list.length === 1 ? '' : 's'} for “${esc(q)}”` : 'Newest public collections';
    box.innerHTML = `<h2 class="pp-h">${head}</h2>` + (list.length ? `<div class="pp-list">${list.map(pfRow).join('')}</div>` : `<p class="muted">${q.trim().length >= 2 ? 'Nobody found. Check the spelling, or try fewer letters.' : 'No public collections yet. Be the first: <a href="#/me">publish yours</a>.'}</p>`);
  } catch (e) { box.innerHTML = `<p class="muted">${esc(niceErr(e))}</p>`; }
}

async function publicProfilePage(handle) {
  bgSet(null, 'ambient');
  if (!PEOPLE_ON || !window.MRAuth) return peopleOff();
  const h = MR.validHandle(handle);
  view.innerHTML = '<p class="muted">Opening collection…</p>';
  let row = null;
  try { row = h ? (await prpc('public_profile', { p_handle: h }))[0] : null; } catch (e) { view.innerHTML = `<div class="panel"><p class="muted">${esc(niceErr(e))}</p></div>`; return; }
  const items = row ? MR.cleanPublished(row.published) : [];
  if (!row || !items.length) { view.innerHTML = `<div class="panel"><a class="eyebrow" href="#/people">← People</a><h1>Nothing here</h1><p class="muted">This profile doesn’t exist, or its owner made it private again.</p></div>`; return; }
  const by = TIERS.map(T => [T, items.map((x, i) => ({ ...x, i })).filter(x => x.tier === T)]).filter(([, l]) => l.length);
  const day = row.published_at ? new Date(row.published_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  view.innerHTML = `<div class="panel profile"><a class="eyebrow" href="#/people">← People</a><h1>${esc(row.display_name || '@' + row.handle)}</h1>
    <p class="ap-sub">@${esc(row.handle)} · ${items.length} albums ranked${day ? ` · updated ${esc(day)}` : ''}</p>${row.bio ? `<p class="pf-bio">${esc(row.bio)}</p>` : ''}
    <div class="pf-detail" id="pfDetail" aria-live="polite"><span class="muted small">${items.some(x => x.note) ? 'Tap a cover to read their note.' : 'Tap a cover to see the album.'}</span></div>
    ${by.map(([T, l]) => `<div class="hp-tier t-${T}"><span class="hp-glyph">${T}</span><div class="hp-covers">${l.map(x => `<div><button type="button" class="pf-cv ${x.note ? 'has-note' : ''}" data-i="${x.i}" title="${esc(x.name)} · ${esc(x.artist)}">${x.img ? `<img src="${esc(art(x.img, 200))}" alt="${esc(x.name)}" loading="lazy">` : `<span class="pf-ph">${esc(x.name)}</span>`}</button></div>`).join('')}</div></div>`).join('')}
    ${tasteCard(items)}
    <p class="pf-foot"><a class="ap-primary" href="#/">Rank your own</a> <button type="button" class="hp-link" id="pfReport">Report this profile</button></p></div>`;
  const det = $('#pfDetail');
  view.querySelectorAll('.pf-cv').forEach(b => b.onclick = () => {
    const x = items[+b.dataset.i];
    det.innerHTML = `<b>${esc(x.name)}</b><span class="muted"> · ${esc(x.artist)} · </span><span class="tbadge t-${x.tier}">${x.tier}</span>${x.note ? `<p class="pf-note">“${esc(x.note)}”</p>` : ''}`;
  });
  $('#pfReport').onclick = async () => {
    const why = prompt('What is wrong with this profile? (optional, max 200 characters)'); if (why === null) return;
    try { await prpc('report_profile', { p_handle: row.handle, p_reason: why.slice(0, 200) }); toast('Thanks. The report was sent.'); } catch (e) { toast(niceErr(e)); }
  };
}

async function myProfilePage() {
  bgSet(null, 'ambient');
  if (!PEOPLE_ON || !window.MRAuth) return peopleOff();
  const out = html => { view.innerHTML = `<div class="panel me-page"><a class="eyebrow" href="#/">← Collection</a><h1 style="margin:8px 0 6px">Your public profile</h1>${html}</div>`; };
  const user = MRAuth.user();
  if (!user) {
    out(`<p class="muted">Publish your collection under a handle so friends can open it and others can find it. It stays private until you press Publish, and you can take it down any time.</p><p><button type="button" class="ap-primary" id="meIn">Sign in to continue</button></p>`);
    $('#meIn').onclick = () => MRAuth.signIn(); const off = MRAuth.onChange(() => { if (/^#\/me/.test(location.hash)) myProfilePage(); }); return;
  }
  out('<p class="muted">Loading…</p>');
  const sb = await MRAuth.client();
  let { data: me, error } = await sb.from('profiles').select('handle,display_name,bio,show_notes,is_public,album_count,published_at').eq('user_id', user.id).maybeSingle();
  if (error) { out(`<p class="muted">${esc(niceErr(error))}</p>`); return; }
  me ||= { handle: (MR.validHandle((user.email || '').split('@')[0].replace(/[^a-z0-9_]/gi, '_').slice(0, 20)) || ''), display_name: '', bio: '', show_notes: false, is_public: false, album_count: 0 };
  const items = collection(), noteCount = items.filter(x => store[x.artistId]?.notes?.[x.key]).length;
  const link = h => `${location.origin}${location.pathname}#/p/${h}`;
  out(`<div class="hp-card"><span class="pp-state ${me.is_public ? 'on' : ''}">${me.is_public ? `Public · ${me.album_count} albums` : 'Private'}</span>
    ${me.is_public ? `<p class="muted small">Your link: <a href="#/p/${esc(me.handle)}">${esc(link(me.handle))}</a> <button type="button" class="hp-link" id="meCopy">Copy</button></p>` : '<p class="muted small">Nobody can see your collection yet.</p>'}
    <form id="meForm" class="me-form">
      <label>Handle<input name="handle" value="${esc(me.handle)}" required minlength="3" maxlength="20" pattern="[A-Za-z0-9_]{3,20}" autocomplete="off" spellcheck="false" placeholder="e.g. vinyl_dad"></label>
      <label>Display name <small>(optional)</small><input name="name" value="${esc(me.display_name)}" maxlength="40" autocomplete="off"></label>
      <label>One-line bio <small>(optional)</small><input name="bio" value="${esc(me.bio)}" maxlength="160" autocomplete="off"></label>
      <label class="switch"><input type="checkbox" name="notes" ${me.show_notes ? 'checked' : ''}><span></span>Include my album notes (${noteCount} so far)</label>
      <p class="muted small">Shared: the ${items.length} album${items.length === 1 ? '' : 's'} you graded, those grades, and your notes if ticked. Never shared: your email, song grades, albums you hid. This is a snapshot; press Update to refresh it after you rate more.</p>
      <div class="me-act"><button class="ap-primary" ${items.length ? '' : 'disabled'}>${me.is_public ? 'Update profile' : 'Publish profile'}</button>${me.is_public ? '<button type="button" class="hp-link" id="meOff">Make private and remove</button>' : ''}</div>
      <div class="auth-msg" id="meMsg" role="alert"></div>
    </form></div>${items.length ? '' : '<p class="muted">Grade some songs first, then come back to publish.</p>'}`);
  $('#meCopy')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText(link(me.handle)); toast('Link copied'); } catch { prompt('Copy your link', link(me.handle)); } });
  const msg = t => { $('#meMsg').textContent = t || ''; };
  $('#meForm').onsubmit = async e => {
    e.preventDefault(); const f = e.target, handle = MR.validHandle(f.handle.value);
    if (!handle) { msg('Handle: 3 to 20 letters, numbers or underscores (some words are reserved).'); return; }
    const btn = f.querySelector('.ap-primary'); btn.disabled = true; msg('');
    const showNotes = f.notes.checked, published = MR.packPublished(items, showNotes ? x => store[x.artistId]?.notes?.[x.key] : null);
    const { error } = await sb.from('profiles').upsert({ user_id: user.id, handle, display_name: f.name.value.trim().slice(0, 40), bio: f.bio.value.trim().slice(0, 160), show_notes: showNotes, is_public: true, published }, { onConflict: 'user_id' });
    btn.disabled = false;
    if (error) { msg(niceErr(error)); return; }
    toast('Profile published'); myProfilePage();
  };
  $('#meOff')?.addEventListener('click', async () => {
    const { error } = await sb.from('profiles').update({ is_public: false }).eq('user_id', user.id);
    if (error) { toast(niceErr(error)); return; } toast('Profile is private again'); myProfilePage();
  });
}
