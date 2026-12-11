// The Room: how it is wired into the page and the server (the rules themselves: tests/room.test.js)
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { splitLazy } = require('../lib/lazy-chunks');
const room = require('../lib/room');

const page = require('../client/game-page')({}, {});
const main = /<script>\n((?:if \(window\.__marslUp\)[^\n]*\n)?[\s\S]*?\/\*LZFILES\*\/\{\}[\s\S]*?)\n<\/script>\s*<\/body>/.exec(page);
const server = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');

describe('room page', () => {
  test('the room code is its own chunk and the start page stays small', () => {
    const out = splitLazy(main[1]);
    assert.ok(out.chunks.room, 'room chunk');
    for (const fn of ['roomSvg', 'roomArt', 'roomTap', 'roomLoad', 'roomSheet', 'roomTray', 'roomFloor', 'roomWall', 'roomBox']) {
      assert.ok(out.names.room.includes(fn), fn + ' belongs in the room chunk');
      assert.ok(!out.core.includes('\nfunction ' + fn + '('), fn + ' must not stay in the core');
    }
    assert.ok(out.core.includes('function viewRoomPage('), 'the core draws the page frame');
    assert.ok(!out.core.includes('room-css'), 'the room styles load with the chunk');
  });
  test('Room button, view and click branch exist', () => {
    assert.ok(main[1].includes('data-room="open"'));
    assert.ok(main[1].includes('room: 1 }'));
    assert.ok(main[1].includes('else if (view === "room") h += viewRoomPage(d);'));
    assert.ok(main[1].includes('"[data-room],'));
    assert.ok(main[1].includes('roomTap(attr("data-room"))'));
  });
  test('every piece and message has a translation in all 12 languages', () => {
    const texts = room.PIECES.map((p) => p.name).concat(['Room', 'Edit', 'Done', 'Turn', 'Put away', 'Floors', 'Walls', 'Views', 'Furniture', 'Hangings',
      "Doesn't fit there", 'Could not load the room. Try again.', 'Earned through milestones', 'Earned from the daily supply, a full week in a row',
      'Earned with new badges', 'Earned from meteor crates', 'Earned from caravan trades', 'Earned from quests']);
    for (const t of texts) {
      const m = new RegExp('\n"' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '": \\[((?:"[^"]*"(?:, )?){12})\\],').exec(main[1]);
      assert.ok(m, 'no 12-language entry for: ' + t);
    }
  });
  test('the code the page ships has no stray text for the player in English only', () => {
    const out = splitLazy(main[1]);
    assert.ok(!/Lorem|TODO|undefined/.test(out.chunks.room));
  });
});

describe('room server wiring', () => {
  test('routes, tables and the account erase list', () => {
    for (const s of ['app.get("/api/room"', 'app.post("/api/room"', 'app.post("/api/room/seen"', 'CREATE TABLE IF NOT EXISTS decor_owned',
      'CREATE TABLE IF NOT EXISTS decor_prog', 'CREATE TABLE IF NOT EXISTS room_layout', 'roomNew: roomNewCount(user.id)']) assert.ok(server.includes(s), s);
    assert.ok(/"sit_log", "decor_owned", "decor_prog", "room_layout"\]/.test(server), 'erased with the account');
  });
  test('every earning source is hooked once and cannot break the game', () => {
    for (const s of ['decorEarn(userId, "milestone", 1)', 'decorEarn(req.user.id, "daily"', 'decorEarn(userId, "badge", 1)', 'decorBump(att.userId, "crate")', 'decorBump(req.user.id, "trade")', 'decorBump(req.user.id, "quest")']) {
      assert.strictEqual(server.split(s).length - 1, 1, s);
    }
    const earn = /function decorEarn\([\s\S]*?\n}\n/.exec(server)[0];
    assert.ok(earn.includes('try {') && earn.includes('catch'), 'decorEarn is wrapped');
    const bump = /function decorBump\([\s\S]*?\n}\n/.exec(server)[0];
    assert.ok(bump.includes('try {') && bump.includes('catch'), 'decorBump is wrapped');
  });
  test('every source in the rules has a hook and a piece to earn', () => {
    for (const src of Object.keys(room.SOURCES)) assert.ok(room.PIECES.some((p) => p.cat === room.SOURCES[src].cat && !p.free), 'nothing to earn for ' + src);
    assert.ok(server.includes('const roomLib = require("./lib/room");'));
    assert.ok(fs.readFileSync(path.join(__dirname, '../scripts/build-release.js'), 'utf8').includes("lib', 'room.js'"), 'the release build inlines lib/room.js');
  });
  test('the pieces are decoration: the Room code never touches resources or the colony', () => {
    const block = /THE ROOM[\s\S]*?app\.post\("\/api\/room\/seen"[\s\S]*?\n}\);/.exec(server)[0];
    for (const bad of ['saveColony', 'refund(', 'withColony', 'colonies SET', 'UPDATE colonies']) assert.ok(!block.includes(bad), bad);
  });
});

