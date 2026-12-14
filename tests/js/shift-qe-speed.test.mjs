import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";
import {readFileSync} from "node:fs";

const require = createRequire(import.meta.url);
const {resolveKeyboardBinding, createShiftChord} = require("../../debripod/static/js/control-dispatcher.js");

test("Q and E without Shift keep their single-step taps", () => {
  assert.deepEqual(resolveKeyboardBinding("q", {}), {type: "tap", control: "scroll_back"});
  assert.deepEqual(resolveKeyboardBinding("E", {}), {type: "tap", control: "scroll_forward"});
});

test("Shift+Q and Shift+E step 3 times per repeat", () => {
  assert.deepEqual(resolveKeyboardBinding("Q", {shift: true, repeat: true}), {type: "tap", control: "scroll_back", steps: 3});
  assert.deepEqual(resolveKeyboardBinding("e", {shift: true}), {type: "tap", control: "scroll_forward", steps: 3});
});

test("Shift+Q is not a chord start, so Shift+Q then Shift+A then S still works", () => {
  const chord = createShiftChord();
  const q = chord.keydown("Q", {shift: true});
  assert.equal(q.type, "tap");
  assert.equal(chord.keydown("A", {shift: true}).type, "chord_start");
  assert.deepEqual(chord.keydown("S", {shift: true}), {type: "toggle", name: "lyrics"});
});

test("Shift+Q while Shift+A is pending does not run a chord", () => {
  const chord = createShiftChord();
  chord.keydown("A", {shift: true});
  assert.equal(chord.keydown("Q", {shift: true}), null);
});

test("wheel-controls passes the step count from the binding into the selection queue", () => {
  const src = readFileSync("debripod/static/js/wheel-controls.js", "utf8");
  assert.match(src, /queueSelectionStep\(control, binding\.steps\)/);
  assert.match(src, /selectionStepDelta\+=direction\*count;/);
});

const browserDispatch = require("../../debripod/static/js/control-dispatcher.js").createBrowserControlDispatcher;

function nowPlayingWin(extra){
  const calls = [];
  const win = Object.assign({
    nowPlaying: {style: {display: "block"}}, seekMode: false, seekChanged: false,
    adjustVolumeStep: (dir) => calls.push(["vol", dir]),
    adjustSeekPreview: (dir) => calls.push(["seek", dir]),
  }, extra || {});
  return {win, calls};
}

test("Shift+Q/E in Now Playing changes volume 3 steps per repeat", async () => {
  const {win, calls} = nowPlayingWin();
  const d = browserDispatch(win);
  await d.dispatch("wheel_step", "scroll_forward", {steps: 3});
  await d.dispatch("wheel_step", "scroll_back", {steps: 3});
  assert.deepEqual(calls, [["vol", 1], ["vol", 1], ["vol", 1], ["vol", -1], ["vol", -1], ["vol", -1]]);
});

test("Shift+Q/E in seek mode moves the seek preview 3 steps per repeat", async () => {
  const {win, calls} = nowPlayingWin({seekMode: true});
  await browserDispatch(win).dispatch("wheel_step", "scroll_forward", {steps: 3});
  assert.deepEqual(calls, [["seek", 1], ["seek", 1], ["seek", 1]]);
});

test("plain Q/E in Now Playing still changes volume once", async () => {
  const {win, calls} = nowPlayingWin();
  await browserDispatch(win).dispatch("keyboard", "scroll_forward");
  assert.deepEqual(calls, [["vol", 1]]);
});
