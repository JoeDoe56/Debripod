import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const {createPlaybackQueueController, normalizeQueueItem} = require("../../debripod/static/js/playback-queue.js");
const source = fs.readFileSync("debripod/static/js/search-tasks-ui.js", "utf8");

function functionSource(name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `${name} is available`);
  return match[0];
}

function loadRowBuilder(queue) {
  const shared = {playbackQueue: queue};
  const context = {window: {DebriPod: shared}, DebriPod: shared, queueItemLabel: (item) => item.rel};
  vm.createContext(context);
  vm.runInContext(`${functionSource("buildPlaybackQueueItems")}\nthis.build = buildPlaybackQueueItems;`, context);
  return context.build;
}

const audio = (rel) => normalizeQueueItem({media: "audio", root_id: "music", rel, source: "library"});

test("queue rows follow shuffled order and mark the playing row with Now", () => {
  const queue = createPlaybackQueueController();
  queue.replaceFromPlayableList([audio("a.mp3"), audio("b.mp3"), audio("c.mp3"), audio("d.mp3")], audio("c.mp3"));
  queue.setShuffle(true);
  const rows = loadRowBuilder(queue)();
  assert.equal(rows.length, 4);
  assert.deepEqual(Array.from(rows, (row) => row.queueIndex), queue.orderedIndexes());
  const nowRows = rows.filter((row) => row.pills[0] === "Now");
  assert.equal(nowRows.length, 1);
  assert.equal(nowRows[0].queueIndex, queue.state.index);
});

test("opening the queue starts the cursor on the playing row", () => {
  assert.match(source, /const nowRow = queue \? rows\.findIndex\(\(row\)=>row\.kind === "queue_item" && Number\(row\.queueIndex\) === Number\(queue\.state\.index\)\) : -1;/);
  assert.match(source, /selectionIndex:nowRow/);
});

test("the playing queue row carries the waveform symbol", () => {
  assert.match(source, /symbol:isNow \? "waveform" : ""/);
});
