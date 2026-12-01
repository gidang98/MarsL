'use strict';
// Serve-time split of the game stylesheet: the start page gets a core stylesheet without the rules that can only match the game
// (lib/lazy-plan.json "css", made by scripts/plan-lazy-chunks.js), and the complete stylesheet comes with the game file. The complete
// one is linked after the core one and holds every rule in its original order, so once it is there the cascade is exactly the
// original. Unknown rules stay in the core, and anything this small tokenizer is unsure about returns null (one stylesheet, as before).

const GROUPS = /^(media|supports|container|layer|document|-moz-document)$/i;

// index just past the comment or string starting at i, or -1 if there is none at i
function skipToken(css, i) {
  const c = css[i];
  if (c === '/' && css[i + 1] === '*') {
    const e = css.indexOf('*/', i + 2);
    if (e < 0) throw new Error('open comment');
    return e + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < css.length; j++) {
      if (css[j] === '\\') { j++; continue; }
      if (css[j] === c) return j + 1;
      if (css[j] === '\n') throw new Error('open string');
    }
    throw new Error('open string');
  }
  return -1;
}
// from i (just after "{"), the index of the matching "}" and whether a nested block was seen
function blockEnd(css, i) {
  let depth = 1, nested = false;
  while (i < css.length) {
    const s = skipToken(css, i);
    if (s >= 0) { i = s; continue; }
    const c = css[i];
    if (c === '{') { depth++; nested = true; } else if (c === '}' && --depth === 0) return { end: i, nested };
    i++;
  }
  throw new Error('open block');
}
// the prelude (selector or at-rule condition) from i up to "{" or ";"
function preludeEnd(css, i) {
  let paren = 0;
  while (i < css.length) {
    const s = skipToken(css, i);
    if (s >= 0) { i = s; continue; }
    const c = css[i];
    if (c === '(') paren++;
    else if (c === ')') paren--;
    else if (paren <= 0 && (c === '{' || c === ';')) return i;
    else if (c === '}') throw new Error('unexpected }');
    i++;
  }
  throw new Error('open prelude');
}
function norm(prelude) { return prelude.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim(); }

// the rules from `from` to `to`: { kind: "style" | "group" | "atrule" | "statement", prelude, start, end, nested, children }
function parse(css, from, to) {
  const out = [];
  let i = from;
  while (i < to) {
    const c = css[i];
    if (/\s/.test(c)) { i++; continue; }
    const s = skipToken(css, i);
    if (s >= 0 && c === '/') { i = s; continue; }
    const p = preludeEnd(css, i);
    if (p >= to) throw new Error('rule past its block');
    if (css[p] === ';') {
      if (c !== '@') throw new Error('declaration outside a rule');
      out.push({ kind: 'statement', prelude: norm(css.slice(i, p)), start: i, end: p + 1 });
      i = p + 1;
      continue;
    }
    const b = blockEnd(css, p + 1);
    const prelude = norm(css.slice(i, p));
    if (c === '@') {
      const name = /^@([\w-]+)/.exec(prelude);
      if (name && GROUPS.test(name[1])) out.push({ kind: 'group', prelude, start: i, end: b.end + 1, children: parse(css, p + 1, b.end) });
      else out.push({ kind: 'atrule', prelude, start: i, end: b.end + 1 });
    } else out.push({ kind: 'style', prelude, start: i, end: b.end + 1, nested: b.nested });
    i = b.end + 1;
  }
  return out;
}

// every style rule's prelude that may be left out (never one with nested blocks), for the plan
function styleRules(css) {
  const out = [];
  (function walk(nodes) { for (const n of nodes) { if (n.kind === 'group') walk(n.children); else if (n.kind === 'style' && !n.nested) out.push(n.prelude); } })(parse(css, 0, css.length));
  return out;
}

// the core stylesheet without the listed rules, or null
function splitCss(css, gameOnly) {
  const drop = gameOnly instanceof Set ? gameOnly : new Set(gameOnly || []);
  if (!drop.size) return null;
  let nodes;
  try { nodes = parse(css, 0, css.length); } catch (e) { return null; }
  const cut = [];
  (function walk(list) {
    for (const n of list) {
      if (n.kind === 'group') {
        const before = cut.length;
        walk(n.children);
        const styles = n.children.filter((x) => x.kind !== 'statement');
        // a media block that is now empty goes as a whole
        if (styles.length && cut.length - before === styles.length && styles.every((x) => x.kind === 'style')) { cut.length = before; cut.push([n.start, n.end]); }
      } else if (n.kind === 'style' && !n.nested && drop.has(n.prelude)) cut.push([n.start, n.end]);
    }
  })(nodes);
  if (!cut.length) return null;
  cut.sort((a, b) => a[0] - b[0]);
  let core = '', at = 0;
  for (const [s, e] of cut) { core += css.slice(at, s); at = e; }
  return core + css.slice(at);
}

module.exports = { splitCss, styleRules, parse };
