import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const css = readFileSync(new URL("../../debripod/static/row-system.css", import.meta.url), "utf8");

test("long lines of any selected row can scroll, first and second alike", () => {
  const visible = css.indexOf(".ipodItem.dpStandardRow .dpRowSecondary{overflow:visible;}");
  const match = css.match(/\.ipodItem\.dpStandardRow\.sel \.hScrollTextScrollable\{([^}]*)\}/);
  assert.ok(match, "the selected row has a scrolling rule");
  assert.ok(match.index > visible, "it comes after the rule that keeps lines unclipped");
  assert.match(match[1], /overflow-x:auto/);
  assert.match(match[1], /overflow-y:hidden/);
});
