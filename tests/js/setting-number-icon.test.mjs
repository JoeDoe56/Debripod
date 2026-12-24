import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const source = readFileSync(new URL("../../debripod/static/js/settings-ui.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
function pick(name){
  const start = source.indexOf("  function " + name + "(");
  assert.ok(start >= 0, name + " exists");
  return source.slice(start, source.indexOf("\n  }\n", start) + 5);
}
const {numericSettingText, portInUseText} = new Function(
  ["settingKeyUnit", "numericSettingText", "portInUseText"].map(pick).join("\n") + "\nreturn {numericSettingText, portInUseText};")();

test("setting numbers in the icon area are short and keep their unit (m23423)", ()=>{
  const cases = [
    [{key:"PORT"}, 50300, "50300"],
    [{key:"YOUTUBE_SEARCH_LIMIT"}, 200, "200"],
    [{key:"SOULSEEK_SEARCH_MAX_RESULTS"}, 10000, "10k"],
    [{key:"REQUEST_TIMEOUT_SECONDS"}, 25, "25s"],
    [{key:"MAX_TORRENT_WAIT_SECONDS"}, 1800, "30m"],
    [{key:"SEARCH_DISK_CACHE_TTL_SECONDS"}, 604800, "7d"],
    [{key:"TASKS_POLL_MS"}, 1500, "1.5s"],
    [{key:"WHEEL_ROTATION_MAX_DEGREES"}, 12, "12°"],
    [{action:"set_visualizer_max_brightness"}, 60, "60%"],
    [{action:"set_text_opacity"}, 0.55, "55%"],
    [{action:"set_visualizer_response:beat:contrast"}, -0.05, "-5%"],
    [{action:"set_video_ambient:brightness"}, 1, "100%"],
    [{action:"set_video_ambient:sampleFps"}, 8, "8"],
    [{action:"set_glass_quality:glassRenderScale"}, 1.5, "1.5x"],
    [{action:"set_glass_value:wheel:material"}, -0.2, "-0.2"],
    [{action:"cycle_animation_fps:wheelTilt"}, 60, "60"],
  ];
  for(const [item, value, text] of cases) assert.equal(numericSettingText(item, {value}), text, JSON.stringify(item));
});

test("a port row only mentions the port in use when it differs from the saved one", ()=>{
  assert.equal(portInUseText(50300, 50300), "");
  assert.equal(portInUseText(50300, null), "");
  assert.equal(portInUseText(50300, 50310), "Currently using 50310");
});
