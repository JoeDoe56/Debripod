import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/stream-info.js");
const source = fs.readFileSync(sourcePath, "utf8");

function load(extra = {}) {
  const intervals = [];
  const fetches = [];
  const window = {};
  const context = {
    window,
    document: {hidden: false, addEventListener() {}},
    setInterval: (fn, ms) => { intervals.push({fn, ms}); return intervals.length; },
    clearInterval() {},
    console,
    renders: 0,
    renderInfoPillLabels() { context.renders += 1; },
    fetch: async (url) => {
      fetches.push(url);
      return {ok: true, json: async () => ({ok: true, source: "FLAC", playing: null})};
    },
    ...extra,
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return {api: window.DebriPod.streamInfo, context, intervals, fetches};
}

test("label map: codecs and variant names", () => {
  const {api} = load();
  const L = api._labels;
  assert.equal(L.sourceLabel("flac"), "FLAC");
  assert.equal(L.sourceLabel("pcm_s24le"), "WAV");
  assert.equal(L.sourceLabel("vorbis"), "OGG");
  assert.equal(L.sourceLabel("xyz"), "XYZ");
  assert.equal(L.variantLabel("lossless", "FLAC"), "ALAC");
  assert.equal(L.variantLabel("aac256", "FLAC"), "AAC 256");
  assert.equal(L.variantLabel("aac128", "FLAC"), "AAC 128");
  assert.equal(L.variantLabel("src", "MP3"), "MP3");
  assert.equal(L.variantLabel("", "MP3"), "");
});

test("polling gate: only while playing, visible, page shown, and not on hls.js levels", () => {
  const {api} = load();
  const on = {playing: true, nowVisible: true, hidden: false, usesLevels: false};
  assert.equal(api._labels.shouldPoll(on), true);
  assert.equal(api._labels.shouldPoll({...on, playing: false}), false, "paused");
  assert.equal(api._labels.shouldPoll({...on, nowVisible: false}), false, "now playing hidden");
  assert.equal(api._labels.shouldPoll({...on, hidden: true}), false, "page hidden");
  assert.equal(api._labels.shouldPoll({...on, usesLevels: true}), false, "hls.js reports levels itself");
  assert.equal(api._labels.pollDue(0, 4000), true);
  assert.equal(api._labels.pollDue(1000, 4500), false);
});

test("ticks run every second and clear on track change", async () => {
  const {api, context, intervals, fetches} = load();
  assert.equal(intervals[0].ms, 1000);
  context.state = {now: {rootId: "r", rel: "a.flac"}};
  api.sync();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(fetches.length, 1);
  assert.match(fetches[0], /root_id=r&rel=a\.flac$/);
  context.state = {now: {rootId: "r", rel: "b.flac"}};
  api.sync();
  assert.equal(fetches.length, 2, "new track fetches again");
});

test("pill text: arrow only when transcoded, appended after the existing label", async () => {
  const {api, context} = load({
    fetch: async () => ({ok: true, json: async () => ({ok: true, source: "FLAC", playing: null})}),
  });
  context.state = {now: {rootId: "r", rel: "a.flac"}};
  api.sync();
  await api.refresh();
  assert.equal(api.text(), "", "not transcoded: no arrow");
  assert.equal(api.compose("FLAC 24/96"), "FLAC ²⁴⁄₉₆");
  api.setLevel(null, {name: "lossless"});
  assert.equal(api.text(), "FLAC → ALAC");
  assert.equal(api.compose("FLAC 24/96"), "FLAC ²⁴⁄₉₆ → ALAC");
  assert.equal(api.compose(""), "FLAC → ALAC");
  api.setLevel(null, {name: "src"});
  assert.equal(api.text(), "", "source level: no arrow");
  assert.equal(api.compose("FLAC 24/96"), "FLAC ²⁴⁄₉₆");
});

test("compose adds the source codec only when the base label lacks it", async () => {
  const {api, context} = load({
    fetch: async () => ({ok: true, json: async () => ({ok: true, source: "FLAC", playing: null})}),
  });
  context.state = {now: {rootId: "r", rel: "c.flac"}};
  api.sync();
  await api.refresh();
  api.setLevel(null, {name: "lossless"});
  assert.equal(api.compose("FLAC 24/96"), "FLAC ²⁴⁄₉₆ → ALAC");
  assert.equal(api.compose("24/96"), "²⁴⁄₉₆ FLAC → ALAC");
  assert.equal(api.compose(""), "FLAC → ALAC");
});

test("DOM render only when the text changes", async () => {
  const {api, context} = load({
    fetch: async () => ({ok: true, json: async () => ({ok: true, source: "FLAC", playing: null})}),
  });
  context.state = {now: {rootId: "r", rel: "a.flac"}};
  api.sync();
  await api.refresh();
  const before = context.renders;
  api.setLevel(null, {name: "aac128"});
  const afterFirst = context.renders;
  api.setLevel(null, {name: "aac128"});
  assert.equal(afterFirst, before + 1);
  assert.equal(context.renders, afterFirst, "same level again does not re-render");
});

test("conversion label does not repeat the source and shows bits/rate as a fraction without kHz", async () => {
  const {api, context} = load({
    fetch: async () => ({ok: true, json: async () => ({ok: true, source: "FLAC 24/96", playing: "AAC 256"})}),
  });
  context.state = {now: {rootId: "r", rel: "d.flac"}};
  api.sync();
  await api.refresh();
  assert.equal(api.compose("FLAC 24/96khz 3103.5kbps"), "FLAC ²⁴⁄₉₆ 3103.5kbps → AAC 256");
  assert.equal(api.compose(""), "FLAC ²⁴⁄₉₆ → AAC 256");
  assert.equal(api._labels.prettyQuality("FLAC 16/44.1khz 900kbps"), "FLAC ¹⁶⁄₄₄.₁ 900kbps");
});

test("same format reported by the server shows no arrow", async () => {
  const {api, context} = load({
    fetch: async () => ({ok: true, json: async () => ({ok: true, source: "FLAC 24/96", playing: "FLAC"})}),
  });
  context.state = {now: {rootId: "r", rel: "e.flac"}};
  api.sync();
  await api.refresh();
  assert.equal(api.text(), "");
  assert.equal(api.compose("FLAC 24/96khz 3047.1kbps"), "FLAC ²⁴⁄₉₆ 3047.1kbps");
});
