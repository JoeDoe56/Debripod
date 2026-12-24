import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../debripod/static/js/library-browser.js", import.meta.url), "utf8");

test("settings logout posts to /logout and no longer navigates there by GET", () => {
  assert.equal(source.includes('window.location.href = "/logout"'), false);
  assert.match(source, /fetch\("\/logout", \{method: "POST"/);
  assert.match(source, /window\.location\.href = "\/login\?logged_out=1"/);
});

const authPage = readFileSync(new URL("../../debripod/static/js/auth-page.js", import.meta.url), "utf8");

test("login page does not start a passkey sign-in by itself right after logout", () => {
  assert.match(authPage, /has\("logged_out"\)/);
  assert.match(authPage, /if\(supported && !justLoggedOut\) signInWithPasskey\(true\);/);
});
