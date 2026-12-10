import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/playback-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");

class FakeHls {
  static isSupported(){ return true; }
  constructor(){ this.handlers = {}; this.levels = []; this.startLevel = -1; this.autoLevelCapping = -1; FakeHls.instances.push(this); }
  on(event, fn){ this.handlers[event] = fn; }
  loadSource(){} attachMedia(){} startLoad(){} recoverMediaError(){} destroy(){}
  emit(event, data){ if(this.handlers[event]) this.handlers[event](event, data); }
}
FakeHls.instances = [];
FakeHls.Events = {MANIFEST_PARSED: "manifestParsed", LEVEL_SWITCHED: "levelSwitched", ERROR: "hlsError"};
FakeHls.ErrorTypes = {NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError"};

class FakeMedia {
  constructor(){ this.src = ""; this.currentSrc = ""; this.currentTime = 0; this.readyState = 1; this.listeners = new Map(); }
  canPlayType(){ return ""; }
  addEventListener(name, cb){ this.listeners.set(name, cb); }
  removeEventListener(name){ this.listeners.delete(name); }
  removeAttribute(name){ if(name === "src") this.src = ""; }
  load(){ this.currentSrc = this.src; }
  play(){ return Promise.resolve(); }
}

function loadLoader(){
  const document = {getElementById: ()=>null, addEventListener(){}, createElement(){ return new FakeMedia(); }};
  const MediaSource = {isTypeSupported: ()=>true};
  const hlsSource = {ok: true, hls: true, url: "/stream/r/a.flac?hls=1"};
  const fetch = ()=>Promise.resolve({ok: true, json: ()=>Promise.resolve(hlsSource)});
  const window = {document, location: {href: "https://debripod.test/"}, DebriPod: {}, URL, addEventListener(){}, Hls: FakeHls, MediaSource};
  const context = {
    window, document, DebriPod: window.DebriPod, Hls: FakeHls, fetch, MediaSource,
    localStorage: {getItem: ()=>null, setItem: ()=>{}},
    URL, Map, WeakMap, Promise, Number, String, isFinite, setTimeout, clearTimeout,
    encodeURIComponent, encodeRel: (v)=>String(v || "").split("/").map(encodeURIComponent).join("/"),
    console, state: {playbackStreamingMode: "http"},
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return context;
}

const tick = ()=>new Promise((resolve)=>setTimeout(resolve, 0));

test("LEVEL_SWITCHED reports level names taken from the URI path (alac, flac, aac256, aac128)", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader();
  const reported = [];
  ctx.DebriPod.streamInfo = {setLevel: (el, info)=>reported.push({name: info.name, codecs: info.codecs, bitrate: info.bitrate})};
  const el = new FakeMedia();
  ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  const hls = FakeHls.instances[0];
  hls.levels = [
    {bitrate: 900000, codecs: "alac", url: ["/hls/k/alac/index.m3u8?access_token=t"]},
    {bitrate: 256000, codecs: "fLaC", url: ["/hls/k/flac/index.m3u8?access_token=t"]},
    {bitrate: 256000, codecs: "mp4a.40.2", url: ["/hls/k/aac256/index.m3u8?access_token=t"]},
    {bitrate: 128000, codecs: "mp4a.40.2", url: ["/hls/k/aac128/index.m3u8?access_token=t"]},
  ];
  for (const i of [0, 1, 2, 3]) hls.emit(FakeHls.Events.LEVEL_SWITCHED, {level: i});
  assert.deepEqual(reported.map((r)=>r.name), ["alac", "flac", "aac256", "aac128"]);
  assert.equal(reported[0].codecs, "alac");
  assert.equal(reported[0].bitrate, 900000);
});
