import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/playback-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");

const CHROME = {userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", vendor: "Google Inc."};
const SAFARI = {userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15", vendor: "Apple Computer, Inc."};
const IPHONE_CHROME = {userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0.0.0 Mobile/15E148 Safari/604.1", vendor: "Apple Computer, Inc."};
const ANDROID_CHROME = {userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", vendor: "Google Inc."};
const FIREFOX = {userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", vendor: ""};
const EDGE = {userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0", vendor: "Google Inc."};

class FakeHls {
  static isSupported(){ return true; }
  constructor(){ this.handlers = {}; FakeHls.instances.push(this); }
  on(event, fn){ this.handlers[event] = fn; }
  loadSource(){} attachMedia(){} startLoad(){} recoverMediaError(){} destroy(){}
}
FakeHls.instances = [];
FakeHls.Events = {MANIFEST_PARSED: "manifestParsed", LEVEL_SWITCHED: "levelSwitched", ERROR: "hlsError"};
FakeHls.ErrorTypes = {NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError"};

class FakeMedia {
  constructor(maybeHls){ this.maybeHls = maybeHls; this.src = ""; this.currentSrc = ""; this.currentTime = 0; this.readyState = 1; this.listeners = new Map(); }
  canPlayType(type){ return this.maybeHls && type === "application/vnd.apple.mpegurl" ? "maybe" : ""; }
  addEventListener(name, cb){ this.listeners.set(name, cb); }
  removeEventListener(name){ this.listeners.delete(name); }
  removeAttribute(name){ if(name === "src") this.src = ""; }
  load(){ this.currentSrc = this.src; }
  play(){ return Promise.resolve(); }
}

function loadLoader(navigator){
  const fetchCalls = [];
  const document = {getElementById: ()=>null, addEventListener(){}, createElement(){ return new FakeMedia(false); }};
  const fetch = (url)=>{
    fetchCalls.push(String(url));
    return Promise.resolve({ok: true, json: ()=>Promise.resolve({ok: true, hls: true, url: "/stream/r/a.flac?hls=1"})});
  };
  const window = {document, location: {href: "https://debripod.test/"}, DebriPod: {}, URL, addEventListener(){}, navigator, Hls: FakeHls};
  const context = {
    window, document, DebriPod: window.DebriPod, Hls: FakeHls, fetch, fetchCalls,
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

test("isAppleWebKit recognises Safari and iOS browsers only", () => {
  const ctx = loadLoader(CHROME);
  assert.equal(ctx.isAppleWebKit(SAFARI), true);
  assert.equal(ctx.isAppleWebKit(IPHONE_CHROME), true);
  assert.equal(ctx.isAppleWebKit(CHROME), false);
  assert.equal(ctx.isAppleWebKit(ANDROID_CHROME), false);
  assert.equal(ctx.isAppleWebKit(FIREFOX), false);
  assert.equal(ctx.isAppleWebKit(EDGE), false);
  assert.equal(ctx.isAppleWebKit(undefined), false);
});

test("hlsSourceMode prefers hls.js except on Apple WebKit", () => {
  const ctx = loadLoader(CHROME);
  assert.equal(ctx.hlsSourceMode(false, true, false), "hlsjs");
  assert.equal(ctx.hlsSourceMode(true, true, false), "hlsjs");
  assert.equal(ctx.hlsSourceMode(true, true, true), "native");
  assert.equal(ctx.hlsSourceMode(true, false, false), "native");
  assert.equal(ctx.hlsSourceMode(false, false, false), "plain");
});

test("Chrome with canPlayType maybe uses hls.js, Safari keeps native ?hls=1", async () => {
  FakeHls.instances.length = 0;
  const chrome = loadLoader(CHROME);
  const el = new FakeMedia(true);
  const req = chrome.beginPlaybackLoad(el, "r", "a.flac", "audio");
  await tick();
  assert.equal(chrome.fetchCalls.length, 1);
  assert.equal(FakeHls.instances.length, 1);
  el.listeners.get("canplay")?.();
  await req.ready;

  const safari = loadLoader(SAFARI);
  const el2 = new FakeMedia(true);
  const req2 = safari.beginPlaybackLoad(el2, "r", "a.flac", "audio");
  assert.equal(el2.src, "/stream/r/a.flac?hls=1");
  assert.equal(safari.fetchCalls.length, 0);
  el2.listeners.get("canplay")?.();
  await req2.ready;
});
