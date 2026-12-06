// Loads app.js into a sandbox with just enough browser stubs to run under Node (no deps, no build).
// Returns the app's top-level functions plus the fake localStorage so tests can seed catalog data.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// A do-nothing DOM node: every property is another stub, every call returns a stub, assignments are kept.
function stub() {
  const own = {};
  const p = new Proxy(function () {}, {
    get: (_, k) => k in own ? own[k] : k === Symbol.toPrimitive ? () => '' : k === 'then' ? undefined : stub(),
    set: (_, k, v) => { own[k] = v; return true; },
    apply: () => stub(),
  });
  return p;
}

function loadApp(seed = {}) {
  const data = new Map(Object.entries(seed));
  const localStorage = {
    getItem: k => data.has(k) ? data.get(k) : null,
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: k => data.delete(k),
    clear: () => data.clear(),
  };
  Object.defineProperty(localStorage, 'keys', { value: () => [...data.keys()] });
  const document = stub();
  const ctx = {
    console, setTimeout, clearTimeout, URLSearchParams, localStorage, document,
    location: { hash: '' }, addEventListener() {}, scrollTo() {}, getSelection: () => null, history: { replaceState() {} }, matchMedia: () => ({ matches: false }),
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'features.js'), 'utf8'), ctx, { filename: 'features.js' }); // defines MR, which app.js uses
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), ctx, { filename: 'app.js' });
  // Top-level const/let live in the script's lexical scope, so read them back with a second script.
  const app = vm.runInContext(`({ TIERS, SCORE, scoreTier, artistState, tierOf, setTier, baseTitle, songKey, albumKey,
    kindOf, getDiscography, scopeOf, albumRating, rankAlbums, uniqueSongs, prefs, store })`, ctx);
  return { ...app, localStorage };
}

module.exports = { loadApp };
