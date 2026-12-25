import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../debripod/static/js/api-client.js", import.meta.url), "utf8");

function client(){
  const fetched = [];
  const context = {
    URL, Headers, AbortController, performance, console,
    location:{href:"http://localhost:8083/", origin:"http://localhost:8083"},
    fetch:async (url)=>{ fetched.push(url); return {ok:true, status:200, json:async()=>({from:"server"})}; },
    DebriPod:{clientSync:{cachedApiGet:async()=>({from:"saved copy"}), maybeStoreApiGet(){}}}
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  return {api:context.DebriPod.apiClient, fetched};
}

test("sign-in status comes from the server, not from a copy saved before signing in", async ()=>{
  const {api, fetched} = client();
  for(const url of ["/api/auth/status", "/api/auth/passkeys", "/api/auth/status"]){
    assert.equal((await api.apiGet(url)).from, "server");
  }
  assert.equal(fetched.length, 3);
});

test("settings are read from the server after a save", async ()=>{
  const {api} = client();
  assert.equal((await api.apiGet("/api/settings", {networkOnly:true})).from, "server");
  const settings = fs.readFileSync(new URL("../../debripod/static/js/settings-ui.js", import.meta.url), "utf8");
  assert.match(settings, /async function settingsSave\([\s\S]*?await settingsLoad\(\{networkOnly:true\}\);/);
});

test("other pages can still open from the saved copy", async ()=>{
  const {api} = client();
  assert.equal((await api.apiGet("/api/library/config")).from, "saved copy");
});
