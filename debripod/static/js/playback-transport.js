(function(root){
  "use strict";

  const DURATION_MS = 260;
  const SLOW_RATE_RATIO = 0.25;
  // play() promises can resolve late or never (seen in WebKit after rate changes). The speed-up ramp
  // starts on the first of: promise resolved, "playing" event, or this fallback while the element plays.
  const PLAY_START_FALLBACK_MS = 350;
  // If the element still hasn't started by then, give up and restore normal rate and level.
  const PLAY_GIVE_UP_MS = 3000;
  const states = new WeakMap();

  function number(value, fallback){
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp01(value){ return Math.max(0, Math.min(1, number(value, 0))); }
  function clock(){
    try{ if(root.performance && typeof root.performance.now === "function") return root.performance.now(); }catch(error){}
    return Date.now();
  }

  function graph(){
    try{ return root.DebriPod && root.DebriPod.mediaAudioGraph; }catch(error){ return null; }
  }

  // Tape varispeed in Web Audio: the element keeps playing at its normal rate while a delay line's length grows,
  // which plays the audio slower and lower (output rate = 1 - d(delay)/dt). Works the same on every browser;
  // element playbackRate changes are lagged, muted or pitch-corrected in WebKit. Falls back to playbackRate.
  function varispeedCurve(d0, fromRatio, toRatio, seconds){
    const n = 64, out = new Float32Array(n), dt = seconds / (n - 1);
    let d = Math.max(0, number(d0, 0));
    out[0] = d;
    for(let i = 1; i < n; i++){
      const p = (i - 0.5) / (n - 1), e = p * p * (3 - 2 * p);
      d += (1 - (fromRatio + (toRatio - fromRatio) * e)) * dt;
      out[i] = Math.min(1.9, d);
    }
    return out;
  }
  function varispeedReady(media){
    const api = graph();
    try{ return !!(api && api.varispeedReady && api.varispeedReady(media)); }catch(error){ return false; }
  }
  // One line per pause/play to the server log (Performance overlay), to see why the tape is silent on WebKit.
  function reportTape(media, state){
    try{
      // api-client.js puts apiClient on window.DebriPod, not on window.
      const client = (root.DebriPod && root.DebriPod.apiClient) || root.apiClient;
      const api = graph(), post = client && client.apiPost;
      if(!post) return;
      const info = (api && api.audioInfo && api.audioInfo(media)) || {};
      // Signal level in the Web Audio chain: 0 while playing means the audio bypasses the chain (no tape, no volume).
      let rms = "?";
      try{ if(api && api.getRms) rms = Number(api.getRms(media) || 0).toFixed(4); }catch(error){}
      const p = post("/api/logs/client", {events:[{level:"info", source:"tape",
        message:"tape " + (state.targetPaused ? "pause" : "play") + " vari=" + !!state.vari + " ramp=" + !!state.rampOk + " engine=" + (info.engine || "?") + " ctx=" + (info.state || "?") + " rate=" + number(media && media.playbackRate, 1) + " rms=" + rms,
        fields:{vari:!!state.vari, engine:info.engine || "", ctx:info.state || "", routed:info.routed, delay:info.delay, rate:number(media && media.playbackRate, 1)}}]},
        {networkOnly:true, skipMirror:true});
      if(p && p.catch) p.catch(()=>{});
      // Second line 400 ms later: is sound flowing through Web Audio once the element runs? (rms>0 = routed)
      setTimeout(()=>{
        try{
          const later = (api && api.audioInfo && api.audioInfo(media)) || {};
          let rms2 = "?";
          try{ if(api && api.getRms) rms2 = Number(api.getRms(media) || 0).toFixed(4); }catch(error){}
          const audible = (()=>{ try{ return Array.from(document.querySelectorAll("audio,video")).filter(e=>!e.paused).length; }catch(error){ return "?"; } })();
          const q = post("/api/logs/client", {events:[{level:"info", source:"tape",
            message:"tape +400ms rms=" + rms2 + " elPaused=" + later.elPaused + " t=" + later.elTime + " ready=" + later.ready + " gain=" + later.gain + " ctx=" + (later.state || "?") + " otherPlaying=" + audible,
            fields:later}]}, {networkOnly:true, skipMirror:true});
          if(q && q.catch) q.catch(()=>{});
        }catch(error){}
      }, 400);
    }catch(error){}
  }
  function rampVarispeed(media, state){
    if(state) state.rampOk = false;
    if(!state || !state.vari){ if(state) reportTape(media, state); return false; }
    const api = graph();
    const from = SLOW_RATE_RATIO + (1 - SLOW_RATE_RATIO) * clamp01(state.startLevel);
    const to = state.targetPaused ? SLOW_RATE_RATIO : 1;
    const seconds = DURATION_MS / 1000;
    try{ state.vari = !!(api && api.varispeed && api.varispeed(media, (d0)=>varispeedCurve(d0, from, to, seconds), seconds)); }
    catch(error){ state.vari = false; }
    state.rampOk = state.vari;
    reportTape(media, state);
    return state.vari;
  }
  function settleVarispeed(media){
    const api = graph();
    try{ return !!(api && api.settleVarispeed && api.settleVarispeed(media)); }catch(error){ return false; }
  }

  function transportLevel(media, value, immediate){
    const api = graph();
    try{ return !!(api && api.setTransportLevel && api.setTransportLevel(media, clamp01(value), !!immediate)); }catch(error){ return false; }
  }

  function notifyVisualizer(){
    try{ if(typeof root.updateVisualizerState === "function") root.updateVisualizerState(); }catch(error){}
    try{ if(typeof root.ensureVisualizerFrameLoop === "function") root.ensureVisualizerFrameLoop(); }catch(error){}
    try{ if(typeof root.scheduleVisualizerFrame === "function") root.scheduleVisualizerFrame(0); }catch(error){}
    // The play/pause icon reads isPaused(): repaint it when the intent changes and when a ramp ends.
    try{ if(typeof root.updateWheelLabels === "function") root.updateWheelLabels(); }catch(error){}
    // The OS playbackState follows the same intent: resync at intent change and ramp end.
    try{ if(typeof root.syncMediaSessionPlaybackState === "function") root.syncMediaSessionPlaybackState(); }catch(error){}
  }

  function restorePitch(media, state){
    if(!media || !state || !state.pitchCaptured) return;
    ["preservesPitch", "webkitPreservesPitch", "mozPreservesPitch"].forEach((key)=>{
      if(Object.prototype.hasOwnProperty.call(state.pitchValues, key)){
        try{ media[key] = state.pitchValues[key]; }catch(error){}
      }
    });
    state.pitchCaptured = false;
  }

  function disablePitch(media, state){
    if(!media || !state) return;
    if(!state.pitchCaptured){
      state.pitchValues = {};
      ["preservesPitch", "webkitPreservesPitch", "mozPreservesPitch"].forEach((key)=>{
        try{
          if(key in media){ state.pitchValues[key] = media[key]; media[key] = false; }
        }catch(error){}
      });
      state.pitchCaptured = true;
    }else{
      ["preservesPitch", "webkitPreservesPitch", "mozPreservesPitch"].forEach((key)=>{ try{ if(key in media) media[key] = false; }catch(error){} });
    }
  }

  function setRate(media, value){
    try{ if(media && Number.isFinite(Number(value))) media.playbackRate = Number(value); }catch(error){}
  }

  function cancelTimer(state){
    if(!state || state.timer == null) return;
    try{
      clearTimeout(state.timer);
    }catch(error){}
    state.timer = null;
  }

  function finish(media, state){
    if(!media || !state || states.get(media) !== state) return;
    cancelTimer(state);
    state.level = state.targetPaused ? 0 : 1;
    transportLevel(media, state.level, true);
    if(state.targetPaused){
      if(!state.vari) setRate(media, state.slowRate);
      try{ media.pause(); }catch(error){}
      if(state.vari) settleVarispeed(media);
      state.intendedPaused = true;
    }else{
      setRate(media, state.baseRate);
      state.intendedPaused = false;
      restorePitch(media, state);
      states.delete(media);
    }
    state.phase = state.targetPaused ? "paused" : "normal";
    notifyVisualizer();
  }

  function tick(media, state, timestamp, generation){
    if(states.get(media) !== state || (generation != null && state.generation !== generation)) return;
    const elapsed = Math.max(0, number(timestamp, clock()) - state.startedAt);
    const progress = clamp01(elapsed / DURATION_MS);
    const eased = progress * progress * (3 - 2 * progress);
    const fromLevel = state.startLevel;
    const fromRate = state.startRate;
    state.level = state.targetPaused ? fromLevel * (1 - eased) : fromLevel + (1 - fromLevel) * eased;
    if(!state.vari) setRate(media, fromRate + (state.targetPaused ? state.slowRate - fromRate : state.baseRate - fromRate) * eased);
    transportLevel(media, state.level);
    if(progress >= 1){ finish(media, state); return; }
    // Timers continue the short envelope when rAF is throttled by an iOS
    // background Media Session callback.
    const expectedGeneration = state.generation;
    state.timer = setTimeout(()=>tick(media, state, clock(), expectedGeneration), 16);
  }

  function makeState(media, targetPaused){
    const rotationStartTime = visualizerTime(media);
    const state = states.get(media) || {
      phase:"normal", level:targetPaused ? 1 : 0, targetPaused:false, intendedPaused:false,
      baseRate:Math.max(0.05, number(media && media.playbackRate, 1)), slowRate:1,
      startLevel:targetPaused ? 1 : 0, startRate:1, startedAt:0, timer:null,
      pitchCaptured:false, pitchValues:{}, generation:0
    };
    if(!states.has(media)) states.set(media, state);
    const wasPaused = !!state.intendedPaused;
    state.targetPaused = !!targetPaused;
    state.generation = Number(state.generation || 0) + 1;
    state.baseRate = Math.max(0.05, number(state.baseRate || media && media.playbackRate, 1));
    state.slowRate = Math.max(0.05, state.baseRate * SLOW_RATE_RATIO);
    state.startLevel = clamp01(state.level);
    state.startRate = Math.max(0.05, number(media && media.playbackRate, state.targetPaused ? state.baseRate : state.slowRate));
    if(!targetPaused && !wasPaused && state.startLevel < 0.999) state.startRate = state.slowRate;
    state.startedAt = clock();
    state.rotationStartTime = rotationStartTime;
    state.rotationWaiting = !targetPaused && !!media.paused;
    state.phase = targetPaused ? "slowing" : "speeding";
    state.intendedPaused = !!targetPaused;
    state.vari = varispeedReady(media);
    if(!state.vari) disablePitch(media, state);
    cancelTimer(state);
    if(!targetPaused){
      transportLevel(media, state.startLevel, true);
      setRate(media, state.vari ? state.baseRate : state.startRate);
    }
    notifyVisualizer();
    return state;
  }

  // A finished pause leaves the element at the slow rate with the level at 0. If something played it
  // outside the transport (another control, the OS, a browser quirk), drop that state so it is audible.
  function dropStalePause(media){
    const state = states.get(media);
    if(state && state.phase === "paused" && media && !media.paused){ cancel(media); return true; }
    return false;
  }

  function pause(media){
    if(!media) return false;
    dropStalePause(media);
    const state = states.get(media);
    if(state && state.intendedPaused) return true;
    if(media.paused && !state) return false;
    const next = makeState(media, true);
    rampVarispeed(media, next);
    tick(media, next, next.startedAt);
    return true;
  }

  function resume(media){
    if(!media) return false;
    const state = states.get(media);
    if(state && !state.intendedPaused && !media.paused) return false;
    const next = makeState(media, false);
    const generation = next.generation;
    const current = ()=>states.get(media) === next && next.generation === generation;
    let started = false;
    let fallbackTimer = null;
    let giveUpTimer = null;
    const onPlaying = ()=>start();
    function cleanup(){
      try{ if(fallbackTimer != null) clearTimeout(fallbackTimer); }catch(error){}
      try{ if(giveUpTimer != null) clearTimeout(giveUpTimer); }catch(error){}
      fallbackTimer = giveUpTimer = null;
      try{ if(media.removeEventListener) media.removeEventListener("playing", onPlaying); }catch(error){}
    }
    function start(){
      if(started) return;
      if(!current()){ cleanup(); return; }
      started = true;
      cleanup();
      next.startedAt = clock();
      next.rotationWaiting = false;
      rampVarispeed(media, next);
      tick(media, next, next.startedAt, generation);
    }
    let result = null;
    try{ result = media.play ? media.play() : null; }catch(error){ cancel(media); return false; }
    if(result && typeof result.then === "function"){
      try{ if(media.addEventListener) media.addEventListener("playing", onPlaying); }catch(error){}
      try{ fallbackTimer = setTimeout(()=>{ fallbackTimer = null; if(!media.paused) start(); }, PLAY_START_FALLBACK_MS); }catch(error){}
      try{ giveUpTimer = setTimeout(()=>{ giveUpTimer = null; if(started) return; if(!current()){ cleanup(); return; } if(!media.paused) start(); else { cleanup(); cancel(media); } }, PLAY_GIVE_UP_MS); }catch(error){}
      result.then(start).catch(()=>{ if(!started && current()){ cleanup(); cancel(media); } });
    }else{
      next.startedAt = clock();
      next.rotationWaiting = false;
      rampVarispeed(media, next);
      tick(media, next, next.startedAt, generation);
    }
    return true;
  }

  function toggle(media){
    if(!media) return false;
    return isPaused(media) ? resume(media) || playDirect(media) : pause(media);
  }

  function playDirect(media){
    try{ const result = media.play ? media.play() : null; if(result && result.catch) result.catch(()=>{}); return true; }catch(error){ return false; }
  }

  function cancel(media){
    if(!media) return false;
    const state = states.get(media);
    if(!state) return false;
    state.generation = Number(state.generation || 0) + 1;
    cancelTimer(state);
    const api = graph();
    try{ if(api && api.resetTransportLevel) api.resetTransportLevel(media); }catch(error){}
    setRate(media, state.baseRate || 1);
    restorePitch(media, state);
    states.delete(media);
    return true;
  }

  function visualizerLevel(media){
    const state = states.get(media);
    return state && (state.phase !== "normal" || state.intendedPaused) ? clamp01(state.level) : null;
  }

  function visualizerTime(media){
    const state = states.get(media);
    const actual = number(media && media.currentTime, 0);
    if(!state || state.phase === "paused") return actual;
    if(state.rotationWaiting) return state.rotationStartTime;
    const t = clamp01((clock() - state.startedAt) / DURATION_MS);
    // Integral of the exact smoothstep used by the audio rate ramp. Reading
    // this at render time avoids coarse media.currentTime updates on iOS.
    const integratedEase = t * t * t - 0.5 * t * t * t * t;
    const targetRate = state.targetPaused ? state.slowRate : state.baseRate;
    const distance = (DURATION_MS / 1000) * (state.startRate * t + (targetRate - state.startRate) * integratedEase);
    return Math.min(number(media && media.duration, Infinity), state.rotationStartTime + distance);
  }

  function isPaused(media){
    dropStalePause(media);
    const state = states.get(media);
    return state ? !!state.intendedPaused : !!(media && media.paused);
  }

  const api = {pause, resume, toggle, cancel, isPaused, visualizerLevel, visualizerTime, duration:DURATION_MS, testing:{states, tick, varispeedCurve, constants:{DURATION_MS, SLOW_RATE_RATIO, PLAY_START_FALLBACK_MS, PLAY_GIVE_UP_MS}}};
  root.DebriPod = root.DebriPod || {};
  root.DebriPod.playbackTransport = api;
})(window);
