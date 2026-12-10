import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {createPlaybackQueueController} = require("../../debripod/static/js/playback-queue.js");

function playable(n){
  return Array.from({length:n}, (_, i)=>({kind:"track", media:"audio", root:{id:"r1"}, rel:`s/${i}.mp3`, label:`Song ${i}`}));
}

test("same playable list with the same index does not notify; a moved index notifies once", ()=>{
  let mutations = 0;
  const c = createPlaybackQueueController({}, ()=>{}, ()=>{ mutations++; });
  const items = playable(2000);
  c.replaceFromPlayableList(items, items[0]);
  assert.equal(mutations, 1);
  c.replaceFromPlayableList(items, items[1500]);
  assert.equal(mutations, 2);
  assert.equal(c.state.index, 1500);
  assert.equal(c.state.items.length, 2000);
  c.replaceFromPlayableList(items, items[1500]);
  assert.equal(mutations, 2);
});

test("a different playable list still notifies and keeps shuffle order valid", ()=>{
  let mutations = 0;
  const c = createPlaybackQueueController({shuffle:true}, ()=>{}, ()=>{ mutations++; });
  const items = playable(300);
  c.replaceFromPlayableList(items, items[0]);
  assert.equal(mutations, 1);
  assert.equal(c.state.shuffleOrder.length, 300);
  c.replaceFromPlayableList(playable(301), items[0]);
  assert.equal(mutations, 2);
  assert.equal(c.state.shuffleOrder.length, 301);
});

test("a same-list replace that moves the index is visible in the serialized session", ()=>{
  const c = createPlaybackQueueController({}, ()=>{}, ()=>{});
  const items = playable(50);
  c.replaceFromPlayableList(items, items[0]);
  c.replaceFromPlayableList(items, items[30]);
  const saved = c.serializeForPlaybackSession();
  assert.equal(saved.queueIndex, 30);
  assert.equal(saved.queue.length, 50);
});

test("same-ids replace keeps the shuffle order and still moves the index", ()=>{
  let mutations = 0;
  const c = createPlaybackQueueController({shuffle:true}, ()=>{}, ()=>{ mutations++; });
  const items = playable(50);
  c.replaceFromPlayableList(items, items[0]);
  const before = c.state.shuffleOrder.slice();
  assert.equal(before.length, 50);
  c.replaceFromPlayableList(items, items[30]);
  assert.deepEqual(c.state.shuffleOrder, before);
  assert.equal(c.state.index, 30);
  assert.equal(c.state.shuffle, true);
});
