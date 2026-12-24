  var audioMain = document.getElementById("audioMain");
  var npBufferedFill = document.getElementById("npBufferedFill");
  var activeAudio = audioMain;
  var standbyAudio = null;
var preloadAudioEl = null;
var preloadRequestNonce = 0;
var gaplessBufferCache = new Map();
var gaplessUiTimer = null;
// Last painted gapless UI state ({playing, position}); null forces the next tick to paint.
var gaplessUiLast = null;
try{ document.addEventListener("visibilitychange", ()=>{
  // Hidden: no UI timer. Visible again: restart it only if audio is still playing.
  if(document.hidden){ stopGaplessUiTimer(); return; }
  gaplessUiLast = null;
  const snap = gaplessPlaybackSnapshot();
  if(snap && snap.playing) startGaplessUiTimer();
}); }catch(e){}
var gaplessLoadNonce = 0;

function playbackText(value){
  return value == null ? "" : String(value).trim();
}

function playbackArtworkValue(value){
  if(value && typeof value === "object"){
    return playbackText(value.url || value.src || value.href);
  }
  return playbackText(value);
}

function playbackMetadataSource(raw){
  if(!raw || typeof raw !== "object") return {};
  // filemeta is intentionally a flat response. Keep these tolerant fallbacks
  // for cached sessions created by older clients without changing that API.
  if(raw.metadata && typeof raw.metadata === "object") return raw.metadata;
  if(raw.result && typeof raw.result === "object") return raw.result;
  if(raw.data && typeof raw.data === "object" && !Array.isArray(raw.data)) return raw.data;
  return raw;
}

function normalizePlaybackMetadata(raw, item, fallbackLabel){
  const source = playbackMetadataSource(raw);
  const entry = item && typeof item === "object" ? item : {};
  const rel = playbackText(entry.rel);
  const fileLabel = rel ? rel.split("/").pop() : "";
  const label = playbackText(source.label || entry.label || fallbackLabel || fileLabel || "Track");
  const title = playbackText(source.title || entry.title || label);
  const tech = playbackText(source.tech || source.quality || entry.tech || entry.quality || entry.ext);
  const rawDuration = source.duration != null ? source.duration : entry.duration;
  const durationNumber = Number(rawDuration);
  return Object.assign({}, source, {
    label: label,
    title: title,
    artist: playbackText(source.artist || entry.artist),
    album: playbackText(source.album || entry.album),
    genre: playbackText(source.genre || entry.genre),
    duration: Number.isFinite(durationNumber) ? durationNumber : null,
    tech: tech,
    art: [source.art, entry.art, entry.thumbnail, entry.poster]
      .map(playbackArtworkValue)
      .find((value)=>!!value) || "",
    streamed: !!(source.streamed != null ? source.streamed : entry.streamed),
    source: playbackText(source.source || entry.source),
    ext: playbackText(source.ext || entry.ext),
    quality: playbackText(source.quality || entry.quality || tech)
  });
}

function playbackArtworkUrl(value){
  const src = playbackText(value);
  if(!src) return "";
  try{ return new URL(src, window.location.href).href; }catch(e){ return src; }
}

try{
  window.DebriPod = window.DebriPod || {};
  window.DebriPod.playbackMetadata = {
    normalize: normalizePlaybackMetadata,
    artworkUrl: playbackArtworkUrl
  };
}catch(e){}

// ===== volume (wheel controlled; device-local software gain) =====
function volumePreferenceStorageKey(){
  try{
    var userId = String(window.DEBRIPOD_DEVICE_SETTINGS_USER_ID || "").trim();
    if(userId) return "debripod_volume:v3:" + userId;
  }catch(e){}
  return "debripod_volume";
}

var userVol = 1.0;
try{
  var volumeStorageKey = volumePreferenceStorageKey();
  var savedVolume = localStorage.getItem(volumeStorageKey);
  if(savedVolume == null && volumeStorageKey !== "debripod_volume"){
    savedVolume = localStorage.getItem("debripod_volume");
    if(savedVolume != null) localStorage.setItem(volumeStorageKey, savedVolume);
  }
  var v = parseFloat(savedVolume || "");
  if(!isNaN(v)) userVol = Math.max(0, Math.min(1, v));
}catch(e){}

function mediaAudioGraph(){
  try{ return window.DebriPod && window.DebriPod.mediaAudioGraph; }catch(e){ return null; }
}

function activePlaybackMediaElement(){
  try{
    if(typeof isVideoActive === "function" && isVideoActive() && npVideo) return npVideo;
  }catch(e){}
  return activeAudio || null;
}

function preparePlaybackMediaAudio(element){
  var graph = mediaAudioGraph();
  try{
    if(graph && graph.setActiveElement) return graph.setActiveElement(element);
  }catch(e){}
  return false;
}

function unlockPlaybackMediaAudio(){
  var graph = mediaAudioGraph();
  try{
    if(graph && graph.unlock){
      var pending = graph.unlock();
      if(pending && pending.catch) pending.catch(()=>{});
    }
  }catch(e){}
  try{
    const gapless = gaplessAudioApi();
    if(gapless && gapless.resumeContext){ const pending = gapless.resumeContext(); if(pending && pending.catch) pending.catch(()=>{}); }
  }catch(e){}
}

