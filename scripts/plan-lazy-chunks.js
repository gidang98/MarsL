#!/usr/bin/env node
// Makes lib/lazy-plan.json: the top-level functions of the game script that the start page, signup, login and server choice
// never need. Those go into the "game" chunk (lib/lazy-chunks.js); everything else stays in the public core.
//
//  1. Renders the real page and opens it in Chromium with a mocked API (new visitor, logged-in account, verify/forgot/appeal,
//     language switches, desktop and phone), clicks everything on those screens and records which functions ran (V8 coverage).
//     It also keeps a snapshot of every screen state it saw.
//  2. Adds every function the public code uses for its value, until nothing changes (acorn). Calls whose result is not used,
//     and callbacks, can safely go through a stub. Bodies of event handlers are left out: a stub reached inside an event
//     replays the event once the game file is there (LZ_guard).
//
//  3. CSS: a style rule is game-only when its selector (without :hover, ::before and the like) matches nothing in any snapshot,
//     in day and night, light and dark, and every motion setting. Those rules leave the start page's stylesheet (lib/css-split.js).
//  4. Icons: a drawn icon (gi-…) that no public screen shows leaves the start page's icon sprite and arrives with the game file.
//
// Dev only. Needs acorn and playwright (not dependencies of the game):
//   NODE_PATH=/path/with/acorn+playwright node scripts/plan-lazy-chunks.js
// Run it after larger changes to the start page or login; tests/lazy-chunks.test.js says when the plan is out of date.
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const acorn = require('acorn');
const { chromium } = require('playwright');
const { CHUNKS, ALWAYS_CORE } = require('../lib/lazy-chunks');
const { styleRules } = require('../lib/css-split');

const root = path.resolve(__dirname, '..');
function renderWhole() {
  const src = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const a = src.indexOf('function renderGamePage()');
  const b = src.indexOf('\n}\n', a) + 3;
  const ctx = {
    splitLazy: () => null, splitCss: () => null, lazyPlan: { css: [] }, PAGE: require('../client/game-page')({}, {}), crypto, gamePage: null, GAME_VERSION: 'T', ART_VERSION: '1',
    thisServerName: () => 'S', artJson: () => '{"v":"1","t":{}}',
    LANDING_TRIBES: '[{"key":"human","name":"Humans"},{"key":"chicken","name":"Chickens"},{"key":"alien","name":"Aliens"}]',
    TR_LANG_ORDER: ['de', 'it', 'fr', 'tr', 'es', 'ru', 'vi', 'pt', 'id', 'pl', 'cs', 'sk'],
  };
  return new Function(...Object.keys(ctx), src.slice(a, b) + ';return renderGamePage();')(...Object.values(ctx));
}
function serve(page, state) {
  const srv = http.createServer((q, r) => {
    const p = q.url.split('?')[0];
    const json = (o, c) => { r.writeHead(c || 200, { 'content-type': 'application/json' }); r.end(JSON.stringify(o)); };
    if (p === '/') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(page.html); }
    if (p.startsWith('/game-assets/')) {
      const as = page.assets.get(p.slice(13));
      if (!as) { r.statusCode = 404; return r.end(); }
      r.writeHead(200, { 'content-type': as.extension === 'css' ? 'text/css' : 'text/javascript' });
      return r.end(as.body);
    }
    if (p === '/api/config' && state.configFails) return json({ error: 'down' }, 503);
    if (p === '/api/config') return json({ invite: false, emailRequired: false, version: 'T', server: 's1', hub: null, gateway: false, accounts: true, servers: [{ id: 's1', name: 'Ares', stage: 'live', here: true, open: true, version: 'T', players: 12, online: 3 }, { id: 's2', name: 'Phobos', stage: 'soon', here: false, open: false, url: null }] });
    if (p === '/api/acct') return json(state.acct || { ok: false });
    if (p === '/api/music') return json({ tracks: [] });
    if (p.startsWith('/api/')) return json({ error: 'Not in this test' }, 400);
    r.statusCode = 404; r.end();
  }).listen(0);
  return { srv, url: 'http://localhost:' + srv.address().port + '/' };
}

