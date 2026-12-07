// MusicRank — accounts + cross-device sync (Supabase). Loaded after app.js.
// Local-first: localStorage stays the working copy and the app is fully usable signed out or offline.
// When signed in, each artist's ratings are one row (see supabase/schema.sql); the newest copy wins, and
// if both sides changed since the last sync the two are merged without losing a rating.
// The pure logic (top half) runs under node for tests; the browser half needs window.MR_CONFIG.
(function (root) {
  const TIERS = ['S', 'A', 'B', 'C', 'D', 'F'];

  // ---------- pure logic ----------
  const canon = v => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
    : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
    : JSON.stringify(v);
  // jsonb on the server reorders object keys, so hashes must not depend on key order.
  function hash(v) { const s = canon(v); let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) + '.' + s.length.toString(36); }
  const hasRatings = st => !!st?.tiers && (['albums', 'songs'].some(k => TIERS.some(t => (st.tiers[k]?.[t]?.length || 0) > 0))
    || Object.keys(st.hidden || {}).length > 0 || Object.keys(st.notes || {}).length > 0);

  // Accept only the shape the app writes; drop anything else. Defends the app against a malformed or tampered row.
  function cleanState(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d) || !d.tiers || typeof d.tiers !== 'object') return null;
    const out = { name: typeof d.name === 'string' ? d.name.slice(0, 200) : '', art: typeof d.art === 'string' && /^https:\/\//.test(d.art) ? d.art.slice(0, 500) : '', tiers: { albums: {}, songs: {} } };
    if (Number.isFinite(d.seen)) out.seen = d.seen;
    if (d.hidden && typeof d.hidden === 'object') for (const [k, v] of Object.entries(d.hidden).slice(0, 2000)) if (/^a:/.test(k) && k.length <= 200 && v && typeof v === 'object') (out.hidden ||= {})[k] = { n: String(v.n || '').slice(0, 120), a: String(v.a || '').slice(0, 120) };
    if (d.notes && typeof d.notes === 'object') for (const [k, v] of Object.entries(d.notes).slice(0, 2000)) if (/^a:/.test(k) && k.length <= 200 && typeof v === 'string' && v.trim()) (out.notes ||= {})[k] = v.slice(0, 600);
    for (const kind of ['albums', 'songs']) for (const t of TIERS) {
      const a = d.tiers[kind]?.[t];
      out.tiers[kind][t] = Array.isArray(a) ? a.slice(0, 5000).filter(x => typeof x === 'string' || typeof x === 'number').map(x => String(x).slice(0, 300)) : [];
    }
    return out;
  }
  // Which artists (id -> state) are worth uploading: have ratings, and aren't the demo/sample data.
  function syncable(store, demo = []) {
    const skip = new Set((demo || []).map(String)), out = {};
    for (const [id, st] of Object.entries(store || {})) if (!id.startsWith('_') && !skip.has(id) && hasRatings(st)) out[id] = st;
    return out;
  }
  const dirtyIds = (store, synced, demo) => Object.entries(syncable(store, demo)).filter(([id, st]) => synced?.[id] !== hash(st)).map(([id]) => id);

  // Combine the remote copy of one artist with the local one. Local wins a clash; ratings are never dropped.
  function mergeArtist(local, remote) {
    const out = JSON.parse(JSON.stringify(local));
    out.name ||= remote.name; out.art ||= remote.art;
    for (const kind of ['albums', 'songs']) {
      out.tiers[kind] ||= {}; TIERS.forEach(t => out.tiers[kind][t] ||= []);
      const have = new Set(TIERS.flatMap(t => out.tiers[kind][t]));
      for (const t of TIERS) for (const k of remote.tiers[kind][t]) if (!have.has(k)) { out.tiers[kind][t].push(k); have.add(k); }
    }
    for (const f of ['hidden', 'notes']) for (const [k, v] of Object.entries(remote[f] || {})) if (!(out[f] ||= {})[k]) out[f][k] = v;
    if (remote.seen && !(out.seen > remote.seen)) out.seen = remote.seen;
    return out;
  }
  // rows: [{ artist_id, data }] pulled from the server. Returns what to write locally.
  //  apply: { id: state }   synced: { id: hash }   (clean artists take the remote copy; edited ones are merged and re-pushed)
  function reconcile(store, synced, rows, demo = []) {
    const apply = {}, nowSynced = {}, skip = new Set((demo || []).map(String));
    for (const r of rows || []) {
      const id = String(r.artist_id), remote = cleanState(r.data);
      if (!remote || id.startsWith('_') || skip.has(id)) continue;
      const local = store?.[id], rh = hash(remote);
      if (!hasRatings(local)) { apply[id] = remote; nowSynced[id] = rh; continue; }
      const lh = hash(local);
      if (lh === rh) { nowSynced[id] = rh; continue; }
      if (synced?.[id] === lh) { apply[id] = remote; nowSynced[id] = rh; continue; } // we hadn't changed it since last sync
      apply[id] = mergeArtist(local, remote); // both sides changed: merge, leave unsynced so it is pushed back
    }
    return { apply, synced: nowSynced };
  }
  const api = { hash, cleanState, hasRatings, syncable, dirtyIds, mergeArtist, reconcile };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.MRSync = api;

  // ---------- browser half ----------
  const cfg = root.MR_CONFIG || {};
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey || typeof document === 'undefined') return; // not configured: stay a plain local app
  const META = 'musicrank:sync';
  let meta; try { meta = JSON.parse(localStorage.getItem(META)) || {}; } catch { meta = {}; }
  meta.synced ||= {};
  const saveMeta = () => { try { localStorage.setItem(META, JSON.stringify(meta)); } catch {} };
  const listeners = [];
  let sb = null, sbP = null, user = null, status = 'out', lastSync = 0, running = false, again = false, timer = null, recovering = false;

  const loadScript = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.async = true; s.onload = ok; s.onerror = () => no(new Error('load ' + src)); document.head.appendChild(s); });
  function client() {
    return sbP ||= loadScript('vendor/supabase.js?v=1').then(() => {
      sb = root.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
      sb.auth.onAuthStateChange((ev, session) => {
        user = session?.user || null;
        if (ev === 'PASSWORD_RECOVERY') { recovering = true; openDialog('newpass'); }
        else if (user && (ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION')) { adoptUser(); setTimeout(syncNow, 0); }
        else if (ev === 'SIGNED_OUT') { status = 'out'; meta.uid = null; saveMeta(); }
        draw(); listeners.forEach(f => { try { f(user); } catch {} });
      });
    }).catch(e => { sbP = null; throw e; });
  }
  // A different account signing in on the same browser must not silently inherit the last one's sync state.
  function adoptUser() {
    if (meta.uid && meta.uid !== user.id) { meta.synced = {}; meta.cursor = null; }
    meta.uid = user.id; saveMeta();
  }

  // ---- sync ----
  const ago = t => { const s = (Date.now() - t) / 1000; return s < 45 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : new Date(t).toLocaleDateString(); };
  async function pull() {
    let applied = 0, cursor = meta.cursor || '1970-01-01T00:00:00Z', maxSeen = null;
    for (let page = 0; page < 50; page++) {
      const { data, error } = await sb.from('artist_state').select('artist_id,data,updated_at').gt('updated_at', cursor).order('updated_at').limit(500);
      if (error) throw error;
      if (!data.length) break;
      const r = reconcile(store, meta.synced, data, prefs.demo);
      for (const [id, st] of Object.entries(r.apply)) { store[id] = st; applied++; }
      Object.assign(meta.synced, r.synced);
      maxSeen = data[data.length - 1].updated_at; cursor = maxSeen;
      if (data.length < 500) break;
    }
    // Back the cursor off a little so a row committed out of order is still picked up next time.
    if (maxSeen) meta.cursor = new Date(Date.parse(maxSeen) - 5000).toISOString();
    if (applied) save();
    return applied;
  }
  async function push() {
    const ids = dirtyIds(store, meta.synced, prefs.demo); if (!ids.length) return 0;
    for (let i = 0; i < ids.length; i += 25) {
      const part = ids.slice(i, i + 25), rows = part.map(id => ({ user_id: user.id, artist_id: id, data: store[id] }));
      const { error } = await sb.from('artist_state').upsert(rows, { onConflict: 'user_id,artist_id' });
      if (error) throw error;
      part.forEach(id => { meta.synced[id] = hash(store[id]); });
    }
    return ids.length;
  }
  async function syncNow(manual) {
    if (!sb || !user) return;
    if (running) { again = true; return; }
    running = true; status = 'syncing'; draw();
    try {
      const pulled = await pull(); await push();
      status = 'ok'; lastSync = Date.now(); saveMeta();
      if (pulled && !document.body.classList.contains('modal-open') && !document.querySelector('.auth-o')) { toast(`Synced ${pulled} artist${pulled === 1 ? '' : 's'} from your account`); if (typeof route === 'function') route(); }
      else if (manual) toast('Everything is synced');
    } catch (e) {
      status = navigator.onLine === false ? 'offline' : 'error'; saveMeta();
      if (manual) toast(status === 'offline' ? 'You are offline. Changes will sync when you reconnect.' : 'Sync failed. Will retry.');
    } finally { running = false; draw(); if (again) { again = false; schedule(1500); } }
  }
  function schedule(ms = 2500) { if (!user) return; clearTimeout(timer); timer = setTimeout(syncNow, ms); }
  root.onSaved = () => schedule(); // called by app.js after every save()
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(300); });
  addEventListener('online', () => schedule(300));
  setInterval(() => { if (user && document.visibilityState === 'visible') syncNow(); }, 90000);

  // ---- UI ----
  const acct = document.getElementById('account');
  const dot = { out: '', ok: 'ok', syncing: 'busy', offline: 'off', error: 'err' };
  function draw() {
    if (!acct) return;
    if (!user) { acct.innerHTML = '<button type="button" class="acct-btn" data-a="open">Sign in</button>'; }
    else {
      const init = esc((user.email || '?')[0].toUpperCase());
      acct.innerHTML = `<button type="button" class="acct-btn me" data-a="open" aria-label="Account, ${esc(status === 'ok' ? 'synced' : status)}"><i class="sd ${dot[status] || ''}"></i><b>${init}</b></button>`;
    }
    acct.querySelector('button').onclick = () => openDialog(user ? 'account' : 'signin');
    document.querySelector('.auth-o .auth-status')?.replaceWith(Object.assign(el('div', 'auth-status'), { innerHTML: statusLine() }));
  }
  const statusLine = () => status === 'syncing' ? 'Syncing…' : status === 'offline' ? 'Offline. Changes are saved on this device and will sync later.'
    : status === 'error' ? 'Last sync failed. Will retry automatically.' : lastSync ? `Synced ${ago(lastSync)}` : 'Ready';

  let tsId = null, tsToken = '';
  async function turnstile(host) {
    tsToken = '';
    if (!cfg.turnstileSiteKey || !host) return;
    if (!root.turnstile) await loadScript('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit').catch(() => {});
    if (!root.turnstile) return;
    tsId = root.turnstile.render(host, { sitekey: cfg.turnstileSiteKey, theme: 'dark', callback: t => { tsToken = t; }, 'expired-callback': () => { tsToken = ''; }, 'error-callback': () => { tsToken = ''; } });
  }
  const resetTs = () => { tsToken = ''; try { if (tsId != null) root.turnstile?.reset(tsId); } catch {} };

  function closeDialog() { const o = document.querySelector('.auth-o'); if (!o) return; o.remove(); inertBg(false); document.body.classList.remove('modal-open'); document.removeEventListener('keydown', onEsc, true); tsId = null; }
  const onEsc = e => { if (e.key === 'Escape' && !recovering) { e.stopPropagation(); closeDialog(); } };
  async function openDialog(mode) {
    closeDialog();
    const o = el('div', 'auth-o'); o.setAttribute('role', 'dialog'); o.setAttribute('aria-modal', 'true'); o.setAttribute('aria-label', 'Account');
    document.body.appendChild(o); document.body.classList.add('modal-open'); inertBg(true, o);
    o.addEventListener('click', e => { if (e.target === o && !recovering) closeDialog(); });
    document.addEventListener('keydown', onEsc, true);
    const card = el('div', 'auth-card'); o.appendChild(card);
    const msg = t => { const m = card.querySelector('.auth-msg'); if (m) m.textContent = t || ''; };
    try { await client(); } catch { card.innerHTML = '<h2>Account</h2><p class="muted">Could not load sign-in. Check your connection and try again.</p><button class="auth-go" data-x>Close</button>'; card.querySelector('[data-x]').onclick = closeDialog; return; }
    if (mode === 'signin' && user) mode = 'account';

    if (mode === 'account') {
      card.innerHTML = `<h2>Your account</h2><p class="muted small">${esc(user.email || '')}</p><div class="auth-status">${statusLine()}</div>
        <p class="muted small">Ratings sync to your account across devices. They are also kept on this device, so the app works offline.</p>
        <button class="auth-go" data-a="sync">Sync now</button><button class="auth-alt" data-a="profile">Public profile</button><button class="auth-alt" data-a="out">Sign out</button>
        <details class="auth-danger"><summary>Delete my account</summary><p class="muted small">Permanently deletes your account and every rating stored in the cloud. Ratings on this device are kept.</p><button class="auth-alt" data-a="del">Delete account and cloud data</button></details>
        <button class="auth-x" data-a="close" aria-label="Close">×</button>`;
    } else if (mode === 'newpass') {
      card.innerHTML = `<h2>Choose a new password</h2><form><input type="password" name="pw" placeholder="New password (8+ characters)" autocomplete="new-password" minlength="8" required><div class="auth-msg" role="alert"></div><button class="auth-go">Save password</button></form>`;
    } else {
      const su = mode === 'signup', rs = mode === 'reset';
      card.innerHTML = `<h2>${rs ? 'Reset password' : su ? 'Create account' : 'Sign in'}</h2>
        <p class="muted small">${rs ? 'We will email you a link to set a new password.' : 'Save your ratings and pick up where you left off on any device.'}</p>
        ${rs || !cfg.googleEnabled ? '' : '<button type="button" class="auth-g" data-a="google"><svg viewBox="0 0 18 18" aria-hidden="true"><path fill="#fff" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62zM9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.34A9 9 0 0 0 9 18zM3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.94H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.06l3.01-2.34zM9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A8.96 8.96 0 0 0 9 0 9 9 0 0 0 .96 4.94l3.01 2.34C4.68 5.16 6.66 3.58 9 3.58z"/></svg>Continue with Google</button><div class="auth-or"><span>or</span></div>'}
        <form><input type="email" name="email" placeholder="Email" autocomplete="email" required>${rs ? '' : `<input type="password" name="pw" placeholder="Password${su ? ' (8+ characters)' : ''}" autocomplete="${su ? 'new-password' : 'current-password'}" minlength="${su ? 8 : 1}" required>`}
        <div class="auth-ts"></div><div class="auth-msg" role="alert"></div><button class="auth-go">${rs ? 'Send reset link' : su ? 'Create account' : 'Sign in'}</button></form>
        <div class="auth-links">${rs ? '<a href="#" data-a="m-signin">Back to sign in</a>' : su ? '<a href="#" data-a="m-signin">Have an account? Sign in</a>' : '<a href="#" data-a="m-signup">Create account</a><a href="#" data-a="m-reset">Forgot password?</a>'}</div>
        <button class="auth-x" data-a="close" aria-label="Close">×</button>`;
      turnstile(card.querySelector('.auth-ts'));
    }
    card.querySelector('input')?.focus();

    card.addEventListener('click', async e => {
      const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
      e.preventDefault();
      if (a === 'close') closeDialog();
      else if (a.startsWith('m-')) openDialog(a.slice(2));
      else if (a === 'profile') { closeDialog(); location.hash = '#/me'; }
      else if (a === 'sync') { await syncNow(true); }
      else if (a === 'out') { await sb.auth.signOut(); closeDialog(); toast('Signed out. Your ratings stay on this device.'); }
      else if (a === 'google') { const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } }); if (error) msg(error.message); }
      else if (a === 'del') {
        if (!confirm('Delete your account and all cloud data? This cannot be undone.')) return;
        const { error } = await sb.rpc('delete_my_account'); if (error) { msg(error.message); return; }
        await sb.auth.signOut().catch(() => {}); meta = { synced: {} }; saveMeta(); closeDialog(); toast('Account deleted. Ratings on this device are kept.');
      }
    });
    card.querySelector('form')?.addEventListener('submit', async e => {
      e.preventDefault();
      const f = new FormData(e.target), email = (f.get('email') || '').toString().trim(), pw = (f.get('pw') || '').toString(), btn = e.target.querySelector('.auth-go');
      if (cfg.turnstileSiteKey && mode !== 'newpass' && !tsToken) { msg('Please wait for the human check to finish, then try again.'); return; }
      const captchaToken = tsToken || undefined, back = location.origin + location.pathname;
      btn.disabled = true; msg('');
      try {
        let r;
        if (mode === 'signin') r = await sb.auth.signInWithPassword({ email, password: pw, options: { captchaToken } });
        else if (mode === 'signup') r = await sb.auth.signUp({ email, password: pw, options: { captchaToken, emailRedirectTo: back } });
        else if (mode === 'reset') r = await sb.auth.resetPasswordForEmail(email, { captchaToken, redirectTo: back });
        else r = await sb.auth.updateUser({ password: pw });
        if (r.error) { msg(r.error.message); resetTs(); return; }
        if (mode === 'signup' && !r.data?.session) { card.innerHTML = '<h2>Check your email</h2><p class="muted">We sent a confirmation link. Open it, then come back and sign in.</p><button class="auth-go" data-a="close">Done</button>'; }
        else if (mode === 'reset') { card.innerHTML = '<h2>Check your email</h2><p class="muted">If that address has an account, a reset link is on its way.</p><button class="auth-go" data-a="close">Done</button>'; }
        else { if (mode === 'newpass') { recovering = false; toast('Password updated'); } closeDialog(); }
      } catch { msg('Network problem. Please try again.'); resetTs(); } finally { btn.disabled = false; }
    });
  }

  // Hand the (lazy) client and the signed-in user to people.js.
  root.MRAuth = { client: () => client().then(() => sb), user: () => user, signIn: () => openDialog('signin'), onChange: fn => { listeners.push(fn); } };
  draw();
  // Restore the session early if there is one (or we are returning from Google / an email link); otherwise stay lazy.
  const hasSession = Object.keys(localStorage).some(k => /^sb-.*-auth-token/.test(k)) || /[?&](code|error_description)=/.test(location.search);
  if (hasSession) client().catch(() => {});
})(typeof window !== 'undefined' ? window : globalThis);
