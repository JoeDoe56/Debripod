import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {createBrowserPlaybackQueueController} = require("../../debripod/static/js/playback-queue.js");

function memoryStorage(){
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

const audio = (rel) => ({media: "audio", root_id: "music", rel, source: "library"});

function fakeWindow(playbackSession){
  return {
    state: {
      shuffleEnabled: globalThis.localStorage.getItem("debripod_shuffle") === "1",
      playlist: [],
      videoPlaylist: [],
      streamQueue: [],
      playIndex: -1,
      playbackQueue: {items: [], index: -1, shuffle: false, shuffleOrder: [], version: 0},
      playbackSession,
    },
  };
}

test("shuffle saved as on stays on when a session without a shuffle field is restored", () => {
  globalThis.localStorage = memoryStorage();
  globalThis.localStorage.setItem("debripod_shuffle", "1");
  const win = fakeWindow({queue: [audio("a.mp3"), audio("b.mp3"), audio("c.mp3")], queueIndex: 1, history: []});
  const controller = createBrowserPlaybackQueueController(win);
  assert.equal(controller.state.shuffle, true);
  assert.equal(win.state.shuffleEnabled, true);
  assert.equal(controller.state.shuffleOrder.length, 3);
});

test("shuffle stays on across a queue replace from the server", () => {
  globalThis.localStorage = memoryStorage();
  globalThis.localStorage.setItem("debripod_shuffle", "1");
  const win = fakeWindow({queue: [], queueIndex: -1, history: []});
  const controller = createBrowserPlaybackQueueController(win);
  controller.replaceFromPlayableList([audio("a.mp3"), audio("b.mp3"), audio("c.mp3")], audio("b.mp3"));
  assert.equal(controller.state.shuffle, true);
  assert.equal(win.state.shuffleEnabled, true);
  assert.equal(controller.state.shuffleOrder[0], controller.state.index);
});

test("queue rows follow shuffle order with the current item first", () => {
  globalThis.localStorage = memoryStorage();
  const win = fakeWindow({queue: [], queueIndex: -1, history: []});
  const controller = createBrowserPlaybackQueueController(win);
  controller.replaceFromPlayableList([audio("a.mp3"), audio("b.mp3"), audio("c.mp3"), audio("d.mp3")], audio("c.mp3"));
  controller.setShuffle(true);
  const entries = controller.orderedEntries();
  assert.equal(entries.length, 4);
  assert.equal(entries[0].canonicalIndex, controller.state.index);
  assert.deepEqual(entries.map((entry) => entry.canonicalIndex).sort(), [0, 1, 2, 3]);
});

test("next and previous follow the shuffled order, not the list order", async () => {
  globalThis.localStorage = memoryStorage();
  const played = [];
  const win = fakeWindow({queue: [], queueIndex: -1, history: []});
  win.startAudioFromItem = async (item) => played.push(item.rel);
  const controller = createBrowserPlaybackQueueController(win);
  controller.replaceFromPlayableList([audio("a.mp3"), audio("b.mp3"), audio("c.mp3"), audio("d.mp3")], audio("a.mp3"));
  controller.setShuffle(true);
  const order = controller.orderedIndexes();
  await controller.next();
  assert.equal(controller.state.index, order[1]);
  await controller.previous();
  assert.equal(controller.state.index, order[0]);
  assert.equal(played.length, 2);
});
