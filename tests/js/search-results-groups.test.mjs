import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
globalThis.DebriPod = {};
const {searchTotalCount, searchResultGroups, searchProviderRows} = require("../../debripod/static/js/search-results-model.js");

test("provider rows: one row per source, count or error text, no results", () => {
  const status = [
    {provider_group: "library", result_count: 2, error: ""},
    {provider_group: "soulseek", result_count: 0, error: "login timeout"},
  ];
  const rows = searchProviderRows(status, [{provider_group: "library", result_id: "a"}], false);
  assert.deepEqual(rows.map(r => r.label), ["Library", "Torrents", "Soulseek", "YouTube"]);
  assert.equal(rows[0].pills[0].text, "1");
  const soulseek = rows.find(r => r.label === "Soulseek");
  assert.equal(soulseek.sub_label, "login timeout");
  assert.equal(soulseek.pills[0].tone, "warn");
  assert.ok(rows.every(r => r.kind === "libsearch_group_header"));
  assert.ok(rows.every(r => !("results" in r)));
});

test("live total sums reported counts while running", () => {
  const status = [{provider_group: "library", result_count: 3}, {provider_group: "soulseek", result_count: 4}];
  assert.equal(searchTotalCount(status, [], true), 7);
});

test("total is the final list length once done", () => {
  const status = [{provider_group: "library", result_count: 3}];
  assert.equal(searchTotalCount(status, [{}, {}], false), 2);
});

test("providers not in the fixed list get their own group", () => {
  const groups = searchResultGroups([{provider_group: "newprov", result_count: 2, error: ""}], [{provider_group: "newprov", result_id: "x"}], false);
  const g = groups.find(x => x.id === "newprov");
  assert.equal(g.label, "Newprov");
  assert.equal(g.count, 1);
});

test("groups mark loading sources, errors and empty sources", () => {
  const status = [
    {provider_group: "library", result_count: 1, error: ""},
    {provider_group: "soulseek", result_count: 0, error: "login timeout"},
  ];
  const results = [{provider_group: "library", result_id: "a"}];
  const groups = searchResultGroups(status, results, true);
  const byId = Object.fromEntries(groups.map(g => [g.id, g]));
  assert.equal(byId.library.count, 1);
  assert.equal(byId.library.loading, false);
  assert.equal(byId.soulseek.error, "login timeout");
  assert.equal(byId.torrents.loading, true);
  assert.equal(byId.ytdlp.loading, true);
});

test("done groups count their results and map youtube aliases", () => {
  const status = [{provider_group: "ytdlp", result_count: 0}, {provider_group: "torrents", result_count: 2}];
  const results = [{source: "torrent", result_id: "t1"}, {provider_group: "torrents", result_id: "t2"}];
  const groups = Object.fromEntries(searchResultGroups(status, results, false).map(g => [g.id, g]));
  assert.equal(groups.torrents.count, 2);
  assert.equal(groups.ytdlp.count, 0);
  assert.equal(groups.ytdlp.loading, false);
});