function clearBufferedBar(){
  try{ if(npBufferedFill) npBufferedFill.style.width = "0%"; }catch(e){}
}

function updateBufferedBarFor(el){
  try{
    if(!npBufferedFill || !el) return;
    const d = Number(el.duration || 0);
    if(!(d > 0) || !el.buffered || !el.buffered.length){
      npBufferedFill.style.width = "0%";
      return;
    }
    const t = Number(el.currentTime || 0);
    let end = 0;
    for(let i=0;i<el.buffered.length;i++){
      const s = Number(el.buffered.start(i) || 0);
      const e = Number(el.buffered.end(i) || 0);
      if(t >= s - 0.25 && t <= e + 0.25) end = Math.max(end, e);
    }
    if(!(end > 0)){
      end = Number(el.buffered.end(el.buffered.length - 1) || 0);
    }
    npBufferedFill.style.width = Math.max(0, Math.min(100, (end / d) * 100)).toFixed(2) + "%";
  }catch(e){}
}

function applyVolume(){
  var v = userVol;
  var graph = mediaAudioGraph();
  var target = activePlaybackMediaElement();
  try{
    if(graph && graph.setVolume) graph.setVolume(v);
    if(target) preparePlaybackMediaAudio(target);
  }catch(e){}
  if(!graph){
    try{ if(activeAudio){ activeAudio.muted = false; activeAudio.volume = v; } }catch(e){}
    try{ if(npVideo){ npVideo.muted = false; npVideo.volume = v; } }catch(e){}
  }
  try{ if(preloadAudioEl){ preloadAudioEl.muted = true; preloadAudioEl.volume = 0; } }catch(e){}
  try{
    if(npVolumeFill){
      npVolumeFill.style.width = Math.round(v * 100) + "%";
    }
  }catch(e){}
  try{ if(typeof renderInfoPillLabels === "function") renderInfoPillLabels(); }catch(e){}
}

function resetGaplessPrime(){
  try{
    preloadRequestNonce++;
    if(preloadAudioEl){
      try{ preloadAudioEl.pause(); }catch(e){}
      try{ preloadAudioEl.removeAttribute("src"); preloadAudioEl.load(); }catch(e){}
      preloadAudioEl = null;
    }
  }catch(e){}
}

function enforceSingleAudio(){
  try{
    preparePlaybackMediaAudio(activePlaybackMediaElement());
    if(preloadAudioEl){ preloadAudioEl.muted = true; preloadAudioEl.volume = 0; }
  }catch(e){}
}

// Audio plays through gapless-feed.js (DebriPod's HLS player: segments into one MediaSource) wherever the
// browser has MediaSource. gapless-audio.js (decoded Web Audio) is kept only for browsers without it.
// An engine that is playing stays in charge until it stops.
function gaplessEngineChoice(){
  var D = (window.DebriPod || {}), feed = D.gaplessFeed, audio = D.gaplessAudio;
  try{ if(feed && feed.snapshot && feed.snapshot()) return feed; }catch(e){}
  try{ if(audio && audio.snapshot && audio.snapshot()) return audio; }catch(e){}
  try{
    if(feed && feed.supported && feed.supported()) return feed;
  }catch(e){}
  return audio || null;
}
function gaplessAudioApi(){
  try{ return gaplessEngineChoice(); }catch(e){ return null; }
}
// The engine a new start should use (a playing engine of the other kind is stopped).
function gaplessPreferredEngine(){
  var D = (window.DebriPod || {}), feed = D.gaplessFeed, audio = D.gaplessAudio;
  try{
    if(feed && feed.supported && feed.supported()) return feed;
  }catch(e){}
  return audio || null;
}

function gaplessItemKey(item){
  const api = gaplessAudioApi();
  try{ return api && api.testing && api.testing.keyFor ? api.testing.keyFor(item) : String(item && item.root && item.root.id || "") + "\u0000" + String(item && item.rel || ""); }catch(e){ return ""; }
}

async function gaplessDecodeItem(item){
  const api = gaplessAudioApi();
  if(!api || !api.supported()) throw new Error("gapless audio unavailable");
  const key = gaplessItemKey(item);
  const cached = gaplessBufferCache.get(key);
  // A decoded buffer and an HLS plan are not interchangeable: drop entries made by the other engine.
  if(cached && cached.api === api) return cached.promise;
  if(cached){ try{ cached.controller.abort(); }catch(e){} gaplessBufferCache.delete(key); }
  const controller = new AbortController();
  const entry = {controller, promise:null, api};
  entry.promise = Promise.resolve(api.decode(item,controller.signal)).then(buffer=>{entry.buffer=buffer;return buffer;}).catch(error=>{if(gaplessBufferCache.get(key)===entry)gaplessBufferCache.delete(key);throw error;});
  gaplessBufferCache.set(key,entry);
  return entry.promise;
}

function retainGaplessBuffers(items){
  const keep=new Set(items.filter(Boolean).map(gaplessItemKey));
  for(const [key,entry] of gaplessBufferCache){if(!keep.has(key)){entry.controller.abort();gaplessBufferCache.delete(key);}}
}

