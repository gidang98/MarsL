// The Room: pieces, earning rules and layout check (lib/room.js)
const { test, describe } = require('node:test');
const assert = require('node:assert');
const room = require('../lib/room');

const ALL = new Set(room.PIECES.map((p) => p.id));

describe('room catalogue', () => {
  test('piece ids are unique and every category has a source', () => {
    assert.strictEqual(new Set(room.PIECES.map((p) => p.id)).size, room.PIECES.length);
    for (const p of room.PIECES) assert.ok(room.SOURCE_OF_CAT[p.cat], 'no source for ' + p.cat);
  });
  test('the room is an isometric 12 x 12 floor with 4 hanging places on each of two walls', () => {
    assert.deepStrictEqual([room.GRID.cols, room.GRID.rows, room.GRID.slots], [12, 12, 8]);
  });
  test('a layout saved on the first 8 x 6 floor stays valid', () => {
    const old = { floor: 'floor-clay', wall: 'wall-sand', window: 'window-dawn', items: [{ id: 'table', x: 6, y: 5, r: 0 }, { id: 'fern', x: 0, y: 0, r: 0 }], hangings: [{ id: 'banner', slot: 5 }] };
    assert.ok(room.checkLayout(old, new Set(['table', 'fern', 'banner'])).ok);
  });
  test('48 pieces, and a counted source has exactly one step per piece it can give', () => {
    assert.strictEqual(room.PIECES.length, 48);
    for (const [k, v] of Object.entries(room.SOURCES)) {
      if (!v.at) continue;
      const n = room.PIECES.filter((p) => p.cat === v.cat && !p.free).length;
      assert.strictEqual(v.at.length, n, k);
      assert.deepStrictEqual(v.at.slice().sort((a, b) => a - b), v.at, k + ' steps rise');
    }
  });
  test('catalogue marks free, owned and new pieces', () => {
    const list = room.catalogue([{ piece: 'fern', seen: 0 }, { piece: 'cactus', seen: 1 }]);
    const by = (id) => list.find((p) => p.id === id);
    assert.strictEqual(by('floor-clay').own, true);
    assert.strictEqual(by('fern').own, true);
    assert.strictEqual(by('fern').fresh, 1);
    assert.strictEqual(by('cactus').fresh, undefined);
    assert.strictEqual(by('sofa').own, false);
    assert.strictEqual(by('sofa').w, 2);
  });
});

describe('room earning rules', () => {
  test('a milestone grants the next unowned floor, never a free one', () => {
    assert.strictEqual(room.pieceFor('milestone', 1, new Set()), 'floor-dust');
    assert.strictEqual(room.pieceFor('milestone', 2, new Set(['floor-dust'])), 'floor-slate');
  });
  test('nothing is granted when the category is complete', () => {
    assert.strictEqual(room.pieceFor('milestone', 9, new Set(['floor-dust', 'floor-slate', 'floor-moss', 'floor-brick', 'floor-ice', 'floor-night'])), null);
  });
  test('daily supply only on every 7th streak day', () => {
    assert.strictEqual(room.pieceFor('daily', 6, new Set()), null);
    assert.strictEqual(room.pieceFor('daily', 7, new Set()), 'wall-rust');
    assert.strictEqual(room.pieceFor('daily', 14, new Set(['wall-rust'])), 'wall-dusk');
    assert.strictEqual(room.pieceFor('daily', 0, new Set()), null);
  });
  test('counted sources grant at their steps only', () => {
    assert.strictEqual(room.pieceFor('crate', 1, new Set()), 'fern');
    assert.strictEqual(room.pieceFor('crate', 2, new Set(['fern'])), null);
    assert.strictEqual(room.pieceFor('trade', 5, new Set(['table'])), 'sofa');
    assert.strictEqual(room.pieceFor('quest', 10, new Set(['banner'])), 'frame');
    assert.strictEqual(room.pieceFor('badge', 1, new Set()), 'window-night');
  });
  test('a counted source catches up one piece at a time and never gives more than is due', () => {
    // far ahead with nothing owned: the first piece, then the next, one per action
    assert.strictEqual(room.pieceFor('crate', 100, new Set()), 'fern');
    assert.strictEqual(room.pieceFor('crate', 100, new Set(['fern'])), 'cactus');
    // everything due is owned
    const nine = new Set(['fern', 'cactus', 'lamp-round', 'lamp-tall', 'stool', 'crate', 'rock', 'globe', 'palm']);
    assert.strictEqual(room.pieceFor('crate', 85, nine), null);
    assert.strictEqual(room.pieceFor('crate', 115, nine), 'candle');
    // the new pieces come after the old ones, so nobody who finished the first set loses a step
    const first = new Set(['fern', 'cactus', 'lamp-round', 'lamp-tall', 'stool', 'crate', 'rock', 'globe']);
    assert.strictEqual(room.pieceFor('crate', 60, first), null);
    assert.strictEqual(room.pieceFor('crate', 85, first), 'palm');
  });
  test('every piece of a source can be reached', () => {
    for (const [src, rule] of Object.entries(room.SOURCES)) {
      const owned = new Set();
      for (let i = 0; i < 1000; i++) {
        const id = room.pieceFor(src, rule.at ? rule.at[rule.at.length - 1] : rule.every ? rule.every * 100 : 1, owned);
        if (!id) break;
        assert.ok(!owned.has(id));
        owned.add(id);
      }
      assert.strictEqual(owned.size, room.PIECES.filter((p) => p.cat === rule.cat && !p.free).length, src);
    }
  });
  test('unknown source grants nothing', () => {
    assert.strictEqual(room.pieceFor('nope', 1, new Set()), null);
  });
});

