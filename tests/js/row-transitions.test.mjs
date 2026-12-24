import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  planRowMutation,
  adaptiveOverscanRows,
} = require("../../debripod/static/js/row-transitions.js");

test("keyed replacement identifies retained, inserted, removed, and selection", () => {
  const plan = planRowMutation(
    [{key: "a"}, {key: "b"}, {key: "c"}],
    [{key: "a"}, {key: "x"}, {key: "c"}],
    (item) => item.key,
    "c",
  );
  assert.deepEqual(plan.retained.map((row) => row.key), ["a", "c"]);
  assert.deepEqual(plan.inserted.map((row) => row.key), ["x"]);
  assert.deepEqual(plan.removed.map((row) => row.key), ["b"]);
  assert.equal(plan.selectionIndex, 2);
});

test("reduced motion bypasses intermediate animation state", () => {
  const plan = planRowMutation([], [{key: "a"}], (item) => item.key, "", {reducedMotion: true});
  assert.equal(plan.animate, false);
});

test("adaptive overscan stays small at rest and bounded at scroll velocity", () => {
  const idle = adaptiveOverscanRows(560, 56, 0);
  assert.ok(idle >= 2 && idle <= 4);
  assert.ok(adaptiveOverscanRows(560, 56, 0.01) <= 16);
  assert.ok(adaptiveOverscanRows(560, 56, 99) >= 15);
});

test("selection stays on the same row when several rows share one identity", () => {
  // Task file rows used to all carry the task id; selecting the second file
  // must not jump to the last duplicate after the list is rebuilt.
  const rows = [{key: "action"}, {key: "task"}, {key: "task"}, {key: "task"}, {key: "task"}];
  const plan = planRowMutation(rows, rows.map((row) => ({...row})), (item) => item.key, "task", {selectedIndex: 2});
  assert.equal(plan.selectionIndex, 2);
  const byKey = planRowMutation(rows, rows.map((row) => ({...row})), (item) => item.key, "task");
  assert.equal(byKey.selectionIndex, 1);
});
