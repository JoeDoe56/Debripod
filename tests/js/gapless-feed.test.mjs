import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../debripod/static/js/gapless-feed.js");
const source = fs.readFileSync(sourcePath, "utf8");

function load(){
  const sandbox = {module:{exports:{}}, console, URL};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath});
  return sandbox.module.exports.testing;
}
const T = load();

test("songTiming places the song at its offset and removes priming by offset", () => {
  const w = T.songTiming(9.37, 10.63, 1024, 48000);
  assert.ok(Math.abs(w.appendWindowStart - (9.37 - 1024 / 48000 - 0.5 / 48000)) < 1e-12);
  assert.ok(Math.abs(w.appendWindowEnd - (9.37 + 10.63 + 0.5 / 48000)) < 1e-12);
  assert.ok(Math.abs(w.timestampOffset - (9.37 - 1024 / 48000)) < 1e-12);
});

test("songTiming with no priming keeps timestampOffset equal to the start", () => {
  const w = T.songTiming(0, 9.37, 0, 48000);
  assert.equal(w.timestampOffset, 0);
  assert.equal(w.appendWindowStart, 0);
  assert.ok(Math.abs(w.appendWindowEnd - (9.37 + 0.5 / 48000)) < 1e-12);
});

test("songTiming rejects empty songs", () => {
  assert.throws(() => T.songTiming(0, 0, 0, 48000));
});

test("songTiming join: song2 window starts one priming frame before song1 window end", () => {
  const d1 = 449760 / 48000;
  // The feed places song 2 at song 1's start + exact duration (not at the slack-widened window end).
  const a = T.songTiming(0, d1, 1024, 48000);
  const b = T.songTiming(d1, 10.63, 1024, 48000);
  assert.ok(Math.abs(a.appendWindowEnd - (d1 + 0.5 / 48000)) < 1e-12);
  assert.ok(Math.abs(b.appendWindowStart - (d1 - 1024 / 48000 - 0.5 / 48000)) < 1e-12);
  assert.ok(Math.abs(b.timestampOffset - (d1 - 1024 / 48000)) < 1e-12);
});

test("songTiming keeps the old window start when the codec changes at the join", () => {
  const w = T.songTiming(9.37, 10.63, 1024, 48000, false);
  assert.ok(Math.abs(w.appendWindowStart - (9.37 - 0.5 / 48000)) < 1e-12);
  assert.ok(Math.abs(w.timestampOffset - (9.37 - 1024 / 48000)) < 1e-12);
});

test("primingFor: edit list media_time wins when positive, AAC falls back to 1024, FLAC to 0", () => {
  assert.equal(T.primingFor({elst:{mediaTime:2112}}, "mp4a.40.2"), 2112);
  assert.equal(T.primingFor({elst:{mediaTime:0}}, "mp4a.40.2"), T.AAC_PRIMING_SAMPLES);
  assert.equal(T.primingFor(null, "mp4a.40.2"), 1024);
  assert.equal(T.primingFor(null, "fLaC"), 0);
  assert.equal(T.primingFor({}, "fLaC"), 0);
});

test("exactDuration prefers the edit list, then the item duration, then the playlist sum", () => {
  assert.deepEqual(T.exactDuration({elst:{segmentSeconds:9.37}}, 10, 12), {seconds:9.37, source:"elst"});
  assert.deepEqual(T.exactDuration(null, 9.37, 12), {seconds:9.37, source:"item"});
  assert.deepEqual(T.exactDuration(null, 0, 12), {seconds:12, source:"extinf"});
});

test("resolveUrl resolves relative variant paths against the master", () => {
  assert.equal(T.resolveUrl("/api/x/master.m3u8", "flac/index.m3u8"), "http://localhost/api/x/flac/index.m3u8");
});

test("parseMaster reads CODECS and BANDWIDTH per variant", () => {
  const text = [
    "#EXTM3U", "#EXT-X-VERSION:7",
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="fLaC"', "flac/index.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=280000,CODECS="mp4a.40.2"', "aac256/index.m3u8",
  ].join("\n");
  const v = T.parseMaster(text, "/s/master.m3u8");
  assert.equal(v.length, 2);
  assert.equal(v[0].name, "flac");
  assert.equal(v[0].codecs, "fLaC");
  assert.equal(v[1].bandwidth, 280000);
});

