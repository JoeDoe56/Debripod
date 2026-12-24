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

test("a new page starts at the top, wherever the old selected row was", () => {
  for (const liveY of [PAD, 120, LOWEST]) {
    for (const count of [1, 4, 40]) {
      const page = list({kind: "metalist", entryAnchorY: liveY}, liveY);
      page.reset(rows(count));
      assert.deepEqual([page.state.sel, page.state.pageAnchorOffset, page.libList.scrollTop, page.rowTop()],
        [0, 0, 0, PAD], count + " rows, opened from " + liveY);
    }
  }
});

test("rows that replace a loading row start at the top too", () => {
  const page = list({kind: "metalist"}, LOWEST);
  page.reset([{kind: "loading"}]);
  assert.equal(page.rowTop(), PAD);
  page.reset(rows(12));
  assert.equal(page.rowTop(), PAD);
});

test("a refresh around a row further down keeps that row at its height", () => {
  const page = list({kind: "metalist", savedSel: 10}, 200);
  page.reset(rows(40));
  assert.deepEqual([page.state.sel, page.rowTop()], [10, 200]);
});

test("a refresh never pushes the rows down to reach the old height", () => {
  const page = list({kind: "metalist", savedSel: 1}, 300);
  page.reset(rows(40));
  assert.deepEqual([page.state.pageAnchorOffset, page.rowTop()], [0, PAD + ROW]);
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
