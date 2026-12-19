import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {wheelActionsForTarget} = require("../../debripod/static/js/media-actions.js");

test("episodes and seasons get the watched toggle; whole shows have it disabled; songs keep Like", () => {
  const ep = wheelActionsForTarget({kind:"show_episode", media:"video", root_id:"r", rel:"S01E01.mkv", completion_percent:100});
  assert.equal(ep.toggle_like.action, "toggle_watched");
  assert.equal(ep.toggle_like.enabled, true);
  assert.equal(ep.toggle_like.active, true);
  const season = wheelActionsForTarget({kind:"show_season", root_id:"r", show_key:"x", season:1});
  assert.equal(season.toggle_like.action, "toggle_watched");
  assert.equal(season.toggle_like.enabled, true);
  const show = wheelActionsForTarget({kind:"show", root_id:"r", show_key:"x"});
  assert.equal(show.toggle_like.action, "toggle_watched");
  assert.equal(show.toggle_like.enabled, false);
  const song = wheelActionsForTarget({kind:"track", media:"audio", root_id:"r", rel:"a.flac"});
  assert.equal(song.toggle_like.action, "toggle_like");
});
