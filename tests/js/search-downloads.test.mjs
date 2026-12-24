// Search result rows follow the downloads they started.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../debripod/static/js/settings-ui.js", import.meta.url), "utf8");
const start = source.indexOf("// Every state a download can report");
const end = source.indexOf("async function viewLibTask(");

function load(){
  const context = vm.createContext({
    state:{current:{}}, tasks:[], refreshed:0, polls:[],
    identifierText:value=>String(value == null ? "" : value),
    libSetFileStatus(){}, scheduleLibTasksPoll:delay=>context.polls.push(delay),
    updateListItemsInPlace(){ context.refreshed += 1; },
    apiGet:async()=>({tasks:context.tasks})
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}
const plain = value=>JSON.parse(JSON.stringify(value));

function queue(context, target, marks){
  context.state.current = {_searchResult:target};
  const request = context.searchDownloadBegin(target);
  assert.deepEqual(plain(context.searchRequestIcon(target)), {state:"busy"});
  assert.equal(context.searchDownloadSending(target), true);
  context.searchDownloadQueued(target, request, "t", marks);
}
const makeTarget = (src, keys)=>({source:src, result:{result_id:"r", user:"peer"}, selected:new Map(keys.map(key=>[key, {}])), buildItems:()=>[]});

test("a queued file follows its own file in the task, for every source", async()=>{
  const cases = [
    ["soulseek", "slsk_files", {remote_path:"Music\\A.flac"}, {remote_path:"music\\a.flac"}],
    ["torrent", "debrid_files", {file_id:"7"}, {file_id:7}],
    ["youtube", "youtube_files", {index:1}, {file_id:"quality-best-1"}]
  ];
  for(const [src, list, how, file] of cases){
    const context = load(), target = makeTarget(src, ["k", "other"]);
    queue(context, target, [["k", how]]);
    assert.deepEqual([...target.selected.keys()], ["other"]);
    assert.deepEqual(plain(context.searchDownloadProgress(target, "k", "")), {state:"active", percent:null});
    assert.equal(context.searchDownloadProgress(target, "other", ""), null);
    const entry = {...file, state:"downloading", done:40, total:100};
    context.tasks = [{id:"t", source:src === "torrent" ? "debrid" : src, state:"downloading", overall_percent:20, [list]:[{file_id:"x", state:"queued"}, entry]}];
    await context.searchDownloadsPollTick();
    assert.deepEqual(plain(context.searchDownloadProgress(target, "k", "")), {state:"active", percent:40}, src);
    assert.equal(context.searchRequestIcon(target).state, "done");
    entry.state = "failed"; entry.error = "Gone";
    assert.deepEqual(plain(context.searchDownloadProgress(target, "k", "")), {state:"failed", percent:40, note:"Gone"});
  }
});

test("Download selected stays busy until the task starts, and resets with the selection", async()=>{
  const context = load(), target = makeTarget("torrent", ["k"]);
  queue(context, target, [["k", {file_id:"7"}]]);
  for(const [state, icon] of [["queued", "busy"], ["adding", "busy"], ["waiting", "busy"], ["downloading", "done"], ["error", "failed"]]){
    context.tasks = [{id:"t", source:"debrid", state, debrid_files:[]}];
    await context.searchDownloadsPollTick();
    assert.equal(context.searchRequestIcon(target).state, icon, state);
  }
  assert.equal(context.searchDownloadsActive(), false);
  context.searchDownloadTouched(target);
  assert.equal(context.searchRequestIcon(target), null);
});

test("search rows have no quality ring, library rows keep theirs", ()=>{
  const rows = fs.readFileSync(new URL("../../debripod/static/js/row-system.js", import.meta.url), "utf8");
  const context = vm.createContext({});
  const from = rows.indexOf("function ringValueFor(");
  vm.runInContext(rows.slice(from, rows.indexOf("function rowIcon(", from)), context);
  assert.equal(context.ringValueFor({kind:"libsearch_file"}, false, .82, null), null);
  assert.equal(context.ringValueFor({kind:"libsearch_file"}, true, null, null), null);
  assert.equal(context.ringValueFor({kind:"libsearch_file"}, true, null, .4), .4);
  assert.equal(context.ringValueFor({kind:"file"}, false, .82, null), .82);
  assert.equal(context.ringValueFor({kind:"movie"}, true, null, null), 0);
});

test("a cleared task frees its rows, a failed request keeps the selection", async()=>{
  const context = load(), target = makeTarget("torrent", ["k"]);
  queue(context, target, [["k", {file_id:"7"}]]);
  await context.searchDownloadsPollTick();
  assert.equal(context.searchDownloadProgress(target, "k", ""), null);
  target.selected.set("k", {});
  context.searchDownloadFailed(context.searchDownloadBegin(target));
  assert.equal(context.searchRequestIcon(target).state, "failed");
  assert.equal(target.selected.size, 1);
});
