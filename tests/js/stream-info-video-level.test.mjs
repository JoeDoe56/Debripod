import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/stream-info.js");
const source = fs.readFileSync(sourcePath, "utf8");

function load(fetchImpl){
  const window = {};
  const context = {
    window,
    document: {hidden: false, addEventListener() {}},
    setInterval: () => 1,
    clearInterval() {},
    console,
    renders: 0,
    renderInfoPillLabels() { context.renders += 1; },
    fetch: fetchImpl,
  };
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  return {api: window.DebriPod.streamInfo, context};
}

const SERVER = {ok: true, source: "HEVC 1080p · AC3", playing: "HEVC 1080p copied · AC3"};

for (const level of [{name: "v"}, {name: ""}, {kind: "video", name: "x"}]) {
  test(`video level ${JSON.stringify(level)} keeps the server playing label`, async () => {
    const {api, context} = load(async () => ({ok: true, json: async () => SERVER}));
    context.state = {now: {rootId: "r", rel: "show.mkv"}};
    api.sync();
    api.setLevel(null, level);
    await api.refresh();
    assert.equal(api.text(), "HEVC 1080p · AC3 → HEVC 1080p copied · AC3");
  });
}
