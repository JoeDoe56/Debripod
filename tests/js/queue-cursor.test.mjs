import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const {createPlaybackQueueController, normalizeQueueItem} = require("../../debripod/static/js/playback-queue.js");
const source = fs.readFileSync("debripod/static/js/search-tasks-ui.js", "utf8");

function fn(name) {
  const match = source.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}\\n`));
  assert.ok(match, `${name} is available`);
  return match[0];
}

const audio = (rel) => normalizeQueueItem({media: "audio", root_id: "music", rel, source: "library"});

async function openQueue(queue) {
  const shared = {playbackQueue: queue};
  const ctx = {
    DebriPod: shared,
    queueItemLabel: (item) => item.rel,
    showNowPlaying() {},
    sel: 0,
    rows: null,
    setView: async (opts) => { await opts.load(); },
    resetList(rows) { ctx.rows = rows; ctx.sel = 0; },
  };
  ctx.window = {DebriPod: shared, replaceListItems(rows, opts) { ctx.rows = rows; ctx.sel = opts.selectionIndex; }};
  vm.createContext(ctx);
  vm.runInContext(`${fn("buildPlaybackQueueItems")}\n${fn("viewPlaybackQueue")}\nthis.viewPlaybackQueue = viewPlaybackQueue;`, ctx);
  await ctx.viewPlaybackQueue(false);
  return ctx;
}

function fixture() {
  const queue = createPlaybackQueueController();
  queue.replaceFromPlayableList([audio("a.mp3"), audio("b.mp3"), audio("c.mp3"), audio("d.mp3")], audio("c.mp3"));
  return queue;
}

test("with shuffle off, opening the queue selects the playing row", async () => {
  const queue = fixture();
  const ctx = await openQueue(queue);
  assert.equal(ctx.sel, queue.state.index);
  assert.equal(ctx.rows[ctx.sel].queueIndex, queue.state.index);
  assert.equal(ctx.rows[ctx.sel].symbol, "waveform");
  assert.ok(ctx.rows[ctx.sel].pills.includes("Now"));
});

test("with shuffle on, the selected row is the playing row at its shuffled position", async () => {
  const queue = fixture();
  queue.setShuffle(true);
  const ctx = await openQueue(queue);
  const expected = queue.orderedEntries().find((entry) => entry.canonicalIndex === queue.state.index).orderIndex;
  assert.equal(ctx.sel, expected);
  assert.equal(ctx.rows[ctx.sel].queueIndex, queue.state.index);
  assert.equal(ctx.rows.filter((row) => row.symbol === "waveform").length, 1);
});
