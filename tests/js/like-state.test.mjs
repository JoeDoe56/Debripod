import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";

const require = createRequire(import.meta.url);
const {createBrowserMediaActions, normalizeMediaTarget} = require("../../debripod/static/js/media-actions.js");
const read = (name)=>fs.readFileSync(new URL("../../debripod/static/js/" + name, import.meta.url), "utf8");

const song = (n)=>normalizeMediaTarget({kind:"file", media:"audio", root_id:"r", rel:`song${n}.mp3`, title:`Song ${n}`, artist:"A"});

function setup({liked = [], fail = false} = {}){
  const server = new Map(liked.map((n)=>[`local:r:song${n}.mp3`, true]));
  const c = {server, hearts:[], writes:[], reads:[], holdGet:null};
  const win = {
    state:{now:{rootId:"r", rel:"song1.mp3", media:"audio"}, nowMeta:{title:"Song 1", artist:"A"}},
    nowPlaying:{style:{display:"block"}},
    updateNowPlayingHeartState:(value)=>c.hearts.push(value),
    DebriPod:{apiClient:{
      apiGet: async(url, options)=>{
        c.reads.push(options);
        const value = !!server.get(new URL(url, "http://x").searchParams.get("media_key"));
        if(c.holdGet) await c.holdGet;
        return {like:{liked:value}};
      },
      apiPost: async(_url, body)=>{
        c.writes.push([body.rel, body.liked]);
        c.heartsWhenSaving = c.hearts.slice();
        if(fail) return {ok:false, json:{error:"nope"}};
        server.set(body.media_key, body.liked);
        return {ok:true};
      }
    }}
  };
  c.win = win;
  c.actions = createBrowserMediaActions(win);
  return c;
}

test("liking the playing song fills its heart before the save finishes", async()=>{
  const c = setup();
  await c.actions.toggleLikeForCurrentTarget();
  assert.deepEqual(c.writes, [["song1.mp3", true]]);
  assert.equal(c.heartsWhenSaving.at(-1), true);
  assert.equal(c.hearts.at(-1), true);
});

test("a failed save puts the old heart back", async()=>{
  const c = setup({fail:true});
  await assert.rejects(c.actions.toggleLikeForCurrentTarget(), /nope/);
  assert.equal(c.hearts.at(-1), false);
});

test("liking another song leaves the playing song's heart alone", async()=>{
  const c = setup();
  await c.actions.executeWheelAction("toggle_like", song(2));
  assert.deepEqual(c.writes, [["song2.mp3", true]]);
  assert.deepEqual(c.hearts, []);
});

test("two quick presses like, then unlike", async()=>{
  const c = setup();
  await Promise.all([c.actions.toggleLikeForCurrentTarget(), c.actions.toggleLikeForCurrentTarget()]);
  assert.deepEqual(c.writes.map((w)=>w[1]), [true, false]);
  assert.equal(c.hearts.at(-1), false);
});

test("like status is always read from the server, not the client cache", async()=>{
  const c = setup({liked:[1]});
  assert.equal(await c.actions.refreshNowPlayingLike(), true);
  assert.equal(c.reads[0].networkOnly, true);
  assert.deepEqual(c.hearts, [true]);
});

test("a slow read cannot undo a like made while it was loading", async()=>{
  const c = setup();
  let release;
  c.holdGet = new Promise((resolve)=>{ release = resolve; });
  const slow = c.actions.refreshNowPlayingLike();
  c.holdGet = null;
  await c.actions.toggleLikeForCurrentTarget();
  release();
  assert.equal(await slow, true);
  assert.equal(c.hearts.at(-1), true);
});

test("the hold-wheel heart is filled for a liked song", async()=>{
  const c = setup({liked:[2]});
  assert.equal(c.actions.wheelActionsForTarget(song(2)).toggle_like.active, false);
  await c.actions.refreshLike(song(2));
  assert.equal(c.actions.wheelActionsForTarget(song(2)).toggle_like.active, true);
});

test("the function that redraws the Now Playing heart exists", ()=>{
  assert.match(read("media-session.js"), /^ {2}function updateNowPlayingHeartState\(/m);
});