function stopGaplessPlayback(options){
  gaplessLoadNonce++;
  const D=window.DebriPod || {};
  for(const engine of [D.gaplessAudio, D.gaplessFeed]){ try{ if(engine && engine.stop) engine.stop(); }catch(e){} }
  if(activeAudio && activeAudio.__gapless){
    activeAudio=audioMain;
    // The media controls were bound to the gapless element: rebind them, or the lock screen loses them.
    try{ if(typeof syncMediaSessionControls === "function") syncMediaSessionControls(); }catch(e){}
  }
  stopGaplessUiTimer();
  if(!(options && options.preserveBuffers))retainGaplessBuffers([]);
}

function gaplessNextItem(){
  const queue=window.DebriPod && DebriPod.playbackQueue;
  if(queue && queue.orderedEntries){
    const entries=queue.orderedEntries();const pos=entries.findIndex(entry=>entry.canonicalIndex===queue.state.index);
    const next=entries[pos+1];
    if(pos<0 || !next)return null;
    const item=next.item;
    return Object.assign({},item,{root:item.root || {id:item.root_id},rel:item.rel});
  }
  const index=(state.playIndex+1 < state.playlist.length)?state.playIndex+1:null;return index==null?null:state.playlist[index];
}

function gaplessPlaybackSnapshot(){
  const api = gaplessAudioApi();
  try{ return api && api.snapshot ? api.snapshot() : null; }catch(e){ return null; }
}

function stopGaplessUiTimer(){
  if(gaplessUiTimer != null){ try{ clearInterval(gaplessUiTimer); }catch(e){} gaplessUiTimer = null; }
}

// Pure gate for the DOM paint: hidden never paints; the first tick after a reset paints;
// while playing every tick paints; while paused paint only on the transition to paused or when the position moved (seek).
function gaplessUiPaintNeeded(last, now){
  if(now.hidden) return false;
  if(!last) return true;
  if(now.playing) return true;
  return !!last.playing || last.position !== now.position;
}

function updateGaplessUi(){
  const snap = gaplessPlaybackSnapshot();
  if(!snap) return;
  const d = Number(snap.duration || 0), t = Number(snap.position || 0);
  const hidden = !!(typeof document !== "undefined" && document.hidden);
  const playing = !!snap.playing;
  if(hidden){
    gaplessUiLast = null;
  }else if(gaplessUiPaintNeeded(gaplessUiLast, {hidden, playing, position: t})){
    gaplessUiLast = {playing, position: t};
    if(d > 0 && npSeek && !npSeekDragging){
      if(!seekMode) npSeek.value = String(Math.max(0, Math.min(1000, Math.round((t / d) * 1000))));
      try{ updateProgressMeterFill((t / d) * 100); }catch(e){}
    }
    try{ renderInfoPillLabels(); }catch(e){}
  }
  try{ if(activeAudio && activeAudio.__gapless)activeAudio.tick(); }catch(e){}
  try{ syncMediaSessionPosition(); }catch(e){}
  try{ syncMediaSessionControls(); }catch(e){}
}

// The engine's own play/pause events drive the UI timer: pause stops it after one
// final paint of the paused state, play restarts it (unless the page is hidden).
var gaplessMediaHooked = false;
function hookGaplessPlayPause(){
  if(gaplessMediaHooked) return;
  const api = gaplessAudioApi();
  const media = api && api.media;
  if(!media || typeof media.addEventListener !== "function") return;
  gaplessMediaHooked = true;
  media.addEventListener("pause", ()=>{ updateGaplessUi(); stopGaplessUiTimer(); try{ updateWheelLabels(); }catch(e){} });
  media.addEventListener("play", ()=>{ if(!document.hidden && gaplessPlaybackActive()) startGaplessUiTimer(); try{ updateWheelLabels(); }catch(e){} });
}

function startGaplessUiTimer(){
  stopGaplessUiTimer();
  gaplessUiLast = null;
  hookGaplessPlayPause();
  gaplessUiTimer = setInterval(updateGaplessUi, 50);
}

function gaplessPlaybackActive(){ return !!gaplessPlaybackSnapshot(); }

