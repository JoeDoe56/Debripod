// Info-pill stream label: "SOURCE → PLAYING" when a stream is converted, nothing otherwise.
// hls.js reports its level via setLevel(); native HLS (Safari) is polled from /api/playback/stream_info.
(function(){
  "use strict";
  const POLL_MS = 4000;
  const TICK_MS = 1000;
  const SOURCE_NAMES = {mp3:"MP3", aac:"AAC", flac:"FLAC", alac:"ALAC", wav:"WAV", pcm_s16le:"WAV", pcm_s24le:"WAV", opus:"OPUS", vorbis:"OGG", ac3:"AC3", eac3:"E-AC3"};
  const VARIANT_NAMES = {aac256:"AAC 256", aac128:"AAC 128", lossless:"ALAC", alac:"ALAC", flac:"FLAC", mp3:"MP3"};
  const infoState = {key:"", source:"", playing:"", usesLevels:false, lastPoll:0};

  function sourceLabel(codec){
    const k = String(codec || "").trim().toLowerCase();
    return SOURCE_NAMES[k] || k.toUpperCase();
  }
  function variantLabel(name, source){
    const k = String(name || "").trim().toLowerCase();
    if(!k) return "";
    if(k === "src") return String(source || "");
    return VARIANT_NAMES[k] || k.toUpperCase();
  }
  function text(){
    if(!infoState.source || !infoState.playing || infoState.playing === infoState.source) return "";
    return infoState.source + " → " + infoState.playing;
  }
  // Appends " → PLAYING" right after the existing quality/format label; unchanged when not converted.
  function compose(base){
    const t = text();
    if(!t) return base;
    const b = String(base || "").trim();
    if(!b) return t;
    // Do not repeat the source codec when the existing label already names it.
    const hasSource = new RegExp("(^|[^A-Za-z0-9])" + infoState.source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^A-Za-z0-9])", "i").test(b);
    return hasSource ? b + " → " + infoState.playing : b + " " + infoState.source + " → " + infoState.playing;
  }
  function shouldPoll(ctx){
    const c = ctx || {};
    return !!(c.playing && c.nowVisible && !c.hidden && !c.usesLevels);
  }
  function pollDue(lastPoll, now){ return now - lastPoll >= POLL_MS; }
  function trackKey(now){
    return now && now.rootId && now.rel ? String(now.rootId) + "\u0000" + String(now.rel) : "";
  }
  function currentNow(){
    try{ return (typeof state !== "undefined" && state && state.now) || null; }catch(e){ return null; }
  }
  function mediaEl(){
    try{
      if(typeof activeAudio !== "undefined" && activeAudio && !activeAudio.paused) return activeAudio;
      if(typeof npVideo !== "undefined" && npVideo && !npVideo.paused) return npVideo;
      if(typeof audioMain !== "undefined" && audioMain && !audioMain.paused) return audioMain;
    }catch(e){}
    return null;
  }
  function pollContext(){
    let nowVisible = false;
    try{ nowVisible = typeof nowPlaying !== "undefined" && !!nowPlaying && nowPlaying.style.display === "block"; }catch(e){}
    return {
      playing: !!mediaEl(),
      nowVisible: nowVisible,
      hidden: !!(typeof document !== "undefined" && document.hidden),
      usesLevels: infoState.usesLevels
    };
  }
  function render(){
    try{ if(typeof renderInfoPillLabels === "function") renderInfoPillLabels(); }catch(e){}
  }
  function apply(source, playing){
    const nextSource = String(source || "");
    const nextPlaying = String(playing || "");
    if(nextSource === infoState.source && nextPlaying === infoState.playing) return;
    infoState.source = nextSource;
    infoState.playing = nextPlaying;
    render();
  }
  function clear(){
    infoState.usesLevels = false;
    apply("", "");
  }
  function setLevel(el, level){
    infoState.usesLevels = true;
    const name = level && (level.name || (level.attrs && level.attrs.NAME) || level.label);
    apply(infoState.source, variantLabel(name, infoState.source));
  }
  function refresh(){
    const now = currentNow();
    const key = trackKey(now);
    if(!key || typeof fetch !== "function") return Promise.resolve();
    infoState.lastPoll = Date.now();
    const url = "/api/playback/stream_info?root_id=" + encodeURIComponent(now.rootId) + "&rel=" + encodeURIComponent(now.rel);
    return fetch(url, {headers:{Accept:"application/json"}, credentials:"same-origin"})
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if(!data || !data.ok || key !== infoState.key) return;
        apply(data.source, infoState.usesLevels ? infoState.playing : data.playing);
      })
      .catch(() => {});
  }
  // Called on every tick and on metadata changes: a track change clears the label and fetches the source.
  function sync(){
    const key = trackKey(currentNow());
    if(key === infoState.key) return;
    infoState.key = key;
    clear();
    if(key) refresh();
  }
  function tick(){
    sync();
    if(shouldPoll(pollContext()) && pollDue(infoState.lastPoll, Date.now())) refresh();
  }

  if(typeof window !== "undefined"){
    window.DebriPod = window.DebriPod || {};
    window.DebriPod.streamInfo = {
      setLevel: setLevel,
      refresh: refresh,
      clear: clear,
      text: text,
      compose: compose,
      sync: sync,
      _labels: {sourceLabel: sourceLabel, variantLabel: variantLabel, shouldPoll: shouldPoll, pollDue: pollDue, trackKey: trackKey}
    };
    if(typeof setInterval === "function") setInterval(tick, TICK_MS);
    if(typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", tick);
  }
})();
