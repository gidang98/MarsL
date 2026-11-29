'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
const client = fs.readFileSync(path.join(__dirname, '../client/game-page.js'), 'utf8');
const MS = 300000;
const start = 100 * MS;
function section(text, from, to) {
  const a = text.indexOf(from), b = text.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, 'source anchors');
  return text.slice(a, b);
}
// Run the actual production function and route with a deterministic clock and a
// serialized roster store, so every request exercises the save/reload boundary.
function fixture(initial = {}, attack = 100) {
  let roster = JSON.parse(JSON.stringify(initial)), now = start, route, cash = 0;
  const context = vm.createContext({
    Date: { now: () => now },
    HUNT_MS: MS, HUNT_BACK_SLOTS: 48, HUNT_SLOTS: 5, HUNT_BAG: 15,
    HUNT_OFFLINE_SPAWN: 0.5, HUNT_AUTO: 2.5, HUNT_METER: 1000,
    HUNT_TAP_DPS: 0.008, HUNT_TAP_REACH_S: 150, HUNT_TAP_CD: 167, HUNT_TAP_BURST: 12,
    CREATURES: { frog: { name: 'Frog', rarity: 'common', cash: 1, tier: 0 } },
    heroOf: () => ({}), rosterOf: () => JSON.parse(JSON.stringify(roster)),
    huntAtk: () => attack, helperPower: () => 0, cmdPerk: () => 0, heroGearStats: () => ({ tap: 0 }),
    huntPrizeRarity: () => 0, huntPrizePick: () => 'frog', huntOpponent: () => 'frog',
    huntRng: () => 0.1, huntSpawnBonus: () => 0, creatureHp: () => 100,
    creatureSell: () => 300, huntBagUsed: hu => Object.values(hu.kills).reduce((a,b) => a+b, 0) - hu.slots.length,
    addCash: (_uid, n) => { cash += n; }, huntTapDmg: () => 10,
    db: { prepare: () => ({ run: json => { roster = JSON.parse(json); } }) },
    app: { post: (_url, _auth, fn) => { route = fn; } }, requireLogin: () => {}
  });
  vm.runInContext(section(source, 'function huntLegacyShadow(', '// Space-Cash from the creatures') +
    '\n' + section(source, 'app.post("/api/hunt",', 'function heroView('), context);
  return {
    sync(t) { now = t; return context.huntSync(1, t); },
    tap(t, encounter, n) {
      now = t;
      const result = { status: 200, body: null };
      const res = { status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
      route({ user: { id: 1 }, body: { action: 'tap', encounter, n } }, res);
      return result;
    },
    saved: () => JSON.parse(JSON.stringify(roster)),
    mutate: fn => fn(roster),
    cash: () => cash
  };
}

test('early automatic catch starts a full new window even for the same species', () => {
  const f = fixture();
  const first = f.sync(start);
  const win = f.sync(start + 120000);
  assert.equal(win.nextMs, MS);
  assert.equal(win.dmg, 0);
  assert.equal(win.key, first.key);
  assert.notEqual(win.encounter, first.encounter);
  assert.equal(f.saved().hunt.kills.frog, 1);
  assert.equal(f.saved().hunt.meter, 1);
  assert.equal(f.sync(start + 120000).encounter, win.encounter);
  assert.equal(f.saved().hunt.kills.frog, 1);
  assert.equal(f.sync(start + 121000).nextMs, MS - 1000);
  assert.ok(f.sync(start + 121000).dmg < 1);
});

test('finishing tap resets damage, not the global strike budget; stale batches cannot hit the next opponent', () => {
  const f = fixture({}, 1);
  const first = f.sync(start);
  const hit = f.tap(start, first.encounter, 10);
  assert.equal(hit.status, 200);
  assert.equal(hit.body.hits, 10);
  assert.notEqual(hit.body.encounter, first.encounter);
  const next = f.sync(start);
  assert.equal(next.nextMs, MS);
  assert.equal(next.dmg, 0);
  assert.equal(f.tap(start, first.encounter, 12).status, 409);
  const remaining = f.tap(start, next.encounter, 12);
  assert.equal(remaining.status, 200);
  assert.equal(remaining.body.hits, 2);
  assert.equal(f.tap(start, next.encounter, 1).status, 400);
  assert.equal(f.saved().hunt.kills.frog, 1);
  assert.equal(f.sync(start).dmg, 20);
  assert.equal(f.tap(start + 167, next.encounter, 1).body.hits, 1);
});

test('an expired or automatically won encounter rejects an old tap request', () => {
  const f = fixture();
  const first = f.sync(start);
  const result = f.tap(start + 120000, first.encounter, 12);
  assert.equal(result.status, 409);
  assert.equal(f.saved().hunt.kills.frog, 1);
  assert.equal(f.sync(start + 120000).dmg, 0);
  const g = fixture({}, 1);
  const expired = g.sync(start);
  assert.equal(g.tap(start + MS, expired.encounter, 1).status, 409);
  assert.equal(g.sync(start + MS).nextMs, MS);
});

test('legacy saved victory migrates without a second award; partial damage also survives migration', () => {
  const common = { lastSlot: 99, seenSlot: 100, tapAt: 0, meter: 3, kills: {}, log: [] };
  const f = fixture({ hunt: { ...common, tapDmg: 100, wonSlot: 100, kills: { frog: 1 } } }, 1);
  const next = f.sync(start + 1000);
  assert.equal(next.nextMs, MS);
  assert.equal(f.saved().hunt.kills.frog, 1);
  assert.equal(f.saved().hunt.meter, 4);
  const g = fixture({ hunt: { ...common, tapDmg: 30, wonSlot: -1 } }, 1);
  assert.equal(g.sync(start).dmg, 30);
});

test('offline catch-up stays capped at 48 windows and does not replay rewards on repeated requests', () => {
  const f = fixture();
  f.sync(start);
  const later = start + 60 * MS;
  const result = f.sync(later);
  assert.equal(result.nextMs, MS);
  assert.equal(f.saved().hunt.meter, 24);
  assert.equal(f.saved().hunt.kills.frog, 15);
  const before = f.saved();
  f.sync(later);
  assert.deepEqual(f.saved(), before);
});

test('pity catch resets the meter only once', () => {
  const f = fixture({ hunt: { lastSlot: 99, seenSlot: -1, wonSlot: -1, tapDmg: 0, meter: 1000, kills: {}, log: [] } });
  f.sync(start);
  f.sync(start + 120000);
  assert.equal(f.saved().hunt.meter, 0);
  assert.equal(f.saved().hunt.kills.frog, 1);
  f.sync(start + 120000);
  assert.equal(f.saved().hunt.meter, 0);
});

test('legacy checkpoint is bounded by the wall clock and re-upgrade detects older writes', () => {
  const f = fixture({}, 1);
  const first = f.sync(start);
  f.tap(start, first.encounter, 10);
  const after = f.saved().hunt;
  assert.equal(after.lastSlot, 99);
  assert.equal(after.seenSlot, 100);
  assert.equal(after.wonSlot, 100);
  assert.equal(after.tapDmg, 0);
  // A rollback can run an old binary that has no knowledge of the rolling clock.
  f.mutate(r => { r.hunt.lastSlot = 100; r.hunt.seenSlot = 101; r.hunt.wonSlot = 101; r.hunt.kills.frog++; });
  const again = f.sync(start + MS + 1000);
  assert.equal(again.nextMs, MS);
  assert.equal(f.saved().hunt.kills.frog, 2);
});

test('commander display rounds only presentation and preserves compact touch targets', () => {
  const context = vm.createContext({});
  vm.runInContext(section(client, 'function heroDisplayNumber(', 'function heroSheet('), context);
  assert.equal(context.heroDisplayNumber(4.00000000001), '4');
  assert.equal(context.heroDisplayNumber(5.26), '5.3');
  assert.equal(context.heroDisplayNumber(99.9, 0), '100');
  assert.equal(context.heroDisplayNumber(NaN), '0');
  assert.match(client, /\.advgo \.btn\.small \{[^\n]*min-height: 48px/);
});

test('client clears queued old strikes even when the new opponent has the same species', () => {
  const context = vm.createContext({ Date: { now: () => 1234 }, hunt: {
    data: { opponent: { encounter: 'old', key: 'frog' } }, pend: 5, extra: 50, done: true
  }});
  vm.runInContext(section(client, 'function huntTake(', 'function huntSync()'), context);
  assert.equal(context.huntTake({ opponent: { encounter: 'new', key: 'frog' }, tap: { dmg: 10 } }), true);
  assert.equal(context.hunt.pend, 0);
  assert.equal(context.hunt.extra, 0);
  assert.equal(context.hunt.done, false);
});
