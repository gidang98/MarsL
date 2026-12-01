// tests/startup-payload.test.js - the start page must not download more than it shows
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const page = fs.readFileSync(path.join(__dirname, '../client/game-page.js'), 'utf8');

describe('startup payload', () => {
  test('the portrait loading picture is declared after the base rule, so phones fetch only it', () => {
    const base = page.indexOf('.boot { position: fixed; inset: 0; z-index: 50;');
    const mobile = page.indexOf('.boot { background-image: linear-gradient(180deg, rgba(20, 10, 40, 0) 55%, rgba(20, 10, 40, .72) 100%), url("/art/bg-loading-m.webp');
    assert.ok(base > 0 && mobile > base, 'mobile .boot rule must follow the base .boot rule');
    assert.equal(page.split('bg-loading-m.webp').length - 1, 1, 'one portrait loading rule only');
  });

  test('the start page hero picks one picture by screen size', () => {
    assert.match(page, /<picture>' \+ \(FX_ART\.t\["bg-login-m"\]/);
    assert.match(page, /<source media="\(max-width:700px\)" srcset="\/art\/bg-login-m\.webp/);
    assert.match(page, /<\/picture>' \+ lpPhone\("colony"/);
  });

  test('screenshots below the hero stay real files but load lazily', () => {
    assert.match(page, /\(cls === "lp-front" \? "" : ' loading="lazy"'\)/);
    assert.match(page, /class="lp-colony-preview" decoding="async" src="\/shots\/[^>]*loading="lazy"/);
  });

  test('music waits for a calm page and streams instead of preloading', () => {
    assert.ok(!/el\.preload = "auto"/.test(page), 'players must not preload');
    assert.match(page, /el\.preload = "none"/);
    assert.match(page, /var calm = MUSIC\.calmAt && nowT >= MUSIC\.calmAt && \(!loggedIn \|\| !!data\)/);
    assert.match(page, /requestIdleCallback\(musicLoad/);
  });

  test('font preparation keeps WOFF2 only', () => {
    const script = fs.readFileSync(path.join(__dirname, '../scripts/prepare-fonts.js'), 'utf8');
    assert.ok(script.includes("format\\(['\"]woff['\"]\\)"));
    assert.match(script, /still references a \.woff file/);
  });

  test('a stale page whose reload stalls tries again, then offers Try again', () => {
    const start = page.indexOf('function fresh(force){');
    const body = page.slice(start, page.indexOf('\n}\n', start));
    assert.match(body, /location\.replace\(u\.href\);/);
    assert.match(body, /setTimeout\(function\(\)\{[^]*location\.assign\(u\.href\);[^]*setTimeout\(showFailure,10000\);\},8000\);/);
  });

  test('sentence templates are gathered again whenever phrases arrive (the table can be empty at first paint)', () => {
    assert.match(page, /function GTR_LOAD\(l, map\) \{[^\n]*TPL = null; \}/);
    assert.match(page, /function GTR_KEYS\(keys\) \{[^\n]*TPL = null; \}/);
  });

  test('no start-page paragraph is only partly swapped by a shorter phrase of the start-page table', () => {
    const I = new Function('return {' + page.slice(page.indexOf('/*I18N*/') + 8, page.indexOf('/*I18N_END*/')) + '}')();
    const start = page.indexOf('function renderLanding(');
    const body = page.slice(start, page.indexOf('\n}\n', start));
    const texts = [...body.matchAll(/<p>([^<"]{40,})<\/p>/g)].map((m) => m[1]);
    assert.ok(texts.length >= 3, 'found the start-page paragraphs');
    for (const [lang, table] of Object.entries(I)) {
      for (const t of texts) {
        if (table[t]) continue;
        const inside = Object.keys(table).filter((k) => k !== t && t.includes(k));
        assert.deepEqual(inside, [], lang + ': "' + t.slice(0, 50) + '…" would be half translated by ' + JSON.stringify(inside));
      }
    }
  });
});
