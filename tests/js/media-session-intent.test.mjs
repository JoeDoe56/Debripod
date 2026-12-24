import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sessionPath = path.resolve(here, "../../debripod/static/js/media-session.js");
const transportPath = path.resolve(here, "../../debripod/static/js/playback-transport.js");
const sessionSource = fs.readFileSync(sessionPath, "utf8");
const transportSource = fs.readFileSync(transportPath, "utf8");

function loadSession(transport){
  const handlers = {};
  const mediaSession = {
    metadata: null, playbackState: "none", positionState: null,
    setPositionState: (value)=>{ mediaSession.positionState = value; },
    setActionHandler: (name, handler)=>{ handlers[name] = handler; }
  };
  const navigator = {mediaSession};
  const window = {MediaMetadata: undefined, DebriPod: {playbackTransport: transport}, location: {href: "https://debripod.test/"}};
  const context = {
    window, navigator, DebriPod: window.DebriPod,
    activeAudio: null, standbyAudio: null, npVideo: null,
    state: {lastfmEnabled: false},
    isVideoActive: ()=>false,
    playbackArtworkUrl: (value)=>value,
    URL, setTimeout, clearTimeout, Promise,
    fetch: async()=>({}), apiGet: async()=>({}),
    updateWheelLabels: ()=>{}
  };
  vm.createContext(context);
  vm.runInContext(sessionSource, context, {filename: sessionPath});
  return {context, mediaSession, handlers};
}

function loadTransport(){
  const calls = [];
  const root = {updateWheelLabels: ()=>{}, syncMediaSessionPlaybackState: ()=>{ calls.push("sync"); }};
  const context = {window: root, setTimeout, clearTimeout};
  vm.createContext(context);
  vm.runInContext(transportSource, context, {filename: transportPath});
  return {api: root.DebriPod.playbackTransport, calls};
}

test("playbackState follows transport intent during a pause ramp and a pending resume", () => {
  let intent = false;
  let paused = false;
  const media = {get paused(){ return paused; }, duration: 10, currentTime: 0, playbackRate: 1, play: ()=>Promise.resolve(), pause: ()=>{}};
  const {context:c, mediaSession} = loadSession({isPaused: ()=>intent});
  c.activeAudio = media;
  intent = true;            // pause ramp: element still playing
  c.syncMediaSessionControls();
  assert.equal(mediaSession.playbackState, "paused");
  intent = false; paused = true;   // resume: play() still pending
  c.syncMediaSessionControls();
  assert.equal(mediaSession.playbackState, "playing");
});

test("a gapless feed element (__gapless, paused getter) follows the same intent", () => {
  let intent = false;
  const feed = {__gapless: true, get paused(){ return true; }, duration: 10, currentTime: 0, playbackRate: 1, play: ()=>Promise.resolve(), pause: ()=>{}};
  const {context:c, mediaSession} = loadSession({isPaused: ()=>intent});
  c.activeAudio = feed;
  c.syncMediaSessionControls();
  assert.equal(mediaSession.playbackState, "playing");
  intent = true;
  c.syncMediaSessionPlaybackState();
  assert.equal(mediaSession.playbackState, "paused");
});

test("gapless feed play/pause events update playbackState without a transport call", () => {
  let intent = false;
  const listeners = {};
  const feed = {
    __gapless: true, duration: 10, currentTime: 0, playbackRate: 1, play: ()=>Promise.resolve(), pause: ()=>{},
    paused: false,
    addEventListener(name, fn){ (listeners[name] = listeners[name] || []).push(fn); },
    removeEventListener(){}
  };
  const {context:c, mediaSession} = loadSession({isPaused: ()=>intent});
  c.activeAudio = feed;
  c.syncMediaSessionControls();
  assert.equal(mediaSession.playbackState, "playing");
  feed.paused = true;
  intent = true;
  (listeners.pause || []).forEach(fn=>fn({type:"pause"}));
  assert.equal(mediaSession.playbackState, "paused");
  feed.paused = false;
  intent = false;
  (listeners.play || []).forEach(fn=>fn({type:"play"}));
  assert.equal(mediaSession.playbackState, "playing");
  c.syncMediaSessionControls();
  assert.equal((listeners.play || []).length, 1, "listeners bound once per feed element");
});

test("OS pause, stop and play update playbackState from the transport, even before the element changes", () => {
  let intent = false;
  let paused = false;
  const transport = {
    isPaused: ()=>intent,
    pause: ()=>{ intent = true; return true; },
    resume: ()=>{ intent = false; paused = true; return true; }
  };
  const {context:c, mediaSession, handlers} = loadSession(transport);
  const media = {get paused(){ return paused; }, duration: 10, currentTime: 0, playbackRate: 1, play: ()=>Promise.resolve(), pause: ()=>{}};
  c.activeAudio = media;
  c.syncMediaSessionControls();
  assert.equal(mediaSession.playbackState, "playing");
  handlers.pause();
  assert.equal(mediaSession.playbackState, "paused");
  handlers.play();
  assert.equal(mediaSession.playbackState, "playing");
  intent = true;
  handlers.stop();
  assert.equal(mediaSession.playbackState, "paused");
});

test("the transport asks the media session to resync when a pause starts and when its ramp ends", async () => {
  const {api, calls} = loadTransport();
  let paused = false;
  const media = {get paused(){ return paused; }, duration: 100, currentTime: 0, playbackRate: 1,
    play(){ paused = false; return Promise.resolve(); }, pause(){ paused = true; }};
  api.pause(media);
  const atStart = calls.length;
  assert.ok(atStart >= 1, "resync at pause start");
  assert.equal(api.isPaused(media), true);
  await new Promise((resolve)=>setTimeout(resolve, 330));
  assert.equal(paused, true);
  assert.ok(calls.length > atStart, "resync at ramp end");
});

test("the transport reports resume intent at once, while play() is still pending", () => {
  const {api, calls} = loadTransport();
  let paused = true;
  const media = {get paused(){ return paused; }, duration: 100, currentTime: 0, playbackRate: 1,
    play(){ return new Promise(()=>{}); }, pause(){ paused = true; }};
  api.resume(media);
  assert.equal(api.isPaused(media), false);
  assert.ok(calls.length >= 1);
});
