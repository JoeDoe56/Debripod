import test from "node:test";
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const require=createRequire(import.meta.url);
require("../../debripod/static/js/ui-primitives.js");
const rowSystem=require("../../debripod/static/js/row-system.js");
const {model}=rowSystem;

const here=path.dirname(fileURLToPath(import.meta.url));
const root=path.resolve(here,"../..");
const source=fs.readFileSync(path.join(root,"debripod/static/js/row-system.js"),"utf8");
const style=fs.readFileSync(path.join(root,"debripod/static/row-system.css"),"utf8");
const groups=entries=>[...new Set(entries.map(e=>e[2]))];

test("panel entries carry a group and keep the label/value shape", ()=>{
  const entries=model.panelEntries({label:"Intro",track_number:1,disc_number:2,duration:65,artist:"Kai",album:"Night",bitrate:320000,codec:"mp3",provider:"X"},{});
  assert.ok(entries.every(e=>e.length>=3 && typeof e[2]==="string"));
  const order=groups(entries);
  assert.ok(order.indexOf("Track")<order.indexOf("Album"));
  assert.ok(order.indexOf("Album")<order.indexOf("File"));
  assert.ok(order.indexOf("File")<order.indexOf("Source"));
  assert.equal(Object.fromEntries(entries).Disc,"2");
});

test("album rows drop lines that repeat the title or an earlier line, and empty values", ()=>{
  const entries=model.panelEntries({label:"Night Drive",kind:"album",album:"Night Drive",artist:"Kai",description:"Night Drive",genre:"Synth",file_count:"",year:2020},{});
  const labels=entries.map(e=>e[0]);
  assert.ok(!labels.includes("Album"));
  assert.ok(!labels.includes("Description"));
  assert.ok(!labels.includes("Files"));
  assert.ok(!entries.some(e=>e[1]==="Night Drive"));
  assert.equal(Object.fromEntries(entries).Genre,"Synth");
  const dup=model.panelEntries({label:"Song",artist:"Same",album:"Same"},{});
  assert.equal(dup.filter(e=>e[1]==="Same").length,1);
});

test("generic panels show at most ten lines", ()=>{
  const entries=model.panelEntries({label:"x",artist:"a",album:"b",year:1,duration:60,track_number:1,disc_number:1,genre:"g",album_artist:"aa",bitrate:320000,codec:"mp3",channels:2,provider:"p",file_count:3,status:"s",speed_text:"1",seeders:4},{});
  assert.ok(entries.length<=10);
});

test("task rows show status, progress, speed, seeders in their groups", ()=>{
  const entries=model.panelEntries({label:"Ubuntu ISO",status:"downloading",completion_percent:42,speed:"2 MB/s",seeders:12,leechers:3,provider:"Indexer A"},{});
  const v=Object.fromEntries(entries);
  assert.equal(v.Progress,"42%");
  assert.equal(v.Status,"downloading");
  assert.equal(v.Speed,"2 MB/s");
  assert.equal(v.Seeders,"12");
  assert.equal(v.Provider,"Indexer A");
  assert.equal(entries.find(e=>e[0]==="Progress")[2],"Status");
  assert.equal(entries.find(e=>e[0]==="Provider")[2],"Source");
});

test("item.panel renders a Setting group with every option marked and replaces generic lines", ()=>{
  const entries=model.panelEntries({label:"Crossfade",value:3,panel:{description:"Overlap between tracks",current:"3 s",options:[{label:"Off",current:false},{label:"3 s",current:true},{label:"5 s",current:false}],note:"Applies to gapless playback"}},{});
  assert.deepEqual(entries.map(e=>e[0]),["Description","Current","","","","Note"]);
  assert.ok(entries.every(e=>e[2]==="Setting"));
  assert.deepEqual(entries.filter(e=>e[3]).map(e=>e[1]),["✓ 3 s"]);
  assert.deepEqual(entries.filter(e=>e[0]==="").map(e=>e[1]),["Off","✓ 3 s","5 s"]);
  assert.ok(!entries.some(e=>e[0]==="Value"));
});

test("item.panel range renders min, max, step and unit", ()=>{
  const entries=model.panelEntries({label:"Fade",panel:{description:"Fade length",current:"5 s",range:{min:0,max:10,step:1,unit:"s"}}},{});
  assert.equal(Object.fromEntries(entries).Range,"0 – 10, step 1 s");
});

