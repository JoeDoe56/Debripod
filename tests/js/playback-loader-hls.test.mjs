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
  constructor(config){
    this.config = config;
    this.handlers = {};
    this.levels = [
      {bitrate: 128000, url: ["/hls/k/aac/index.m3u8"], codecs: "mp4a.40.2"},
      {bitrate: 900000, url: ["/hls/k/alac/index.m3u8"], codecs: "alac"},
    ];
    this.startLevel = -1;
    this.loaded = []; this.attached = []; this.startLoadCalls = [];
    this.recovered = 0; this.destroyed = false;
    FakeHls.instances.push(this);
  }
  on(event, fn){ this.handlers[event] = fn; }
  loadSource(url){ this.loaded.push(url); }
  attachMedia(el){ this.attached.push(el); }
  startLoad(pos){ this.startLoadCalls.push(pos); }
  recoverMediaError(){ this.recovered += 1; }
  destroy(){ this.destroyed = true; }
  emit(event, data){ if(this.handlers[event]) this.handlers[event](event, data); }
}
FakeHls.instances = [];
FakeHls.Events = {MANIFEST_PARSED: "manifestParsed", LEVEL_SWITCHED: "levelSwitched", ERROR: "hlsError"};
FakeHls.ErrorTypes = {NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError"};

class FakeMedia {
  constructor(nativeHls){
    this.nativeHls = nativeHls;
    this.src = ""; this.currentSrc = ""; this.currentTime = 0; this.readyState = 1;
    this.listeners = new Map(); this.loads = 0;
  }
  canPlayType(type){ return this.nativeHls && type === "application/vnd.apple.mpegurl" ? "maybe" : ""; }
  addEventListener(name, cb){ this.listeners.set(name, cb); }
  removeEventListener(name){ this.listeners.delete(name); }
  removeAttribute(name){ if(name === "src") this.src = ""; }
  load(){ this.loads += 1; this.currentSrc = this.src; }
  play(){ return Promise.resolve(); }
}

const CHROME = {userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", vendor: "Google Inc."};
const SAFARI = {userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", vendor: "Apple Computer, Inc."};

function loadLoader({Hls, hlsSource, navigator = CHROME}){
  const elements = new Map();
  const document = {getElementById: (id)=>elements.get(id) || null, addEventListener(){}, createElement(){ return new FakeMedia(false); }};
  const fetchCalls = [];
  const fetch = (url)=>{
    fetchCalls.push(String(url));
    return Promise.resolve({ok: true, json: ()=>Promise.resolve(hlsSource)});
  };
  const window = {document, location: {href: "https://debripod.test/"}, DebriPod: {}, URL, addEventListener(){}, Hls, navigator};
  const context = {
    window, document, DebriPod: window.DebriPod, Hls, fetch, fetchCalls,
    localStorage: {getItem: ()=>null, setItem: ()=>{}},
    URL, Map, WeakMap, Promise, Number, String, isFinite, setTimeout, clearTimeout,
    encodeURIComponent, encodeRel: (value)=>String(value || "").split("/").map(encodeURIComponent).join("/"),
    console, state: {playbackStreamingMode: "http"},
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return context;
}

const tick = ()=>new Promise((resolve)=>setTimeout(resolve, 0));

test("Apple WebKit keeps the native path and never calls hls.js", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader({Hls: FakeHls, navigator: SAFARI, hlsSource: {ok: true, hls: true, url: "/stream/r/a.flac?hls=1"}});
  const el = new FakeMedia(true);
  const req = ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  assert.equal(el.src, "/stream/r/a.flac?hls=1");
  assert.equal(ctx.fetchCalls.length, 0);
  assert.equal(FakeHls.instances.length, 0);
  el.listeners.get("canplay")?.();
  await req.ready;
});

test("hls.js browsers ask the server and use the plain file when no plan exists", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader({Hls: FakeHls, hlsSource: {ok: true, hls: false, url: ""}});
  const el = new FakeMedia(false);
  const req = ctx.beginPlaybackLoad(el, "r", "a.mp3", "audio");
  await tick();
  assert.match(ctx.fetchCalls[0], /^\/api\/playback\/hls_source\?root_id=r&rel=a\.mp3/);
  assert.equal(FakeHls.instances.length, 0);
  assert.equal(el.src, "/stream/r/a.mp3");
  el.listeners.get("canplay")?.();
  await req.ready;
});

test("hls.js browsers attach one Hls instance, start at the top level, and report level switches", async () => {
  FakeHls.instances.length = 0;
  const reported = [];
  const ctx = loadLoader({Hls: FakeHls, hlsSource: {ok: true, hls: true, url: "/stream/r/a.flac?hls=1"}});
  ctx.DebriPod.streamInfo = {setLevel: (el, info)=>reported.push(info)};
  const el = new FakeMedia(false);
  const req = ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  assert.equal(FakeHls.instances.length, 1);
  const hls = FakeHls.instances[0];
  assert.deepEqual(hls.loaded, ["/stream/r/a.flac?hls=1"]);
  assert.deepEqual(hls.attached, [el]);
  hls.emit(FakeHls.Events.MANIFEST_PARSED, {});
  assert.equal(hls.startLevel, 1);
  hls.emit(FakeHls.Events.LEVEL_SWITCHED, {level: 1});
  // Objects built inside the vm context have another realm's prototype, so compare fields.
  assert.equal(reported.length, 1);
  assert.equal(reported[0].name, "alac");
  assert.equal(reported[0].codecs, "alac");
  assert.equal(reported[0].bitrate, 900000);
  el.listeners.get("canplay")?.();
  await req.ready;
});

test("a second request for the same element destroys the old Hls instance", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader({Hls: FakeHls, hlsSource: {ok: true, hls: true, url: "/stream/r/a.flac?hls=1"}});
  const el = new FakeMedia(false);
  const first = ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  ctx.beginPlaybackLoad(el, "r", "b.flac", "audio");
  await tick();
  assert.equal(FakeHls.instances[0].destroyed, true);
  assert.equal(FakeHls.instances.length, 2);
  el.listeners.get("canplay")?.();
  first.ready.catch(()=>{});
});

test("fatal errors: network restarts loading, media recovers once, then falls back to the plain file", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader({Hls: FakeHls, hlsSource: {ok: true, hls: true, url: "/stream/r/a.flac?hls=1"}});
  const el = new FakeMedia(false);
  el.currentTime = 12;
  const req = ctx.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  const hls = FakeHls.instances[0];
  hls.emit(FakeHls.Events.ERROR, {fatal: true, type: FakeHls.ErrorTypes.NETWORK_ERROR});
  assert.equal(hls.startLoadCalls.length, 1);
  hls.emit(FakeHls.Events.ERROR, {fatal: true, type: FakeHls.ErrorTypes.MEDIA_ERROR});
  assert.equal(hls.recovered, 1);
  hls.emit(FakeHls.Events.ERROR, {fatal: true, type: FakeHls.ErrorTypes.MEDIA_ERROR});
  assert.equal(hls.destroyed, true);
  assert.equal(el.src, "/stream/r/a.flac");
  el.listeners.get("canplay")?.();
  await req.ready;
});

test("video elements take the same hls.js decision", async () => {
  FakeHls.instances.length = 0;
  const ctx = loadLoader({Hls: FakeHls, hlsSource: {ok: true, hls: true, url: "/stream/r/v.mkv?hls=1"}});
  const video = new FakeMedia(false);
  const req = ctx.beginPlaybackLoad(video, "r", "v.mkv", "video");
  await tick();
  assert.equal(FakeHls.instances.length, 1);
  assert.deepEqual(FakeHls.instances[0].attached, [video]);
  video.listeners.get("canplay")?.();
  await req.ready;
});
