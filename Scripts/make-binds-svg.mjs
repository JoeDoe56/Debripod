// Builds debripod/static/icons/binds.svg, the picture the Binds page shows in
// place of its rows. The phone, path pill, screen, info pill and wheel use the
// layout measured at 430x932 (iPhone 15 Pro Max), scaled by S. Each callout gives
// a touch gesture and its keyboard equivalent (control-dispatcher.js).
// tests/js/binds-diagram.test.mjs checks the file is up to date and the keys are real.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const S = 1.0, OX = 500 - 215 * S, OY = 34;
const px = x => +(OX + x * S).toFixed(1), py = y => +(OY + y * S).toFixed(1), d = v => +(v * S).toFixed(1);
const W = {cx: px(215), cy: py(705), r: d(132.2), c: d(48.7)};

// [action, gesture, keys (chips; "then" is plain text), anchor point on the drawing]
export const LEFT = [
  ["Scroll", "Turn the wheel", ["Q", "E"], [W.cx - W.r * 0.62, W.cy + W.r * 0.62]],
  ["Pills", "Double-tap cover", ["C"], [px(120), py(200)]],
  ["Back", "Tap MENU", ["W"], [W.cx - 16, W.cy - W.r + 26]],
  ["Jump to playing", "Hold MENU", ["hold ⇧W"], [W.cx - 2, W.cy - W.r + 44]],
  ["Fullscreen", "Swipe down on MENU", ["⇧W", "then", "S"], [W.cx - 24, W.cy - W.r + 58]],
  ["Previous", "Tap ◀◀", ["A"], [W.cx - W.r + 28, W.cy - 12]],
  ["History", "Hold ◀◀", ["hold ⇧A"], [W.cx - W.r + 28, W.cy + 12]],
  ["Lyrics", "Pull from left", ["⇧A", "then", "S"], [W.cx - W.r + 8, W.cy + 40]],
];
export const RIGHT = [
  ["Info panel", "Pull from right", ["⇧D", "then", "S"], [W.cx + W.r - 8, W.cy - 40]],
  ["Select", "Tap centre", ["S"], [W.cx + 12, W.cy - 12]],
  ["Actions", "Hold centre, slide", ["hold ⇧S"], [W.cx + 12, W.cy + 14]],
  ["Next", "Tap ▶▶", ["D"], [W.cx + W.r - 28, W.cy - 12]],
  ["Queue", "Hold ▶▶", ["hold ⇧D"], [W.cx + W.r - 28, W.cy + 12]],
  ["Play / pause", "Tap ▶II", ["Space"], [W.cx + 16, W.cy + W.r - 26]],
  ["Now Playing", "Hold ▶II", ["hold ⇧Space"], [W.cx + 2, W.cy + W.r - 44]],
  ["Random", "Swipe up on ▶II", ["⇧Space", "then", "S"], [W.cx + 24, W.cy + W.r - 58]],
];

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const chipW = t => Math.round(t.length * 15 + 22);

function column(entries, side){
  const out = [];
  const top = 46, step = 121;
  entries.forEach(([action, gesture, keys, [ax, ay]], i) => {
    const y = top + i * step;
    const anchor = side === "left" ? "start" : "end";
    const x = side === "left" ? 12 : 988;
    const edge = side === "left" ? px(0) : px(430);
    out.push(`<path class="line" d="M${x === 12 ? 12 + 0 : 988} ${y + 92} L${edge} ${y + 92} L${ax} ${ay}"/><circle class="dot" cx="${ax}" cy="${ay}" r="5"/>`);
    out.push(`<text class="act" x="${x}" y="${y}" text-anchor="${anchor}">${esc(action)}</text>`);
    out.push(`<text class="ges" x="${x}" y="${y + 30}" text-anchor="${anchor}">${esc(gesture)}</text>`);
    const widths = keys.map(k => k === "then" ? 52 : chipW(k));
    const total = widths.reduce((a, b) => a + b, 0) + 8 * (keys.length - 1);
    let cx = side === "left" ? x : x - total;
    keys.forEach((k, j) => {
      const w = widths[j];
      if(k === "then") out.push(`<text class="ges" x="${cx + w / 2}" y="${y + 70}" text-anchor="middle">then</text>`);
      else out.push(`<rect class="chip" x="${cx}" y="${y + 44}" width="${w}" height="38" rx="10"/><text class="key" x="${cx + w / 2}" y="${y + 71}">${esc(k)}</text>`);
      cx += w + 8;
    });
  });
  return out.join("\n");
}

