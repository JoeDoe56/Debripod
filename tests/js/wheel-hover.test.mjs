import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {isHoverMove} = require("../../debripod/static/js/wheel-interaction.js");

test("a mouse with no button held is hovering, so it does not turn the wheel", () => {
  assert.equal(isHoverMove({pointerType: "mouse", buttons: 0}), true);
});

test("a mouse drag (button held) and touch or pen moves still turn the wheel", () => {
  assert.equal(isHoverMove({pointerType: "mouse", buttons: 1}), false);
  assert.equal(isHoverMove({pointerType: "touch", buttons: 0}), false);
  assert.equal(isHoverMove({pointerType: "pen", buttons: 0}), false);
});

test("the wheel pointermove handler returns early for mouse hover before rotating", () => {
  const src = require("node:fs").readFileSync("debripod/static/js/wheel-controls.js", "utf8");
  const handler = src.slice(src.indexOf('wheel.addEventListener("pointermove"'), src.indexOf("function wheelPointerEnd"));
  assert.match(handler, /pointerType === "mouse" && !ev\.buttons\)/);
  assert.ok(handler.indexOf("return;") < handler.indexOf("moveWheelRotationPointer(ev)"));
});

test("a hover move ends a wheel drag whose pointerup was lost (trackpad tap-to-click)", () => {
  const src = require("node:fs").readFileSync("debripod/static/js/wheel-controls.js", "utf8");
  const handler = src.slice(src.indexOf('wheel.addEventListener("pointermove"'), src.indexOf("function wheelPointerEnd"));
  assert.match(handler, /if\(wheelPointerDown\) wheelPointerEnd\(ev\);\s*return;/);
});

test("the wheel button pointermove handler ignores mouse hover", () => {
  const src = require("node:fs").readFileSync("debripod/static/js/wheel-controls.js", "utf8");
  const start = src.indexOf('el.addEventListener("pointermove"');
  const handler = src.slice(start, src.indexOf("moveWheelRotationPointer(ev)", start));
  assert.match(handler, /pointerType === "mouse" && !ev\.buttons\) return;/);
});
