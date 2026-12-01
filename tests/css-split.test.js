// tests/css-split.test.js - the start page's stylesheet without the game-only rules (lib/css-split.js)
const { test, describe } = require('node:test');
const assert = require('node:assert');
const { splitCss, styleRules, parse } = require('../lib/css-split');
const plan = require('../lib/lazy-plan.json');

describe('css split', () => {
  test('keeps everything it does not know, in order', () => {
    const css = '/* a { } */\n.a { color: red }\n@media (max-width: 9px) { .b { content: "}" } .c { x: 1 } }\n@keyframes k { from { a: 1 } to { a: 2 } }\n.d{y:2}';
    assert.deepEqual(styleRules(css), ['.a', '.b', '.c', '.d']);
    const core = splitCss(css, ['.c', '.d']);
    assert.equal(core, '/* a { } */\n.a { color: red }\n@media (max-width: 9px) { .b { content: "}" }  }\n@keyframes k { from { a: 1 } to { a: 2 } }\n');
  });

  test('a media block whose rules all go is removed whole', () => {
    assert.equal(splitCss('.a{}\n@media print { .b{} .c{} }\n', ['.b', '.c']), '.a{}\n\n');
  });

  test('anything it cannot read leaves the stylesheet whole', () => {
    assert.equal(splitCss('.a { color: red', ['.a']), null);
    assert.equal(splitCss('.a { content: "x }', ['.a']), null);
    assert.equal(splitCss('.a { }', []), null);
  });

  test('the real stylesheet parses, and the plan matches it', () => {
    const page = require('../client/game-page')({}, {});
    const styles = [...page.matchAll(/<style>\n([\s\S]*?)\n<\/style>/g)].map((m) => m[1]).sort((a, b) => b.length - a.length);
    const css = styles[0];
    assert.ok(css.length > 100000);
    parse(css, 0, css.length);
    const rules = new Set(styleRules(css));
    const stale = plan.css.filter((p) => !rules.has(p));
    assert.ok(stale.length <= plan.css.length * 0.1, 'the CSS plan is out of date, run scripts/plan-lazy-chunks.js: ' + stale.slice(0, 5).join(' | '));
    const core = splitCss(css, plan.css);
    assert.ok(core && core.length < css.length / 2, 'the start page stylesheet should be well under half');
    for (const must of ['.boot {', '.lp-hero-img', 'body.lz-wait::before', '#toast', '.panel.auth', '@font-face', '@keyframes']) assert.ok(!css.includes(must) || core.includes(must), must + ' must stay for the start page');
  });
});
