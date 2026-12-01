'use strict';
// Serve-time split of the game script: big systems nobody needs at start (the wiki, the simulator, the casino, the auction, the
// codex, the commander and hero sheets) are cut out of the main script as plain function declarations and served as chunk files.
// The main script keeps a small stub per function that loads the chunk on first use. Only top-level `function name(...) {` blocks
// that end in a line holding a lone `}` (or sit on one line) are cut, so state, listeners and every other statement stay where they are.

const CHUNKS = {
  guide: /^(wiki[A-Z]\w*|startTutorial|showTutorial|tutorialButton)$/,
  sim: /^(sim[A-Z]\w*|openSim|runSim)$/,
  casino: /^(casino\w*|openCasino|hubSlotsPanel)$/,
  auction: /^(auctionSheet|openAuction)$/,
  codex: /^(codex\w*|openCodex)$/,
  commanders: /^(heroSheet|commanderSheet)$/,
};
// these return a piece of the sheet, so while the chunk loads they show a short note and the sheet is drawn again afterwards
const HTML_RETURN = /^(\w+Sheet|hubSlotsPanel|simResult)$/;

function chunkOf(name) {
  for (const key of Object.keys(CHUNKS)) if (CHUNKS[key].test(name)) return key;
  return null;
}

// Returns null when the script does not have the expected shape, so the page then simply ships in one piece.
function splitLazy(script) {
  const found = [];
  const re = /\nfunction (\w+)\(/g;
  let m;
  while ((m = re.exec(script))) {
    const chunk = chunkOf(m[1]);
    if (!chunk) continue;
    const start = m.index + 1;
    const lineEnd = script.indexOf('\n', start);
    let end;
    if (/\{\s*$/.test(script.slice(start, lineEnd))) {
      const close = script.indexOf('\n}\n', start);
      if (close < 0) return null;
      end = close + 3;
      // a line starting at the left edge inside the function means the closing line was not the function's own: leave everything in place
      if (/\n[^\s}]/.test(script.slice(lineEnd, end - 2))) return null;
    } else if (/\}\s*$/.test(script.slice(start, lineEnd))) {
      end = lineEnd + 1; // a function written on one line
    } else return null;
    found.push({ name: m[1], chunk, start, end });
    re.lastIndex = end - 1;
  }
  const chunks = {};
  const names = {};
  let core = '';
  let at = 0;
  for (const f of found) {
    core += script.slice(at, f.start);
    at = f.end;
    chunks[f.chunk] = (chunks[f.chunk] || '') + script.slice(f.start, f.end);
    (names[f.chunk] = names[f.chunk] || []).push(f.name);
  }
  core += script.slice(at);
  let stubs = '\n// stubs for the functions that live in chunk files (see lib/lazy-chunks.js)\n';
  for (const key of Object.keys(names)) {
    for (const name of names[key]) {
      const html = HTML_RETURN.test(name) ? 1 : 0;
      stubs += 'function ' + name + '() { return LZ_stub("' + key + '", "' + name + '", ' + html + ', this, arguments); }\n' + name + '.__lz = 1;\n';
    }
  }
  return { core: core + stubs, chunks, names };
}

module.exports = { splitLazy, chunkOf, CHUNKS, HTML_RETURN };
