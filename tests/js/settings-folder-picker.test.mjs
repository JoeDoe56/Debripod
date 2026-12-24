import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const settings = fs.readFileSync("debripod/static/js/settings-ui.js", "utf8");

test("non-owners skip the folder picker and a manual picker 403 is remembered", () => {
  assert.match(settings, /async function settingsPickPath\(kind\)\{[\s\S]*?if\(nonOwnerAccount\(\)\) return "";/);
  assert.match(settings, /async function setupPickPath\(kind\)\{[\s\S]*?if\(nonOwnerAccount\(\)\) return "";/);
  assert.match(settings, /if\(res && res\.status === 403 && res\.json && res\.json\.manual\)\{ state\.authRole = "user"; state\.pickerDenied = true; \}/);
});

test("manual folder entry shows the owner-allowed hint for non-owners and the picker-denied message after a 403", () => {
  assert.match(settings, /Folders must be inside the locations the owner allows\./);
  assert.match(settings, /The system folder picker is only available to the owner\. Enter the path manually\./);
  assert.match(settings, /path\." \+ \(type === "file" \? "" : manualFolderHint\(\)\)/);
});
