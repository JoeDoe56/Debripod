/*
 * Maps every wheel and keyboard gesture through the final control contract.
 */
(function(globalScope, factory){
  const api = factory();
  if(typeof module === "object" && module.exports) module.exports = api;
  if(globalScope && globalScope.document){
    const root = globalScope.DebriPod = globalScope.DebriPod || {};
    root.controlDispatcherApi = api;
    root.controlDispatcher = api.createBrowserControlDispatcher(globalScope);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(){
  "use strict";

  const TAP_TABLE = Object.freeze({
    list: Object.freeze({
      center: "select",
      top: "back",
      right: "next",
      bottom: "toggle_play",
      left: "previous",
      scroll_back: "scroll_back",
      scroll_forward: "scroll_forward",
    }),
    now_playing: Object.freeze({
      center: "enter_seek",
      top: "back",
      right: "next",
      bottom: "toggle_play",
      left: "previous",
      scroll_back: "volume_down",
      scroll_forward: "volume_up",
    }),
    seek_mode: Object.freeze({
      center: "commit_seek",
      top: "toggle_like",
      right: "skip_forward",
      bottom: "toggle_shuffle",
      left: "skip_back",
      scroll_back: "seek_back",
      scroll_forward: "seek_forward",
    }),
  });

  const HOLD_TABLE = Object.freeze({
    // Keep the public hold command name stable for keyboard/accessibility
    // callers; execution routes center holds into the in-place wheel mode.
    center: "open_context",
    top: "jump_to_item",
    right: "open_queue",
    bottom: "open_now_playing",
    left: "open_history",
  });

  // Keyboard bindings. Shift + W/A/D/Space alone runs that side's hold action
  // after 320 ms. Shift+S opens the centre action mode; while Shift
  // is held, W/A/D/Space pick the action in that direction. Shift + key1, then
  // key2 while key1 is still held, runs the swipe-in action from key1's side
  // toward key2's (SHIFT_CHORDS). Plain keys keep their taps.
  const SHIFT_HOLD_KEYS = Object.freeze({w: "top", a: "left", d: "right", " ": "bottom"});
  // Shift + Q/E repeats the scroll step this many times per key repeat.
  const SHIFT_STEP_MULTIPLIER = 3;
  const SHIFT_CHORDS = Object.freeze({
    "a>s": {type: "toggle", name: "lyrics"},
    "d>s": {type: "toggle", name: "info_panel"},
    "w>s": {type: "toggle", name: "fullscreen"},
    " >s": {type: "toggle", name: "random"},
  });
  const PLAIN_TAP_KEYS = Object.freeze({
    w: "top", W: "top", Backspace: "top",
    a: "left", A: "left",
    s: "center", S: "center", Enter: "center",
    " ": "bottom",
    d: "right", D: "right",
    q: "scroll_back", Q: "scroll_back",
    e: "scroll_forward", E: "scroll_forward",
  });
  function ownValue(map, key){
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  }

  function chordKeyName(key){
    const k = String(key || "");
    return k.length === 1 ? k.toLowerCase() : k;
  }

  function resolveKeyboardBinding(key, flags){
    const f = flags || {};
    if(f.ctrl || f.alt || f.meta) return null;
    const k = String(key || "");
    const lower = chordKeyName(k);
    if(f.shift && !f.actionOpen && f.chordFirst){
      if(f.repeat) return null;
      return ownValue(SHIFT_CHORDS, f.chordFirst + ">" + lower);
    }
    if(f.shift){
      if(lower === "s") return f.repeat ? null : {type: "action_open"};
      const shiftControl = ownValue(SHIFT_HOLD_KEYS, lower);
      if(shiftControl){
        if(f.repeat) return null;
        return f.actionOpen ? {type: "action_pick", position: shiftControl} : {type: "chord_start", key: lower, control: shiftControl};
      }
    }
    if(k === "Escape") return f.actionOpen ? {type: "action_cancel"} : null;
    // C shows or hides the playback pills, like double-clicking the album cover.
    if(lower === "c" && !f.shift) return f.repeat ? null : {type: "toggle", name: "pills"};
    const control = ownValue(PLAIN_TAP_KEYS, k);
    if(!control) return null;
    // Play/pause runs once per press, also when Shift is released before Space.
    if(control === "bottom" && f.repeat) return null;
    if(f.shift && (control === "scroll_forward" || control === "scroll_back")) return {type: "tap", control, steps: SHIFT_STEP_MULTIPLIER};
    return {type: "tap", control};
  }

  // Tracks the one held Shift+direction key. The caller runs its hold action
  // if it is still held after 320 ms. If a second key is pressed while it is
  // still held, that key decides: a chord runs, anything else runs nothing,
  // and no hold follows.
  function createShiftChord(){
    let first = null;
    return {
      keydown(key, flags){
        const f = flags || {};
        const name = chordKeyName(key);
        if(f.repeat && first && name === first.key) return null;
        const pending = first;
        first = null;
        const binding = resolveKeyboardBinding(key, Object.assign({}, f, {chordFirst: pending ? pending.key : ""}));
        if(binding && binding.type === "chord_start") first = {key: binding.key, control: binding.control};
        return binding;
      },
      keyup(key){
        if(!first || chordKeyName(key) !== first.key) return false;
        first = null;
        return true;
      },
      clear(){ first = null; },
    };
  }

  function clampSelectionIndex(index, delta, length){
    const count = Math.max(0, Number(length) || 0);
    if(!count) return 0;
    return Math.max(0, Math.min(count - 1, (Number(index) || 0) + (Number(delta) || 0)));
  }

  function resolveControlCommand(gesture, control, context, details){
    const cleanGesture = String(gesture || "");
    const cleanControl = String(control || "");
    const cleanContext = TAP_TABLE[context] ? context : "list";
    if(cleanGesture === "hold") return HOLD_TABLE[cleanControl] || null;
    const command = TAP_TABLE[cleanContext][cleanControl] || null;
    if(command === "commit_seek" && details && details.seekChanged === false) return "cancel_seek";
    return command;
  }

  function createBrowserControlDispatcher(win){
    const root = win.DebriPod = win.DebriPod || {};

    function context(){
      try{
        if(win.nowPlaying && win.nowPlaying.style.display === "block"){
          return win.seekMode ? "seek_mode" : "now_playing";
        }
      }catch(_error){}
      return "list";
    }

    // Calls a step function once per requested step (Shift+Q/E pass steps:3).
    function callRepeated(name, dir, details){
      const count = Math.max(1, Number(details && details.steps) || 1);
      let result;
      for(let i = 0; i < count; i++) result = callMaybe(name, dir);
      return result;
    }

    function callMaybe(name, ...args){
      const fn = win[name];
      if(typeof fn !== "function") return undefined;
      return fn.apply(win, args);
    }

    async function execute(command, details){
      const nav = root.navigationController;
      const queue = root.playbackQueue;
      const mediaActions = root.mediaActions;
      switch(command){
        case "select":
          if(callMaybe("rangeEditorCenterPress")) return true;
          return callMaybe("selectItem", details && details.item);
        case "back":
          if(callMaybe("rangeEditorCancelActive")) return true;
          if(nav && nav.isActive && nav.isActive()) return nav.back();
          return callMaybe("goBack");
        case "next":
          if(queue && queue.hasItems && queue.hasItems()) return queue.next();
          return callMaybe("isVideoActive") ? callMaybe("playVideoNext") : callMaybe("playNext");
        case "previous":
          if(queue && queue.hasItems && queue.hasItems()) return queue.previous();
          return callMaybe("isVideoActive") ? callMaybe("playVideoPrev") : callMaybe("playPrev");
        case "toggle_play":
          return callMaybe("togglePlay");
        case "enter_seek":
          return callMaybe("enterSeekMode");
        case "commit_seek":
          return callMaybe("commitSeekMode");
        case "cancel_seek":
          return callMaybe("cancelSeekMode");
        case "toggle_like":
          // Keep the wheel in seek mode long enough to show the new heart.
          callMaybe("resetSeekIdle");
          // Video: the same slot marks the episode or movie watched / unwatched (m16027).
          if(callMaybe("isVideoActive") && mediaActions && mediaActions.toggleWatchedForCurrentTarget) return mediaActions.toggleWatchedForCurrentTarget();
          if(mediaActions && mediaActions.toggleLikeForCurrentTarget) return mediaActions.toggleLikeForCurrentTarget();
          return undefined;
        case "skip_forward":
          callMaybe("seek", 15);
          return callMaybe("resetSeekIdle");
        case "skip_back":
          callMaybe("seek", -15);
          return callMaybe("resetSeekIdle");
        case "toggle_shuffle":
          callMaybe("toggleShuffle");
          return callMaybe("resetSeekIdle");
        case "volume_up":
          return callRepeated("adjustVolumeStep", 1, details);
        case "volume_down":
          return callRepeated("adjustVolumeStep", -1, details);
        case "seek_forward":
          return callRepeated("adjustSeekPreview", 1, details);
        case "seek_back":
          return callRepeated("adjustSeekPreview", -1, details);
        case "scroll_forward":
          if(callMaybe("rangeEditorWheelActive")) return callMaybe("adjustRangeEditor", Math.max(1,Number(details && details.steps)||1));
          return callMaybe("scrollSel", Math.max(1,Number(details && details.steps)||1));
        case "scroll_back":
          if(callMaybe("rangeEditorWheelActive")) return callMaybe("adjustRangeEditor", -Math.max(1,Number(details && details.steps)||1));
          return callMaybe("scrollSel", -Math.max(1,Number(details && details.steps)||1));
        case "open_context":
          if(callMaybe("rangeEditorCenterHold")) return true;
          if(root.wheelInteraction && root.wheelInteraction.enterActionMode && root.wheelInteraction.isActive && root.wheelInteraction.isActive()) return root.wheelInteraction.enterActionMode();
          // The old hold-to-open item-action screen was removed. Contextual
          // actions are now selected in-place on the wheel only.
          return undefined;
        case "enter_wheel_action_mode":
          if(callMaybe("rangeEditorCenterHold")) return true;
          return root.wheelInteraction && root.wheelInteraction.enterActionMode ? root.wheelInteraction.enterActionMode() : undefined;
        case "open_info_panel":
          if(root.rowSystem && typeof root.rowSystem.setPanelOpen === "function") return root.rowSystem.setPanelOpen(true);
          return undefined;
        case "close_info_panel":
          if(root.rowSystem && typeof root.rowSystem.setPanelOpen === "function") return root.rowSystem.setPanelOpen(false);
          return undefined;
        case "open_lyrics":
          if(root.lyrics && typeof root.lyrics.setOpen === "function") return root.lyrics.setOpen(true);
          return undefined;
        case "close_lyrics":
          if(root.lyrics && typeof root.lyrics.setOpen === "function") return root.lyrics.setOpen(false);
          return undefined;
        case "jump_to_item":
          return nav && nav.jumpToCurrentItem ? nav.jumpToCurrentItem() : undefined;
        case "open_queue":
          return nav && nav.openQueue ? nav.openQueue() : undefined;
        case "open_history":
          return nav && nav.openHistory ? nav.openHistory() : undefined;
        case "open_now_playing":
          if(!win.state || !win.state.now) return undefined;
          return nav && nav.openNowPlaying ? nav.openNowPlaying() : undefined;
        default:
          return undefined;
      }
    }

    function dispatch(gesture, control, details){
      const currentContext = context();
      const extra = Object.assign({}, details || {});
      if(currentContext === "seek_mode" && !Object.prototype.hasOwnProperty.call(extra, "seekChanged")){
        extra.seekChanged = !!win.seekChanged;
      }
      const command = resolveControlCommand(gesture, control, currentContext, extra);
      if(!command) return Promise.resolve(undefined);
      try{
        return Promise.resolve(execute(command, extra));
      }catch(error){
        return Promise.reject(error);
      }
    }

    return {context, dispatch, execute, resolveControlCommand};
  }

  return {TAP_TABLE, HOLD_TABLE, clampSelectionIndex, resolveControlCommand, resolveKeyboardBinding, createShiftChord, createBrowserControlDispatcher};
});
