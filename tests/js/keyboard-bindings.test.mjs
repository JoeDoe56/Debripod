import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {resolveKeyboardBinding} = require("../../debripod/static/js/control-dispatcher.js");
const {createInteraction} = require("../../debripod/static/js/wheel-interaction.js");

function allActions() {
  return {
    toggle_like: {action: "toggle_like", enabled: true},
    add_to_playlist: {action: "add_to_playlist", enabled: true},
    play_next: {action: "play_next", enabled: true},
    play_after: {action: "play_after", enabled: true},
  };
}

test("Shift+W/A/D/Space hold the touch hold controls; plain keys keep taps", () => {
  assert.deepEqual(resolveKeyboardBinding("W", {shift: true}), {type: "chord_start", key: "w", control: "top"});
  assert.deepEqual(resolveKeyboardBinding("a", {shift: true}), {type: "chord_start", key: "a", control: "left"});
  assert.deepEqual(resolveKeyboardBinding("D", {shift: true}), {type: "chord_start", key: "d", control: "right"});
  assert.deepEqual(resolveKeyboardBinding(" ", {shift: true}), {type: "chord_start", key: " ", control: "bottom"});
  assert.deepEqual(resolveKeyboardBinding("w", {}), {type: "tap", control: "top"});
  assert.deepEqual(resolveKeyboardBinding(" ", {}), {type: "tap", control: "bottom"});
});

test("Shift+S opens action mode; repeats and modified keys are ignored", () => {
  assert.deepEqual(resolveKeyboardBinding("S", {shift: true}), {type: "action_open"});
  assert.equal(resolveKeyboardBinding("S", {shift: true, repeat: true}), null);
  assert.equal(resolveKeyboardBinding("W", {shift: true, repeat: true}), null);
  assert.equal(resolveKeyboardBinding("w", {ctrl: true}), null);
  assert.equal(resolveKeyboardBinding("a", {alt: true}), null);
  assert.equal(resolveKeyboardBinding("d", {meta: true}), null);
});

test("a held Space never repeats play/pause, with or without Shift", () => {
  assert.equal(resolveKeyboardBinding(" ", {shift: true, repeat: true}), null);
  // Shift released before Space: the remaining repeats are plain Space.
  assert.equal(resolveKeyboardBinding(" ", {repeat: true}), null);
  assert.deepEqual(resolveKeyboardBinding("e", {repeat: true}), {type: "tap", control: "scroll_forward"});
});

test("while action mode is open, Shift+W/A/D/Space pick and Escape cancels", () => {
  assert.deepEqual(resolveKeyboardBinding("W", {shift: true, actionOpen: true}), {type: "action_pick", position: "top"});
  assert.deepEqual(resolveKeyboardBinding(" ", {shift: true, actionOpen: true}), {type: "action_pick", position: "bottom"});
  assert.deepEqual(resolveKeyboardBinding("Escape", {actionOpen: true}), {type: "action_cancel"});
  assert.equal(resolveKeyboardBinding("Escape", {actionOpen: false}), null);
});

test("Z, X and F are no standalone bindings; C toggles the playback pills", () => {
  for (const key of ["z", "x", "F", "f"]) assert.equal(resolveKeyboardBinding(key, {}), null);
  assert.deepEqual(resolveKeyboardBinding("c", {}), {type: "toggle", name: "pills"});
  assert.deepEqual(resolveKeyboardBinding("C", {}), {type: "toggle", name: "pills"});
  assert.equal(resolveKeyboardBinding("c", {repeat: true}), null);
  assert.equal(resolveKeyboardBinding("C", {shift: true}), null);
  assert.equal(resolveKeyboardBinding("c", {ctrl: true}), null);
  assert.equal(resolveKeyboardBinding("c", {meta: true}), null);
});

test("keyboard action mode picks the action in the chosen direction exactly once", () => {
  const picked = [];
  const wheel = createInteraction({
    actionsForTarget: () => allActions(),
    callbacks: {action: (action) => picked.push(action)},
  });
  assert.equal(wheel.beginKeyboardAction(), true);
  assert.equal(wheel.keyboardActionActive(), true);
  assert.equal(wheel.pickKeyboardAction("right"), true);
  assert.deepEqual(picked, ["play_next"]);
  assert.equal(wheel.keyboardActionActive(), false);
  assert.equal(wheel.pickKeyboardAction("top"), false);
  assert.deepEqual(picked, ["play_next"]);
});

test("cancelling keyboard action mode runs no action", () => {
  const picked = [];
  const wheel = createInteraction({
    actionsForTarget: () => allActions(),
    callbacks: {action: (action) => picked.push(action)},
  });
  assert.equal(wheel.beginKeyboardAction(), true);
  assert.equal(wheel.cancelKeyboardAction("escape"), true);
  assert.equal(wheel.keyboardActionActive(), false);
  assert.equal(wheel.isActive(), false);
  assert.deepEqual(picked, []);
});