async function startGaplessAudioFromItem(item, playlist, index, forceShow, resumeTime, origin){
  const playing=gaplessAudioApi();
  const api=(playing && playing.takePrestarted && playing.snapshot && playing.snapshot() && playing.takePrestarted(item)) ? playing : gaplessPreferredEngine();
  if(!api || !state.preloadEnabled)return false;
  if(playing && playing!==api){ try{ playing.stop(); }catch(e){} }
  const nonce=++gaplessLoadNonce;
  const pl=Array.isArray(playlist)?playlist:state.playlist || [];
  const idx=typeof index === "number"?index:0;
  const next=gaplessNextItem();
  const nav=(origin && origin.playbackNav) || currentPlaybackNavContext();
  const sourceView=(origin && origin.sourceView) || (state.playbackSession && state.playbackSession.sourceView);
  const metaPromise=apiGet("/api/library/filemeta?root_id="+encodeURIComponent(item.root.id)+"&rel="+encodeURIComponent(item.rel))
    .then(raw=>normalizePlaybackMetadata(raw,item,item.label)).catch(()=>normalizePlaybackMetadata({},item,item.label));
  try{
    const prestarted=api.takePrestarted(item);
    if(!prestarted){
      // A start from another list (or a new item) owns the next slot: drop the
      // queued next of the engine that was playing, and any in-flight preload.
      preloadRequestNonce++;
      try{ if(playing && playing.cancelNext) playing.cancelNext(); }catch(e){}
      retainGaplessBuffers([item,next]);
      const slowStart = origin && typeof origin.onSlowStart === "function" ? origin.onSlowStart : null;
      // Native-first (iPhone/iPad/Mac): the element starts the track at once.
      // No full-file decode of the current track and no decode of the next
      // one until native playback is audible (see armNextTrackPreload), so
      // neither competes with the first note on a slow link.
      // The HLS engine streams; only the decoding engine needs the native element to cover its start.
      const streams=!!api.streams;
      if(!streams && slowStart && origin && origin.nativeFirstStart && !gaplessBufferCache.get(gaplessItemKey(item))?.buffer){
        if(nonce!==gaplessLoadNonce)return true;
        if(await slowStart())return "native-started";
      }
      const bufferPromise=gaplessDecodeItem(item);
      bufferPromise.catch(()=>{});
      // Warm the following buffer in parallel, but never make the first
      // audible sample wait for a second network/decode operation. A cold
      // album start used to await both promises here, which made a switch to
      // another list look like a stalled player.
      if(next && next.media!=="video") gaplessDecodeItem(next).catch(()=>null);
      let buffer;
      if(slowStart && !streams){
        let timeoutId=0;
        const timeout=new Promise(resolve=>{timeoutId=setTimeout(()=>resolve({timedOut:true}),350);});
        const first=await Promise.race([bufferPromise.then(value=>({value})),timeout]);
        if(timeoutId)clearTimeout(timeoutId);
        if(first && first.timedOut){
          if(nonce!==gaplessLoadNonce)return true;
          // Keep the decode alive for cache warming, but let the native
          // element establish audible playback and the iOS media session.
          bufferPromise.catch(()=>{});
          if(await slowStart())return "native-started";
          // If the native fallback could not start, finish the decoded path
          // instead of silently dropping the request.
          buffer=await bufferPromise;
        }else{
          buffer=first.value;
        }
      }else{
        buffer=await bufferPromise;
      }
      const nextBuffer=next && gaplessBufferCache.get(gaplessItemKey(next))?.buffer || null;
      if(nonce!==gaplessLoadNonce)return true;
      if(!state.preloadEnabled)return false;
      if(!await api.resumeContext())throw new Error("Audio output is suspended");
      if(nonce!==gaplessLoadNonce)return true;
      try{window.DebriPod.playbackTransport?.cancel(api.media);}catch(e){}
      api.media.playbackRate=1;api.media.setTransportLevel(1);
      if(activeAudio && !activeAudio.__gapless){activeAudio.pause();activeAudio.removeAttribute("src");activeAudio.load();}
      activeAudio=api.media;
      if(!activeAudio._dpWired){wireAudio(activeAudio);activeAudio._dpWired=true;}
      preparePlaybackMediaAudio(activeAudio);applyVolume();
      if(!api.start(item,buffer,next,nextBuffer,{offset:Number(resumeTime)||0,gap:state.gaplessEnabled?0:0.12,
        onBoundary:(boundaryItem,finished)=>{
          try{lastfmMaybeScrobble(true);if(finished)playbackMaybePost("audio",finished.item.root.id,finished.item.rel,state.nowMeta || {},finished.duration,finished.duration,false,"ended");}catch(e){}
          const queue=window.DebriPod && DebriPod.playbackQueue;
          if(queue){const canonical=queue.state.items.find(entry=>(entry.root_id || entry.root?.id)===boundaryItem.root.id && entry.rel===boundaryItem.rel);if(canonical)queue.setCurrent(canonical.queue_id);}
          const items=queue?queue.state.items.map(entry=>Object.assign({},entry,{root:entry.root || {id:entry.root_id}})):state.playlist;
          const bi=items.findIndex(entry=>gaplessItemKey(entry)===gaplessItemKey(boundaryItem));
          startGaplessAudioFromItem(boundaryItem,items,bi,false,0,{playbackNav:state.nowNavContext,sourceView}).catch(error=>warnMedia("audio",String(error),activeAudio));
        },onEnded:()=>{lastfmMaybeScrobble(true);playbackMaybePost("audio",state.now.rootId,state.now.rel,state.nowMeta || {},activeAudio.duration,activeAudio.duration,false,"ended");playNext();}
      }))throw new Error("Audio source could not start");
    }else if(!api.snapshot().playing){await api.media.play();}
    if(nonce!==gaplessLoadNonce)return true;
    // Make the playlist visible before metadata/UI work so the preload
    // scheduler can attach the decoded successor as soon as it is ready.
    state.playlist=pl;state.playIndex=idx;
    preloadNextAudio();
    const meta=await metaPromise;
    if(nonce!==gaplessLoadNonce)return true;
    state.now={rootId:item.root.id,rel:item.rel,media:"audio",streamed:!!item.streamed,nav};
    state.nowMeta=meta;state.nowNavContext=nav;
    buildPlaybackSessionUpdate({now:Object.assign({},state.now,{meta}),queue:pl,queueIndex:idx,nav,sourceView,media:"audio"},"playback-start");
    if(forceShow)openNowPlayingExplicit();
    try{loadVisualizerAnalysisForTrack(item.root.id,item.rel,"audio",{streamed:!!item.streamed});finishVisualizerTrackTransition(meta.art || "");}catch(e){}
    await updateNowPlayingDisplay(meta,item.label || "Track",{animateArt:true});
    updateMediaSession(meta);syncMediaSessionControls();lastfmOnTrack(meta);
    playbackMaybePost("audio",item.root.id,item.rel,meta,activeAudio.currentTime,activeAudio.duration,!activeAudio.paused,"start");
    startGaplessUiTimer();updateGaplessUi();
    return true;
  }catch(error){
    if(nonce!==gaplessLoadNonce)return true;
    stopGaplessPlayback();return false;
  }
}

