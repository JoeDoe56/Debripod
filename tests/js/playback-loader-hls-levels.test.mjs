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

// mseTypes: codec strings the fake MediaSource accepts (audio/mp4 codecs="...")
function loadLoader(mseTypes){
  const document = {getElementById: ()=>null, addEventListener(){}, createElement(){ return new FakeMedia(); }};
  const MediaSource = {isTypeSupported: (t)=>mseTypes.some((c)=>t === `audio/mp4; codecs="${c}"`)};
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

test("start level skips levels the browser cannot decode (ALAC) and caps ABR to the playable top", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader(["mp4a.40.2", "fLaC"]);
  const el = new FakeMedia();
  ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  const hls = FakeHls.instances[0];
  hls.levels = [
    {bitrate: 900000, codecs: "alac", url: ["/hls/k/alac/index.m3u8"]},
    {bitrate: 256000, codecs: "fLaC", url: ["/hls/k/flac/index.m3u8"]},
    {bitrate: 128000, codecs: "mp4a.40.2", url: ["/hls/k/aac/index.m3u8"]},
  ];
  hls.emit(FakeHls.Events.MANIFEST_PARSED, {});
  assert.equal(hls.startLevel, 1);
  assert.equal(hls.autoLevelCapping, 1);
});

test("when no level is decodable nothing is forced", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader([]);
  const el = new FakeMedia();
  ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  const hls = FakeHls.instances[0];
  hls.levels = [{bitrate: 900000, codecs: "alac", url: ["/hls/k/alac/index.m3u8"]}];
  hls.emit(FakeHls.Events.MANIFEST_PARSED, {});
  assert.equal(hls.startLevel, -1);
  assert.equal(hls.autoLevelCapping, -1);
});
