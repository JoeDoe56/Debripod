// Info-pill stream label: "SOURCE → PLAYING", only while the stream is transcoded (PLAYING differs from SOURCE).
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
  // "24/96khz" or "24/96" -> "²⁴⁄₉₆": superscript bits, fraction slash (U+2044), subscript kHz.
  const SUP = {"0":"⁰","1":"¹","2":"²","3":"³","4":"⁴","5":"⁵","6":"⁶","7":"⁷","8":"⁸","9":"⁹"};
  const SUB = {"0":"₀","1":"₁","2":"₂","3":"₃","4":"₄","5":"₅","6":"₆","7":"₇","8":"₈","9":"₉"};
  function fraction(bits, khz){
    const map = (s, m)=>String(s).split("").map(c=>m[c] || c).join("");
    return map(bits, SUP) + "\u2044" + map(khz, SUB);
  }
  function prettyQuality(label){
    return String(label || "").replace(/(^|[^0-9A-Za-z.])(\d{1,2})\/(\d{2,3}(?:\.\d+)?)(?:\s*khz)?(?![0-9A-Za-z])/gi,
      (all, pre, bits, khz)=>pre + fraction(bits, khz));
  }
  function codecWord(label){ return String(label || "").trim().split(/\s+/)[0] || ""; }
  function playingLabel(){ return infoState.playing || infoState.source; }
  function norm(s){ return String(s || "").trim().toLowerCase().replace(/\s+/g, " "); }
  // Transcoded = a playing format is known and it is not the source (nor just the source's codec, e.g. "FLAC" for "FLAC 24/96").
  function transcoded(){
    const p = norm(infoState.playing);
    if(!p || !infoState.source) return false;
    return p !== norm(infoState.source) && p !== norm(codecWord(infoState.source));
  }
  function text(){
    if(!transcoded()) return "";
    return infoState.source + " → " + playingLabel();
  }
  // Appends " → PLAYING" right after the existing quality/format label, only when transcoded.
  // The base label is the file's quality ("FLAC 24/96khz 3103.5kbps"); it already names the source,
  // so only the codec is checked and the source's own "FLAC 24/96" is not repeated.
  function compose(base){
    const b = prettyQuality(String(base || "").trim());
    const t = text();
    if(!t) return b;
    const source = prettyQuality(infoState.source);
    const playing = playingLabel();
    if(!b) return source + " → " + playing;
    const codec = codecWord(infoState.source);
    const hasSource = !!codec && new RegExp("(^|[^A-Za-z0-9])" + codec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "($|[^A-Za-z0-9])", "i").test(b);
    return hasSource ? b + " → " + playing : b + " " + source + " → " + playing;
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
  // Video HLS has a single level ("v", or unnamed): its playing label comes from the server poll, so it is not used.
  function isVideoLevel(level){
    const name = String((level && (level.name || (level.attrs && level.attrs.NAME) || level.label)) || "").trim().toLowerCase();
    return !name || name === "v" || !!(level && level.kind === "video");
  }
  function setLevel(el, level){
    if(isVideoLevel(level)) return;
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
      _labels: {sourceLabel: sourceLabel, variantLabel: variantLabel, shouldPoll: shouldPoll, pollDue: pollDue, trackKey: trackKey, prettyQuality: prettyQuality}
    };
    if(typeof setInterval === "function") setInterval(tick, TICK_MS);
    if(typeof document !== "undefined" && document.addEventListener) document.addEventListener("visibilitychange", tick);
  }
})();
