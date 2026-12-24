import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const css = fs.readFileSync(new URL("../../debripod/static/debripod.css", import.meta.url), "utf8");

test("text inputs on rows have no box or highlight", ()=>{
  // An element + attribute selector would override .libInlineInput.
  assert.doesNotMatch(css, /input\[type="text"\]/);
  assert.doesNotMatch(css, /\.ipodItem\.editing\s*\{/);
  const rule = css.match(/\.libInlineInput\{([^}]*)\}/)[1];
  for(const line of [/border: none/, /outline: none/, /box-shadow: none/, /background: transparent/]) assert.match(rule, line);
});
