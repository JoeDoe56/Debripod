import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

// Source-level check: the Info screen's top "DebriPod" row shows the short commit only.
const settings = fs.readFileSync("debripod/static/js/settings-ui.js", "utf8");

test("Info row's first pill is the short commit, with 'unknown commit' as fallback", () => {
  const start = settings.indexOf("const commit = (APP_INFO && APP_INFO.short_commit)");
  const end = settings.indexOf('label:"DebriPod"', start);
  assert.ok(start > 0 && end > start, "DebriPod info row is present");
  const row = settings.slice(start, end);
  assert.match(row, /APP_INFO\.short_commit\) \? String\(APP_INFO\.short_commit\) : "unknown commit"/);
  assert.match(row, /const vPills = \[commit\];/);
  assert.match(row, /vPills\.push\(\{text:"dirty", tone:"warn"\}\)/);
  assert.doesNotMatch(row, /vdev|display_version|source: /);
});
