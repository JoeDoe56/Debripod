import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/playback-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");

function loadLoader(){
  const elements = new Map();
  const document = {getElementById: (id)=>elements.get(id) || null, visibilityState: "visible"};
  const window = {document, location: {href: "https://debripod.test/"}, DebriPod: {}, URL};
  const context = {
    window, document, DebriPod: window.DebriPod,
    localStorage: {getItem:()=>null, setItem:()=>{}},
    URL, Map, Promise, Number, String, isFinite, setTimeout, clearTimeout,
    encodeURIComponent,
    encodeRel: (value)=>String(value || "").split("/").map(encodeURIComponent).join("/"),
    console,
    state: {playbackStreamingMode: "http"},
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return context;
}

function makeEl(){
  const listeners = new Map();
  return {
    paused:false, currentTime:0, duration:100, readyState:4,
    src:"http://x/a", currentSrc:"http://x/a", error:null, __gapless:false,
    loads:0, plays:0,
    addEventListener(name, fn){ if(!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); },
    removeEventListener(name, fn){ listeners.set(name, (listeners.get(name)||[]).filter(g=>g!==fn)); },
    emit(name){ for(const fn of [...(listeners.get(name)||[])]) fn({type:name}); },
    listenerCount(name){ return (listeners.get(name)||[]).length; },
    load(){ this.loads += 1; },
    play(){ this.plays += 1; return Promise.resolve(); },
    pause(){ this.paused = true; },
    removeAttribute(){},
  };
}

function fakeTimers(c){
  const timers = [];
  c.setTimeout = (fn, ms)=>{
    const t = {fn, ms, cleared:false, fired:false};
    t.fire = ()=>{ t.fired = true; fn(); };
    timers.push(t);
    return t;
  };
  c.clearTimeout = (t)=>{ if(t) t.cleared = true; };
  // Pending = neither cleared nor already fired.
  const pending = ()=>timers.filter(t=>!t.cleared && !t.fired);
  return {timers, pending, live: pending};
}

// Fix 1: native-first start must not full-file decode the current or next track.
test("native-first start does not decode the current or next track", async()=>{
  const c = loadLoader(); c.AbortController = AbortController;
  const decoded = [];
  const item = {root:{id:"r"}, rel:"one", media:"audio"};
  const next = {root:{id:"r"}, rel:"two", media:"audio"};
  c.state = {preloadEnabled:true, gaplessEnabled:true, playlist:[item,next], playIndex:0, playbackSession:{}};
  c.window.DebriPod.gaplessAudio = {
    supported:()=>true,
    decode:async(it)=>{ decoded.push(it.rel); return {duration:5}; },
    resumeContext:async()=>true, takePrestarted:()=>false,
    media:{__gapless:true, setTransportLevel(){}, addEventListener(){}, tick(){}},
    start(){ throw new Error("decoded start should not run"); },
    snapshot:()=>null, scheduleNext(){}, stop(){}, cancelNext(){},
  };
  c.apiGet = async()=>({title:"one"});
 
  c.currentPlaybackNavContext = ()=>({kind:"metalist"});
  let slowCalls = 0;
  const started = await c.startGaplessAudioFromItem(item, [item,next], 0, false, 0, {
    nativeFirstStart:true,
    onSlowStart:async()=>{ slowCalls += 1; return true; },
  });
  assert.equal(started, "native-started");
  assert.equal(slowCalls, 1);
  assert.deepEqual(decoded, []);
});

// Fix 2: next-track prefetch waits for audible native playback or the end window.
test("next-track preload waits for buffered playback or the last 15 seconds", ()=>{
  const c = loadLoader(); let preloads = 0;
  c.preloadNextAudio = ()=>{ preloads += 1; };
  const el = makeEl(); el.readyState = 2; el.duration = 200; c.activeAudio = el;
  c.armNextTrackPreload();
  assert.equal(preloads, 0);
  el.currentTime = 5; el.emit("timeupdate");
  assert.equal(preloads, 0);
  el.currentTime = 10; el.emit("timeupdate");
  assert.equal(preloads, 1);
  el.emit("timeupdate");
  assert.equal(preloads, 1, "disarmed after firing once");

  const late = makeEl(); late.readyState = 2; late.duration = 100; late.currentTime = 0; c.activeAudio = late;
  c.armNextTrackPreload();
  assert.equal(preloads, 1);
  late.currentTime = 86; late.emit("timeupdate");
  assert.equal(preloads, 2, "15 s before the end triggers prefetch");
});

test("next-track preload fires on canplaythrough", ()=>{
  const c = loadLoader(); let preloads = 0;
  c.preloadNextAudio = ()=>{ preloads += 1; };
  const el = makeEl(); el.readyState = 2; el.duration = 200; c.activeAudio = el;
  c.armNextTrackPreload();
  el.readyState = 4; el.emit("canplaythrough");
  assert.equal(preloads, 1);
});

// Fix 3: stall recovery with backoff; decode errors never retried.
test("stall recovery reloads at the same position with backoff and resets on playing", ()=>{
  const c = loadLoader(); const t = fakeTimers(c);
  const el = makeEl(); el.currentTime = 42; c.activeAudio = el;
  c.onAudioStalled(el);
  assert.equal(t.pending().length, 1);
  assert.equal(t.pending()[0].ms, 6000);
  const delays = [];
  for(let i=0;i<5;i++){
    const wd = t.pending();
    assert.equal(wd.length, 1);
    wd[0].fire(); // watchdog fires: schedules the retry
    const retry = t.pending();
    assert.equal(retry.length, 1);
    delays.push(retry[0].ms);
    retry[0].fire(); // retry reloads the same src at the same position
    c.onAudioStalled(el); // still stalled: arm the watchdog again
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 8000]);
  assert.equal(el.loads, 5);
  assert.equal(el.plays, 5);
  assert.equal(el.src, "http://x/a");
  // Budget exhausted: the next watchdog schedules nothing.
  t.pending()[0].fire();
  assert.equal(t.pending().length, 0);
  // Playing resets the budget.
  c.onAudioPlaying();
  c.onAudioStalled(el);
  t.pending()[0].fire();
  assert.equal(t.pending()[0].ms, 1000);
});

