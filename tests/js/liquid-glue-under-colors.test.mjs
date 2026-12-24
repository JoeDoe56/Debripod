import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const glue = fs.readFileSync(path.resolve(here, "../../debripod/static/js/liquid-glue.js"), "utf8");

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} must remain independently testable`);
  const open = source.indexOf("{", start);
  let depth = 0;
  let quote = "";
  let escaped = false;
  for(let i = open; i < source.length; i++){
    const ch = source[i];
    if(quote){
      if(escaped) escaped = false;
      else if(ch === "\\") escaped = true;
      else if(ch === quote) quote = "";
      continue;
    }
    if(ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if(ch === "{") depth += 1;
    else if(ch === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${name} body is not balanced`);
}

function harness(){
  const clock = {t: 1000};
  const props = {
    "--theme-visualizer-a": "rgba(10,132,255,.42)",
    "--theme-visualizer-b": "rgba(94,92,230,.30)",
    "--theme-visualizer-c": "rgba(255,69,58,.18)",
    "--viz-x1": "500px", "--viz-y1": "200px",
    "--viz-x2": "200px", "--viz-y2": "500px",
    "--viz-x3": "800px", "--viz-y3": "500px"
  };
  const sets = [];
  const el = {
    style: {setProperty(name, value){ sets.push([name, value]); }},
    getBoundingClientRect(){ return {left:480, top:380, right:520, bottom:420, width:40, height:40}; }
  };
  const context = {
    glassTextUnderColorState: {lastRun:0, lastSignature:"", runCount:0},
    glassTextUnderColorApplied: new WeakMap(),
    performance: {now: ()=>clock.t},
    window: {innerWidth:1000, innerHeight:800, getComputedStyle: ()=>({getPropertyValue: (n)=>props[n] || ""})},
    document: {
      documentElement: {getAttribute: ()=>""},
      querySelectorAll: ()=>[el]
    }
  };
  vm.createContext(context);
  vm.runInContext([
    extractFunction(glue, "cssPointValue"),
    extractFunction(glue, "glassTextUnderColorSignature"),
    extractFunction(glue, "updateGlassTextUnderColors")
  ].join("\n"), context);
  return {update: context.updateGlassTextUnderColors, sets, props, clock};
}

test("a repeated run with the same colours writes no engrave properties", () => {
  const {update, sets} = harness();
  assert.equal(update({reason:"test", force:true}), true);
  assert.equal(sets.length, 3);
  sets.length = 0;
  update({reason:"test", force:true});
  assert.equal(sets.length, 0);
});

test("a changed colour writes the engrave properties again", () => {
  const {update, sets, props, clock} = harness();
  update({reason:"test", force:true});
  sets.length = 0;
  props["--theme-visualizer-a"] = "rgba(255,0,0,.9)";
  clock.t += 2000;
  update({reason:"test", force:true});
  assert.ok(sets.length >= 3);
  assert.ok(sets.some(([name, value]) => name === "--dp-engrave-under-a" && value === "rgba(255,0,0,.9)"));
});
