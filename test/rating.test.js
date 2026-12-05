// Run with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./load-app.js');

// Values made inside the app's sandbox have their own Array/Object prototypes; compare as plain JSON.
const plain = x => JSON.parse(JSON.stringify(x));
const track = (trackName, extra = {}) => ({ trackName, trackId: Math.random(), discNumber: 1, trackNumber: 1, ...extra });
const album = (collectionName, extra = {}) => ({ collectionName, trackCount: 10, firstDate: '2000-01-01', ...extra });

function rate(app, st, tracks, tiers) {
  tracks.forEach((t, i) => tiers[i] && app.setTier(st, 'songs', app.songKey(t), tiers[i]));
}

test('scoreTier maps averages to the nearest tier, clamped to S..F', () => {
  const { scoreTier } = loadApp();
  assert.equal(scoreTier(null), null);
  assert.equal(scoreTier(6), 'S');
  assert.equal(scoreTier(5.6), 'S');
  assert.equal(scoreTier(5.4), 'A');
  assert.equal(scoreTier(4.5), 'B'); // a half rounds toward the lower tier
  assert.equal(scoreTier(1), 'F');
  assert.equal(scoreTier(9), 'S');
  assert.equal(scoreTier(-3), 'F');
});

test('album rating is the average of its rated songs', () => {
  const app = loadApp();
  const st = app.artistState('1');
  const a = album('Debut');
  const tracks = [track('One'), track('Two'), track('Three'), track('Four')];
  rate(app, st, tracks, ['S', 'A', 'B']); // 6, 5, 4 -> 5, fourth unrated

  const r = app.albumRating(st, a, tracks);
  assert.equal(r.avg, 5);
  assert.equal(r.auto, 'A');
  assert.equal(r.mine, null);
  assert.equal(r.final, 'A');
  assert.equal(r.value, 5);
  assert.equal(r.rated, 3);
  assert.equal(r.total, 4);
  assert.equal(r.done, false);

  rate(app, st, tracks, [null, null, null, 'F']); // 6+5+4+1 = 16 / 4 = 4
  const full = app.albumRating(st, a, tracks);
  assert.equal(full.avg, 4);
  assert.equal(full.auto, 'B');
  assert.equal(full.done, true);
});

test('an album with no rated songs has no rating', () => {
  const app = loadApp();
  const st = app.artistState('1');
  const r = app.albumRating(st, album('Debut', { trackCount: 12 }), undefined);
  assert.equal(r.avg, null);
  assert.equal(r.final, null);
  assert.equal(r.value, null);
  assert.equal(r.total, 12); // falls back to the catalog track count before tracks load
  assert.equal(r.done, false);
});

test('an album override wins over the song average and marks the album done', () => {
  const app = loadApp();
  const st = app.artistState('1');
  const a = album('Debut');
  const tracks = [track('One'), track('Two')];
  rate(app, st, tracks, ['F']);
  app.setTier(st, 'albums', app.albumKey(a), 'S');

  const r = app.albumRating(st, a, tracks);
  assert.equal(r.auto, 'F');
  assert.equal(r.mine, 'S');
  assert.equal(r.final, 'S');
  assert.equal(r.value, 6);
  assert.equal(r.done, true);

  app.setTier(st, 'albums', app.albumKey(a), null); // clearing the override falls back to auto
  assert.equal(app.albumRating(st, a, tracks).final, 'F');
});

test('song ratings carry across feat. credits and remaster suffixes', () => {
  const app = loadApp();
  const st = app.artistState('1');
  rate(app, st, [track('Song (feat. Someone)')], ['A']);
  const r = app.albumRating(st, album('Remastered'), [track('Song - 2011 Remaster'), track('Song [with Someone]')]);
  assert.equal(r.rated, 2);
  assert.equal(r.final, 'A');
});

test('album overrides are shared by standard and deluxe editions', () => {
  const app = loadApp();
  assert.equal(app.albumKey(album('Debut')), app.albumKey(album('Debut (Deluxe Edition)')));
  assert.equal(app.albumKey(album('Debut [Bonus Track Version]')), 'a:debut');
  assert.equal(app.albumKey({ collectionName: 'X', groupKey: 'grouped' }), 'a:grouped');
});

test('rankAlbums drops unrated albums and orders by value, then average, then date', () => {
  const app = loadApp();
  const st = app.artistState('1');
  const albums = ['First', 'Second', 'Third', 'Fourth', 'Unrated'].map((n, i) => album(n, { firstDate: `200${i}-01-01` }));
  const lists = albums.map(a => [track(a.collectionName + ' 1'), track(a.collectionName + ' 2')]);
  rate(app, st, lists[0], ['B', 'B']); // 4
  rate(app, st, lists[1], ['A', 'A']); // 5
  rate(app, st, lists[2], ['F', 'F']); // 1, but overridden to A
  app.setTier(st, 'albums', app.albumKey(albums[2]), 'A');
  rate(app, st, lists[3], ['A', 'A']); // 5, same as Second but released later

  const ranked = app.rankAlbums(st, albums, lists).map(r => r.a.collectionName);
  // Second and Fourth tie at 5 with avg 5 -> earlier release first; Third ties on value 5 but avg 1.
  assert.deepEqual(plain(ranked), ['Second', 'Fourth', 'Third', 'First']);
});

