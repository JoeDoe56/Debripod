// Rows of the tasks page and of one task: states, errors and progress on the left.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../debripod/static/js/settings-ui.js", import.meta.url), "utf8");
const start = source.indexOf("// Every state a download can report");
const end = source.indexOf("async function viewLibTask(");
assert.ok(start > 0 && end > start);

function load(tasks){
  const context = vm.createContext({
    state:{libTasks:{tasks:tasks || []}},
    identifierText:value=>String(value == null ? "" : value),
    humanBytes:value=>value + " B"
  });
  vm.runInContext(source.slice(start, end), context);
  return context;
}
const plain = value=>JSON.parse(JSON.stringify(value));

test("a task row shows the whole task's percentage on the left only", ()=>{
  const rows = plain(load([
    {id:"1", title:"A", source:"youtube", state:"downloading", overall_percent:12, overall_done:50, overall_total:100},
    {id:"2", title:"B", source:"debrid", state:"waiting", overall_percent:null},
    {id:"3", title:"C", source:"soulseek", state:"done", overall_percent:100},
    {id:"4", title:"D", source:"debrid", state:"error", overall_percent:40, message:"Some files failed"},
    {id:"5", title:"E", source:"debrid", state:"downloading", paused:true, overall_percent:7}
  ]).libTasksBuildItems()).filter(row=>row.kind === "libtask_entry");
  assert.deepEqual(rows.map(row=>row.downloadProgress), [
    {state:"active", percent:12}, {state:"active", percent:null}, {state:"done", percent:100},
    {state:"failed", percent:40}, {state:"active", percent:7}
  ]);
  assert.deepEqual(rows.map(row=>row.pills), [
    ["YouTube", "Downloading"], ["Debrid", "Waiting for debrid"], ["Soulseek", "Done"],
    ["Debrid", "Failed", "Some files failed"], ["Debrid", "Paused"]
  ]);
});

test("file rows show their state, their error and no percentage in the text", ()=>{
  const files = [
    {file_id:"a", name:"a", state:"downloading", done:55, total:100},
    {file_id:"b", name:"b", state:"failed", done:0, total:100, error:"File not shared."},
    {file_id:"c", name:"c", state:"complete", done:0, total:0},
    {file_id:"d", name:"d", state:"incomplete", done:10, total:100},
    {file_id:"e", name:"e", state:"aborted", done:10, total:100, error:"old"}
  ];
  const view = {task_id:"1", task:{source:"soulseek", state:"downloading", slsk_files:files}, selected:new Set(["a"])};
  const items = plain(load().libTaskBuildItemsForView(view));
  const rows = items.filter(row=>row.kind === "libtask_file");
  assert.deepEqual(rows.map(row=>row.downloadProgress), [
    {state:"active", percent:55}, {state:"failed", percent:0}, {state:"done", percent:0},
    {state:"active", percent:10}, {state:"canceled", percent:10}
  ]);
  assert.deepEqual(rows.map(row=>row.pills), [
    ["Downloading"], ["Failed", "File not shared."], ["Done"], ["Interrupted, retrying"], ["Canceled"]
  ]);
  assert.equal(rows[0].selected, true);
  assert.ok(items.some(row=>row.action === "resume_selected" && row.badge === "1"));
});

test("every state the server can set has its own text", ()=>{
  const {downloadStateLabel} = load();
  const states = ["queued", "adding", "waiting", "requesting", "initializing", "downloading", "uploading", "paused", "incomplete",
    "interrupted", "canceling", "canceled", "aborted", "failed", "error", "complete", "done"];
  const known = vm.runInContext("DOWNLOAD_STATE_LABELS", (()=>{ const c = load(); return c; })());
  for(const state of states) assert.ok(known[state], state);
  assert.equal(downloadStateLabel("something"), "Something");
});