function httpStreamUrl(rootId, rel){
  return "/stream/" + encodeURIComponent(rootId) + "/" + encodeRel(rel || "");
}

// Safari (iPhone, iPad, Mac) plays HLS itself. Those players ask the server
// for HLS; it answers with a playlist only when the file needs it (a format
// Safari can't play, or audio that benefits from small segments), else the file.
function elementPlaysHls(el){
  try{ return !!(el && el.canPlayType && el.canPlayType("application/vnd.apple.mpegurl")); }catch(e){ return false; }
}

function playbackSourceUrl(rootId, rel, el){
  return httpStreamUrl(rootId, rel) + (elementPlaysHls(el) ? "?hls=1" : "");
}

function mediaErrorText(el){
  try{
    const err = el && el.error;
    if(!err) return "";
    const names = {1:"MEDIA_ERR_ABORTED", 2:"MEDIA_ERR_NETWORK", 3:"MEDIA_ERR_DECODE", 4:"MEDIA_ERR_SRC_NOT_SUPPORTED"};
    return (names[err.code] || ("MEDIA_ERR_" + err.code)) + (err.message ? (": " + err.message) : "");
  }catch(e){ return ""; }
}

var uiLogThrottle = new Map();

function uiDebugEnabled(){
  try{
    if(window.DEBRIPOD_UI_DEBUG === true) return true;
    return (localStorage.getItem("debripod_ui_debug") || "") === "1";
  }catch(e){ return false; }
}

function warnMedia(kind, message, el){
  try{
    if(kind === "preload" && !uiDebugEnabled()) return;
    const src = el && el.currentSrc ? el.currentSrc : (el && el.src ? el.src : "");
    const err = mediaErrorText(el);
    const key = [kind || "", message || "", src || "", err || ""].join("|");
    const now = Date.now();
    const last = uiLogThrottle.get(key) || 0;
    if(now - last < 8000) return;
    uiLogThrottle.set(key, now);
    console.warn("[DebriPod media] " + kind + " " + message, {src: src, error: err, readyState: el ? el.readyState : null, networkState: el ? el.networkState : null});
  }catch(e){}
}

function waitForMediaReady(el, timeoutMs){
  return new Promise((resolve, reject)=>{
    if(!el) return reject(new Error("media element missing"));
    if(el.readyState >= 1) return resolve(true);
    let done = false;
    let timer = null;
    const cleanup = ()=>{
      try{ el.removeEventListener("loadedmetadata", onReady); }catch(e){}
      try{ el.removeEventListener("canplay", onReady); }catch(e){}
      try{ el.removeEventListener("error", onError); }catch(e){}
      try{ if(timer) clearTimeout(timer); }catch(e){}
    };
    const finish = (fn, val)=>{
      if(done) return;
      done = true;
      cleanup();
      fn(val);
    };
    const onReady = ()=>finish(resolve, true);
    const onError = ()=>finish(reject, new Error(mediaErrorText(el) || "media load failed"));
    try{ el.addEventListener("loadedmetadata", onReady, {once:true}); }catch(e){}
    try{ el.addEventListener("canplay", onReady, {once:true}); }catch(e){}
    try{ el.addEventListener("error", onError, {once:true}); }catch(e){}
    timer = setTimeout(()=>finish(resolve, false), timeoutMs || 4000);
  });
}

function beginPlaybackLoad(el, rootId, rel, kind){
  try{
    if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.isServerUnavailable && DebriPod.clientSync.isServerUnavailable()){
      throw new Error(DebriPod.clientSync.serverRequiredMessage ? DebriPod.clientSync.serverRequiredMessage("Playback") : "Playback requires the local DebriPod server.");
    }
  }catch(e){
    if(e && e.message) throw e;
  }
  var src = playbackSourceUrl(rootId, rel, el);
  if(kind === "audio") resetStallRecovery();
  destroyHls(el);
  var mode = hlsSourceMode(elementPlaysHls(el), hlsJsAvailable(), isAppleWebKit(window.navigator));
  if(mode === "hlsjs"){
    src = httpStreamUrl(rootId, rel);
    startHlsDecision(el, rootId, rel, src);
  }else{
    try{ el.src = src; el.load(); }catch(e){}
  }
  // The hls.js path attaches the source only after the hls_source fetch, so give it the full timeout.
  const readyTimeout = (kind === "preload" && mode !== "hlsjs") ? 1200 : 5000;
  const ready = waitForMediaReady(el, readyTimeout).catch((e)=>{
    warnMedia(kind, "load failed", el);
    throw e;
  });
  return {src:src, ready:ready};
}

