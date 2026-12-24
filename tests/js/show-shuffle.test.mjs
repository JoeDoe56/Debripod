import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const {createPlaybackQueueController} = require("../../debripod/static/js/playback-queue.js");
const uiSource = readFileSync(new URL("../../debripod/static/js/now-playing-ui.js", import.meta.url), "utf8");

function seekModeBottomLabel({video, shuffleEnabled}) {
  const start = uiSource.indexOf("function updateWheelLabels(){");
  const end = uiSource.indexOf("\nfunction adjustSeekPreview", start);
  assert.ok(start >= 0 && end > start, "updateWheelLabels must remain present");
  const labels = {};
  const sandbox = {
    window: {},
    document: {getElementById: () => null, querySelector: (selector) => ({selector})},
    nowPlaying: {style: {display: "block"}},
    seekMode: true,
    state: {shuffleEnabled, now: {media: video ? "video" : "audio"}},
    lastfmState: {},
    isVideoActive: () => video,
    wheelMedia: () => ({paused: false}),
    setWheelLabel: (el, name, active) => { labels[el.selector] = {name, active}; },
  };
  vm.runInNewContext(uiSource.slice(start, end) + "\nupdateWheelLabels();", sandbox);
  return labels[Object.keys(labels).find((selector) => selector.includes("wlBottom"))];
}

test("seek mode shows the shuffle button for shows as well as music", () => {
  for (const video of [true, false]) {
    for (const shuffleEnabled of [true, false]) {
      assert.deepEqual(seekModeBottomLabel({video, shuffleEnabled}), {name: "shuffle", active: shuffleEnabled});
    }
  }
});

test("turning shuffle off puts a show's episodes back in order", () => {
  const items = Array.from({length: 6}, (_unused, index) => ({
    kind: "file", media: "video", root_id: "shows", rel: `Show/S01E0${index + 1}.mkv`, label: `Episode ${index + 1}`,
  }));
  const queue = createPlaybackQueueController({items, index: 2, shuffle: true, shuffleOrder: [2, 5, 0, 4, 1, 3]});
  assert.deepEqual(queue.orderedIndexes(), [2, 5, 0, 4, 1, 3]);
  queue.setShuffle(false);
  assert.deepEqual(queue.orderedIndexes(), [0, 1, 2, 3, 4, 5]);
  assert.equal(queue.current().rel, "Show/S01E03.mkv");
});