test('uniqueSongs keeps the first copy of each song across editions', () => {
  const app = loadApp();
  const out = app.uniqueSongs([[track('Hit'), track('Deep Cut')], [track('Hit (feat. Guest)'), track('Bonus')]]);
  assert.deepEqual(plain(out.map(t => t.trackName)), ['Hit', 'Deep Cut', 'Bonus']);
});

test('kindOf classifies releases by name and size', () => {
  const { kindOf } = loadApp();
  assert.equal(kindOf({ collectionName: 'Hit - Single', trackCount: 4 }), 'single');
  assert.equal(kindOf({ collectionName: 'Tiny', trackCount: 2 }), 'single');
  assert.equal(kindOf({ collectionName: 'Thing - EP', trackCount: 8 }), 'ep');
  assert.equal(kindOf({ collectionName: 'Short', trackCount: 5 }), 'ep');
  assert.equal(kindOf({ collectionName: 'Debut', trackCount: 11 }), 'album');
  assert.equal(kindOf({ collectionName: 'Live at the Hall', trackCount: 20 }), 'other');
  assert.equal(kindOf({ collectionName: 'Greatest Hits', trackCount: 18 }), 'other');
});

// ---------- discography: deluxe editions and singles ----------
const ARTIST = 42;
const coll = (collectionId, collectionName, trackCount, releaseDate) =>
  ({ wrapperType: 'collection', artistId: ARTIST, collectionId, collectionName, trackCount, releaseDate });
const CATALOG = [
  { wrapperType: 'artist', artistId: ARTIST, artistName: 'Test Artist' },
  coll(1, 'Debut', 10, '2001-01-01'),
  coll(2, 'Debut (Deluxe Edition)', 16, '2011-01-01'),
  coll(3, 'Lead Single - Single', 1, '2000-06-01'),
  coll(4, 'Side Thing - EP', 5, '2003-01-01'),
  coll(5, 'Second Album', 12, '2005-01-01'),
  coll(6, 'Second Album OKAYNOW', 24, '2017-01-01'), // reissue named after the original
  coll(7, 'Live in Somewhere', 20, '2006-01-01'),
  { ...coll(8, 'Someone Else Album', 12, '2007-01-01'), artistId: 99 },
];
function loadWithCatalog(results = CATALOG) {
  return loadApp({ ['musicrank:c1:raw' + ARTIST]: JSON.stringify({ t: Date.now(), d: { results } }) });
}

test('deluxe editions and reissues group with the original album', async () => {
  const app = loadWithCatalog();
  const d = await app.getDiscography(ARTIST);
  const albums = d.albums.map(a => [a.collectionName, a.kind, a.eds.length]);
  assert.deepEqual(plain(albums), [
    ['Lead Single - Single', 'single', 1],
    ['Debut', 'album', 2],
    ['Side Thing - EP', 'ep', 1],
    ['Second Album', 'album', 2],
    ['Live in Somewhere', 'other', 1],
  ]);
  assert.equal(d.all.length, 7); // the other artist's album is excluded
  const debut = d.albums[1];
  assert.equal(debut.firstDate, '2001-01-01');
  assert.equal(app.albumKey(debut), 'a:debut');
});

test('prefer-deluxe picks the largest edition, otherwise the standard one', async () => {
  const app = loadWithCatalog();
  const names = d => d.main.map(a => a.collectionName);
  assert.deepEqual(plain(names(await app.getDiscography(ARTIST))), ['Debut', 'Second Album']);
  app.prefs.deluxe = true;
  const dlx = await app.getDiscography(ARTIST);
  assert.deepEqual(plain(names(dlx)), ['Debut (Deluxe Edition)', 'Second Album OKAYNOW']);
  assert.equal(dlx.main[0].firstDate, '2001-01-01'); // still dated by the original release
  assert.equal(app.albumKey(dlx.main[0]), 'a:debut'); // so ratings carry over
});

test('singles and EPs are only in scope when the toggle is on, live releases never', async () => {
  const app = loadWithCatalog();
  const d = await app.getDiscography(ARTIST);
  const st = app.artistState(String(ARTIST));
  const names = list => plain(list.map(a => a.collectionName));
  assert.deepEqual(names(app.scopeOf(st, d)), ['Debut', 'Second Album']);
  st.withSingles = true;
  assert.deepEqual(names(app.scopeOf(st, d)), ['Lead Single - Single', 'Debut', 'Side Thing - EP', 'Second Album']);
});

test('an artist with no full albums falls back to all releases', async () => {
  const app = loadWithCatalog([CATALOG[0], coll(3, 'Lead Single - Single', 1, '2000-06-01'), coll(4, 'Side Thing - EP', 5, '2003-01-01')]);
  const d = await app.getDiscography(ARTIST);
  assert.deepEqual(plain(d.main.map(a => a.kind)), ['single', 'ep']);
});