test("a stalled/waiting event while playback keeps moving does not reload (Safari native HLS)", ()=>{
  const c = loadLoader(); const t = fakeTimers(c);
  const el = makeEl(); el.currentTime = 42; c.activeAudio = el;
  c.onAudioStalled(el);
  el.currentTime = 48; // played on for 6 s
  t.pending()[0].fire();
  assert.equal(t.pending().length, 0);
  assert.equal(el.loads, 0);
  // A real stall after that still recovers, with the full retry budget.
  c.onAudioStalled(el);
  t.pending()[0].fire();
  assert.equal(t.pending()[0].ms, 1000);
  t.pending()[0].fire();
  assert.equal(el.loads, 1);
});

test("the stall watchdog does nothing once the player is paused", ()=>{
  const c = loadLoader(); const t = fakeTimers(c);
  const el = makeEl(); c.activeAudio = el;
  c.onAudioStalled(el);
  el.paused = true;
  t.pending()[0].fire();
  assert.equal(t.pending().length, 0);
  assert.equal(el.loads, 0);
});

test("network errors retry, decode and unsupported-source errors do not", ()=>{
  const c = loadLoader(); const t = fakeTimers(c);
  const el = makeEl(); c.activeAudio = el;
  el.error = {code:3, message:"decode"}; c.onAudioError(el);
  el.error = {code:4, message:"unsupported"}; c.onAudioError(el);
  assert.equal(t.live().length, 0);
  el.error = {code:2, message:"network"}; c.onAudioError(el);
  assert.equal(t.live().length, 1); assert.equal(t.live()[0].ms, 1000);
});

