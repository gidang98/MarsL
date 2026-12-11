'use strict';
// The Room: the pieces, how they are earned and the layout check.
// Pure functions with no database and no server, so they can be tested on their own.
// server.js stores and serves them; client/game-page.js draws them (the art is drawn in code there).
// Pieces are cosmetic only. Nothing here changes production, storage, defence or speed.

const GRID = { cols: 12, rows: 12, slots: 8, max: 40 }; // an isometric floor; hangings: 4 places on each of the two walls

// cat: floor | wall | window (cover a whole surface), small and large (stand on the floor), hanging (hangs on the wall).
// w x h are floor cells (a large piece may be turned). free: every player owns it from the start.
const PIECES = [
  { id: 'floor-clay', cat: 'floor', name: 'Clay floor', free: true },
  { id: 'floor-dust', cat: 'floor', name: 'Dust floor' },
  { id: 'floor-slate', cat: 'floor', name: 'Slate floor' },
  { id: 'floor-moss', cat: 'floor', name: 'Moss floor' },
  { id: 'floor-brick', cat: 'floor', name: 'Brick floor' },
  { id: 'floor-ice', cat: 'floor', name: 'Ice floor' },
  { id: 'floor-night', cat: 'floor', name: 'Night floor' },
  { id: 'wall-sand', cat: 'wall', name: 'Sand wall', free: true },
  { id: 'wall-rust', cat: 'wall', name: 'Rust wall' },
  { id: 'wall-dusk', cat: 'wall', name: 'Dusk wall' },
  { id: 'wall-mint', cat: 'wall', name: 'Mint wall' },
  { id: 'wall-ocean', cat: 'wall', name: 'Ocean wall' },
  { id: 'wall-plum', cat: 'wall', name: 'Plum wall' },
  { id: 'wall-stone', cat: 'wall', name: 'Stone wall' },
  { id: 'window-dawn', cat: 'window', name: 'Dawn view', free: true },
  { id: 'window-night', cat: 'window', name: 'Night view' },
  { id: 'window-dusk', cat: 'window', name: 'Dusk view' },
  { id: 'window-snow', cat: 'window', name: 'Snow view' },
  { id: 'fern', cat: 'small', name: 'Fern' },
  { id: 'cactus', cat: 'small', name: 'Cactus' },
  { id: 'lamp-round', cat: 'small', name: 'Round lamp' },
  { id: 'lamp-tall', cat: 'small', name: 'Tall lamp' },
  { id: 'stool', cat: 'small', name: 'Stool' },
  { id: 'crate', cat: 'small', name: 'Supply crate' },
  { id: 'rock', cat: 'small', name: 'Moon rock' },
  { id: 'globe', cat: 'small', name: 'Little globe' },
  { id: 'palm', cat: 'small', name: 'Palm' },
  { id: 'candle', cat: 'small', name: 'Candle' },
  { id: 'books', cat: 'small', name: 'Book stack' },
  { id: 'vase', cat: 'small', name: 'Vase' },
  { id: 'radio', cat: 'small', name: 'Radio' },
  { id: 'basket', cat: 'small', name: 'Basket' },
  { id: 'anvil', cat: 'small', name: 'Anvil' },
  { id: 'lantern', cat: 'small', name: 'Lantern' },
  { id: 'table', cat: 'large', name: 'Table', w: 2, h: 1 },
  { id: 'sofa', cat: 'large', name: 'Sofa', w: 2, h: 1 },
  { id: 'fountain', cat: 'large', name: 'Fountain', w: 2, h: 2 },
  { id: 'bed', cat: 'large', name: 'Bed', w: 2, h: 1 },
  { id: 'bookshelf', cat: 'large', name: 'Bookshelf', w: 2, h: 1 },
  { id: 'workbench', cat: 'large', name: 'Workbench', w: 2, h: 1 },
  { id: 'aquarium', cat: 'large', name: 'Aquarium', w: 2, h: 1 },
  { id: 'planter', cat: 'large', name: 'Planter', w: 2, h: 1 },
  { id: 'banner', cat: 'hanging', name: 'Banner' },
  { id: 'frame', cat: 'hanging', name: 'Picture' },
  { id: 'chart', cat: 'hanging', name: 'Star chart' },
  { id: 'clock', cat: 'hanging', name: 'Wall clock' },
  { id: 'wallmap', cat: 'hanging', name: 'Wall map' },
  { id: 'garland', cat: 'hanging', name: 'Garland' },
];
const BY_ID = {};
for (const p of PIECES) BY_ID[p.id] = p;