test("parseMaster names levels by folder for absolute URLs with a token (m16313)", () => {
  const text = [
    "#EXTM3U", "#EXT-X-VERSION:7",
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,CODECS="fLaC"', "/hls/abc/flac/index.m3u8?access_token=x",
    '#EXT-X-STREAM-INF:BANDWIDTH=280000,CODECS="mp4a.40.2"', "/hls/abc/aac256/index.m3u8?access_token=x",
    '#EXT-X-STREAM-INF:BANDWIDTH=150000,CODECS="mp4a.40.2"', "/hls/abc/aac128/index.m3u8?access_token=x",
  ].join("\n");
  const v = T.parseMaster(text, "/api/x");
  assert.deepEqual(v.map(l => l.name), ["flac", "aac256", "aac128"]);
});

test("chooseVariant takes the first level in master order this browser decodes", () => {
  const variants = [
    {name:"alac", codecs:"alac", bandwidth:1},
    {name:"flac", codecs:"fLaC", bandwidth:1},
    {name:"aac256", codecs:"mp4a.40.2", bandwidth:2},
    {name:"aac128", codecs:"mp4a.40.2", bandwidth:3},
  ];
  const all = () => true;
  assert.equal(T.chooseVariant(variants, all).name, "alac");
  const noAlac = m => !m.includes("alac");
  assert.equal(T.chooseVariant(variants, noAlac).name, "flac");
  const onlyAac = m => m.includes("mp4a");
  assert.equal(T.chooseVariant(variants, onlyAac).name, "aac256");
  assert.equal(T.chooseVariant(variants, () => false), null);
});

test("parseMedia reads the init map, segment URLs and total duration", () => {
  const text = ['#EXTM3U', '#EXT-X-MAP:URI="init.mp4"', '#EXTINF:4.000000,', 'seg0.m4s', '#EXTINF:4.000000,', 'seg1.m4s', '#EXT-X-ENDLIST'].join("\n");
  const m = T.parseMedia(text, "/s/aac256/index.m3u8");
  assert.equal(m.init, "http://localhost/s/aac256/init.mp4");
  assert.equal(m.segments.length, 2);
  assert.equal(m.duration, 8);
});

test("readBoxes walks sizes and rejects truncated boxes", () => {
  const buf = new Uint8Array([0,0,0,8, 0x66,0x72,0x65,0x65]).buffer;
  const boxes = T.readBoxes(new DataView(buf), 0, buf.byteLength);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].type, "free");
  const bad = new Uint8Array([0,0,0,99, 0x66,0x72,0x65,0x65]).buffer;
  assert.equal(T.readBoxes(new DataView(bad), 0, bad.byteLength).length, 0);
});

test("behindSeconds keeps fewer seconds behind for high-bitrate songs, within 5..30 s", () => {
  assert.equal(T.behindSeconds(null), T.KEEP_BEHIND_SECONDS);
  assert.equal(T.behindSeconds({bps:0}), T.KEEP_BEHIND_SECONDS);
  // 128 kbit/s AAC: 16 kB/s -> capped at 30 s
  assert.equal(T.behindSeconds({bps:16000}), 30);
  // 5 Mbit/s lossless: 625 kB/s -> 3 MB / 625 kB/s = 4.8 s, floored to 5 s
  assert.equal(T.behindSeconds({bps:625000}), 5);
  // 3.2 Mbit/s ALAC: 400 kB/s -> 7.5 s
  assert.equal(T.behindSeconds({bps:400000}), T.KEEP_BEHIND_BYTES / 400000);
});

test("aheadSeconds shrinks after a full buffer but never below the minimum", () => {
  assert.equal(T.aheadSeconds({}), T.AHEAD_SECONDS);
  assert.equal(T.aheadSeconds({aheadCap:12}), 12);
  assert.equal(T.aheadSeconds({aheadCap:999}), T.AHEAD_SECONDS);
  assert.ok(T.MIN_AHEAD_SECONDS > 0 && T.MIN_AHEAD_SECONDS < T.AHEAD_SECONDS);
});