describe('room client behaviour', () => {
  // runs the real chunk code with a small fake page around it
  function boot(owned) {
    const out = splitLazy(main[1]);
    const toasts = [], posts = [];
    const ctx = {
      console, JSON, Math, String, Array, Object,
      document: { getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } },
      esc: (t) => String(t), trStr: (t) => t, toast: (m) => toasts.push(m),
      view: 'room', data: { roomNew: 0 }, renderColony() {}, switchView() {},
      post: (url, body, after) => { posts.push([url, body]); after && after({ ok: true, layout: body.layout }); },
      fetch: () => Promise.resolve({ json: () => ({}) }),
    };
    ctx.window = ctx;
    const src = 'var roomSt = { data: null, edit: false, tab: "floor", pick: "", draft: null, zoom: 0 };\n' + out.chunks.room + '\nthis.roomSt = roomSt;';
    require('node:vm').runInNewContext(src, ctx);
    ctx.roomSt.data = { grid: { cols: room.GRID.cols, rows: room.GRID.rows }, pieces: room.catalogue([...owned].map((p) => ({ piece: p, seen: 1 }))), layout: room.freshLayout() };
    return { ctx, toasts, posts };
  }
  test('the empty room and the editor draw', () => {
    const { ctx } = boot([]);
    assert.ok(ctx.roomSheet().includes('<svg class="room-svg"'));
    ctx.roomTap('edit');
    const html = ctx.roomSheet();
    assert.ok(html.includes('data-room="cell:11:11"') && html.includes('data-room="slot:7"') && html.includes('data-room="done"'));
    for (const p of room.PIECES) assert.ok(ctx.roomPreview(p).includes('<svg'), p.id);
  });
  test('placing, turning, overlap, removing and saving', () => {
    const { ctx, toasts, posts } = boot(['table', 'fern', 'banner', 'floor-dust']);
    ctx.roomTap('edit');
    ctx.roomTap('tile:floor-dust');
    assert.strictEqual(ctx.roomSt.draft.floor, 'floor-dust');
    ctx.roomTap('tab:furn');
    ctx.roomTap('tile:table');
    ctx.roomTap('cell:11:11'); // does not fit as drawn: it is moved in
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.roomSt.draft.items)), [{ id: 'table', x: 10, y: 11, r: 0 }]);
    ctx.roomTap('turn');
    assert.strictEqual(ctx.roomSt.draft.items[0].r, 0, 'a turned table would leave the room'); // 2 tall in the last row
    assert.ok(toasts.length === 1);
    ctx.roomTap('cell:0:0');
    ctx.roomTap('turn');
    assert.strictEqual(ctx.roomSt.draft.items[0].r, 1);
    ctx.roomTap('tile:fern');
    ctx.roomTap('cell:0:1'); // under the turned table (0,0 and 0,1)
    assert.strictEqual(ctx.roomSt.draft.items.length, 1);
    ctx.roomTap('cell:3:3');
    assert.strictEqual(ctx.roomSt.draft.items.length, 2);
    ctx.roomTap('tile:banner');
    ctx.roomTap('slot:6');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.roomSt.draft.hangings)), [{ id: 'banner', slot: 6 }]);
    ctx.roomTap('tile:fern');
    ctx.roomTap('away');
    assert.strictEqual(ctx.roomSt.draft.items.length, 1);
    ctx.roomTap('done');
    assert.strictEqual(posts.length, 1);
    assert.ok(room.checkLayout(posts[0][1].layout, new Set(['table', 'fern', 'banner', 'floor-dust'])).ok, 'what the page sends passes the server check');
    assert.strictEqual(ctx.roomSt.edit, false);
  });
  test('a locked piece tells how to earn it and is not placed', () => {
    const { ctx, toasts } = boot([]);
    ctx.roomTap('edit');
    ctx.roomTap('tab:furn');
    ctx.roomTap('tile:sofa');
    assert.deepStrictEqual(toasts, ['Earned from caravan trades']);
    assert.strictEqual(ctx.roomSt.pick, '');
  });
  test('cancel throws the draft away', () => {
    const { ctx } = boot(['floor-dust']);
    ctx.roomTap('edit');
    ctx.roomTap('tile:floor-dust');
    ctx.roomTap('cancel');
    assert.strictEqual(ctx.roomSt.data.layout.floor, 'floor-clay');
  });
});

