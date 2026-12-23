import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const settings = fs.readFileSync("debripod/static/js/settings-ui.js", "utf8");

function functionSource(name) {
  const match = settings.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\)\\{[\\s\\S]*?\\n  \\}`));
  assert.ok(match, `${name} is available`);
  return match[0];
}

// inTap is true only while the tap handler runs, like the browser's own rule for copying.
function fixture({clipboard = true, command = true, post = {ok: true, json: {ok: true}}} = {}) {
  const log = {copied: [], posted: [], statuses: [], backs: 0};
  const tap = {inTap: false};
  const confirm = {kind: "mcp_token_reset_confirm"};
  let area = null;
  const context = {
    state: {current: confirm}, crypto, btoa, log, tap,
    navigator: clipboard ? {clipboard: {writeText: async (text) => {
      if (!tap.inTap) throw new Error("NotAllowedError");
      log.copied.push(text);
    }}} : {},
    document: {
      body: {appendChild() {}}, activeElement: null,
      createElement: () => (area = {style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange() {}, remove() {}}),
      execCommand: () => {
        if (!command || !tap.inTap) return false;
        log.copied.push(area.value);
        return true;
      },
    },
    apiPost: async (url, body) => { log.posted.push([url, body.token]); if (post instanceof Error) throw post; return post; },
    goBack: async () => { log.backs++; context.state.current = {kind: "libadvancedcategory"}; },
    viewLibAdvancedCategory: async () => {},
    reportUiStatus: (message, tone) => log.statuses.push([message, tone]),
  };
  vm.runInNewContext(`let uncopiedMcpToken = "";\n` +
    ["copyWithCommand", "copyTextToClipboard", "newMcpToken", "resetMcpToken", "copyUncopiedMcpToken", "handleLibInfoAction"].map(functionSource).join("\n") +
    `\nglobalThis.uncopied = () => uncopiedMcpToken;`, context);
  context.select = (action) => {
    tap.inTap = true;
    const done = context.handleLibInfoAction(action);
    tap.inTap = false;
    return done;
  };
  return context;
}

for (const [name, options] of [
  ["https", {}],
  ["plain http, no navigator.clipboard", {clipboard: false}],
  ["old copy command refused", {command: false}],
]) {
  test(`Yes copies the token the server saved and goes back: ${name}`, async () => {
    const context = fixture(options);
    await context.select("mcp_token_reset_confirmed");
    const {copied, posted, statuses, backs} = context.log;
    assert.equal(posted.length, 1);
    assert.match(posted[0][1], /^[A-Za-z0-9_-]{64}$/);
    assert.ok(copied.length && copied.every((text) => text === posted[0][1]));
    assert.equal(backs, 1);
    assert.equal(statuses.at(-1)[1], "ok");
    assert.equal(context.uncopied(), "");
  });
}

test("No goes back and changes nothing", async () => {
  const context = fixture();
  await context.select("mcp_token_reset_cancel");
  assert.equal(context.log.backs, 1);
  assert.deepEqual([context.log.posted, context.log.copied], [[], []]);
});

test("a second tap while the reset runs does nothing", async () => {
  const context = fixture();
  await Promise.all([context.select("mcp_token_reset_confirmed"), context.select("mcp_token_reset_confirmed")]);
  assert.equal(context.log.posted.length, 1);
  assert.equal(context.log.backs, 1);
});

for (const [name, post] of [["refusal", {ok: false, json: {error: "nope"}}], ["network error", new Error("nope")]]) {
  test(`a server ${name} still goes back and says the token was not reset`, async () => {
    const context = fixture({post, clipboard: false, command: false});
    await context.select("mcp_token_reset_confirmed");
    assert.equal(context.log.backs, 1);
    assert.deepEqual([...context.log.statuses.at(-1)], ["MCP token was not reset: nope", "warn"]);
    assert.equal(context.uncopied(), "");
  });
}

test("a blocked copy keeps the token for the Copy new MCP token row", async () => {
  const context = fixture({clipboard: false, command: false});
  await context.select("mcp_token_reset_confirmed");
  assert.equal(context.log.backs, 1);
  assert.equal(context.uncopied(), context.log.posted[0][1]);
  assert.equal(context.log.statuses.at(-1)[1], "warn");
  context.document.execCommand = () => true;
  await context.select("mcp_token_copy");
  assert.equal(context.uncopied(), "");
});