test("pickLevel: a song starts at AAC 128 unless the speed is known, steps up early, drops at once when the speed or a stall says so (m15872)", () => {
  const L = [{bandwidth:2600000},{bandwidth:4600000},{bandwidth:280000},{bandwidth:140000}];
  assert.equal(T.pickLevel(L, 0, null, 0), 3);              // new song, nothing measured: AAC 128
  assert.equal(T.pickLevel(L, 50000000, null, 0), 0);       // new song, speed known and fast: FLAC at once (m16478)
  assert.equal(T.pickLevel(L, 1000000, null, 0), 2);        // speed known, FLAC doesn't fit: AAC 256 at once
  assert.equal(T.pickLevel(L, 50000000, null, 0, true), 3);  // just stalled: AAC 128 first
  assert.equal(T.pickLevel(L, 50000000, null, 0, false, true), 3);   // latency-bound estimate: AAC 128 first
  assert.equal(T.pickLevel(L, 150000, null, 0), 3);         // slow: never below AAC 128 at the start
  assert.equal(T.pickLevel(L, 4000000, 3, 0), 3);           // FLAC fits in 70%, little buffered, no double headroom: wait
  assert.equal(T.pickLevel(L, 4000000, 3, 6), 0);           // 6 s buffered: step up to FLAC
  assert.equal(T.pickLevel(L, 10000000, 3, 0), 0);          // double headroom: step up at once
  assert.equal(T.pickLevel(L, 10000000, 3, 20, true), 3);   // just stalled: no step up
  assert.equal(T.pickLevel(L, 3200000, 0, 0), 0);           // FLAC needs under 90% of the speed: keep it
  assert.equal(T.pickLevel(L, 3200000, 0, 0, true), 2);     // ...unless playback just stalled
  assert.equal(T.pickLevel(L, 2500000, 0, 25), 2);          // FLAC over 90%: drop at once, whatever is buffered
  assert.equal(T.pickLevel(L, 100000, 0, 25), 3);           // nothing fits: smallest
  assert.equal(T.pickLevel(L, 0, 2, 0), 2);                 // speed unknown while playing: keep the level
});

test("speed estimate: failures and stalls pull it down, old estimates count as unknown", () => {
  const sandbox = {module:{exports:{}}, console, URL, Date};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath});
  const F = sandbox.module.exports.testing;
  assert.equal(F.currentBw(), 0);
  F.noteThroughput(1000000, 1000);                           // 8 Mbit/s
  assert.ok(Math.abs(F.currentBw() - 8000000) < 1);
  F.noteThroughput(1000, 1);                                 // too small to measure
  assert.ok(Math.abs(F.currentBw() - 8000000) < 1);
  F.noteThroughput(125000, 1000);                            // 1 Mbit/s sample pulls hard
  assert.ok(F.currentBw() < 4000000);
  const before = F.currentBw();
  F.noteFailure();
  assert.ok(Math.abs(F.currentBw() - before / 2) < 1);
  const rec = {variant:"flac", level:0, levels:[{bandwidth:2600000},{bandwidth:140000}]};
  F.net().bw = 9000000; F.net().bwAt = Date.now();
  F.noteStall(rec);                                          // capped below the level that stalled
  assert.ok(F.currentBw() <= 2600000 * 0.8 + 1);
  F.net().bwAt = Date.now() - F.ABR_STALE_MS - 1;
  assert.equal(F.currentBw(), 0);
});