// What earns the next piece of a category. Every source is a peaceful part of the game that already exists.
// each: every time; every: when n is a multiple of it (the streak, which starts again);
// at: the counts that earn one piece each. A counted source catches up: a player with more pieces due than owned
// gets the next one, so a longer list never skips players who are already ahead.
const SOURCES = {
  milestone: { cat: 'floor', each: true },
  daily: { cat: 'wall', every: 7 }, // the day-7 box of a supply streak
  badge: { cat: 'window', each: true },
  crate: { cat: 'small', at: [1, 3, 6, 10, 15, 25, 40, 60, 85, 115, 150, 200, 260, 330, 420, 520] },
  trade: { cat: 'large', at: [1, 5, 15, 30, 50, 80, 120, 170] },
  quest: { cat: 'hanging', at: [1, 5, 10, 20, 40, 70] },
};
const SOURCE_OF_CAT = {};
for (const k of Object.keys(SOURCES)) SOURCE_OF_CAT[SOURCES[k].cat] = k;

const DEFAULT_LAYOUT = { floor: 'floor-clay', wall: 'wall-sand', window: 'window-dawn', items: [], hangings: [] };

function freshLayout() {
  return { floor: DEFAULT_LAYOUT.floor, wall: DEFAULT_LAYOUT.wall, window: DEFAULT_LAYOUT.window, items: [], hangings: [] };
}

// the id of the piece a player earns now, or null (not a moment that earns one, or nothing is due or left)
function pieceFor(source, n, owned) {
  const rule = SOURCES[source];
  if (!rule) return null;
  const list = PIECES.filter((p) => p.cat === rule.cat && !p.free);
  let due = 0;
  if (rule.each) due = list.length;
  else if (rule.every) due = n > 0 && n % rule.every === 0 ? list.length : 0;
  else if (rule.at) due = rule.at.filter((t) => n >= t).length;
  const have = list.filter((p) => owned.has(p.id)).length;
  if (have >= due) return null;
  for (const p of list) if (!owned.has(p.id)) return p.id;
  return null;
}

// rows: [{ piece, seen }] from the database. The list the Room page needs: every piece, whether it is owned, whether it is new.
function catalogue(rows) {
  const have = {};
  for (const r of rows || []) have[r.piece] = r;
  return PIECES.map((p) => {
    const row = have[p.id];
    const out = { id: p.id, cat: p.cat, name: p.name, own: !!(p.free || row), src: SOURCE_OF_CAT[p.cat] };
    if (p.w) { out.w = p.w; out.h = p.h; }
    if (row && !row.seen) out.fresh = 1;
    return out;
  });
}

function ownedWithFree(owned) {
  const all = new Set(owned || []);
  for (const p of PIECES) if (p.free) all.add(p.id);
  return all;
}

// a saved layout (JSON text) or the default
function parseLayout(text) {
  if (!text) return freshLayout();
  try {
    const r = checkLayout(JSON.parse(text), null);
    return r.ok ? r.layout : freshLayout();
  } catch (e) { return freshLayout(); }
}

function whole(n) { return typeof n === 'number' && isFinite(n) && Math.floor(n) === n; }

