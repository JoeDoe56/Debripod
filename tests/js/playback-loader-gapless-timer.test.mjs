import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/playback-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");

function harness(){
  const listeners = {};
  const docListeners = {};
  const intervals = new Map();
  let nextId = 1;
  const snap = {playing: true, position: 0, duration: 100};
  const media = {addEventListener(name, fn){ (listeners[name] ||= []).push(fn); }};
  const document = {
    hidden: false,
    getElementById: () => null,
    addEventListener(name, fn){ (docListeners[name] ||= []).push(fn); },
  };
  const window = {document, DebriPod: {}, location: {href: "https://debripod.test/"}, URL};
  window.DebriPod.gaplessAudio = {snapshot: () => ({...snap}), media};
  const context = {
    window, document, DebriPod: window.DebriPod, URL, Map, Promise, Number, String, isFinite,
    setTimeout, clearTimeout, console, encodeURIComponent,
    setInterval(fn){ const id = nextId++; intervals.set(id, fn); return id; },
    clearInterval(id){ intervals.delete(id); },
    localStorage: {getItem: () => null, setItem() {}},
    encodeRel: (v) => String(v || "").split("/").map(encodeURIComponent).join("/"),
    state: {playbackStreamingMode: "http"},
    npSeek: {value: "0"}, npSeekDragging: false, seekMode: false,
    updateProgressMeterFill() {}, renderInfoPillLabels() {},
    syncMediaSessionPosition() {}, syncMediaSessionControls() {},
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  vm.runInContext("activeAudio = {__gapless: true, tick() {}};", context);
  const emit = (name) => (listeners[name] || []).forEach((fn) => fn({type: name}));
  const setHidden = (hidden) => {
    document.hidden = hidden;
    (docListeners.visibilitychange || []).forEach((fn) => fn({type: "visibilitychange"}));
  };
  return {ctx: context, snap, intervals, emit, setHidden};
}

test("pause stops the gapless UI timer after a final paint, play restarts it", () => {
  const h = harness();
  h.ctx.startGaplessUiTimer();
  assert.equal(h.intervals.size, 1);
  h.snap.playing = false; h.snap.position = 40;
  h.emit("pause");
  assert.equal(h.intervals.size, 0);
  assert.equal(h.ctx.npSeek.value, "400");
  h.snap.playing = true;
  h.emit("play");
  assert.equal(h.intervals.size, 1);
});

test("hidden stops the timer and visible restarts it only while playing", () => {
  const h = harness();
  h.ctx.startGaplessUiTimer();
  h.setHidden(true);
  assert.equal(h.intervals.size, 0);
  h.setHidden(false);
  assert.equal(h.intervals.size, 1);
  h.ctx.stopGaplessUiTimer();
  h.snap.playing = false;
  h.setHidden(true);
  h.setHidden(false);
  assert.equal(h.intervals.size, 0);
});

test("play while hidden does not start the timer", () => {
  const h = harness();
  h.snap.playing = false;
  h.ctx.startGaplessUiTimer();
  h.ctx.stopGaplessUiTimer();
  h.setHidden(true);
  h.snap.playing = true;
  h.emit("play");
  assert.equal(h.intervals.size, 0);
});
