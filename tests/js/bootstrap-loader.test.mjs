import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/bootstrap-loader.js");
const source = fs.readFileSync(sourcePath, "utf8");
const expectedScripts = JSON.parse(source.match(/const scripts = (\[[\s\S]*?\]);/)[1]);

const payload = {ok: true, asset_version: "v1", app_info: {}, ui_defaults: {}, csrf_token: "t"};

function harness(){
  const appended = [];
  const document = {
    body: {appendChild(node){ appended.push(node); return node; }},
    createElement(tag){ return {tagName: tag}; },
  };
  const context = {
    document, console, Error, String, Number, encodeURIComponent,
    fetch: async () => ({ok: true, json: async () => payload}),
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context, {filename: sourcePath});
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return {context, appended, flush};
}

test("all scripts are appended before any onload fires, in list order, with async=false", async () => {
  const h = harness();
  await h.flush();
  const scriptNodes = h.appended.filter((n) => n.tagName === "script");
  assert.equal(scriptNodes.length, expectedScripts.length);
  assert.deepEqual(scriptNodes.map((n) => n.src), expectedScripts.map((s) => s + "?v=v1"));
  assert.ok(scriptNodes.every((n) => n.async === false));
  for (const node of scriptNodes) node.onload();
  await h.flush();
  assert.equal(h.appended.filter((n) => n.className === "bootstrapError").length, 0);
  assert.equal(h.context.DEBRIPOD_ASSET_VERSION, "v1");
});

test("a failing script reports the bootstrap error with its source", async () => {
  const h = harness();
  await h.flush();
  const scriptNodes = h.appended.filter((n) => n.tagName === "script");
  scriptNodes[2].onerror();
  await h.flush();
  const errors = h.appended.filter((n) => n.className === "bootstrapError");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].textContent, "Could not load " + expectedScripts[2]);
});
