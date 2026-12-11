import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/playback-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");

function load(state, engines){
  const window = {document:{getElementById:()=>null}, location:{href:"https://x/"}, DebriPod:Object.assign({}, engines), URL};
  const context = {window, document:window.document, DebriPod:window.DebriPod, localStorage:{getItem:()=>null,setItem:()=>{}},
    URL, Map, Promise, Number, String, isFinite, setTimeout, clearTimeout, encodeURIComponent, console, state};
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return context;
}
const engine = (name, playing=false, supported=true)=>({name, supported:()=>supported, snapshot:()=>playing?{key:"k"}:null, stop(){}});

test("Regular method uses the Web Audio engine", ()=>{
  const c = load({gaplessEnabled:true, gaplessMethod:"regular"}, {gaplessAudio:engine("audio"), gaplessFeed:engine("feed")});
  assert.equal(c.gaplessAudioApi().name, "audio");
  assert.equal(c.gaplessPreferredEngine().name, "audio");
});

test("HLS method uses the HLS feed when gapless is on and the browser supports it", ()=>{
  const c = load({gaplessEnabled:true, gaplessMethod:"hls"}, {gaplessAudio:engine("audio"), gaplessFeed:engine("feed")});
  assert.equal(c.gaplessPreferredEngine().name, "feed");
});

test("HLS method falls back to Web Audio when gapless is off or MediaSource is missing", ()=>{
  let c = load({gaplessEnabled:false, gaplessMethod:"hls"}, {gaplessAudio:engine("audio"), gaplessFeed:engine("feed")});
  assert.equal(c.gaplessPreferredEngine().name, "audio");
  c = load({gaplessEnabled:true, gaplessMethod:"hls"}, {gaplessAudio:engine("audio"), gaplessFeed:engine("feed", false, false)});
  assert.equal(c.gaplessPreferredEngine().name, "audio");
});

test("a playing engine stays in charge for seeks and snapshots after the setting changes", ()=>{
  const c = load({gaplessEnabled:true, gaplessMethod:"regular"}, {gaplessAudio:engine("audio"), gaplessFeed:engine("feed", true)});
  assert.equal(c.gaplessAudioApi().name, "feed");
});
