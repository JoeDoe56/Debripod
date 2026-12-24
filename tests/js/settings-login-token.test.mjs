import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const settings = fs.readFileSync("debripod/static/js/settings-ui.js", "utf8");

test("owner account view adds a New login token row per user", () => {
  assert.match(settings, /const isOwner = String\(\(js && js\.role\) \|\| ""\) === "owner";/);
  assert.match(settings, /action:"issue_login_token:"\+name/);
});

test("login token action posts to the owner route and shows the token once with a copy note", () => {
  assert.match(settings, /apiPost\("\/api\/auth\/users\/token", \{username\}\)/);
  assert.match(settings, /It is not shown again\. Older login tokens for this user no longer work\./);
  assert.match(settings, /saveLabel:"Copy token"/);
});