// hls.js path for browsers without native HLS. One Hls instance per element;
// the server decides (hls_source) whether the file plays as HLS or as the plain file.
var hlsByElement = new WeakMap();
var hlsElementTokens = new WeakMap();

function hlsJsAvailable(){
  try{ return !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported()); }catch(e){ return false; }
}

function destroyHls(el){
  var hls = hlsByElement.get(el);
  hlsByElement.delete(el);
  if(hls){ try{ hls.destroy(); }catch(e){} }
}

function hlsLevelName(level){
  var url = (level && level.url && level.url[0]) || (level && level.uri) || "";
  var m = /\/([^\/?#]+)\/index\.m3u8/.exec(String(url));
  return m ? decodeURIComponent(m[1]) : "";
}

function reportHlsLevel(el, hls, index){
  try{
    var level = hls.levels && hls.levels[index];
    if(!level) return;
    var info = window.DebriPod && DebriPod.streamInfo;
    if(info && info.setLevel) info.setLevel(el, {name: hlsLevelName(level), codecs: level.codecs || "", bitrate: level.bitrate || 0});
  }catch(e){}
}

function fallbackToPlainHls(el, plainSrc){
  var at = Number(el.currentTime || 0);
  destroyHls(el);
  try{
    if(at > 0) el.addEventListener("loadedmetadata", function(){ try{ el.currentTime = at; }catch(e){} }, {once:true});
    el.src = plainSrc;
    el.load();
  }catch(e){}
}

// Apple WebKit (Safari, iOS browsers) plays HLS natively; other browsers use hls.js when it is loaded.
function isAppleWebKit(nav){
  var ua = String((nav && nav.userAgent) || ""), vendor = String((nav && nav.vendor) || "");
  if(/iPhone|iPad|iPod/.test(ua)) return true;
  if(/Apple/.test(vendor)) return true;
  return /Safari/.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|Android/.test(ua);
}

// "hlsjs" when hls.js can run here, else "native" when the element advertises HLS, else "plain".
function hlsSourceMode(canPlayHls, hlsJsOk, appleWebKit){
  if(hlsJsOk && !appleWebKit) return "hlsjs";
  if(canPlayHls) return "native";
  return "plain";
}

// Chromium cannot decode ALAC through MSE, so such levels are never the start or cap.
function levelPlayable(level){
  try{
    var MS = window.MediaSource;
    if(!MS || !MS.isTypeSupported || !level || !level.codecs) return true;
    return String(level.codecs).split(",").every(function(c){
      var codec = c.trim();
      return MS.isTypeSupported('audio/mp4; codecs="' + codec + '"') || MS.isTypeSupported('video/mp4; codecs="' + codec + '"');
    });
  }catch(e){ return true; }
}

function attachHls(el, url, plainSrc){
  destroyHls(el);
  var Hls = window.Hls;
  var hls = new Hls({});
  hlsByElement.set(el, hls);
  var recovered = false;
  var networkRetries = 0;
  hls.on(Hls.Events.MANIFEST_PARSED, function(){
    // Start at the highest level this browser can decode; ABR steps down only when the network needs it.
    var levels = hls.levels || [];
    var top = -1, best = -1;
    for(var i = 0; i < levels.length; i++){
      if(!levelPlayable(levels[i])) continue;
      var b = Number(levels[i].bitrate) || 0;
      if(b > best){ best = b; top = i; }
    }
    if(top >= 0){
      hls.startLevel = top;
      hls.autoLevelCapping = top;
    }
  });
  hls.on(Hls.Events.LEVEL_SWITCHED, function(_e, data){ reportHlsLevel(el, hls, data && data.level); });
  hls.on(Hls.Events.ERROR, function(_e, data){
    if(!data || !data.fatal || hlsByElement.get(el) !== hls) return;
    if(data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 3){ networkRetries++; hls.startLoad(); return; }
    if(data.type === Hls.ErrorTypes.MEDIA_ERROR && !recovered){ recovered = true; hls.recoverMediaError(); return; }
    fallbackToPlainHls(el, plainSrc);
  });
  hls.loadSource(url);
  hls.attachMedia(el);
}

function startHlsDecision(el, rootId, rel, plainSrc){
  var token = (hlsElementTokens.get(el) || 0) + 1;
  hlsElementTokens.set(el, token);
  try{ el.removeAttribute("src"); el.load(); }catch(e){}
  fetch("/api/playback/hls_source?root_id=" + encodeURIComponent(rootId) + "&rel=" + encodeRel(rel || ""), {credentials: "same-origin", cache: "no-store"})
    .then(function(r){ return r.ok ? r.json() : null; })
    .catch(function(){ return null; })
    .then(function(info){
      if(hlsElementTokens.get(el) !== token) return;
      if(info && info.hls && info.url && hlsJsAvailable()) attachHls(el, info.url, plainSrc);
      else{ try{ el.src = plainSrc; el.load(); }catch(e){} }
    });
}

async function loadPlaybackIntoElement(el, rootId, rel, kind){
  const request = beginPlaybackLoad(el, rootId, rel, kind);
  await request.ready;
  return request.src;
}

async function preloadNextAudio(){
  state.preloadedIndex = null;
  resetGaplessPrime();
  if(!state.preloadEnabled){
    const api=gaplessAudioApi();if(api)api.cancelNext();
    retainGaplessBuffers([]);return;
  }
  if(gaplessPlaybackActive()){
    const current=gaplessPlaybackSnapshot().item,next=gaplessNextItem(),api=gaplessAudioApi();
    retainGaplessBuffers([current,next]);
    if(!next || next.media === "video"){api.cancelNext();return;}
    const owner=gaplessPlaybackSnapshot().key;
    const nonce=preloadRequestNonce;
    try{const buffer=await gaplessDecodeItem(next);if(nonce===preloadRequestNonce && state.preloadEnabled && gaplessPlaybackSnapshot()?.key===owner)api.scheduleNext(next,buffer);}catch(e){}
    return;
  }
  if(!state.playlist.length) return;
  var ni = (state.playIndex + 1 < state.playlist.length) ? state.playIndex + 1 : null;
  if(ni === null) return;
  var next = state.playlist[ni];
  if(!next || !next.root || !next.rel) return;
  state.preloadedIndex = ni;
  var nonce = ++preloadRequestNonce;
  try{
    preloadAudioEl = document.createElement("audio");
    preloadAudioEl.preload = "auto";
    preloadAudioEl.muted = true;
    preloadAudioEl.volume = 0;
    preloadAudioEl.playsInline = true;
    preloadAudioEl.__dpKey = String(next.root.id) + "\u0000" + String(next.rel || "");
    await loadPlaybackIntoElement(preloadAudioEl, next.root.id, next.rel, "preload");
    if(nonce !== preloadRequestNonce) return;
    try{
      // hls.js owns the MediaSource; a load() here would detach it.
      if(preloadAudioEl.load && !hlsByElement.get(preloadAudioEl)) preloadAudioEl.load();
    }catch(e){}
    try{
      if(preloadAudioEl.play){
        const p = preloadAudioEl.play();
        if(p && p.then){
          p.then(()=>{
            try{ preloadAudioEl.pause(); preloadAudioEl.currentTime = 0; }catch(e){}
          }).catch(()=>{});
        }
      }
    }catch(e){}
  }catch(e){
    if(nonce === preloadRequestNonce) resetGaplessPrime();
  }
}

// iPhone, iPad and iPod, plus iPadOS, which reports a Mac UA with touch points.
function nativeFirstPlatform(){
  try{
    const nav = window.navigator || {};
    const ua = String(nav.userAgent || "");
    return /iPad|iPhone|iPod/.test(ua) || (nav.platform === "MacIntel" && Number(nav.maxTouchPoints || 0) > 1);
  }catch(e){ return false; }
}

// Reuse the next track's buffered preload element: when the track changes and
// the preload is ready for that exact track, it becomes the main element, so
// the change does not wait on a fresh request. Anything else returns null.
function takePreloadedAudio(rootId, rel){
  const el = preloadAudioEl;
  if(!el || el.__dpKey !== String(rootId) + "\u0000" + String(rel || "")) return null;
  if(!(el.readyState >= 2)) return null;
  // Without the listener hookup the adopted element would never fire 'ended'.
  if(typeof window.wireAudioElement !== "function") return null;
  // iOS does not unlock a script-created element that was never played inside a
  // user gesture, and a hidden page (locked screen, car, background) cannot start
  // it from 'ended'. Those keep the main element; the early preload still warms HLS.
  if(nativeFirstPlatform() || document.visibilityState !== "visible") return null;
  preloadAudioEl = null;
  preloadRequestNonce++;
  return el;
}

function adoptPreloadedAudio(el, rootId, rel){
  const previous = activeAudio;
  if(previous && previous !== el){
    try{ previous.pause(); previous.removeAttribute("src"); previous.load(); }catch(e){}
  }
  activeAudio = el;
  try{ if(!el._dpWired){ window.wireAudioElement(el); el._dpWired = true; } }catch(e){}
  try{ el.muted = false; el.currentTime = 0; }catch(e){}
  try{ preparePlaybackMediaAudio(el); }catch(e){}
  try{ applyVolume(); }catch(e){}
  try{ ensurePlaybackAudioSession(); }catch(e){}
  unlockPlaybackMediaAudio();
  const p = el.play();
  if(p && p.catch) p.catch((err)=>{
    warnMedia("audio", "play rejected" + (err && err.name ? " (" + err.name + ")" : ""), el);
    if(rootId !== undefined) startTrackOnMainAudio(el, rootId, rel);
  });
  return el;
}

// The adopted element could not start: load the same track on the main element.
function startTrackOnMainAudio(rejected, rootId, rel){
  try{ rejected.pause(); rejected.removeAttribute("src"); rejected.load(); }catch(e){}
  activeAudio = audioMain;
  try{
    beginPlaybackLoad(audioMain, rootId, rel, "audio");
    preparePlaybackMediaAudio(audioMain);
    unlockPlaybackMediaAudio();
    const p = audioMain.play();
    if(p && p.catch) p.catch((err)=>warnMedia("audio", "play rejected" + (err && err.name ? " (" + err.name + ")" : ""), audioMain));
  }catch(e){
    warnMedia("audio", "fallback failed" + (e && e.name ? " (" + e.name + ")" : ""), audioMain);
  }
}

// Next-track prefetch waits until the current native track is audible and
// buffered; before that, the next request competes with the first note.
// It also fires 15 s before the end so a short-lead request is in flight.
var nextPreloadDisarm = null;
function armNextTrackPreload(){
  try{
    if(nextPreloadDisarm){ nextPreloadDisarm(); nextPreloadDisarm = null; }
    const el = activeAudio;
    if(!el || el.__gapless || gaplessPlaybackActive()){ preloadNextAudio(); return; }
    let done = false;
    const disarm = ()=>{
      done = true;
      try{ el.removeEventListener("canplaythrough", check); }catch(e){}
      try{ el.removeEventListener("timeupdate", check); }catch(e){}
      if(nextPreloadDisarm === disarm) nextPreloadDisarm = null;
    };
    const check = ()=>{
      if(done || el !== activeAudio) return;
      const d = Number(el.duration || 0), t = Number(el.currentTime || 0);
      const nearEnd = d > 0 && d - t <= 15;
      if(el.readyState >= 4 || t >= 10 || nearEnd){
        disarm();
        preloadNextAudio();
      }
    };
    nextPreloadDisarm = disarm;
    el.addEventListener("canplaythrough", check);
    el.addEventListener("timeupdate", check);
    check();
  }catch(e){ preloadNextAudio(); }
}

// Stall recovery for the native audio element. A stall longer than the
// watchdog, or a network error, reloads the same source at the same position
// with backoff. Decode and unsupported-source errors are never retried.
// Safari fires "stalled"/"waiting" while native HLS playback keeps going (it
// stops fetching once it has buffered ahead), and no "playing" follows to clear
// the watchdog. So the watchdog only reloads when the position has not moved.
var stallRecovery = {timer:null, watchdog:null, tries:0, at:0};
var STALL_PROGRESS_S = 0.25;
var STALL_WATCHDOG_MS = 6000;
var STALL_BACKOFF_MS = [1000, 2000, 4000, 8000, 8000];

function clearStallWatchdog(){
  if(stallRecovery.watchdog){ clearTimeout(stallRecovery.watchdog); stallRecovery.watchdog = null; }
}

function resetStallRecovery(){
  clearStallWatchdog();
  if(stallRecovery.timer){ clearTimeout(stallRecovery.timer); stallRecovery.timer = null; }
  stallRecovery.tries = 0;
}

function reloadAudioAt(el){
  if(!el || el !== activeAudio || el.__gapless) return;
  var hls = hlsByElement.get(el);
  if(hls){
    try{ hls.startLoad(Number(el.currentTime || 0)); var hp = el.play(); if(hp && hp.catch) hp.catch(()=>{}); }catch(e){}
    return;
  }
  const src = el.currentSrc || el.src;
  if(!src) return;
  const at = Number(el.currentTime || 0);
  try{
    el.addEventListener("loadedmetadata", ()=>{ try{ if(at > 0) el.currentTime = at; }catch(e){} }, {once:true});
    el.src = src;
    el.load();
    const p = el.play();
    if(p && p.catch) p.catch(()=>{});
  }catch(e){}
}

function scheduleStallRecovery(el, force){
  if(!el || el !== activeAudio || el.__gapless) return false;
  if(!force && el.paused) return false;
  if(stallRecovery.timer) return true;
  if(stallRecovery.tries >= STALL_BACKOFF_MS.length) return false;
  const delay = STALL_BACKOFF_MS[stallRecovery.tries];
  stallRecovery.tries += 1;
  stallRecovery.timer = setTimeout(()=>{ stallRecovery.timer = null; reloadAudioAt(el); }, delay);
  return true;
}

function onAudioStalled(el){
  if(!el || el !== activeAudio || el.__gapless || el.paused) return;
  if(stallRecovery.watchdog || stallRecovery.timer) return;
  stallRecovery.at = Number(el.currentTime || 0);
  stallRecovery.watchdog = setTimeout(()=>{
    stallRecovery.watchdog = null;
    if(el.paused) return;
    // Still playing since the event: a false alarm, not a stall.
    if(Number(el.currentTime || 0) > stallRecovery.at + STALL_PROGRESS_S) return;
    scheduleStallRecovery(el);
  }, STALL_WATCHDOG_MS);
}

function onAudioError(el){
  // MEDIA_ERR_NETWORK (2) only; decode (3) and unsupported source (4) would loop.
  if(!el || !el.error || el.error.code !== 2) return;
  scheduleStallRecovery(el, true);
}

function onAudioPlaying(){ resetStallRecovery(); }

function onNetworkOnline(){
  const el = activeAudio;
  if(!el || el.__gapless || el.paused) return;
  if(!((el.error && el.error.code === 2) || el.readyState < 3)) return;
  clearStallWatchdog();
  if(stallRecovery.timer){ clearTimeout(stallRecovery.timer); stallRecovery.timer = null; }
  reloadAudioAt(el);
}

try{ if(window.addEventListener) window.addEventListener("online", ()=>onNetworkOnline()); }catch(e){}
