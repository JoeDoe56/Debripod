import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name) => fs.readFileSync(new URL(`../../debripod/static/js/${name}`, import.meta.url), "utf8");

function element(){
  return {hidden:false, disabled:false, textContent:"", value:"", style:{}, classList:{toggle(){}}, focus(){}, addEventListener(){}};
}

function page(href, {status = {}} = {}){
  const elements = new Map();
  const calls = {replaced:[], fetched:[], posted:[], credentials:0};
  const url = new URL(href);
  const credential = async () => { calls.credentials += 1; throw new Error("The operation is insecure."); };
  const context = {
    URL, URLSearchParams, console,
    location:{href:url.href, hostname:url.hostname, pathname:url.pathname, search:url.search, replace:(to)=>calls.replaced.push(to)},
    isSecureContext:true,
    PublicKeyCredential:function(){},
    navigator:{credentials:{create:credential, get:credential}},
    document:{getElementById(id){ if(!elements.has(id)) elements.set(id, element()); return elements.get(id); }},
    sessionStorage:{getItem:()=>null, setItem(){}},
    fetch:async (path)=>{
      calls.fetched.push(path);
      return {ok:true, json:async()=>({ok:true, title:"Log In", subtitle:"", button:"Log In", action:"/login", passkey:true, next_url:"/", available:false})};
    },
    DebriPod:{apiClient:{
      apiGet:async (path)=>path === "/api/auth/status" ? status : {passkeys:[]},
      apiPost:async (path)=>{ calls.posted.push(path); return {ok:false, json:{}}; }
    }}
  };
  context.window = context;
  vm.createContext(context);
  return {context, calls, element:(id)=>context.document.getElementById(id), run:(name)=>vm.runInContext(read(name), context)};
}

const settle = () => new Promise((resolve)=>setTimeout(resolve, 10));

test("the login page moves from 127.0.0.1 to localhost and keeps the port and path", async ()=>{
  const p = page("http://127.0.0.1:8083/login?next=/a");
  p.run("auth-page.js");
  await settle();
  assert.deepEqual(p.calls.replaced, ["http://localhost:8083/login?next=/a"]);
  assert.deepEqual(p.calls.fetched, []);
});

test("the login page stays put on localhost and on a named address", async ()=>{
  for(const href of ["http://localhost:8083/login", "https://debripod.example.ts.net/login"]){
    const p = page(href);
    p.run("auth-page.js");
    await settle();
    assert.deepEqual(p.calls.replaced, []);
    assert.equal(p.element("passkeyBtn").hidden, false);
    assert.equal(p.element("authError").textContent, "");
  }
});

test("the login page explains that another IP address can't use passkeys", async ()=>{
  const p = page("https://192.168.1.20/login");
  p.run("auth-page.js");
  await settle();
  assert.deepEqual(p.calls.replaced, []);
  assert.equal(p.element("passkeyBtn").hidden, true);
  assert.match(p.element("authError").textContent, /don't work on an IP address/);
});

test("creating a passkey on 127.0.0.1 names the address to use and never reaches the browser prompt", async ()=>{
  const p = page("http://127.0.0.1:8083/");
  p.run("passkeys.js");
  const result = await p.context.DebriPod.passkeys.register({});
  assert.equal(result.ok, false);
  assert.match(result.error, /http:\/\/localhost:8083/);
  assert.equal(p.calls.credentials, 0);
  assert.deepEqual(p.calls.posted, []);
});

test("creating a passkey on localhost still asks the server", async ()=>{
  const p = page("http://localhost:8083/");
  p.run("passkeys.js");
  await p.context.DebriPod.passkeys.register({});
  assert.deepEqual(p.calls.posted, ["/api/auth/passkey/register/options"]);
});

test("a token session on 127.0.0.1 is told where to finish signing in", async ()=>{
  const p = page("http://127.0.0.1:8083/", {status:{pending_registration:true, logged_in:false, username:"alice"}});
  p.run("passkeys.js");
  p.context.DebriPod.passkeys.maybeOfferAfterLogin();
  await settle();
  assert.equal(p.element("passkeyGateAdd").hidden, true);
  assert.equal(p.element("passkeyGateSkip").textContent, "Back to Log In");
  assert.match(p.element("passkeyGateError").textContent, /http:\/\/localhost:8083.*--issue-login-token alice/);
});