// Checks a whole layout. owned: a Set of piece ids the player has (null = do not check ownership, for reading what is stored).
// Returns { ok: true, layout } with a clean copy, or { ok: false, error }. Anything wrong rejects the whole layout.
function checkLayout(input, owned) {
  if (!input || typeof input !== 'object') return { ok: false, error: 'No layout' };
  const have = owned ? ownedWithFree(owned) : null;
  const out = freshLayout();
  const surface = (key) => {
    const id = input[key];
    if (id === undefined || id === null || id === '') return null;
    const p = typeof id === 'string' ? BY_ID[id] : null;
    if (!p || p.cat !== key) return 'Unknown piece';
    if (have && !have.has(id)) return 'That piece is not yours yet';
    out[key] = id;
    return null;
  };
  for (const key of ['floor', 'wall', 'window']) {
    const err = surface(key);
    if (err) return { ok: false, error: err };
  }
  const used = new Set();
  const cells = new Set();
  const items = input.items === undefined ? [] : input.items;
  if (!Array.isArray(items) || items.length > GRID.max) return { ok: false, error: 'Too many pieces' };
  for (const it of items) {
    if (!it || typeof it !== 'object') return { ok: false, error: 'Unknown piece' };
    const p = typeof it.id === 'string' ? BY_ID[it.id] : null;
    if (!p || (p.cat !== 'small' && p.cat !== 'large')) return { ok: false, error: 'Unknown piece' };
    if (have && !have.has(p.id)) return { ok: false, error: 'That piece is not yours yet' };
    if (used.has(p.id)) return { ok: false, error: 'Each piece can be placed once' };
    used.add(p.id);
    const turn = it.r === 1 ? 1 : 0;
    if (it.r !== undefined && it.r !== 0 && it.r !== 1) return { ok: false, error: 'Bad turn' };
    if (!whole(it.x) || !whole(it.y)) return { ok: false, error: 'Bad place' };
    const w0 = p.w || 1, h0 = p.h || 1;
    const w = turn ? h0 : w0, h = turn ? w0 : h0;
    if (it.x < 0 || it.y < 0 || it.x + w > GRID.cols || it.y + h > GRID.rows) return { ok: false, error: 'A piece does not fit there' };
    for (let dx = 0; dx < w; dx++) for (let dy = 0; dy < h; dy++) {
      const key = (it.x + dx) + '|' + (it.y + dy);
      if (cells.has(key)) return { ok: false, error: 'Two pieces cannot share a cell' };
      cells.add(key);
    }
    out.items.push({ id: p.id, x: it.x, y: it.y, r: turn && w0 !== h0 ? 1 : 0 });
  }
  const hangs = input.hangings === undefined ? [] : input.hangings;
  if (!Array.isArray(hangs) || hangs.length > GRID.slots) return { ok: false, error: 'Too many pieces' };
  const slots = new Set();
  for (const hg of hangs) {
    if (!hg || typeof hg !== 'object') return { ok: false, error: 'Unknown piece' };
    const p = typeof hg.id === 'string' ? BY_ID[hg.id] : null;
    if (!p || p.cat !== 'hanging') return { ok: false, error: 'Unknown piece' };
    if (have && !have.has(p.id)) return { ok: false, error: 'That piece is not yours yet' };
    if (used.has(p.id)) return { ok: false, error: 'Each piece can be placed once' };
    used.add(p.id);
    if (!whole(hg.slot) || hg.slot < 0 || hg.slot >= GRID.slots) return { ok: false, error: 'Bad place' };
    if (slots.has(hg.slot)) return { ok: false, error: 'Two pieces cannot share a spot' };
    slots.add(hg.slot);
    out.hangings.push({ id: p.id, slot: hg.slot });
  }
  return { ok: true, layout: out };
}

module.exports = { GRID, PIECES, SOURCES, SOURCE_OF_CAT, DEFAULT_LAYOUT, freshLayout, pieceFor, catalogue, parseLayout, checkLayout, ownedWithFree };