test("updatePanel renders group headings and the current option marker", ()=>{
  assert.match(source,/dpContextGroup/);
  assert.match(source,/isCurrent/);
  assert.match(style,/\.dpContextGroup\{/);
  assert.match(style,/\.dpContextEntry\.isCurrent/);
});

test("settingPanelFor supplies the Setting group for setting rows without item.panel", ()=>{
  global.settingPanelFor = item => item.key === "fade" ? {description:"Fade length",current:"5 s",range:{min:0,max:10,step:1,unit:"s"}} : null;
  try{
    const entries=model.panelEntries({label:"Fade",kind:"setting",key:"fade"},{});
    assert.equal(Object.fromEntries(entries).Range,"0 – 10, step 1 s");
    assert.ok(entries.every(e=>e[2]==="Setting"));
    const other=model.panelEntries({label:"Other",kind:"setting",key:"none"},{});
    assert.ok(!other.some(e=>e[2]==="Setting"));
  }finally{
    delete global.settingPanelFor;
  }
});

function fakeElement(tag){
  const el={tagName:tag,children:[],className:"",dataset:{},attrs:{},_text:"",classList:{add(){}}};
  Object.defineProperty(el,"textContent",{get(){return this._text;},set(v){this._text=String(v);}});
  el.appendChild=function(c){this.children.push(c);return c;};
  el.append=function(...cs){cs.forEach(c=>this.children.push(c));};
  el.replaceChildren=function(){this.children=[];};
  el.setAttribute=function(k,v){this.attrs[k]=v;};
  el.querySelector=function(sel){const cls=sel.slice(1);const walk=n=>{for(const c of n.children){if(String(c.className).split(" ").includes(cls))return c;const f=walk(c);if(f)return f;}return null;};return walk(this);};
  return el;
}

test("updatePanel renders group headings, drops repeats, and marks the current option", ()=>{
  const content=fakeElement("div");
  content.className="ipodScreenContent";
  globalThis.document={createElement:fakeElement,querySelector:sel=>sel===".ipodScreenContent"?content:null};
  globalThis.state={sel:0,items:[{label:"Night Drive",kind:"album",artist:"Kai",album:"Night Drive",genre:"Synth",year:2020}],current:null};
  try{
    rowSystem.updatePanel();
    const panel=content.children.find(c=>c.className==="dpContextPanel");
    assert.ok(panel, "panel is built inside the screen content");
    const inner=panel.children[0];
    const groups=inner.children.filter(c=>c.className==="dpContextGroup").map(c=>c._text);
    assert.deepEqual(groups,["Album"]);
    const entryTexts=inner.children.filter(c=>String(c.className).split(" ").includes("dpContextEntry")).map(e=>e.children.map(x=>x._text).join("|"));
    assert.ok(!entryTexts.some(t=>t.endsWith("Night Drive")), "the title is not repeated as a line");
    assert.ok(entryTexts.some(t=>t==="Genre|Synth"));

    globalThis.state={sel:0,items:[{label:"Crossfade",panel:{description:"Overlap",current:"3 s",options:[{label:"Off",current:false},{label:"3 s",current:true}]}}],current:null};
    rowSystem.updatePanel();
    const inner2=content.children.find(c=>c.className==="dpContextPanel").children[0];
    assert.deepEqual(inner2.children.filter(c=>c.className==="dpContextGroup").map(c=>c._text),["Setting"]);
    const current=inner2.children.filter(c=>String(c.className).split(" ").includes("isCurrent"));
    assert.equal(current.length,1);
    assert.equal(current[0].children[current[0].children.length-1]._text,"✓ 3 s");
  }finally{
    delete globalThis.document;
    delete globalThis.state;
  }
});

test("setting panel with accepts shows an Accepts line before Note", ()=>{
  const entries=model.panelEntries({label:"Library path",panel:{description:"Folder to scan",current:"/music",accepts:"Absolute path",note:"Restart needed"}},{});
  assert.deepEqual(entries.map(e=>e[0]),["Description","Current","Accepts","Note"]);
  assert.equal(entries.find(e=>e[0]==="Accepts")[1],"Absolute path");
  assert.ok(entries.every(e=>e[2]==="Setting"));
});

test("setting panel with no description, current, options, range or accepts falls back to generic lines", ()=>{
  const entries=model.panelEntries({label:"Thing",setting_state:"4",panel:{note:"only a note"}},{});
  assert.ok(!entries.some(e=>e[2]==="Setting"));
  assert.equal(Object.fromEntries(entries).Value,"4");
});

test("disc line hides disc 1 and shows other discs", ()=>{
  const one=Object.fromEntries(model.panelEntries({label:"Intro",disc_number:"1/2"},{}));
  assert.equal(one.Disc,undefined);
  const two=Object.fromEntries(model.panelEntries({label:"Intro",disc_number:"2/3"},{}));
  assert.equal(two.Disc,"2/3");
});