async function coverage(page) {
  let main = '';
  for (const [k, v] of page.assets) if (v.extension === 'js' && !k.startsWith('gtr-') && v.body.length > main.length) main = v.body;
  const tops = new Map();
  { const re = /\nfunction (\w+)\(/g; let m; while ((m = re.exec(main))) tops.set(m.index + 1, m[1]); }
  const called = new Set();
  const errors = [];
  const snaps = new Set([page.html]); // the page before any script ran: the boot screen
  const snap = async (pg) => { try { snaps.add(await pg.evaluate(() => document.documentElement.outerHTML)); } catch (e) { /* navigating */ } };
  const browser = await chromium.launch();
  async function flow(name, state, act) {
    const s = serve(page, state);
    const ctx = await browser.newContext({ viewport: state.vp });
    const pg = await ctx.newPage();
    pg.on('pageerror', (e) => errors.push(name + ': ' + e));
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
    await pg.goto(s.url);
    await pg.waitForFunction('window.__marslUp===1');
    await pg.waitForTimeout(700);
    await snap(pg);
    try { await act(pg); } catch (e) { errors.push(name + ' act: ' + e); }
    await pg.waitForTimeout(500);
    await snap(pg);
    // states the crawl may not catch on its own: a toast, the bar while the game file loads
    await pg.evaluate(() => { try { toast('Saved', true); } catch (e) {} document.body.classList.add('lz-wait'); }).catch(() => {});
    await snap(pg);
    const { result } = await cdp.send('Profiler.takePreciseCoverage');
    for (const sc of result) {
      if (!sc.url.includes('/game-assets/') || sc.url.includes('gtr-')) continue;
      for (const f of sc.functions) if (f.ranges[0].count > 0 && tops.has(f.ranges[0].startOffset)) called.add(tops.get(f.ranges[0].startOffset));
    }
    await ctx.close();
    s.srv.close();
  }
  async function clickAll(pg, rounds) {
    const seen = new Set();
    for (let i = 0; i < rounds; i++) {
      let did = false;
      for (const el of await pg.$$('#app button:visible, #app a[data-landing]:visible, #app [role=button]:visible, #app summary:visible, #app select:visible')) {
        const key = await el.evaluate((e) => e.outerHTML.slice(0, 120)).catch(() => null);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const tag = await el.evaluate((e) => e.tagName).catch(() => '');
        try {
          if (tag === 'SELECT') { const v = await el.evaluate((e) => (e.options.length > 1 ? e.options[1].value : null)); if (v != null) await el.selectOption(v); }
          else await el.click({ timeout: 800 });
        } catch (e) { /* hidden or detached meanwhile */ }
        await pg.waitForTimeout(120);
        await snap(pg);
        did = true;
        break;
      }
      if (!did) break;
    }
  }
  async function fillForms(pg) {
    for (const inp of await pg.$$('#app input:visible')) {
      const t = await inp.getAttribute('type');
      try {
        if (t === 'checkbox') await inp.check({ timeout: 500 });
        else if (t === 'date') await inp.fill('2000-01-01');
        else if (t === 'email') await inp.fill('a@b.cd');
        else await inp.fill('Tester1');
      } catch (e) { /* not editable */ }
    }
    for (const b of await pg.$$('#app form button:visible')) try { await b.click({ timeout: 500 }); } catch (e) { /* gone */ }
    await pg.keyboard.press('Enter').catch(() => {});
    await pg.waitForTimeout(300);
    await snap(pg);
  }
  for (const vp of [{ width: 1200, height: 900 }, { width: 390, height: 844 }]) {
    await flow('visitor', { vp }, (pg) => clickAll(pg, 40));
    await flow('register', { vp }, async (pg) => { await pg.click('[data-landing="register"]'); await pg.waitForTimeout(300); await fillForms(pg); await clickAll(pg, 25); await fillForms(pg); });
    await flow('login', { vp }, async (pg) => { await pg.click('[data-landing="login"]'); await pg.waitForTimeout(300); await fillForms(pg); await clickAll(pg, 25); });
    await flow('account', { vp, acct: { ok: true, name: 'Tester', email: 'a@b.cd', info: { s1: { has: true, name: 'Tester', tribe: 'human' } } } }, async (pg) => { await clickAll(pg, 25); await fillForms(pg); });
    for (const lang of ['de', 'fr', 'ru']) await flow('lang-' + lang, { vp }, async (pg) => { await pg.click('[data-langmore]').catch(() => {}); await pg.click('[data-lang="' + lang + '"]').catch(() => {}); await pg.waitForTimeout(600); await clickAll(pg, 10); });
    await flow('config-fails', { vp, configFails: true }, (pg) => pg.waitForTimeout(8000));
    for (const mode of ['verify', 'forgot', 'appeal']) await flow(mode, { vp }, async (pg) => { await pg.evaluate((m) => { authMode = m; renderAuth(); }, mode); await pg.waitForTimeout(200); await fillForms(pg); await clickAll(pg, 10); });
  }
  await browser.close();
  return { main, called, errors, snaps: [...snaps] };
}

async function gameOnlyCss(css, snaps) {
  const preludes = [...new Set(styleRules(css))];
  const browser = await chromium.launch();
  const pg = await (await browser.newContext()).newPage();
  await pg.setContent('<!doctype html><title>x</title>');
  const unused = await pg.evaluate(({ preludes, snaps }) => {
    const docs = snaps.map((html) => new DOMParser().parseFromString(html, 'text/html'));
    const strip = (sel) => sel
      .replace(/::?[a-zA-Z-]+(?!\()/g, (m) => (/^:(root|scope)$/.test(m) ? m : ''))
      .replace(/:(?:not|is|where|has)\(\s*\)/g, '')
      .trim() || '*';
    const matches = (prelude) => prelude.split(/,(?![^(]*\))/).some((sel) => {
      const q = strip(sel);
      try { return docs.some((d) => d.querySelector(q)); } catch (e) { return true; } // a selector the browser cannot test stays
    });
    let left = preludes.filter((p) => !matches(p));
    // selectors that depend on the page-wide state: try every combination of sky, dark mode, motion and the body flags
    const state = /html|body|:root|dark-mode|data-sky|data-juice|typing|noscroll|landshake|lz-wait/;
    for (const sky of ['day', 'night']) for (const dark of [false, true]) for (const juice of ['full', 'low', 'off']) {
      for (const d of docs) {
        d.documentElement.setAttribute('data-sky', sky);
        d.documentElement.setAttribute('data-juice', juice);
        d.documentElement.classList.toggle('dark-mode', dark);
        ['dark-mode', 'typing', 'noscroll', 'landshake', 'lz-wait'].forEach((c) => d.body.classList.toggle(c, dark));
      }
      left = left.filter((p) => !(state.test(p) && matches(p)));
    }
    return left;
  }, { preludes, snaps });
  await browser.close();
  return unused;
}

function closure(main, called) {
  const ast = acorn.parse(main, { ecmaVersion: 2022, sourceType: 'script' });
  const fns = new Map();
  for (const n of ast.body) if (n.type === 'FunctionDeclaration') fns.set(n.id.name, n);
  const ASYNC = new Set(['setTimeout', 'setInterval', 'requestIdleCallback', 'requestAnimationFrame', 'addEventListener', 'queueMicrotask']);
  const valueRefs = (node) => {
    const out = [];
    (function walk(n, ps) {
      if (!n || typeof n.type !== 'string') return;
      if (n.type === 'Identifier' && fns.has(n.name)) {
        const p = ps[ps.length - 1], g = ps[ps.length - 2];
        const decl = p && p.type === 'FunctionDeclaration' && p.id === n;
        const prop = p && ((p.type === 'MemberExpression' && p.property === n && !p.computed) || (p.type === 'Property' && p.key === n && !p.computed));
        const stmt = p && p.type === 'CallExpression' && p.callee === n && g && (g.type === 'ExpressionStatement' || (g.type === 'UnaryExpression' && g.operator === 'void'));
        const cb = p && ((p.type === 'CallExpression' && p.arguments.includes(n) && ((p.callee.type === 'Identifier' && ASYNC.has(p.callee.name)) || (p.callee.type === 'MemberExpression' && ASYNC.has(p.callee.property.name)))) || (p.type === 'UnaryExpression' && p.operator === 'typeof'));
        if (!decl && !prop && !stmt && !cb) out.push(n.name);
      }
      const np = ps.concat(n);
      for (const k in n) {
        if (k === 'type') continue;
        const v = n[k];
        if (Array.isArray(v)) v.forEach((c) => c && walk(c, np));
        else if (v && typeof v.type === 'string') walk(v, np);
      }
    })(node, []);
    return out;
  };
  const isListener = (n) => n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' && n.expression.callee.type === 'MemberExpression' && n.expression.callee.property.name === 'addEventListener';
  const core = new Set(called);
  for (const n of ast.body) if (n.type !== 'FunctionDeclaration' && !isListener(n)) valueRefs(n).forEach((x) => core.add(x));
  for (const k of fns.keys()) if (ALWAYS_CORE.test(k)) core.add(k);
  const refs = new Map();
  for (const [k, n] of fns) refs.set(k, valueRefs(n.body));
  for (let changed = true; changed;) {
    changed = false;
    for (const k of [...core]) for (const x of refs.get(k) || []) if (!core.has(x)) { core.add(x); changed = true; }
  }
  return [...fns.keys()].filter((k) => !core.has(k) && !Object.values(CHUNKS).some((re) => re.test(k))).sort();
}

(async () => {
  const page = renderWhole();
  const { main, called, errors, snaps } = await coverage(page);
  if (errors.length) { console.error(errors.slice(0, 10).join('\n')); process.exit(1); }
  const game = closure(main, called);
  let css = '';
  for (const [, v] of page.assets) if (v.extension === 'css' && v.body.length > css.length) css = v.body;
  const cssGame = await gameOnlyCss(css, snaps);
  const sprite = (/<svg id="gi-sprite"[\s\S]*?<\/svg>/.exec(page.html) || [''])[0];
  const used = new Set();
  for (const html of snaps) for (const m of html.replace(sprite, '').matchAll(/href="#(gi-[\w-]+)"/g)) used.add(m[1]);
  const icons = [...sprite.matchAll(/<symbol id="(gi-[\w-]+)"/g)].map((m) => m[1]).filter((id) => !used.has(id)).sort();
  const note = 'Made by scripts/plan-lazy-chunks.js: top-level functions the start page, signup and login never need. Anything not listed stays in the public core.';
  fs.writeFileSync(path.join(root, 'lib', 'lazy-plan.json'), JSON.stringify({ note, game, css: cssGame, icons }).replace(/","/g, '",\n"') + '\n');
  console.log('public screens ran ' + called.size + ' functions; ' + game.length + ' go into the game chunk; ' + cssGame.length + ' of ' + new Set(styleRules(css)).size + ' CSS selectors and ' + icons.length + ' icons are game-only (' + snaps.length + ' snapshots)');
})();
