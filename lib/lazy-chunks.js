'use strict';
// Serve-time split of the game script into a public core and chunk files (see LZ_init in client/game-page.js).
//  • "game": every top-level function the start page, signup and login never need. The list is lib/lazy-plan.json, made by
//    scripts/plan-lazy-chunks.js from what the public screens really run; a function that is not on the list stays in the core,
//    so new code is always safe.
//  • the wiki, simulator, casino, auction, codex and commander sheets, by name below.
// Only whole top-level `function name(...) {` blocks are cut. The result is compiled (not run) before it is used, and if anything
// does not compile the page simply ships in one piece.

const CHUNKS = {
  guide: /^(wiki[A-Z]\w*|startTutorial|showTutorial|tutorialButton)$/,
  sim: /^(sim[A-Z]\w*|openSim|runSim)$/,
  casino: /^(casino\w*|openCasino|hubSlotsPanel)$/,
  auction: /^(auctionSheet|openAuction)$/,
  codex: /^(codex\w*|openCodex)$/,
  commanders: /^(heroSheet|commanderSheet)$/,
  room: /^(room[A-Z]\w*)$/,
};
// these return a piece of a sheet: drawn too early they show "Loading…" and the sheet is drawn again when the chunk is there
const HTML_RETURN = /^(\w+Sheet|hubSlotsPanel|simResult)$/;
// the chunk runtime itself and what other files call must always stay
const ALWAYS_CORE = /^(LZ_\w+|GTR_\w+|gtrLoad|startGame|startupFetch|showStartupError|toast|marsl\w*)$/;

let plan = { game: [] };
try { plan = require('./lazy-plan.json'); } catch (e) { plan = { game: [] }; }

function chunkOf(name, gameSet) {
  if (ALWAYS_CORE.test(name)) return null;
  for (const key of Object.keys(CHUNKS)) if (CHUNKS[key].test(name)) return key;
  if (gameSet && gameSet.has(name)) return 'game';
  return null;
}

function compiles(code) {
  try { new Function(code); return true; } catch (e) { return false; }
}

// Returns { core, chunks, names } or null when the script is not split.
function splitLazy(script, options) {
  const gameSet = new Set((options && options.game) || plan.game || []);
  const found = [];
  const re = /\nfunction (\w+)\(/g;
  let m;
  while ((m = re.exec(script))) {
    const chunk = chunkOf(m[1], gameSet);
    if (!chunk) continue;
    const start = m.index + 1;
    const lineEnd = script.indexOf('\n', start);
    let end;
    if (/\{\s*$/.test(script.slice(start, lineEnd))) {
      const close = script.indexOf('\n}\n', start);
      if (close < 0) continue;
      end = close + 3;
      if (/\n[^\s}]/.test(script.slice(lineEnd, end - 2))) continue; // not a cleanly indented block: leave it in the core
    } else if (/\}\s*$/.test(script.slice(start, lineEnd))) {
      end = lineEnd + 1; // a function written on one line
    } else continue;
    const piece = script.slice(start, end);
    if (!compiles(piece)) continue;
    found.push({ name: m[1], chunk, start, end });
    re.lastIndex = end - 1;
  }
  if (!found.length) return null;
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
  const map = {};
  for (const key of Object.keys(names)) map[key] = names[key].join(',');
  const html = ',' + Object.values(names).flat().filter((n) => HTML_RETURN.test(n)).join(',') + ',';
  core = 'LZ_init(' + JSON.stringify(map) + ', ' + JSON.stringify(html) + ');\n' + core;
  if (!compiles(core)) return null;
  for (const key of Object.keys(chunks)) if (!compiles(chunks[key])) return null;
  return { core, chunks, names };
}

module.exports = { splitLazy, chunkOf, CHUNKS, HTML_RETURN, ALWAYS_CORE, plan };
