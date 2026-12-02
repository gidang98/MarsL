const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

function namesIn(file) {
  const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
  const match = source.match(/const TRADER_NAMES = (\[[^\]]*\]);/);
  assert.ok(match, file + " defines TRADER_NAMES");
  return JSON.parse(match[1]);
}

test("wandering trader names are distinct, non-empty and the same in server.js and config/ui.js", () => {
  const names = namesIn("server.js");
  assert.ok(names.length >= 8);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.ok(name.trim().length > 0 && name.length <= 32, name);
  assert.deepEqual(namesIn("config/ui.js"), names);
});
