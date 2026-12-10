import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/media-audio-graph.js");
const source = fs.readFileSync(sourcePath, "utf8");

class FakeNode {
  constructor() { this.connections = []; }
  connect(node) { if(!this.connections.includes(node)) this.connections.push(node); return node; }
  disconnect(node) {
    const index = this.connections.indexOf(node);
    if(index < 0) throw new Error("not connected");
    this.connections.splice(index, 1);
  }
}

class FakeAudioContext {
  constructor() { this.destination = new FakeNode(); this.state = "running"; this.sources = []; }
  createMediaElementSource(element) {
    const source = new FakeNode();
    source.element = element;
    this.sources.push(source);
    return source;
  }
  createAnalyser() {
    const analyser = new FakeNode();
    analyser.fftSize = 0;
    analyser.frequencyBinCount = 128;
    analyser.getByteFrequencyData = (target)=>target.fill(64);
    analyser.getByteTimeDomainData = (target)=>target.fill(128);
    return analyser;
  }
  createGain() {
    const gain = new FakeNode();
    gain.gain = {value: 1};
    return gain;
  }
  resume() { this.state = "running"; return Promise.resolve(); }
}

// The graph only creates records once an AudioContext exists (unlock), as in the app.
async function loadReadyGraph() {
  const window = {AudioContext: FakeAudioContext};
  const context = {window, Uint8Array, Promise};
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  const graph = window.DebriPod.mediaAudioGraph;
  await graph.unlock();
  return graph;
}

const element = () => ({muted: false, volume: 1});
const connected = (graph, el) => graph.testing.getRecord(el).gain.connections.includes(graph.testing.getContext().destination);
const gainOf = (graph, el) => graph.testing.getRecord(el).gain.gain.value;

test("switching away parks previous records and keeps the active one connected", async () => {
  const graph = await loadReadyGraph();
  const a = element(), b = element(), c = element();
  graph.setActiveElement(a);
  graph.setActiveElement(b);
  graph.setActiveElement(c);

  assert.equal(graph.testing.isParked(a), true);
  assert.equal(graph.testing.isParked(b), true);
  assert.equal(graph.testing.isParked(c), false);
  assert.equal(graph.testing.isKnown(a), false);
  assert.equal(graph.testing.isKnown(b), false);
  assert.equal(graph.testing.isKnown(c), true);
  assert.equal(connected(graph, a), false);
  assert.equal(connected(graph, b), false);
  assert.equal(connected(graph, c), true);
});

test("reactivating a parked element reuses its source and reconnects it", async () => {
  const graph = await loadReadyGraph();
  const a = element(), b = element();
  graph.setActiveElement(a);
  const recordA = graph.testing.getRecord(a);
  graph.setActiveElement(b);
  graph.setActiveElement(a);

  const context = graph.testing.getContext();
  assert.equal(context.sources.filter((s) => s.element === a).length, 1);
  assert.equal(context.sources.length, 2);
  assert.equal(graph.testing.getRecord(a), recordA);
  assert.equal(graph.testing.isParked(a), false);
  assert.equal(graph.testing.isKnown(a), true);
  assert.equal(connected(graph, a), true);
  assert.equal(connected(graph, b), false);
});

test("volume is applied only to the active element", async () => {
  const graph = await loadReadyGraph();
  const a = element(), b = element(), c = element();
  graph.setActiveElement(a);
  graph.setActiveElement(b);
  graph.setActiveElement(c);
  graph.setVolume(0.5);
  assert.equal(gainOf(graph, c), 0.5);
  assert.equal(gainOf(graph, a), 0);
  assert.equal(gainOf(graph, b), 0);

  graph.setActiveElement(a);
  graph.setVolume(0.7);
  assert.equal(gainOf(graph, a), 0.7);
  assert.equal(gainOf(graph, b), 0);
  assert.equal(gainOf(graph, c), 0);
});

test("re-activating the same element does not park it", async () => {
  const graph = await loadReadyGraph();
  const a = element();
  graph.setActiveElement(a);
  graph.setActiveElement(a);
  assert.equal(graph.testing.isParked(a), false);
  assert.equal(connected(graph, a), true);
});