describe('room isometric drawing', () => {
  function boot() {
    const out = splitLazy(main[1]);
    const ctx = { console, JSON, Math, String, Array, Object, parseInt, document: { getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } },
      esc: (t) => String(t), trStr: (t) => t, toast() {}, view: 'room', data: {}, renderColony() {}, switchView() {}, post() {}, fetch: () => Promise.resolve({ json: () => ({}) }) };
    ctx.window = ctx;
    require('node:vm').runInNewContext('var roomSt = { data: null, edit: false, tab: "floor", pick: "", draft: null, zoom: 0 };\n' + out.chunks.room + '\nthis.roomSt = roomSt;', ctx);
    ctx.roomSt.data = { grid: { cols: 12, rows: 12 }, pieces: room.catalogue(room.PIECES.map((p) => ({ piece: p.id, seen: 1 }))), layout: room.freshLayout() };
    return ctx;
  }
  test('the projection puts cells where an isometric room expects them', () => {
    const c = boot();
    assert.strictEqual(c.roomPt(0, 0, 0), '0,0');
    assert.strictEqual(c.roomPt(1, 0, 0), '24,12');
    assert.strictEqual(c.roomPt(0, 1, 0), '-24,12');
    assert.strictEqual(c.roomPt(1, 1, 10), '0,14');
    const g = c.roomGeo(12);
    assert.strictEqual(g.vw, 596);
    assert.strictEqual(c.roomXY(g, 0, 0, 0), g.ox + ',' + g.oy);
  });
  test('every piece draws as blocks and stays inside its picture frame', () => {
    const c = boot();
    for (const p of room.PIECES.filter((q) => q.cat === 'small' || q.cat === 'large')) {
      const w = p.w || 1, d = p.h || 1, art = c.roomArt(p.id, w, d, 0);
      assert.ok(art.includes('<polygon') || art.includes('<circle'), p.id);
      assert.ok(!/NaN|undefined/.test(art), p.id + ' has a bad number');
      // nothing may be drawn outside the footprint's left/right corners
      for (const m of art.matchAll(/points="([^"]+)"/g)) for (const pt of m[1].split(' ')) {
        const [x, y] = pt.split(',').map(Number);
        assert.ok(x >= -d * 24 - 1 && x <= w * 24 + 1, p.id + ' leaves its footprint: ' + pt);
        assert.ok(y >= -70 && y <= (w + d) * 12 + 1, p.id + ' is out of range: ' + pt);
      }
    }
    assert.ok(c.roomArt('sofa', 2, 1, 0) !== c.roomArt('sofa', 1, 2, 1), 'a turned sofa looks different');
  });
  test('the room draws two walls, a floor slab and, when editing, every cell and all 8 places', () => {
    const c = boot();
    const svg = c.roomSvg(c.roomSt.data.layout, false);
    assert.ok(!svg.includes('data-room'), 'viewing has nothing to tap');
    assert.ok(!/NaN|undefined/.test(svg));
    c.roomSt.edit = true;
    c.roomSt.draft = JSON.parse(JSON.stringify(c.roomSt.data.layout));
    const ed = c.roomSvg(c.roomSt.draft, true);
    assert.strictEqual((ed.match(/data-room="cell:/g) || []).length, 144);
    assert.strictEqual((ed.match(/data-room="slot:/g) || []).length, 8);
  });
  test('zoom steps stay between the first and the last', () => {
    const c = boot();
    c.roomTap('zoom:out'); assert.strictEqual(c.roomSt.zoom, 0);
    c.roomTap('zoom:in'); c.roomTap('zoom:in'); c.roomTap('zoom:in');
    assert.strictEqual(c.roomSt.zoom, 2);
    assert.ok(c.roomSvg(c.roomSt.data.layout, false).includes('style="width:240%"'));
  });
  test('hangings land on the wall they belong to', () => {
    const c = boot();
    const L = { floor: 'floor-clay', wall: 'wall-sand', window: 'window-dawn', items: [], hangings: [{ id: 'banner', slot: 1 }, { id: 'frame', slot: 5 }] };
    const svg = c.roomSvg(L, false);
    assert.ok(svg.includes('translate(68,24) scale(-1,1)'), 'left wall, place 1');
    assert.ok(svg.includes('translate(108,24)'), 'right wall, place 5');
  });
});

describe('room art coverage', () => {
  test('every piece has its own drawing', () => {
    const out = splitLazy(main[1]);
    const ctx = { console, JSON, Math, String, Array, Object, parseInt, document: { getElementById: () => ({}), createElement: () => ({}), head: { appendChild() {} } },
      esc: (t) => String(t), trStr: (t) => t, toast() {}, view: 'room', data: {}, renderColony() {}, switchView() {}, post() {}, fetch: () => Promise.resolve({ json: () => ({}) }) };
    ctx.window = ctx;
    require('node:vm').runInNewContext('var roomSt = { data: null, edit: false, tab: "floor", pick: "", draft: null, zoom: 0 };\n' + out.chunks.room + '\nthis.roomSt = roomSt;', ctx);
    const seen = new Map();
    for (const p of room.PIECES) {
      let art;
      if (p.cat === 'small' || p.cat === 'large') {
        art = ctx.roomArt(p.id, p.w || 1, p.h || 1, 0);
        assert.ok((art.match(/<polygon|<path|<circle|<ellipse|<rect/g) || []).length > 3, p.id + ' draws only its shadow');
      } else if (p.cat === 'hanging') art = ctx.roomHang(p.id);
      else if (p.cat === 'window') art = ctx.roomWindow(p.id);
      else { art = ctx.roomPal(p.id).join(); if (p.id !== 'floor-clay') assert.notStrictEqual(art, ctx.roomPal('nope').join(), p.id + ' has no colours'); }
      if (seen.has(art)) assert.fail(p.id + ' looks the same as ' + seen.get(art));
      seen.set(art, p.id);
    }
  });
});
