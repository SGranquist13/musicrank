const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../sync.js');

const st = (songs = {}, albums = {}) => ({ name: 'A', art: '', tiers: {
  albums: { S: [], A: [], B: [], C: [], D: [], F: [], ...albums }, songs: { S: [], A: [], B: [], C: [], D: [], F: [], ...songs } } });

test('hash ignores object key order (jsonb reorders keys)', () => {
  assert.equal(S.hash({ a: 1, b: { c: 2, d: 3 } }), S.hash({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(S.hash({ a: [1, 2] }), S.hash({ a: [2, 1] }));
});

test('cleanState keeps the app shape and drops junk', () => {
  assert.equal(S.cleanState(null), null);
  assert.equal(S.cleanState({ tiers: 'x' }), null);
  const c = S.cleanState({ name: 'X', art: 'javascript:alert(1)', evil: 1, tiers: { songs: { S: ['a', 5, { x: 1 }], Z: ['q'] } } });
  assert.equal(c.art, ''); assert.equal(c.evil, undefined);
  assert.deepEqual(c.tiers.songs.S, ['a', '5']); assert.equal(c.tiers.songs.Z, undefined);
  assert.deepEqual(c.tiers.albums.A, []);
});

test('syncable skips empty artists, prefs and demo data', () => {
  const store = { _prefs: {}, 1: st({ S: ['a'] }), 2: st(), 3: st({ A: ['b'] }) };
  assert.deepEqual(Object.keys(S.syncable(store, ['3'])), ['1']);
});

test('dirtyIds flags new and changed artists only', () => {
  const store = { 1: st({ S: ['a'] }), 2: st({ S: ['b'] }) };
  const synced = { 1: S.hash(store[1]) };
  assert.deepEqual(S.dirtyIds(store, synced), ['2']);
  store[1].tiers.songs.A.push('z');
  assert.deepEqual(S.dirtyIds(store, synced).sort(), ['1', '2']);
});

test('reconcile: unseen artist is taken from the server', () => {
  const r = S.reconcile({}, {}, [{ artist_id: '9', data: st({ S: ['a'] }) }]);
  assert.deepEqual(r.apply['9'].tiers.songs.S, ['a']); assert.equal(r.synced['9'], S.hash(r.apply['9']));
});

test('reconcile: untouched local copy is replaced by the newer remote one (a regrade propagates)', () => {
  const local = st({ S: ['a'] }), synced = { 1: S.hash(local) };
  const remote = st({ B: ['a'] });
  const r = S.reconcile({ 1: local }, synced, [{ artist_id: '1', data: remote }]);
  assert.deepEqual(r.apply['1'].tiers.songs.B, ['a']); assert.deepEqual(r.apply['1'].tiers.songs.S, []);
});

test('reconcile: both sides changed, merge keeps every rating and local wins a clash', () => {
  const local = st({ S: ['a'], A: ['mine'] }), synced = { 1: 'old' };
  const remote = st({ B: ['a'], C: ['theirs'] });
  const r = S.reconcile({ 1: local }, synced, [{ artist_id: '1', data: remote }]);
  const m = r.apply['1'].tiers.songs;
  assert.deepEqual(m.S, ['a']); assert.deepEqual(m.B, []); assert.deepEqual(m.A, ['mine']); assert.deepEqual(m.C, ['theirs']);
  assert.equal(r.synced['1'], undefined); // stays dirty so it is pushed back
});

test('reconcile: identical copies are a no-op and server junk is ignored', () => {
  const a = st({ S: ['a'] });
  const r = S.reconcile({ 1: a }, {}, [{ artist_id: '1', data: JSON.parse(JSON.stringify(a)) }, { artist_id: '2', data: 'nope' }, { artist_id: '_prefs', data: a }]);
  assert.deepEqual(r.apply, {}); assert.equal(r.synced['1'], S.hash(a));
});

test('reconcile never touches demo artists', () => {
  const r = S.reconcile({}, {}, [{ artist_id: '5', data: st({ S: ['a'] }) }], ['5']);
  assert.deepEqual(r.apply, {});
});

test('hidden albums and notes sync, merge and are sanitized', () => {
  const local = { ...st(), hidden: { 'a:x': { n: 'X', a: 'A' } } };
  assert.ok(S.hasRatings({ ...st(), notes: { 'a:x': 'hi' } }));
  const c = S.cleanState({ ...st(), hidden: { 'a:y': { n: 'Y', a: 'A', evil: 1 }, nope: { n: 1 } }, notes: { 'a:y': 'ok', 'a:z': 7, bad: 'x' } });
  assert.deepEqual(c.hidden, { 'a:y': { n: 'Y', a: 'A' } }); assert.deepEqual(c.notes, { 'a:y': 'ok' });
  const m = S.mergeArtist(local, c);
  assert.deepEqual(Object.keys(m.hidden).sort(), ['a:x', 'a:y']); assert.equal(m.notes['a:y'], 'ok');
});
