// tests/lazy-chunks.test.js - the game script is cut into chunk files at serve time (lib/lazy-chunks.js)
const { test, describe } = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { splitLazy, chunkOf, HTML_RETURN, CHUNKS, ALWAYS_CORE } = require('../lib/lazy-chunks');
const plan = require('../lib/lazy-plan.json');

const page = require('../client/game-page')({}, {});
const main = /<script>\n((?:if \(window\.__marslUp\)[^\n]*\n)?[\s\S]*?\/\*LZFILES\*\/\{\}[\s\S]*?)\n<\/script>\s*<\/body>/.exec(page);

describe('lazy chunks', () => {
  test('the game script is found and splits', () => {
    assert.ok(main, 'main game script not found');
    const out = splitLazy(main[1]);
    assert.ok(out, 'splitLazy must accept the real script');
    assert.deepEqual(Object.keys(out.chunks).sort(), ['auction', 'casino', 'codex', 'commanders', 'game', 'guide', 'room', 'sim']);
    assert.ok(out.core.startsWith('LZ_init('), 'the stubs must be made before anything else runs');
  });

  test('the core and every chunk are valid scripts and nothing is lost or doubled', () => {
    const out = splitLazy(main[1]);
    for (const code of [out.core, ...Object.values(out.chunks)]) new vm.Script(code);
    const all = [...new Set(Object.values(out.names).flat())];
    // a name declared twice (the later one wins) must stay together, in its order, in one chunk
    for (const name of all) assert.equal(Object.keys(out.names).filter((k) => out.names[k].includes(name)).length, 1, name + ' is split across chunks');
    for (const name of all) {
      const defs = (out.core.match(new RegExp('\\nfunction ' + name + '\\(', 'g')) || []).length;
      assert.equal(defs, 0, name + ' must not stay in the core');
      const real = Object.values(out.chunks).filter((c) => new RegExp('(^|\\n)function ' + name + '\\(').test(c)).length;
      assert.equal(real, 1, name + ' must be defined in exactly one chunk');
      const before = (main[1].match(new RegExp('\\nfunction ' + name + '\\(', 'g')) || []).length;
      const after = (Object.values(out.chunks).join('').match(new RegExp('(^|\\n)function ' + name + '\\(', 'g')) || []).length;
      assert.equal(after, before, name + ' lost a declaration');
    }
    // the chunks hold function declarations only
    for (const [key, code] of Object.entries(out.chunks)) {
      const lines = code.split('\n').filter((l) => /^\S/.test(l) && l !== '}');
      for (const l of lines) assert.ok(/^function \w+\(/.test(l) || /^\/\//.test(l), key + ' holds a statement that is not a function: ' + l.slice(0, 60));
    }
  });

  test('functions that are used for their result outside the chunks only return sheet markup', () => {
    const out = splitLazy(main[1]);
    const stubsAt = out.core.indexOf('// stubs for the functions that live in chunk files');
    const coreOnly = out.core.slice(0, stubsAt);
    // used for its value only inside the controls of a sheet that is drawn by the same chunk, so the chunk is always there by then
    const SHEET_ONLY = new Set(['simFresh']);
    const sheetNames = Object.keys(out.names).filter((k) => k !== 'game').map((k) => out.names[k]).flat();
    for (const name of sheetNames) {
      if (HTML_RETURN.test(name) || SHEET_ONLY.has(name)) continue;
      const re = new RegExp('(^|[^\\w.$])' + name + '\\(', 'g');
      let m;
      while ((m = re.exec(coreOnly))) {
        const before = coreOnly.slice(Math.max(0, m.index + m[1].length - 12), m.index + m[1].length).replace(/\s+$/, '');
        const lastChar = before.slice(-1);
        const ok = m.index + m[1].length === 0 || /[;{})]/.test(lastChar) || /else$/.test(before) || /\n$/.test(coreOnly.slice(m.index + m[1].length - 1, m.index + m[1].length)) || lastChar === '';
        assert.ok(ok, name + ' is used for its result near: ' + coreOnly.slice(m.index - 30, m.index + 40).replace(/\n/g, ' '));
      }
    }
  });

  test('the game plan is current and never lists what must stay', () => {
    const fns = new Set([...main[1].matchAll(/\nfunction (\w+)\(/g)].map((m) => m[1]));
    const stale = plan.game.filter((n) => !fns.has(n));
    assert.ok(stale.length <= plan.game.length * 0.1, 'lib/lazy-plan.json is out of date, run scripts/plan-lazy-chunks.js: ' + stale.slice(0, 10).join(', '));
    for (const n of plan.game) {
      assert.ok(!ALWAYS_CORE.test(n), n + ' must stay in the core');
      assert.ok(!Object.values(CHUNKS).some((re) => re.test(n)), n + ' belongs to a sheet chunk');
    }
    const sprite = (/<svg id="gi-sprite"[\s\S]*?<\/svg>/.exec(page) || [''])[0];
    const symbols = new Set([...sprite.matchAll(/<symbol id="(gi-[\w-]+)"/g)].map((m) => m[1]));
    const staleIcons = (plan.icons || []).filter((n) => !symbols.has(n));
    assert.ok(staleIcons.length <= (plan.icons || []).length * 0.1, 'icon plan out of date: ' + staleIcons.slice(0, 5).join(', '));
    for (const n of ['renderLanding', 'renderAuth', 'submitAuth', 'renderServers', 'setHTML', 'esc', 'trStr', 'toast']) assert.ok(!plan.game.includes(n), n + ' is needed by the start page');
  });

  test('a script of an unexpected shape is left whole', () => {
    assert.equal(splitLazy('\nfunction wikiSheet() {\nvar x = 1;\nvar y = 2;\n'), null);
    assert.equal(splitLazy('\nfunction wikiSheet() {\n  var s = `\n}\n`;\n}\n'), null, 'a cut inside a template string is refused');
    assert.equal(splitLazy('\nfunction wikiSheet() {\nreturn 1;\nlet z;\n}\n'), null);
  });

  test('chunk names cover the systems that were asked for', () => {
    for (const n of ['wikiChapter', 'simSheet', 'casinoSheet', 'auctionSheet', 'codexSheet', 'heroSheet', 'commanderSheet']) assert.ok(chunkOf(n), n);
    assert.equal(chunkOf('renderColony'), null);
  });
});