test("latency-bound piece timings never pick a middle level; a speed test decides the step up (m16350)", () => {
  const sourcePath = new URL("../../debripod/static/js/gapless-feed.js", import.meta.url);
  const source = fs.readFileSync(sourcePath, "utf8");
  const sandbox = {module:{exports:{}}, console, Date, Math, URL, setTimeout:()=>0, clearTimeout(){}};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath.pathname});
  const F = sandbox.module.exports.testing;
  const L = [{bandwidth:3100000},{bandwidth:3100000},{bandwidth:280000},{bandwidth:140000}];
  F.net().rtt = 120;
  F.noteThroughput(64000, 11);                               // AAC 128 piece, shorter than a round trip
  assert.ok(F.currentBw() > 3000000 && F.currentBw() < 4500000);
  assert.equal(F.upHeld(), true);
  assert.equal(F.net().probeWanted, true);
  assert.equal(F.pickLevel(L, F.currentBw(), 3, 10, false, F.upHeld()), 3);   // no step to AAC 256
  F.noteThroughput(64000, 5);                                // lower bound below the estimate: ignored
  assert.ok(F.currentBw() > 3000000);
  F.noteThroughput(200000, 40, true);                        // the speed test: ~10 Mb/s
  assert.equal(F.upHeld(), false);
  assert.equal(F.pickLevel(L, F.currentBw(), 3, 0, false, F.upHeld()), 0);    // straight to FLAC
  F.noteThroughput(125000, 1000);                            // a slow piece (longer than a round trip) still pulls down
  assert.ok(F.currentBw() < 5000000);
});

test("segmentBytes downloads each segment once and serves repeats from memory", async () => {
  let fetches = 0;
  const sandbox = {module:{exports:{}}, console, URL, Date,
    fetch: async () => { fetches++; return {ok:true, arrayBuffer: async () => new ArrayBuffer(100000)}; }};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath});
  const F = sandbox.module.exports.testing;
  const rec = {item:{root:{id:"r"}, rel:"a.flac"}, variant:"flac", segments:[{url:"/s0", start:0, duration:4}]};
  const [a, b] = await Promise.all([F.segmentBytes(rec, 0), F.segmentBytes(rec, 0)]);
  assert.equal(fetches, 1);
  assert.equal(a, b);
  await F.segmentBytes(rec, 0);
  assert.equal(fetches, 1);
  assert.equal(F.segCache.size, 1);
});

test("pieceSpan: lossless first piece starts at 0 and ends one edge before the boundary", () => {
  const ts = 44100, len = 176128;
  const p = T.pieceSpan({ts, priming:0, curStart:0, curTicks:len, prevStart:null, decodedSec:len/ts, first:true, last:false, durationSec:30, edge:2048/ts});
  assert.equal(p.a, 0);
  assert.ok(Math.abs(p.b - (len - 2048)/ts) < 1e-9);
  assert.equal(p.bufSong0, 0);
});

test("pieceSpan: a piece decoded with its predecessor joins exactly where the previous one ended", () => {
  const ts = 44100, len = 176128, edge = 2048/ts;
  const first = T.pieceSpan({ts, priming:1024, curStart:0, curTicks:len, prevStart:null, decodedSec:(len-2112)/ts, first:true, last:false, durationSec:30, edge});
  const second = T.pieceSpan({ts, priming:1024, curStart:len, curTicks:len, prevStart:0, decodedSec:(2*len-2112)/ts, first:false, last:false, durationSec:30, edge});
  assert.ok(Math.abs(first.b - second.a) < 1e-9);
  // The decoder dropped 2112 samples at the stream start; the song's own start (after 1024 priming) is 1088 samples in.
  assert.ok(Math.abs(first.a - 1088/ts) < 1e-9);
  assert.ok(Math.abs(second.bufSong0 - (-1024/ts + 2112/ts)) < 1e-9);
});

test("pieceSpan: the last piece ends at the song's exact duration", () => {
  const ts = 48000;
  const p = T.pieceSpan({ts, priming:0, curStart:192000, curTicks:100000, prevStart:0, decodedSec:292000/ts, first:false, last:true, durationSec:5.9, edge:2048/ts});
  assert.equal(p.b, 5.9);
});

test("coveredEnd follows touching pieces and stops at a hole", () => {
  const pieces = [{A:0, B:4}, {A:4, B:8}, {A:9, B:12}];
  assert.equal(T.coveredEnd(pieces, 1), 8);
  assert.equal(T.coveredEnd(pieces, 8.5), 8.5);
  assert.equal(T.coveredEnd([{A:0.02, B:4}], 0), 4);   // a small hole at an AAC song start counts as covered
  assert.equal(T.coveredEnd([{A:0.2, B:4}], 0), 0);
});

