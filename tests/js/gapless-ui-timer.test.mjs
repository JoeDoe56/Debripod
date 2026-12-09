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
  const calls = {fill: 0, pill: 0, pos: 0, controls: 0, tick: 0};
  const snap = {playing: true, position: 0, duration: 100};
  const npSeek = {value: "0"};
  const document = {hidden: false, getElementById: () => null, addEventListener() {}};
  const window = {document, DebriPod: {}, location: {href: "https://debripod.test/"}, URL};
  const context = {
    window, document, DebriPod: window.DebriPod, URL, Map, Promise, Number, String, isFinite,
    setTimeout, clearTimeout, console, encodeURIComponent,
    localStorage: {getItem: () => null, setItem() {}},
    encodeRel: (v) => String(v || "").split("/").map(encodeURIComponent).join("/"),
    state: {playbackStreamingMode: "http"},
    npSeek, npSeekDragging: false, seekMode: false,
    updateProgressMeterFill() { calls.fill++; },
    renderInfoPillLabels() { calls.pill++; },
    syncMediaSessionPosition() { calls.pos++; },
    syncMediaSessionControls() { calls.controls++; },
    fakeAudio: {__gapless: true, tick() { calls.tick++; }},
  };
  window.DebriPod.gaplessAudio = {snapshot: () => ({...snap})};
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  vm.runInContext("activeAudio = fakeAudio;", context);
  const reset = () => { for (const k of Object.keys(calls)) calls[k] = 0; };
  return {ctx: context, calls, snap, npSeek, document, reset};
}

test("hidden page skips DOM work but still ticks audio and media session", () => {
  const h = harness();
  h.document.hidden = true;
  for (let i = 0; i < 3; i++) h.ctx.updateGaplessUi();
  assert.equal(h.calls.fill, 0);
  assert.equal(h.calls.pill, 0);
  assert.equal(h.npSeek.value, "0");
  assert.equal(h.calls.tick, 3);
  assert.equal(h.calls.pos, 3);
});

test("paused renders once on transition, then not until seek", () => {
  const h = harness();
  h.ctx.updateGaplessUi();                 // playing, first paint
  h.reset();
  h.snap.playing = false; h.snap.position = 40;
  h.ctx.updateGaplessUi();                 // transition to paused
  assert.equal(h.calls.pill, 1);
  assert.equal(h.npSeek.value, "400");
  h.reset();
  h.ctx.updateGaplessUi(); h.ctx.updateGaplessUi(); h.ctx.updateGaplessUi();
  assert.equal(h.calls.pill, 0);
  assert.equal(h.calls.fill, 0);
  assert.equal(h.calls.tick, 3);
});

test("seek while paused renders at the new position", () => {
  const h = harness();
  h.snap.playing = false; h.snap.position = 40;
  h.ctx.updateGaplessUi();
  h.reset();
  h.snap.position = 60;
  h.ctx.updateGaplessUi();
  assert.equal(h.calls.pill, 1);
  assert.equal(h.npSeek.value, "600");
});

test("resume renders every tick", () => {
  const h = harness();
  h.snap.playing = false; h.snap.position = 40;
  h.ctx.updateGaplessUi();
  h.reset();
  h.snap.playing = true;
  h.ctx.updateGaplessUi();
  h.snap.position = 41;
  h.ctx.updateGaplessUi();
  h.snap.position = 42;
  h.ctx.updateGaplessUi();
  assert.equal(h.calls.pill, 3);
  assert.equal(h.calls.fill, 3);
});

test("becoming visible repaints on the next tick while paused", () => {
  const h = harness();
  h.snap.playing = false; h.snap.position = 40;
  h.ctx.updateGaplessUi();
  h.document.hidden = true;
  h.ctx.updateGaplessUi();
  h.reset();
  h.document.hidden = false;
  h.ctx.updateGaplessUi();
  assert.equal(h.calls.pill, 1);
  assert.equal(h.npSeek.value, "400");
});
