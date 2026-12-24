// The path pill on Now Playing, and the scrolling quality line of the info pill.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = name=>fs.readFileSync(new URL("../../debripod/static/" + name, import.meta.url), "utf8").replace(/\r\n/g, "\n");
function slice(source, from, to){
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

test("the song name is marked separately from artist and album, and escaped", ()=>{
  const context = vm.createContext({escapeHtml:value=>String(value).replace(/</g, "&lt;")});
  vm.runInContext(slice(read("js/now-playing-ui.js"), "function playbackTitleHtml(", "function playbackTitlePlain("), context);
  const html = context.playbackTitleHtml({title:"<b>", artist:"Pink Floyd", album:"Animals"});
  assert.ok(html.includes('<span class="pathPillSongName">&lt;b></span> - Pink Floyd'), html);
  assert.ok(html.includes("Animals"));
  assert.ok(context.playbackTitleHtml({title:"Sheep"}).includes('<span class="pathPillSongName">Sheep</span>'));
});

test("Now Playing hides the path line and gives the song the selected row color", ()=>{
  const css = read("debripod.css");
  assert.match(css, /\.pathPillNowPlaying \.pathPillPathRow\{display:none;\}/);
  assert.match(css, /\.pathPillNowPlaying \.pathPillNowText\{font-size:var\(--dp-row-primary-size,15px\);\}/);
  assert.match(css, /\.pathPillNowPlaying \.pathPillSongName\{color:var\(--dp-text-selected-row\);\}/);
  assert.match(read("js/playback-sync.js"), /classList\.toggle\("pathPillNowPlaying", !!on\)/);
});

test("the quality line restarts its scrolling only when its text or width changes", ()=>{
  const calls = [];
  const npTech = {textContent:"FLAC", parentElement:{clientWidth:200}, classList:{remove(){}}, style:{}, scrollLeft:0};
  const context = vm.createContext({npTech, clearTimeout(){}, setTimeout:run=>run(),
    stopHScrollTextAuto(){}, startHScrollTextAuto:()=>calls.push(npTech.textContent)});
  vm.runInContext(slice(read("js/path-pill.js"), "let qualityScrollTimer", "  try{\n    if(npTech){"), context);
  context.syncQualityLineScroll();
  context.syncQualityLineScroll();
  npTech.textContent = "FLAC 24 bit";
  context.syncQualityLineScroll();
  npTech.parentElement.clientWidth = 100;
  context.syncQualityLineScroll();
  assert.deepEqual(calls, ["FLAC", "FLAC 24 bit", "FLAC 24 bit"]);
});
