// Where a page's rows land when it is opened, and when Back returns to it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.resolve(here, "../../debripod/static/js/list-view.js"), "utf8");
const ROW = 55, PAD = 50, HEIGHT = 418;

// Functions in this file end with a closing brace at their own indentation.
function extract(name) {
  const match = source.match(new RegExp("  function " + name + "\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}"));
  assert.ok(match, name);
  return match[0];
}

function list(current, liveY) {
  const state = {items: [], sel: 0, pageAnchorOffset: 0, pageAnchorBottomSlack: 0, current};
  const rowTop = () => PAD + state.pageAnchorOffset + state.sel * ROW - libList.scrollTop;
  const libList = {
    scrollTop: 0, clientHeight: HEIGHT, _dpVirtualized: true,
    classList: {toggle() {}},
    getBoundingClientRect: () => ({top: 0, height: HEIGHT}),
    querySelector: () => (rowTop() < -ROW || rowTop() > HEIGHT ? null : {getBoundingClientRect: () => ({top: rowTop(), height: ROW})}),
  };
  const DebriPod = {};
  const context = {
    window: {DebriPod, getComputedStyle: () => ({paddingTop: PAD + "px", paddingBottom: PAD + "px"})},
    DebriPod, libList, state, performance: {now: () => 0},
    cancelLibListScroll() {}, setHeader() {}, renderList() {},
    selectedRowViewportY: () => liveY,
    virtualItemIdentity: (item) => item.rel || "",
    settingsViewIdentity: () => "",
    estimatedItemHeight: () => ROW,
    virtualOffsetForIndex: (index) => state.pageAnchorOffset + index * ROW,
    replaceListItems(items, options) { state.items = items; state.sel = options.selectionIndex; },
  };
  vm.createContext(context);
  vm.runInContext(["limitListAnchorY", "resolveListAnchorY", "resetList"].map(extract).join("\n"), context);
  return {state, libList, rowTop, reset: context.resetList};
}

const rows = (n, first = 0) => Array.from({length: n}, (_, i) => ({kind: "track", rel: "t" + (i + first)}));
const LOWEST = HEIGHT - PAD - ROW;

test("a new page moves up only as far as its first four rows need", () => {
  for (const [count, expected] of [[1, LOWEST], [2, LOWEST - ROW], [4, LOWEST - 3 * ROW], [40, LOWEST - 3 * ROW]]) {
    const page = list({kind: "metalist"}, LOWEST);
    page.reset(rows(count));
    assert.equal(page.rowTop(), expected, count + " rows");
  }
});

test("a new page opened from the upper half leaves the pill where it is", () => {
  const page = list({kind: "metalist"}, 120);
  page.reset(rows(40));
  assert.equal(page.rowTop(), 120);
});

test("rows that replace a loading row follow the same rule", () => {
  const page = list({kind: "metalist"}, LOWEST);
  page.reset([{kind: "loading"}]);
  assert.equal(page.rowTop(), LOWEST);
  page.reset(rows(12));
  assert.equal(page.rowTop(), LOWEST - 3 * ROW);
});

const left = () => ({
  kind: "metalist", _dpReturning: true, savedSel: 5, savedScroll: 120, savedPageAnchorOffset: 80,
  savedPageAnchorBottomSlack: 48, savedCount: 20, savedSelIdentity: "t5", savedAnchorY: 285, savedRowY: 285,
});

test("Back restores the page exactly, wherever the pill is now", () => {
  const page = list(left(), 90);
  page.reset(rows(20));
  assert.deepEqual([page.state.sel, page.libList.scrollTop, page.state.pageAnchorOffset, page.rowTop()], [5, 120, 80, 285]);
  assert.equal(page.state.current._dpReturning, false);
});

test("Back restores a page that shows a loading row first", () => {
  const page = list(left(), 90);
  page.reset([{kind: "loading"}]);
  page.reset(rows(20));
  assert.deepEqual([page.state.sel, page.libList.scrollTop, page.rowTop()], [5, 120, 285]);
});

test("Back finds the same row again when the rows changed", () => {
  const page = list({...left(), savedAnchorY: 120}, 300);
  page.reset([{kind: "track", rel: "new"}, ...rows(20)]);
  assert.equal(page.state.items[page.state.sel].rel, "t5");
  assert.equal(page.rowTop(), 120);
});