describe('room layout check', () => {
  const good = { floor: 'floor-dust', wall: 'wall-sand', window: 'window-night',
    items: [{ id: 'fern', x: 0, y: 0, r: 0 }, { id: 'table', x: 2, y: 1, r: 1 }, { id: 'fountain', x: 5, y: 3, r: 0 }],
    hangings: [{ id: 'banner', slot: 0 }, { id: 'frame', slot: 5 }] };
  test('accepts a valid layout and returns a clean copy', () => {
    const r = room.checkLayout(good, ALL);
    assert.ok(r.ok, r.error);
    assert.strictEqual(r.layout.items.length, 3);
    assert.notStrictEqual(r.layout, good);
  });
  test('rejects pieces the player does not own', () => {
    const r = room.checkLayout(good, new Set(['fern']));
    assert.strictEqual(r.ok, false);
  });
  test('free pieces need no ownership', () => {
    assert.ok(room.checkLayout({ floor: 'floor-clay', wall: 'wall-sand', window: 'window-dawn' }, new Set()).ok);
  });
  test('rejects unknown ids, wrong categories and bad shapes', () => {
    assert.strictEqual(room.checkLayout(null, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ floor: 'nope' }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ floor: 'wall-rust' }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ items: [{ id: 'banner', x: 0, y: 0 }] }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ items: 'x' }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ items: [null] }, ALL).ok, false);
  });
  test('rejects cells outside the grid', () => {
    for (const [x, y] of [[-1, 0], [0, -1], [12, 0], [0, 12], [1.5, 0]]) {
      assert.strictEqual(room.checkLayout({ items: [{ id: 'fern', x, y }] }, ALL).ok, false, x + ',' + y);
    }
    assert.strictEqual(room.checkLayout({ items: [{ id: 'table', x: 11, y: 0, r: 0 }] }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ items: [{ id: 'table', x: 0, y: 11, r: 1 }] }, ALL).ok, false);
    assert.ok(room.checkLayout({ items: [{ id: 'table', x: 10, y: 11, r: 0 }] }, ALL).ok);
  });
  test('rejects overlap, including turned pieces', () => {
    const r = room.checkLayout({ items: [{ id: 'table', x: 0, y: 0, r: 0 }, { id: 'fern', x: 1, y: 0 }] }, ALL);
    assert.strictEqual(r.ok, false);
    const t = room.checkLayout({ items: [{ id: 'table', x: 0, y: 0, r: 1 }, { id: 'fern', x: 0, y: 1 }] }, ALL);
    assert.strictEqual(t.ok, false);
    assert.ok(room.checkLayout({ items: [{ id: 'table', x: 0, y: 0, r: 1 }, { id: 'fern', x: 1, y: 1 }] }, ALL).ok);
  });
  test('rejects a piece placed twice and bad turns', () => {
    assert.strictEqual(room.checkLayout({ items: [{ id: 'fern', x: 0, y: 0 }, { id: 'fern', x: 3, y: 3 }] }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ items: [{ id: 'fern', x: 0, y: 0, r: 2 }] }, ALL).ok, false);
  });
  test('hanging slots: range and uniqueness', () => {
    assert.strictEqual(room.checkLayout({ hangings: [{ id: 'banner', slot: 8 }] }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ hangings: [{ id: 'banner', slot: 1 }, { id: 'frame', slot: 1 }] }, ALL).ok, false);
    assert.strictEqual(room.checkLayout({ hangings: [{ id: 'fern', slot: 1 }] }, ALL).ok, false);
  });
  test('more than 40 pieces are rejected', () => {
    const items = [];
    for (let i = 0; i < 41; i++) items.push({ id: 'fern', x: 0, y: 0 });
    assert.strictEqual(room.checkLayout({ items }, ALL).ok, false);
  });
  test('stored text: bad JSON or a bad layout falls back to the default', () => {
    assert.deepStrictEqual(room.parseLayout('{nope'), room.freshLayout());
    assert.deepStrictEqual(room.parseLayout(''), room.freshLayout());
    assert.deepStrictEqual(room.parseLayout(JSON.stringify({ floor: 'zzz' })), room.freshLayout());
    assert.strictEqual(room.parseLayout(JSON.stringify(good)).items.length, 3);
  });
  test('a square piece keeps r at 0 whatever was sent', () => {
    const r = room.checkLayout({ items: [{ id: 'fern', x: 0, y: 0, r: 1 }] }, ALL);
    assert.ok(r.ok);
    assert.strictEqual(r.layout.items[0].r, 0);
  });
});
