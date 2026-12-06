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
  assert.ok(back.items[0].img.endsWith('/100x100bb.jpg')); assert.equal(back.items[1].img, ''); // a link can never make the viewer's browser fetch someone else's URL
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

test('hidden albums and notes survive backup merge and legacy migration', () => {
  const mine = { 7: { name: 'A', tiers: { albums: {}, songs: { S: ['s:x'] } } } };
  const incoming = { 7: { tiers: { songs: {} }, hidden: { 'a:foo': { n: 'Foo', a: 'A' }, bad: { n: 'x' } }, notes: { 'a:foo': '  Great  ', 'a:bar': 5 } } };
  const m = MR.mergeStores(mine, incoming);
  assert.deepEqual(Object.keys(m[7].hidden), ['a:foo']); assert.equal(m[7].notes['a:foo'], 'Great'); assert.equal(m[7].notes['a:bar'], undefined);
  const store = { _prefs: { hidden: { '9|abbey road': { n: 'Abbey Road', a: 'Beatles' }, 'junk': {} } } };
  assert.ok(MR.migrateHidden(store)); assert.equal(store._prefs.hidden, undefined);
  assert.ok(MR.isHiddenIn(store, '9', 'abbey road')); assert.ok(!MR.isHiddenIn(store, '9', 'let it be'));
  assert.equal(MR.cleanNote('x'.repeat(900)).length, MR.NOTE_MAX); assert.equal(MR.cleanNote(null), '');
  assert.equal(MR.makeBackup(m).data[7].notes['a:foo'], 'Great');
});

test('taste match compares only shared albums', () => {
  const mine = [{ artist: 'Radiohead', name: 'OK Computer', tier: 'S' }, { artist: 'Radiohead', name: 'Kid A', tier: 'A' }, { artist: 'Drake', name: 'Views', tier: 'F' }];
  const theirs = [{ artist: 'radiohead', name: 'OK Computer (Deluxe)', tier: 'S' }, { artist: 'Radiohead', name: 'Kid A', tier: 'C' }, { artist: 'Drake', name: 'Views', tier: 'S' }, { artist: 'Other', name: 'Nope', tier: 'S' }];
  const m = MR.tasteMatch(mine, theirs);
  assert.equal(m.shared.length, 3); assert.equal(m.agree.length, 1); assert.equal(m.differ[0].name, 'Views');
  assert.equal(m.score, Math.round(100 * (1 - (0 + 2 + 5) / 15)));
  assert.equal(MR.tasteMatch(mine, [{ artist: 'Z', name: 'Z', tier: 'S' }]).score, null);
});

test('published profile data: packing, strict cleaning, handles', () => {
  const items = [{ artist: 'A', name: 'B', tier: 'S', img: 'https://is3-ssl.mzstatic.com/image/thumb/Music1/v4/aa/f.jpg/100x100bb.jpg', key: 'a:b', artistId: 1 },
    { artist: 'A', name: 'C', tier: 'Q', img: '', key: 'a:c' }];
  const pub = MR.packPublished(items, x => x.key === 'a:b' ? 'my note' : '');
  assert.equal(pub.length, 1); assert.equal(pub[0].x, 'my note'); assert.ok(!MR.packPublished(items, null)[0].x);
  const back = MR.cleanPublished([...pub, { a: 1, n: 'x', t: 'S' }, { a: 'e', n: 'v', t: 'S', i: '../../evil', x: '<img src=x onerror=alert(1)>' }, null, 'str']);
  assert.equal(back.length, 2); assert.ok(back[0].img.startsWith('https://is1-ssl.mzstatic.com/image/thumb/Music1/'));
  assert.equal(back[1].img, ''); assert.equal(back[1].note, '<img src=x onerror=alert(1)>'); // kept as text; the UI escapes it
  assert.deepEqual(MR.cleanPublished('nope'), []);
  assert.equal(MR.validHandle(' @Vinyl_Dad '), 'vinyl_dad'); assert.equal(MR.validHandle('ab'), null); assert.equal(MR.validHandle('admin'), null); assert.equal(MR.validHandle('a b c'), null);
});
