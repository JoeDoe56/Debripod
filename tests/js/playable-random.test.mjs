import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";
import {readFileSync} from "node:fs";

const require = createRequire(import.meta.url);
const {playableIndexes, isPlayableList} = require("../../debripod/static/js/playback-queue.js");

const track = (n) => ({kind: "track", media: "audio", root: {id: "r"}, rel: `a/${n}.mp3`, label: `Song ${n}`});

test("an album or songs list of tracks is playable and every track is a random candidate", () => {
  const items = [track(1), track(2), track(3)];
  assert.equal(isPlayableList(items), true);
  assert.deepEqual(playableIndexes(items), [0, 1, 2]);
});

test("info, up and random rows do not stop a track list from being playable", () => {
  const items = [{kind: "up"}, {kind: "info"}, track(1), {kind: "random"}, track(2)];
  assert.equal(isPlayableList(items), true);
  assert.deepEqual(playableIndexes(items), [2, 4]);
});

test("a folder list with subfolders is not a playable list", () => {
  const items = [{kind: "folder", label: "Sub"}, track(1)];
  assert.equal(isPlayableList(items), false);
});

test("disabled tracks are skipped and files count only when audio or video", () => {
  assert.deepEqual(playableIndexes([{...track(1), disabled: true}, track(2)]), [1]);
  assert.equal(isPlayableList([{kind: "file", media: "image"}]), false);
  assert.equal(isPlayableList([{kind: "file", media: "video"}]), true);
});

test("an empty or loading-only list is not playable", () => {
  assert.equal(isPlayableList([]), false);
  assert.equal(isPlayableList([{kind: "loading"}]), false);
});

test("the library random action asks the playable helper before the Random row rules", () => {
  const src = readFileSync("debripod/static/js/library-browser.js", "utf8");
  assert.match(src, /const playableList = !!\(queueApi\.isPlayableList && queueApi\.isPlayableList\(state\.items\)\);/);
  assert.match(src, /if\(!playableList && !_shouldAddRandom\(state\.items\)\) return false;/);
});
