import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../debripod/static/js/list-view.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const start = source.indexOf("  const LASTFM_POLL_MS");
const end = source.indexOf("  async function forceFullscreenOn()");
const flow = source.slice(start, end);

function setup({popup = {location:{replace(url){ popup.url = url; }}, close(){ popup.closed = true; }}, standalone = false, replies}){
  const c = {
    clock:1_000_000, calls:[], opened:[], timers:[], status:[],
    state:{current:{kind:"settings_category", category:"services"}}, refreshed:0,
    document:{hidden:false, addEventListener(){}}, navigator:{standalone},
    reportUiStatus(text, tone){ c.status.push([text, tone]); },
    viewSettingsCategory: async()=>{ c.refreshed += 1; },
    viewSetupWizardPage: async()=>{},
    setTimeout(fn){ c.timers.push(fn); return c.timers.length; }, clearTimeout(){},
    fetch: async(url)=>{ c.calls.push(url); const reply = replies.shift(); if(reply instanceof Error) throw reply; return {json:async()=>reply}; }
  };
  c.window = {open(url){ c.opened.push(url); return popup; }};
  c.Date = {now:()=>c.clock};
  vm.createContext(c);
  vm.runInContext(flow, c);
  return c;
}
const started = {ok:true, token:"tok", auth_url:"https://www.last.fm/api/auth/?token=tok"};

test("one tap that arrives twice opens one Last.fm window", async()=>{
  const popup = {location:{replace(url){ popup.url = url; }}, close(){}};
  const c = setup({popup, replies:[started]});
  await Promise.all([c.startLastfmLogin(), c.startLastfmLogin()]);
  assert.deepEqual(c.opened, ["about:blank"]);
  assert.deepEqual(c.calls, ["/api/lastfm/auth/start"]);
  assert.equal(popup.url, started.auth_url);
});

test("sign-in keeps checking until approved, and a dropped connection does not end it", async()=>{
  const c = setup({replies:[started, {ok:true, pending:true}, new Error("offline"), {ok:true, username:"joe"}]});
  await c.startLastfmLogin();
  for(let i = 0; i < 3; i += 1) await c.pollLastfmLogin(c.state.lastfmLogin);
  assert.equal(c.state.lastfmLogin, null);
  assert.equal(c.state.lastfmEnabled, true);
  assert.equal(c.refreshed, 1);
  assert.match(c.status.at(-1)[0], /as joe/);
});

test("a refused sign-in stops checking and shows the reason", async()=>{
  const c = setup({replies:[started, {ok:false, error:"Last.fm sign-in failed. Try again."}]});
  await c.startLastfmLogin();
  await c.pollLastfmLogin(c.state.lastfmLogin);
  assert.equal(c.state.lastfmLogin, null);
  assert.ok(!c.state.lastfmEnabled);
  assert.deepEqual(c.status.at(-1), ["Last.fm sign-in failed. Try again.", "warn"]);
});

test("an abandoned sign-in times out without another request", async()=>{
  const c = setup({replies:[started]});
  await c.startLastfmLogin();
  c.clock += 11 * 60 * 1000;
  await c.pollLastfmLogin(c.state.lastfmLogin);
  assert.equal(c.state.lastfmLogin, null);
  assert.equal(c.calls.length, 1);
});

test("a blocked window says so, and the next tap opens the same page", async()=>{
  const c = setup({popup:null, replies:[started, {ok:true, pending:true}]});
  await c.startLastfmLogin();
  assert.match(c.status.at(-1)[0], /blocked/);
  c.clock += 1000;
  await c.startLastfmLogin();
  assert.equal(c.opened.at(-1), started.auth_url);
  assert.equal(c.calls.filter((url)=>url === "/api/lastfm/auth/start").length, 1);
});

test("an installed iPhone app opens the address directly, never a blank page", async()=>{
  const c = setup({standalone:true, replies:[started]});
  await c.startLastfmLogin();
  assert.deepEqual(c.opened, [started.auth_url]);
});

test("a failed start closes the empty window", async()=>{
  const popup = {location:{replace(){}}, close(){ popup.closed = true; }};
  const c = setup({popup, replies:[{ok:false, error:"Last.fm is not set up on this server"}]});
  await c.startLastfmLogin();
  assert.equal(popup.closed, true);
  assert.equal(c.state.lastfmLogin, null);
  assert.equal(c.status.at(-1)[0], "Last.fm is not set up on this server");
});
