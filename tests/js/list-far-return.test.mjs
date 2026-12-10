import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Runs the real resetList() from list-view.js in a VM with stubbed DOM.
// The stub renders only the rows inside the virtual window for the current scrollTop.
const source = fs.readFileSync("debripod/static/js/list-view.js", "utf8");
const ROW = 56;

function extractFunction(name) {
  const start = source.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name);
  const brace = source.indexOf("{", start);
  let depth = 0, quote = "", escaped = false;
  for (let i = brace; i < source.length; i += 1) {
    const c = source[i];
    if (!quote && c === "/" && source[i + 1] === "/") { i = source.indexOf("\n", i); continue; }
    if (quote) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === "\"" || c === "'" || c === "`") { quote = c; continue; }
    if (c === "{") depth += 1;
    else if (c === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error("unbalanced " + name);
}

function open({count, sel, liveY}) {
  const state = {
    items: [], sel: 0, pageAnchorOffset: 0, pageAnchorBottomSlack: 0,
    itemsVersion: 0, rowHeightRevision: 0, history: [],
    current: {kind: "metalist", savedSel: sel, savedAnchorY: liveY},
  };
  let renders = 0;
  const libList = {
    scrollTop: 0, clientHeight: 600, _dpVirtualized: true, _dpProgrammaticUntil: 0,
    classList: {toggle() {}},
    getBoundingClientRect() { return {top: 0, height: 600}; },
    querySelector(selector) {
      if (selector !== ".ipodItem.sel") return null;
      const top = state.pageAnchorOffset + state.sel * ROW - libList.scrollTop;
      if (top < -ROW || top > libList.clientHeight) return null;
      return {getBoundingClientRect() { return {top, height: ROW}; }};
    },
  };
  const DebriPod = {listScroll: {cancel() {}}};
  const win = {DebriPod, getComputedStyle: () => ({paddingTop: "0"})};
  const context = {
    window: win, DebriPod, libList, state, performance: {now: () => 0},
    cancelLibListScroll() {}, selectedRowViewportY: () => liveY,
    virtualItemIdentity: (item, index) => String(index),
    settingsViewIdentity: () => "",
    estimatedItemHeight: () => ROW,
    setHeader() {},
    virtualOffsetForIndex: (index) => state.pageAnchorOffset + index * ROW,
    renderList() { renders += 1; },
    replaceListItems(items, options) {
      state.items = items;
      state.sel = options.selectionIndex;
    },
  };
  vm.createContext(context);
  vm.runInContext([extractFunction("resolveListAnchorY"), extractFunction("resetList")].join("\n"), context);
  return {context, state, libList, renders: () => renders};
}

const rows = (n) => Array.from({length: n}, (_, i) => ({kind: "track", rel: "t" + i}));

test("far-down selection on return is rendered at its pre-entry viewport Y", () => {
  const {context, state, libList, renders} = open({count: 2000, sel: 1500, liveY: 202});
  context.resetList(rows(2000));
  assert.equal(state.sel, 1500);
  assert.ok(renders() >= 1, "fix re-renders the virtual window");
  assert.ok(libList._dpProgrammaticUntil > 0, "scroll is marked programmatic");
  const row = libList.querySelector(".ipodItem.sel");
  assert.ok(row, "selected row must be rendered after return");
  assert.ok(Math.abs(row.getBoundingClientRect().top - 202) <= 1);
});

test("short list keeps the selected row at its pre-entry viewport Y", () => {
  const {context, state, libList} = open({count: 20, sel: 10, liveY: 202});
  context.resetList(rows(20));
  assert.equal(state.sel, 10);
  const row = libList.querySelector(".ipodItem.sel");
  assert.ok(row, "selected row must be rendered");
  assert.ok(Math.abs(row.getBoundingClientRect().top - 202) <= 1);
});
