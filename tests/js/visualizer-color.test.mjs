import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("../../debripod/static/js/visualizer-engine.js", import.meta.url), "utf8");

test("the brightness limit scales the color channels together", () => {
  assert.ok(!source.includes("vec3(brightnessCap)"), "a limit per channel turns light colors gray");
  assert.ok(source.includes("float peak=max(rgb.r,max(rgb.g,rgb.b));"));
  assert.ok(source.includes("rgb*=min(1.0,min(1.0,brightnessCap)/max(peak,0.0001));"));
});