export function build(){
  const rows = [0, 1, 2, 3, 4, 5].map(i => `<rect class="row${i ? "" : " sel"}" x="${px(18)}" y="${py(78 + i * 62)}" width="${d(394)}" height="${d(48)}" rx="${d(24)}"/>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" role="img" aria-label="DebriPod touch gestures and their keyboard equivalents">
<style>
text{font-family:-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",sans-serif;fill:#fff}
.act{font-size:31px;font-weight:700;fill-opacity:.92}
.ges{font-size:24px;fill-opacity:.55}
.key{font-size:24px;font-weight:600;text-anchor:middle;fill-opacity:.92}
.chip{fill:#fff;fill-opacity:.14}
.line{stroke:#fff;stroke-opacity:.13;stroke-width:1.5;fill:none}
.dot{fill:#fff;fill-opacity:.9}
.body{fill:#0b0b0b;stroke:#fff;stroke-opacity:.18;stroke-width:2}
.screen{fill:#1c1c1c}.pill{fill:#262626}.row{fill:#fff;fill-opacity:.04}.sel{fill-opacity:.14}
.wheel{fill:#1f1f1f;stroke:#fff;stroke-opacity:.08}.center{fill:#2e2e2e}
.wl{font-size:${d(15)}px;font-weight:700;text-anchor:middle;fill-opacity:.45}
.turn{stroke:#fff;stroke-opacity:.5;stroke-width:3;fill:none}
</style>
<rect width="1000" height="1000" fill="#111"/>
<rect class="body" x="${px(0)}" y="${py(0)}" width="${d(430)}" height="${d(932)}" rx="${d(55)}"/>
<rect class="pill" x="${px(179)}" y="${py(16)}" width="${d(72)}" height="${d(40)}" rx="${d(20)}"/>
<rect class="screen" x="${px(6)}" y="${py(60)}" width="${d(418)}" height="${d(406)}" rx="${d(20)}"/>
${rows}
<rect class="pill" x="${px(18)}" y="${py(476)}" width="${d(394)}" height="${d(44)}" rx="${d(22)}"/>
<circle class="wheel" cx="${W.cx}" cy="${W.cy}" r="${W.r}"/>
<circle class="center" cx="${W.cx}" cy="${W.cy}" r="${W.c}"/>
<text class="wl" x="${W.cx}" y="${W.cy - W.r + 30}">MENU</text>
<text class="wl" x="${W.cx - W.r + 30}" y="${W.cy + 5}">◀◀</text>
<text class="wl" x="${W.cx + W.r - 30}" y="${W.cy + 5}">▶▶</text>
<text class="wl" x="${W.cx}" y="${W.cy + W.r - 20}">▶II</text>
<defs><marker id="ah" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#fff" fill-opacity=".5"/></marker></defs>
<path class="turn" d="M${(W.cx - W.r * 0.86).toFixed(1)} ${(W.cy + W.r * 0.32).toFixed(1)} A${(W.r * 0.88).toFixed(1)} ${(W.r * 0.88).toFixed(1)} 0 0 0 ${(W.cx - W.r * 0.32).toFixed(1)} ${(W.cy + W.r * 0.82).toFixed(1)}" marker-start="url(#ah)" marker-end="url(#ah)"/>
${column(LEFT, "left")}
${column(RIGHT, "right")}
</svg>
`;
}

if(process.argv[1] === fileURLToPath(import.meta.url)){
  const here = path.dirname(fileURLToPath(import.meta.url));
  const out = path.resolve(here, "../debripod/static/icons/binds.svg");
  fs.writeFileSync(out, build());
  console.log("wrote", out);
}
