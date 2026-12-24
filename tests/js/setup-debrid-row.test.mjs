import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const settings = fs.readFileSync(new URL("../../debripod/static/js/settings-ui.js", import.meta.url), "utf8");

test("setup and Settings share one debrid token row", ()=>{
  assert.match(settings, /rows\.unshift\(debridTokenRow\(/);
  const start = settings.indexOf('setupPage === "debrid"){');
  const page = settings.slice(start, settings.indexOf('setupPage === "skip_tools_confirm"', start));
  assert.match(page, /items\.push\(debridTokenRow\(/);
  assert.doesNotMatch(page, /DEBRID_PROVIDER_ROWS\.forEach/);
});

test("the shared row names the connected service", ()=>{
  const source = settings.match(/function debridTokenRow\([\s\S]*?\n  \}/)[0];
  const row = new Function(source + "; return debridTokenRow;")();
  assert.match(row("torbox", "TorBox").sub_label, /^Connected to TorBox/);
  assert.match(row("", "").sub_label, /^Not connected/);
  assert.equal(row("", "").kind, "debrid_token");
});

test("connecting a token during setup returns to the setup page", ()=>{
  const connect = settings.match(/async function connectDebridToken\([\s\S]*?\n  \}\n/)[0];
  assert.match(connect, /view\.kind === "setupwizard"\) await viewSetupWizardPage\("debrid", false\)/);
});
