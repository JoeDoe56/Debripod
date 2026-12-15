import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (name)=>fs.readFileSync(new URL("../../debripod/static/js/" + name, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const wheel = read("wheel-controls.js");
const helpers = wheel.slice(wheel.indexOf("  function keyboardInputTarget("), wheel.indexOf("  if(libList && !libList._dpContextMenuBound)"));
const taps = wheel.slice(wheel.indexOf("  // Pills that do their own thing"), wheel.indexOf("  // rotation scroll on wheel ring"));

function setup(items, {editor = null} = {}){
  const listeners = {};
  const c = {
    state:{items, sel:0}, ran:[], slider:[], status:[], blurred:0,
    document:{activeElement:null},
    libList:{addEventListener(type, fn){ (listeners[type] ||= []).push(fn); }},
    setSelectionFast(i){ c.state.sel = i; },
    selectItem: async(item)=>{ c.ran.push(item.label); if(item.fail) throw new Error(item.fail); },
    reportUiStatus(text){ c.status.push(text); },
    rangeEditorOwnsIndex:(i)=>!!editor && editor.index === i,
    rangeEditorWheelActive:()=>!!editor && editor.wheel,
    openRangeEditorKeyboard(){ c.slider.push("keyboard"); },
    armRangeEditorWheel(){ c.slider.push("wheel"); }
  };
  vm.createContext(c);
  vm.runInContext(helpers + taps, c);
  c.fire = (type, ev)=>{ for(const fn of listeners[type] || []) fn(ev); };
  c.listeners = listeners;
  return c;
}
function target(index, {control = false, tagName = "SPAN"} = {}){
  return {tagName, closest:(selector)=>selector.startsWith(".ipodItem") ? (index == null ? null : {dataset:{index:String(index)}}) : (control ? {} : null)};
}
// What a browser sends for a tap: the click only follows if touchend was not prevented.
function tap(c, el, {move = 0, cancelable = true, fingers = 1} = {}){
  const at = (y)=>Array.from({length:fingers}, ()=>({clientX:50, clientY:y}));
  let prevented = false;
  c.fire("touchstart", {target:el, touches:at(100)});
  if(move) c.fire("touchmove", {target:el, touches:at(100 + move)});
  c.fire("touchend", {target:el, touches:[], cancelable, preventDefault(){ prevented = true; }});
  if(!prevented && !move) c.fire("click", {target:el});
  return prevented;
}
const rows = ()=>[{label:"A"}, {label:"B"}, {label:"Off", disabled:true}];

test("one touch tap runs a row once and leaves no click behind", ()=>{
  const c = setup(rows());
  assert.equal(tap(c, target(1)), true);
  assert.deepEqual(c.ran, ["B"]);
  assert.equal(c.state.sel, 1);
});

test("one mouse click runs a row once", ()=>{
  const c = setup(rows());
  c.fire("click", {target:target(1)});
  assert.deepEqual(c.ran, ["B"]);
});

test("a tap the browser will not let us take over still runs once, from its click", ()=>{
  const c = setup(rows());
  tap(c, target(1), {cancelable:false});
  assert.deepEqual(c.ran, ["B"]);
});

test("scrolling and two-finger touches run nothing", ()=>{
  const c = setup(rows());
  tap(c, target(1), {move:30});
  c.fire("touchstart", {target:target(1), touches:[{clientX:1, clientY:1}, {clientX:9, clientY:9}]});
  c.fire("touchend", {target:target(1), touches:[], cancelable:true, preventDefault(){}});
  assert.deepEqual(c.ran, []);
});

test("pills with their own action and text inputs do not run the row", ()=>{
  const c = setup(rows());
  for(const el of [target(1, {control:true}), target(1, {tagName:"INPUT"})]){
    assert.equal(tap(c, el), false, "their own click still arrives");
  }
  assert.deepEqual(c.ran, []);
});

test("a disabled row is selected but does not run", ()=>{
  const c = setup(rows());
  tap(c, target(2));
  assert.equal(c.state.sel, 2);
  assert.deepEqual(c.ran, []);
});

test("tapping an open slider switches between the wheel and typing", ()=>{
  const open = setup(rows(), {editor:{index:1, wheel:true}});
  tap(open, target(1));
  assert.deepEqual([open.slider, open.ran], [["keyboard"], []]);
  const typing = setup(rows(), {editor:{index:1, wheel:false}});
  tap(typing, target(1));
  assert.deepEqual(typing.slider, ["wheel"]);
});

test("tapping a row ends text entry elsewhere, as a normal tap would", ()=>{
  const c = setup(rows());
  c.document.activeElement = {tagName:"INPUT", blur(){ c.blurred += 1; }};
  tap(c, target(0));
  assert.equal(c.blurred, 1);
  assert.deepEqual(c.ran, ["A"]);
});

test("a failed action is reported", async()=>{
  const c = setup([{label:"A", fail:"No server"}]);
  tap(c, target(0));
  await new Promise((resolve)=>setImmediate(resolve));
  assert.deepEqual(c.status, ["No server"]);
});

test("list rows have no click handlers of their own", ()=>{
  assert.doesNotMatch(read("list-view.js"), /\bli\.addEventListener\("(click|pointerup|touchend)"/);
});
