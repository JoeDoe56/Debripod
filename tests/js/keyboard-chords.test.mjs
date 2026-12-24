import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {resolveKeyboardBinding, resolveControlCommand, createShiftChord} = require("../../debripod/static/js/control-dispatcher.js");

function press(chord, key, flags) {
  return chord.keydown(key, Object.assign({shift: true}, flags || {}));
}

test("Shift+A alone starts the left hold, which opens history", () => {
  assert.deepEqual(resolveKeyboardBinding("A", {shift: true}), {type: "chord_start", key: "a", control: "left"});
  assert.equal(resolveControlCommand("hold", "left", "list", {}), "open_history");
});

test("Shift+A then S is lyrics", () => {
  const chord = createShiftChord();
  assert.equal(press(chord, "A").type, "chord_start");
  assert.deepEqual(press(chord, "S"), {type: "toggle", name: "lyrics"});
});

test("Shift+S then A is the action pick on the left (play_after)", () => {
  const chord = createShiftChord();
  assert.deepEqual(press(chord, "S"), {type: "action_open"});
  assert.deepEqual(press(chord, "A", {actionOpen: true}), {type: "action_pick", position: "left"});
});

test("Shift+Space then S is random, and the other swipe-in chords match the touch map", () => {
  const chord = createShiftChord();
  press(chord, " ");
  assert.deepEqual(press(chord, "S"), {type: "toggle", name: "random"});
  press(chord, "D");
  assert.deepEqual(press(chord, "S"), {type: "toggle", name: "info_panel"});
  press(chord, "W");
  assert.deepEqual(press(chord, "S"), {type: "toggle", name: "fullscreen"});
});

test("a chord is consumed once; the next Shift+S opens action mode again", () => {
  const chord = createShiftChord();
  press(chord, "A");
  press(chord, "S");
  assert.deepEqual(press(chord, "S"), {type: "action_open"});
});

test("releasing the first key before a second key cancels the chord", () => {
  const chord = createShiftChord();
  press(chord, "A");
  assert.equal(chord.keyup("a"), true);
  assert.deepEqual(press(chord, "S"), {type: "action_open"});
});

test("auto-repeat of the first key keeps the chord alive", () => {
  const chord = createShiftChord();
  press(chord, "A");
  assert.equal(press(chord, "A", {repeat: true}), null);
  assert.deepEqual(press(chord, "S"), {type: "toggle", name: "lyrics"});
});

test("any other second key runs nothing and clears the chord", () => {
  const chord = createShiftChord();
  press(chord, "A");
  assert.equal(press(chord, "Q"), null);
  assert.deepEqual(press(chord, "S"), {type: "action_open"});
});

test("Shift+A then D is not a chord; modified keys are ignored", () => {
  const chord = createShiftChord();
  press(chord, "A");
  assert.equal(press(chord, "D"), null);
  assert.equal(resolveKeyboardBinding("S", {shift: true, ctrl: true}), null);
});

test("removed keys no longer run: Shift+Z, Shift+C and Shift+X do nothing", () => {
  assert.equal(resolveKeyboardBinding("Z", {shift: true}), null);
  assert.equal(resolveKeyboardBinding("C", {shift: true}), null);
  assert.equal(resolveKeyboardBinding("X", {shift: true}), null);
});
