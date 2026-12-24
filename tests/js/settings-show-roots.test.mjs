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

function makeContext({roots, loadConfig, sync, summary, updates}) {
  const drawn = [];
  const context = {
    console,
    state: {roots, rootsLoaded: true, rootCategoryCounts: new Map(), rootView: null, current: null, history: [], items: [], root: null},
    showNowPlaying() {},
    rootViewObj: () => ({kind: "roots", label: "", load: async () => {}}),
    loadConfig,
    syncPlaybackFromServer: sync,
    apiGet: async () => summary,
    resetList(items) { drawn.push(items); context.state.items = items; },
    maybeStartSetupWizard: async () => {},
    DebriPod: {rowSystem: {updatePanel: () => updates.push("panel")}},
  };
  context.window = context;
  vm.createContext(context);
  const code = [
    'const DEFAULT_AGGREGATE_ROOT = {id:"__all__", name:"Library", mode:"metadata"};',
    functionSource(settings, "applyPlaylistsOverview"),
    functionSource(settings, "rootItems"),
    functionSource(settings, "showRoots"),
    "this.showRoots = showRoots;",
  ].join("\n");
  vm.runInContext(code, context);
  return {context, drawn};
}

test("showRoots draws immediately from known roots and fills counts after settle", async () => {
  const updates = [];
  let releaseSync;
  const syncDone = new Promise(resolve => { releaseSync = resolve; });
  const {context, drawn} = makeContext({
    roots: [{id: "r1"}],
    loadConfig: async () => ({roots: [{id: "r1"}]}),
    sync: () => syncDone,
    summary: {categories: [{key: "artists", count: 5}, {key: "playlists", count: 2, smart_count: 1, playlist_names: ["Mix", "Night"]}]},
    updates,
  });
  const pending = context.showRoots(false);
  assert.equal(drawn.length, 1, "first draw happens before any await");
  assert.equal(drawn[0].find(item => item.cat === "artists").count, undefined);
  releaseSync();
  await pending;
  assert.equal(drawn.length, 1, "no redraw when the empty state is unchanged");
  assert.equal(context.state.rootCategoryCounts.get("artists"), 5);
  assert.equal(context.state.items.find(item => item.cat === "artists").count, 5);
  const playlists = context.state.items.find(item => item.cat === "playlists");
  assert.equal(playlists.count, 2);
  assert.equal(playlists.smart_count, 1);
  assert.deepEqual(playlists.playlist_names, ["Mix", "Night"]);
  assert.deepEqual(updates, ["panel"]);
});

test("showRoots redraws once when roots arrive and the empty state changes", async () => {
  const updates = [];
  const {context, drawn} = makeContext({
    roots: [],
    loadConfig: async () => { context_state.roots = [{id: "r1"}]; return {roots: [{id: "r1"}]}; },
    sync: async () => {},
    summary: {categories: []},
    updates,
  });
  var context_state = context.state;
  await context.showRoots(true);
  assert.equal(drawn.length, 2);
  assert.ok(drawn[0].some(item => String(item.label).startsWith("No library folders")));
  assert.ok(!drawn[1].some(item => String(item.label).startsWith("No library folders")));
});