test("startLevel: the level nearest AAC 128 without going over, else the smallest", () => {
  assert.equal(T.startLevel([{bandwidth:2600000},{bandwidth:280000},{bandwidth:140000}]), 2);
  assert.equal(T.startLevel([{bandwidth:140000},{bandwidth:2600000}]), 0);
  assert.equal(T.startLevel([{bandwidth:2600000},{bandwidth:900000}]), 1);   // nothing small enough: smallest
  assert.equal(T.pickLevel([{bandwidth:2600000},{bandwidth:140000}], 0, 1, 5), 1);   // already playing: keep level
});

test("switchBlocked: a failed quality switch is retried later, not given up for the song", () => {
  assert.equal(T.switchBlocked({}), false);
  assert.equal(T.switchBlocked({switchFailedAt:Date.now()}), true);
  assert.equal(T.switchBlocked({switchFailedAt:Date.now() - 60000}), false);
});

test("fetchBytes gives up on a request that never answers", async () => {
  const timers = [];
  const sandbox = {module:{exports:{}}, console, URL, Date, AbortController,
    setTimeout:(fn)=>{ timers.push(fn); return timers.length; }, clearTimeout:()=>{},
    fetch:(url, opts) => new Promise((_res, rej) => {
      opts.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), {name:"AbortError"})));
    })};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath});
  const F = sandbox.module.exports.testing;
  const pending = F.fetchBytes("/hangs");
  assert.equal(timers.length, 1);
  timers[0]();                       // the FETCH_TIMEOUT_MS timer fires
  await assert.rejects(pending, e => e.name === "AbortError");
});

test("a 404 segment marks the song for a fresh plan instead of endless retries", async () => {
  const sandbox = {module:{exports:{}}, console, URL, Date,
    fetch: async () => ({ok:false, status:404})};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, {filename: sourcePath});
  const F = sandbox.module.exports.testing;
  const rec = {item:{root:{id:"r"}, rel:"b.flac"}, variant:"flac", segments:[{url:"/gone", start:0, duration:4}]};
  await assert.rejects(F.segmentBytes(rec, 0));
  assert.equal(rec.needsReplan, true);
});

test("a quality switch leaves no hole or overlap at the join (m16426)", () => {
  // Real numbers from the log: AAC 128 piece 0 (48 kHz, 1024 priming) then FLAC piece 1 (96 kHz).
  const aacTicks = 192512, edgeA = T.WA_EDGE_SAMPLES / 48000, edgeF = T.WA_EDGE_SAMPLES / 96000;
  const aac = T.pieceSpan({ts:48000, priming:1024, curStart:0, curTicks:aacTicks, prevStart:null, decodedSec:4.03,
    first:true, last:false, durationSec:180, edge:edgeA});
  const flac = T.pieceSpan({ts:96000, priming:0, curStart:385024, curTicks:385024, prevStart:0, decodedSec:8.02,
    first:false, last:false, durationSec:180, edge:edgeF});
  const recA = {}, prevPiece = {rec:recA, idx:0, A:aac.a, B:aac.b};
  const piece = {rec:recA, idx:1, A:flac.a, B:flac.b, bufAbs0:flac.bufSong0};
  assert.ok(piece.A - prevPiece.B > 0.04);                    // the 43 ms hole before the fix
  T.alignToPrev([prevPiece], piece);
  assert.equal(piece.A, prevPiece.B);
  const down = {rec:recA, idx:1, A:prevPiece.B - 0.043, B:8, bufAbs0:0};   // stepping down: overlap
  T.alignToPrev([prevPiece], down);
  assert.equal(down.A, prevPiece.B);
  const other = {rec:{}, idx:1, A:5, B:8, bufAbs0:0};         // another song's piece: untouched
  T.alignToPrev([prevPiece], other);
  assert.equal(other.A, 5);
});
