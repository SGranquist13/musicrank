const test = require('node:test');
const assert = require('node:assert/strict');
const MR = require('../features.js');

test('baseTitle collapses editions and reissues', () => {
  assert.equal(MR.baseTitle('Hollywood\'s Bleeding (Deluxe)'), MR.baseTitle("Hollywood's Bleeding"));
  assert.equal(MR.baseTitle('Divide - Deluxe Edition'), 'divide');
  assert.equal(MR.baseTitle('Abbey Road Remastered'), 'abbey road');
  assert.equal(MR.baseTitle('Thriller - 25th Anniversary Edition'), 'thriller');
  assert.equal(MR.baseTitle('Stoney - EP'), 'stoney');
  assert.equal(MR.baseTitle('Deluxe'), 'deluxe');
});

test('undo stack is LIFO and bounded', () => {
  const u = MR.createUndo(2); u.push(1); u.push(2); u.push(3);
  assert.equal(u.size, 2); assert.equal(u.pop(), 3); assert.equal(u.pop(), 2); assert.equal(u.pop(), undefined);
});

test('elo moves winner up, loser down, zero-sum', () => {
  const r = MR.newRatings(['a', 'b']); MR.applyResult(r, 'a', 'b');
  assert.ok(r.a > 1000 && r.b < 1000); assert.equal(Math.round(r.a + r.b), 2000);
  assert.deepEqual(MR.rankFrom(r), ['a', 'b']);
});

test('nextPair avoids repeats, prefers same tier and returns null when done', () => {
  const keys = ['a', 'b', 'c']; const r = MR.newRatings(keys); const asked = new Set();
  const tier = k => (k === 'a' || k === 'c' ? 'A' : 'B');
  assert.deepEqual(MR.nextPair(keys, asked, r, tier).sort(), ['a', 'c']);
  keys.forEach((x, i) => keys.slice(i + 1).forEach(y => asked.add(MR.pairKey(x, y))));
  assert.equal(MR.nextPair(keys, asked, r), null);
});

test('tiersFromRank spreads S..F in order', () => {
  const t = MR.tiersFromRank(20);
  assert.equal(t.length, 20); assert.equal(t[0], 'S'); assert.equal(t[19], 'F');
  const order = 'SABCDF'; for (let i = 1; i < t.length; i++) assert.ok(order.indexOf(t[i]) >= order.indexOf(t[i - 1]));
  assert.deepEqual(MR.tiersFromRank(1), ['S']);
});

test('backup excludes prefs and validates', () => {
  const store = { _prefs: { x: 1 }, 5: { name: 'A', tiers: { songs: { S: ['k'] } } } };
  const b = MR.makeBackup(store, new Date('2026-01-01'));
  assert.equal(b.data._prefs, undefined); assert.ok(b.data['5']);
  assert.equal(MR.validateBackup(b).ok, true);
  assert.equal(MR.validateBackup({}).ok, false);
  assert.equal(MR.validateBackup({ app: 'musicrank', data: { 1: 'x' } }).ok, false);
});

test('mergeStores keeps existing grades and adds new ones', () => {
  const base = { 1: { name: 'A', tiers: { songs: { S: ['x'] }, albums: {} } } };
  const inc = { 1: { name: 'A', tiers: { songs: { A: ['x', 'y'] } } }, 2: { name: 'B', tiers: { albums: { B: ['z'] } } } };
  const m = MR.mergeStores(base, inc);
  assert.deepEqual(m[1].tiers.songs.S, ['x']); assert.deepEqual(m[1].tiers.songs.A, ['y']); assert.deepEqual(m[2].tiers.albums.B, ['z']);
  assert.deepEqual(base[1].tiers.songs.A, undefined);
});

test('profile pack/unpack and base64url round-trip', () => {
  const items = [{ artist: 'Post Malone', name: 'Stoney', tier: 'A', img: 'https://is1-ssl.mzstatic.com/image/thumb/Music/abc/def.jpg/100x100bb.jpg' },
    { artist: 'Post Malone', name: 'Austin', tier: 'B', img: 'https://x/y.jpg' }];
  const enc = MR.toB64url(JSON.stringify(MR.packProfile(items, 'Mine')));
  assert.ok(!/[+/=]/.test(enc));
  const back = MR.unpackProfile(JSON.parse(MR.fromB64url(enc)));
  assert.equal(back.title, 'Mine'); assert.equal(back.items.length, 2);
  assert.ok(back.items[0].img.endsWith('/100x100bb.jpg')); assert.equal(back.items[1].img, 'https://x/y.jpg');
  assert.equal(MR.unpackProfile({ v: 2 }), null);
  assert.equal(MR.fromB64url(MR.toB64url('héllo ✓')), 'héllo ✓');
});

test('computeStats', () => {
  const store = { _prefs: {}, 1: { name: 'A', tiers: { songs: { S: ['1', '2', '3'], A: ['4', '5'] } } }, 2: { name: 'B', tiers: { songs: { F: ['9'] } } } };
  const items = [{ artist: 'A', year: '2016', tier: 'S' }, { artist: 'A', year: '2018', tier: 'A' }, { artist: 'B', year: '1999', tier: 'C' }];
  const s = MR.computeStats(store, items);
  assert.equal(s.totalSongs, 6); assert.equal(s.totalAlbums, 3); assert.equal(s.topArtists[0].name, 'A');
  assert.equal(s.bestDecade.decade, 2010); assert.equal(s.dist.albums.S, 1); assert.equal(s.favorite, 'S');
  assert.equal(s.bestArtists.length, 1);
});
