// tests/served-page.test.js - the page as the server delivers it: public core, chunk files and one file per language
const { test, describe } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { splitLazy, plan: lazyPlan } = require('../lib/lazy-chunks');
const { splitCss } = require('../lib/css-split');

function render() {
  const src = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8');
  const a = src.indexOf('function renderGamePage()');
  const b = src.indexOf('\n}\n', a) + 3;
  const PAGE = require('../client/game-page')({}, {});
  const ctx = {
    splitLazy, splitCss, lazyPlan, PAGE, crypto, gamePage: null, GAME_VERSION: 'T', ART_VERSION: '1', thisServerName: () => 'S', LANDING_TRIBES: '[]', artJson: () => '{"v":"1","t":{}}',
    TR_LANG_ORDER: ['de', 'it', 'fr', 'tr', 'es', 'ru', 'vi', 'pt', 'id', 'pl', 'cs', 'sk'],
  };
  return new Function(...Object.keys(ctx), src.slice(a, b) + ';return renderGamePage();')(...Object.values(ctx));
}

describe('served page', () => {
  const page = render();
  const files = [...page.assets.entries()];
  const core = files.find(([k, v]) => v.extension === 'js' && /^[0-9a-f]{64}\.js$/.test(k) && v.body.includes('LZ_init('));
  const game = files.find(([k]) => k.startsWith('lz-game-'));

  test('the page is split into a public core and a game file', () => {
    assert.ok(core, 'public core');
    assert.ok(game, 'game file');
    for (const [name, asset] of files) if (asset.extension === 'js') new Function(asset.body), name;
    const gz = zlib.gzipSync(core[1].body).length;
    assert.ok(gz < 160000, 'public core is ' + gz + ' bytes gzipped');
  });

  test('the start page links a smaller stylesheet; the complete one comes with the game file', () => {
    const full = files.find(([k]) => k.startsWith('lz-css-'));
    assert.ok(full, 'complete stylesheet');
    const link = /<link rel="stylesheet" href="\/game-assets\/([0-9a-f]{64}\.css)">/.exec(page.html);
    const core = page.assets.get(link[1]).body;
    assert.ok(core.length < full[1].body.length * 0.4, 'start page stylesheet ' + core.length + ' of ' + full[1].body.length);
    assert.ok(page.html.includes('var lzc="/game-assets/' + full[0] + '"'));
    const js = files.find(([, v]) => v.body.includes('LZ_init('))[1].body;
    assert.ok(js.includes('var LZ_CSS = "/game-assets/' + full[0] + '"'));
  });

  test('the start page carries only the icons it shows; the rest come with the game file', () => {
    const sprite = /<svg id="gi-sprite"[\s\S]*?<\/svg>/.exec(page.html)[0];
    const kept = [...sprite.matchAll(/<symbol id="(gi-[\w-]+)"/g)].map((m) => m[1]);
    const late = [...game[1].body.matchAll(/\\u003csymbol id=\\"(gi-[\w-]+)\\"/g)].map((m) => m[1]);
    assert.ok(kept.length > 10 && late.length > kept.length, kept.length + ' kept, ' + late.length + ' late');
    assert.equal(new Set([...kept, ...late]).size, kept.length + late.length, 'an icon is in both places');
    assert.match(game[1].body, /\nLZ_icons\("/);
    for (const id of ['gi-wood', 'gi-stone', 'gi-metal', 'gi-food']) assert.ok(kept.includes(id) || late.includes(id), id);
    for (const m of page.html.replace(sprite, '').matchAll(/href="#(gi-[\w-]+)"/g)) assert.ok(kept.includes(m[1]), m[1] + ' is used by the page itself');
  });

  test('returning players request the game file from the first script in <head>', () => {
    assert.ok(page.html.includes('var lzg="/game-assets/' + game[0] + '"'));
    assert.ok(page.html.indexOf('lzg=') < page.html.indexOf('<script src="/game-assets/'));
  });

  test('each language file carries its own start-page table; the core carries none', () => {
    assert.ok(!core[1].body.includes('Baue eine Kolonie'), 'start-page translations left in the core');
    const de = files.find(([k]) => k.startsWith('gtr-de-'))[1].body;
    assert.ok(de.startsWith('GTR_LOAD(0,'));
    assert.match(de, /\nI18N\["de"\]=\{/);
    assert.ok(de.includes('"\\u003ch2>Build a colony.'), 'the German start-page block travels in the German file');
    assert.ok(de.includes('Baue eine Kolonie'));
  });

  test('the English key list travels with the game file', () => {
    assert.match(game[1].body, /\nGTR_KEYS\(\["/);
    assert.ok(!/"Rename your colony":\[\]/.test(core[1].body));
  });
});
