import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {resolveKeyboardBinding} = require("../../debripod/static/js/control-dispatcher.js");
const {build, LEFT, RIGHT} = await import("../../Scripts/make-binds-svg.mjs");

test("binds.svg is up to date with Scripts/make-binds-svg.mjs", () => {
  const file = fs.readFileSync(path.resolve(here, "../../debripod/static/icons/binds.svg"), "utf8");
  assert.equal(file, build());
});

test("every key shown in the Binds picture is a real binding", () => {
  const plain = {Q: "q", E: "e", C: "c", W: "w", A: "a", S: "s", D: "d", Space: " "};
  const shift = {"⇧W": "w", "⇧A": "a", "⇧D": "d", "⇧S": "s", "⇧Space": " "};
  for(const [action, , keys] of [...LEFT, ...RIGHT]){
    for(let i = 0; i < keys.length; i++){
      const k = keys[i];
      if(k === "then") continue;
      if(keys[i + 1] === "then"){
        const first = shift[k];
        const chord = resolveKeyboardBinding(plain[keys[i + 2]], {shift: true, chordFirst: first});
        assert.ok(chord && chord.type === "toggle", action + ": " + k + " then " + keys[i + 2]);
        i += 2;
      }else if(k.startsWith("hold ")){
        const b = resolveKeyboardBinding(shift[k.slice(5)], {shift: true});
        assert.ok(b && (b.type === "chord_start" || b.type === "action_open"), action + ": " + k);
      }else{
        assert.ok(resolveKeyboardBinding(plain[k], {}), action + ": " + k);
      }
    }
  }
});
