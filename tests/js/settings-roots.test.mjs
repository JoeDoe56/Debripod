import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const settings = fs.readFileSync("debripod/static/js/settings-ui.js", "utf8");

function functionSource(source, name) {
  const match = source.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `${name} is available`);
  return match[0];
}

function loadRootItems() {
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    `const DEFAULT_AGGREGATE_ROOT = {id:"__all__", name:"Library", mode:"metadata"};\n${functionSource(settings, "rootItems")}\nthis.rootItems = rootItems;`,
    context
  );
  return context.rootItems;
}

test("rootItems builds the top Library rows with counts applied", () => {
  const rootItems = loadRootItems();
  const items = rootItems([{id:"r1"}], new Map([["artists", 12], ["shows", 0]]));
  const labels = items.map(item => item.label);
  assert.deepEqual([...labels.slice(0, 2)], ["Search", "Tasks"]);
  assert.equal(items.find(item => item.cat === "artists").count, 12);
  assert.equal(items.find(item => item.cat === "shows").count, 0);
  assert.equal(items.find(item => item.cat === "albums").count, undefined);
  assert.equal(labels.at(-1), "Info");
  assert.ok(!labels.some(label => label.startsWith("No library folders")));
});

test("rootItems adds the empty-library row only when there are no roots", () => {
  const rootItems = loadRootItems();
  const empty = rootItems([], new Map());
  assert.ok(empty.some(item => item.kind === "info" && item.label.startsWith("No library folders")));
  assert.equal(empty.at(-1).label, "Info");
});

test("rootItems tolerates missing counts and shares the aggregate root", () => {
  const rootItems = loadRootItems();
  const items = rootItems([], null);
  const artists = items.find(item => item.cat === "artists");
  assert.equal(artists.count, undefined);
  assert.equal(artists.root.id, "__all__");
});