test("online event reloads a network-errored audio element at its position", ()=>{
  const c = loadLoader(); fakeTimers(c);
  const el = makeEl(); el.currentTime = 17; el.error = {code:2}; c.activeAudio = el;
  c.onNetworkOnline();
  assert.equal(el.loads, 1); assert.equal(el.plays, 1);
});

// Fix 2 (reuse): a buffered preload for the exact next track becomes the main element.
test("a ready preload for the next track is adopted instead of a fresh request", ()=>{
  const c = loadLoader();
  const main = makeEl(); c.activeAudio = main; c.audioMain = main;
  const pre = makeEl(); pre.muted = true; pre.volume = 0; pre.readyState = 4; pre.paused = true;
  pre.__dpKey = "r\u0000two";
  c.preloadAudioEl = pre;
  c.window.wireAudioElement = (el)=>{ el.wired = true; };
  assert.equal(c.takePreloadedAudio("r", "one"), null);
  assert.equal(c.preloadAudioEl, pre);
  const taken = c.takePreloadedAudio("r", "two");
  assert.equal(taken, pre);
  assert.equal(c.preloadAudioEl, null);
  c.adoptPreloadedAudio(taken);
  assert.equal(c.activeAudio, pre);
  assert.equal(pre.muted, false);
  assert.equal(pre.wired, true);
  assert.equal(pre.plays, 1);
  assert.equal(main.paused, true);
});

test("an unbuffered preload is not adopted", ()=>{
  const c = loadLoader();
  const pre = makeEl(); pre.readyState = 1; pre.__dpKey = "r\u0000two";
  c.preloadAudioEl = pre;
  assert.equal(c.takePreloadedAudio("r", "two"), null);
  assert.equal(c.preloadAudioEl, pre);
});

// Preload adoption is limited to visible, non-iOS pages.
function preloadFixture(c){
  const main = makeEl(); c.activeAudio = main; c.audioMain = main;
  const pre = makeEl(); pre.readyState = 4; pre.paused = true; pre.__dpKey = "r\u0000two";
  c.preloadAudioEl = pre;
  c.window.wireAudioElement = (el)=>{ el.wired = true; };
  return {main, pre};
}

test("iOS and iPadOS do not adopt the preload element", ()=>{
  const iosNavs = [
    {userAgent:"Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", platform:"iPhone", maxTouchPoints:5},
    {userAgent:"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform:"MacIntel", maxTouchPoints:5},
  ];
  for(const nav of iosNavs){
    const c = loadLoader(); const {pre} = preloadFixture(c);
    c.window.navigator = nav;
    assert.equal(c.takePreloadedAudio("r", "two"), null);
    assert.equal(c.preloadAudioEl, pre);
    assert.equal(pre.plays, 0);
  }
  // A desktop Mac has no touch points and keeps adoption.
  const c = loadLoader(); preloadFixture(c);
  c.window.navigator = {userAgent:"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform:"MacIntel", maxTouchPoints:0};
  assert.notEqual(c.takePreloadedAudio("r", "two"), null);
});

test("a hidden page does not adopt the preload element", ()=>{
  const c = loadLoader(); const {pre} = preloadFixture(c);
  c.document.visibilityState = "hidden";
  assert.equal(c.takePreloadedAudio("r", "two"), null);
  assert.equal(c.preloadAudioEl, pre);
});

test("a rejected play() on the adopted element falls back to the main element", async()=>{
  const c = loadLoader(); const {main, pre} = preloadFixture(c);
  pre.play = ()=>{ pre.plays += 1; return Promise.reject(Object.assign(new Error("blocked"), {name:"NotAllowedError"})); };
  const taken = c.takePreloadedAudio("r", "two");
  assert.equal(taken, pre);
  c.adoptPreloadedAudio(taken, "r", "two");
  await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(c.activeAudio, main);
  assert.equal(main.plays, 1);
  assert.equal(main.loads >= 1, true);
  assert.match(main.src, /two/);
});
