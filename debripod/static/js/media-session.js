  function swapAudios(){
    activeAudio = audioMain;
    standbyAudio = null;
  }

  function canMediaSession(){
    // Safari can expose Media Session controls before exposing the metadata
    // constructor. Keep transport actions available in that partial API.
    return !!(navigator.mediaSession && typeof navigator.mediaSession.setActionHandler === "function");
  }

  function mediaSessionGaplessSnapshot(){
    try{
      return typeof gaplessPlaybackSnapshot === "function" ? gaplessPlaybackSnapshot() : null;
    }catch(e){ return null; }
  }

  function mediaSessionCurrentMedia(){
    return isVideoActive() ? npVideo : activeAudio;
  }

  function mediaSessionPositionState(){
    const snap = mediaSessionGaplessSnapshot();
    const media = mediaSessionCurrentMedia();
    const duration = snap ? Number(snap.duration || 0) : Number(media && media.duration || 0);
    const position = snap ? Number(snap.position || 0) : Number(media && media.currentTime || 0);
    const rate = snap ? Number(snap.playbackRate || 1) : Number(media && media.playbackRate || 1);
    return {media, duration, position, rate};
  }

  function mediaSessionSeekTo(position){
    const current = mediaSessionPositionState();
    if(!(current.duration > 0) || !isFinite(current.duration)) return;
    const target = Math.max(0, Math.min(current.duration, Number(position) || 0));
    try{
      const snap = mediaSessionGaplessSnapshot();
      const api = window.DebriPod && DebriPod.gaplessAudio;
      if(snap && api && typeof api.seek === "function") api.seek(target);
      else if(current.media) current.media.currentTime = target;
    }catch(e){}
    try{ syncMediaSessionPosition(); }catch(e){}
    try{ if(typeof updateGaplessUi === "function") updateGaplessUi(); }catch(e){}
  }

  function ensurePlaybackAudioSession(){
    try{
      if("audioSession" in navigator && navigator.audioSession){
        if(navigator.audioSession.type !== "playback") navigator.audioSession.type = "playback";
      }
    }catch(e){}
  }

  function mediaSessionHasPrev(){
    try{
      const queue = window.DebriPod && DebriPod.playbackQueue;
      return !!(queue && queue.state.index > 0);
    }catch(e){ return false; }
  }

  function mediaSessionHasNext(){
    try{
      const queue = window.DebriPod && DebriPod.playbackQueue;
      return !!(queue && queue.state.index >= 0 && queue.state.index < queue.state.items.length - 1);
    }catch(e){ return false; }
  }

  let lastPositionSet = null;
  let lastHandlerTarget = null;
  let handlersRegistered = false;
  function mediaSessionNow(){
    try{
      if(typeof performance !== "undefined" && performance && typeof performance.now === "function") return performance.now();
    }catch(e){}
    return Date.now();
  }

  function syncMediaSessionPosition(){
    if(!canMediaSession()) return;
    const ms = navigator.mediaSession;
    if(!ms || typeof ms.setPositionState !== "function") return;
    try{
      const current = mediaSessionPositionState();
      const d = current.duration;
      const t = current.position;
      const rate = current.rate || 1;
      if(!(d > 0) || !isFinite(d) || !isFinite(t) || !isFinite(rate)) return;
      const pos = Math.max(0, Math.min(t, d));
      const now = mediaSessionNow();
      const last = lastPositionSet;
      if(last && last.duration === d && last.rate === rate && now - last.at < 1000){
        const expected = last.position + ((now - last.at) / 1000) * rate;
        if(Math.abs(pos - expected) < 0.75) return;
      }
      ms.setPositionState({
        duration: d,
        playbackRate: rate,
        position: pos
      });
      lastPositionSet = {duration: d, rate: rate, position: pos, at: now};
    }catch(e){}
  }

  function updateMediaSession(meta){
    if(!canMediaSession()) return;
    const normalized = typeof normalizePlaybackMetadata === "function"
      ? normalizePlaybackMetadata(meta || {}, meta || {}, meta && meta.label)
      : (meta || {});
    try{
      const artwork = normalized.art ? [{
        src: typeof playbackArtworkUrl === "function" ? playbackArtworkUrl(normalized.art) : normalized.art,
        sizes: "512x512"
      }] : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: normalized.title || normalized.label || "Track",
        artist: normalized.artist || "",
        album: normalized.album || "",
        artwork: artwork
      });
    }catch(e){}
    try{ syncMediaSessionControls(); }catch(e){}
    try{ syncMediaSessionPosition(); }catch(e){}
  }

  function setMediaActionHandler(name, handler){
    if(!canMediaSession()) return;
    try{ navigator.mediaSession.setActionHandler(name, handler); }catch(e){}
  }

  function syncMediaSessionControls(){
    if(!canMediaSession()) return;
    const ms = navigator.mediaSession;
    const target = isVideoActive() ? npVideo : activeAudio;
    try{
      const state = (target && !target.paused) ? "playing" : "paused";
      // Compare with the live value: other code (library-browser.js) also sets it.
      if(ms.playbackState !== state) ms.playbackState = state;
    }catch(e){}
    if(handlersRegistered && target === lastHandlerTarget) return;
    handlersRegistered = true;
    lastHandlerTarget = target;
    setMediaActionHandler("play", ()=>{
      try{ ensurePlaybackAudioSession(); }catch(e){}
      try{
        const hasAudioSource = !!(activeAudio && (activeAudio.currentSrc || activeAudio.src));
        if(!isVideoActive() && !hasAudioSource && typeof resumePersistedPlayback === "function"){
          const p = resumePersistedPlayback(false, {sync:true});
          if(p && p.catch) p.catch(()=>{});
          return;
        }
      }catch(e){}
      const transport = window.DebriPod && DebriPod.playbackTransport;
      const currentMedia = mediaSessionCurrentMedia();
      if(transport && transport.resume(currentMedia)) return;
      if(isVideoActive()){
        try{ preparePlaybackMediaAudio(npVideo); }catch(e){}
        try{ unlockPlaybackMediaAudio(); }catch(e){}
        try{ npVideo.play().catch(()=>{}); }catch(e){}
        return;
      }
      try{ if(standbyAudio && !standbyAudio.paused) standbyAudio.pause(); }catch(e){}
      try{ enforceSingleAudio(); }catch(e){}
      try{ preparePlaybackMediaAudio(activeAudio); }catch(e){}
      try{ unlockPlaybackMediaAudio(); }catch(e){}
      try{ activeAudio.play().catch(()=>{}); }catch(e){}
    });
    setMediaActionHandler("pause", ()=>{
      try{
        const m = isVideoActive() ? npVideo : activeAudio;
        if(typeof cancelVisualizerTrackTransition === "function") cancelVisualizerTrackTransition();
        const transport = window.DebriPod && DebriPod.playbackTransport;
        if(transport && transport.pause(m)) return;
        if(m) m.pause();
      }catch(e){}
    });
    setMediaActionHandler("stop", ()=>{
      try{
        const m = isVideoActive() ? npVideo : activeAudio;
        if(typeof cancelVisualizerTrackTransition === "function") cancelVisualizerTrackTransition();
        const transport = window.DebriPod && DebriPod.playbackTransport;
        if(transport && transport.pause(m)) return;
        if(m) m.pause();
      }catch(e){}
    });
    setMediaActionHandler("seekbackward", details=>{
      const current = mediaSessionPositionState();
      const offset = Number(details && details.seekOffset) > 0 ? Number(details.seekOffset) : 10;
      mediaSessionSeekTo(current.position - offset);
    });
    setMediaActionHandler("seekforward", details=>{
      const current = mediaSessionPositionState();
      const offset = Number(details && details.seekOffset) > 0 ? Number(details.seekOffset) : 10;
      mediaSessionSeekTo(current.position + offset);
    });
    setMediaActionHandler("seekto", details=>{
      if(details && Number.isFinite(Number(details.seekTime))) mediaSessionSeekTo(Number(details.seekTime));
    });
    setMediaActionHandler("previoustrack", ()=>{
      try{ ensurePlaybackAudioSession(); }catch(e){}
      try{
        const queue = window.DebriPod && DebriPod.playbackQueue;
        if(queue) queue.previous();
      }catch(e){}
      setTimeout(()=>{ try{ syncMediaSessionControls(); }catch(e){} }, 50);
    });
    setMediaActionHandler("nexttrack", ()=>{
      try{ ensurePlaybackAudioSession(); }catch(e){}
      try{
        const queue = window.DebriPod && DebriPod.playbackQueue;
        if(queue) queue.next();
      }catch(e){}
      setTimeout(()=>{ try{ syncMediaSessionControls(); }catch(e){} }, 50);
    });
  }
  syncMediaSessionControls();

  // Last.fm scrobbling
  var lastfmState = {
    key: "",
    startTs: 0,
    duration: 0,
    meta: null,
    sentNow: false,
    sentScrobble: false,
    lovedKnown: false,
    loved: false
  };

  function lastfmIsEnabled(){
    return !!state.lastfmEnabled;
  }

  function lastfmTrackKey(meta){
    const a = (meta && meta.artist ? meta.artist : "").trim().toLowerCase();
    const t = (meta && meta.title ? meta.title : "").trim().toLowerCase();
    const b = (meta && meta.album ? meta.album : "").trim().toLowerCase();
    return a + "\n" + t + "\n" + b;
  }

  async function lastfmPost(path, payload){
    if(!lastfmIsEnabled()) return;
    try{
      await fetch(path, {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify(payload || {}),
        keepalive: true
      });
    }catch(e){}
  }

  async function lastfmGetLoved(meta){
    try{
      const a = encodeURIComponent((meta && meta.artist) ? meta.artist : "");
      const t = encodeURIComponent((meta && meta.title) ? meta.title : "");
      const b = encodeURIComponent((meta && meta.album) ? meta.album : "");
      const rootId = String((state.now && state.now.rootId) || "");
      const rel = String((state.now && state.now.rel) || "");
      const mediaKey = rootId && rel ? ("local:" + rootId + ":" + rel.replace(/\\/g, "/")) : "";
      if(!mediaKey && (!a || !t)) return;
      const js = await apiGet("/api/library/like?media_key=" + encodeURIComponent(mediaKey || ("music:" + [String((meta && meta.artist) || "").trim().toLowerCase(), String((meta && meta.title) || "").trim().toLowerCase(), String((meta && meta.album) || "").trim().toLowerCase()].join("\u001f"))) + "&artist=" + a + "&title=" + t + "&album=" + b);
      if(js && js.ok){
        lastfmState.loved = !!(js.like && js.like.liked);
        lastfmState.lovedKnown = true;
        updateWheelLabels();
      }
    }catch(e){}
  }

  async function lastfmToggleLoved(meta){
    let prevKnown = false;
    let prevLoved = false;
    let havePrev = false;
    try{
      const artist = (meta && meta.artist) ? meta.artist : "";
      const title = (meta && meta.title) ? meta.title : "";
      const album = (meta && meta.album) ? meta.album : "";
      const rootId = String((state.now && state.now.rootId) || "");
      const rel = String((state.now && state.now.rel) || "");
      if((!rootId || !rel) && (!artist.trim() || !title.trim())) return;

      prevKnown = !!lastfmState.lovedKnown;
      prevLoved = !!lastfmState.loved;
      havePrev = true;

      // Optimistic flip so the UI responds immediately.
      const optimistic = prevKnown ? (!prevLoved) : true;
      lastfmState.loved = optimistic;
      lastfmState.lovedKnown = true;
      updateWheelLabels();

      const res = await apiPost("/api/library/like", {
        media_type:"music", source:"library", root_id:rootId, rel:rel,
        title:title, artist:artist, album:album, liked:optimistic
      });
      const js = (res && res.json) ? res.json : null;

      if(res && res.ok && js && js.ok){
        lastfmState.loved = !!(js.like && js.like.liked);
        lastfmState.lovedKnown = true;
        updateWheelLabels();

        // Reconcile after propagation and any metadata normalization differences.
        setTimeout(()=>{ lastfmGetLoved(meta); }, 1500);
      }else{
        // Revert if server rejected.
        lastfmState.loved = prevLoved;
        lastfmState.lovedKnown = prevKnown;
        updateWheelLabels();
      }
    }catch(e){
      if(havePrev){
        lastfmState.loved = prevLoved;
        lastfmState.lovedKnown = prevKnown;
        updateWheelLabels();
      }
    }
  }

  // Server-side playback sync (Now Playing + History)
  var playbackWriteQueue = Promise.resolve();
  function flushPlaybackWrites(){ return playbackWriteQueue; }

  function playbackPost(payload){
    const wire = Object.assign({}, payload || {});
    const session = wire.session || state.playbackSession || {};
    // History is a server-owned result, never an input to a playback update.
    // Copy now: queued writes must not inherit a later track's session.
    wire.session = {};
    for(const key of ["queue", "queueIndex", "queueSessionId", "nav", "sourceView", "revision", "updatedAt"]){
      if(session[key] != null) wire.session[key] = session[key];
    }
    const body = JSON.stringify(wire);
    const bytes = typeof TextEncoder === "function" ? new TextEncoder().encode(body).length : body.length * 3;
    const send = async()=>{
      for(let attempt = 0; attempt < 2; attempt++){
        try{
          const response = await fetch("/api/playback/update", {
            method:"POST", headers:{"Content-Type":"application/json"},
            body, cache:"no-store", keepalive:bytes < 60000
          });
          if(response.ok === false) throw new Error("Playback update failed: " + response.status);
          state.playbackSyncError = false;
          return;
        }catch(error){
          if(attempt === 1){
            state.playbackSyncError = true;
            try{ console.warn("Playback history update failed", error); }catch(e){}
          }
        }
      }
    };
    playbackWriteQueue = playbackWriteQueue.then(send, send);
    return playbackWriteQueue;
  }

  async function syncPlaybackFromServer(){
    try{
      await flushPlaybackWrites();
      const js = await apiGet("/api/playback/snapshot");
      state.serverNow = (js && js.now) ? js.now : null;
      state.serverRecent = (js && Array.isArray(js.recent)) ? js.recent : [];
      state.serverMediaProgress = (js && js.media_progress && typeof js.media_progress === "object") ? js.media_progress : {};
      state.serverLoaded = true;
      try{
        if(typeof applyServerPlaybackSession === "function"){
          applyServerPlaybackSession(js || {});
        }else if(state.serverNow && state.serverNow.root_id && state.serverNow.rel){
          state.now = {rootId: state.serverNow.root_id, rel: state.serverNow.rel, media: state.serverNow.media || "", streamed: !!state.serverNow.streamed};
        }else if(!state.now){
          state.now = null;
        }
      }catch(e){
        if(state.serverNow && state.serverNow.root_id && state.serverNow.rel){
          state.now = {rootId: state.serverNow.root_id, rel: state.serverNow.rel, media: state.serverNow.media || "", streamed: !!state.serverNow.streamed};
        }else if(!state.now){
          state.now = null;
        }
      }
    }catch(e){
      state.serverLoaded = false;
    }
  }

  function nowBadgeText(){
    try{
      if(isVideoActive()){
        return (npVideo && !npVideo.paused) ? "playing" : "";
      }
      if(activeAudio && !activeAudio.paused){
        return "playing";
      }
      if(state.serverNow && state.serverNow.playing){
        return "playing";
      }
      return "";
    }catch(e){
      return "";
    }
  }

  function captureNavContext(){
    const queue = window.DebriPod && window.DebriPod.playbackQueue;
    if(queue && queue.isDispatching && queue.isDispatching() && state.nowNavContext) return state.nowNavContext;
    const breadcrumb = typeof rememberedLibraryBreadcrumb === "function" ? rememberedLibraryBreadcrumb() : {current:state.current, root:state.root, history:state.history};
    const current = breadcrumb.current || {};
    const root = current.root || breadcrumb.root || {};
    const describe = view=>({kind:view.kind || "", label:view.label || "", root_id:(view.root && view.root.id) || root.id || "", rel:view.rel || "", level:view.level || "", value:view.value || ""});
    const nav = describe(current);
    nav.root_name = root.name || "";
    nav.history = (breadcrumb.history || []).filter(view=>view && ["roots","metatop","metalist","folder","folder_sources"].includes(view.kind)).map(describe);
    return nav;
  }

  async function openNavContext(nav, options){
    try{
      if(!nav || !nav.root_id){
        return;
      }
      const cfg = await loadConfig();
      const roots = (cfg.roots || []).concat(cfg.aggregate_root ? [cfg.aggregate_root] : []);
      const root = roots.find(r => r.id === nav.root_id);
      if(!root) return;

      state.root = root;
      const opts = options || {};
      showNowPlaying(false);
      if(opts.history && Array.isArray(opts.history)) state.history = opts.history.slice();
      else state.history = (Array.isArray(nav.history) ? nav.history : []).map(desc=>{
        const parentRoot = roots.find(r=>r.id === desc.root_id) || root;
        return Object.assign({}, desc, {root:parentRoot, load:async function(){
          if(desc.kind === "metalist") return viewMetaList(parentRoot, desc.level, desc.value || "", desc.label, false);
          if(desc.kind === "metatop") return viewMetaTop(parentRoot, false);
          if(desc.kind === "folder") return viewFolder(parentRoot, desc.rel || "", desc.label, false);
          if(desc.kind === "folder_sources") return viewFolderSources(false);
          return showRoots();
        }});
      });

      if(nav.kind === "folder"){
        const rel = (nav.rel || "").trim();
        if(rel && !state.history.length){
          const segs = rel.split("/");
          state.history.push(folderViewObj(root, "", ""));
          for(let i = 0; i < segs.length - 1; i++){
            const r = segs.slice(0, i + 1).join("/");
            state.history.push(folderViewObj(root, r, segs[i]));
          }
        }
        showNowPlaying(false);
        await setView(folderViewObj(root, rel, rel ? rel.split("/").slice(-1)[0] : ""), false);
        return;
      }

      if((root.mode || "folders") === "metadata"){
        if(nav.kind === "metalist" && nav.level){
          await viewMetaList(root, nav.level, nav.value || "", nav.label || nav.level, false);
          return;
        }
        await viewMetaTop(root, false);
        return;
      }

      // fallback
      await viewFolder(root, "", "", false);
    }catch(e){}
  }

  function lastfmSendNowPlaying(){
    if(!lastfmIsEnabled()) return;
    if(lastfmState.sentNow) return;
    const m = lastfmState.meta;
    if(!m) return;
    if(!m.title || !m.artist) return;
    lastfmState.sentNow = true;
    lastfmPost("/api/lastfm/nowplaying", {
      title: m.title || "",
      artist: m.artist || "",
      album: m.album || "",
      duration: (lastfmState.duration && isFinite(lastfmState.duration)) ? Math.round(lastfmState.duration) : null
    });
  }

  function lastfmOnTrack(meta){
    if(!meta) return;
    const k = lastfmTrackKey(meta);
    if(!k.trim()) return;
    if(k !== lastfmState.key){
      lastfmState.key = k;
      lastfmState.startTs = Math.floor(Date.now()/1000);
      lastfmState.sentNow = false;
      lastfmState.sentScrobble = false;
      lastfmState.lovedKnown = false;
      lastfmState.loved = false;
      lastfmGetLoved(meta);
    }
    lastfmState.meta = meta;
    const d0 = (meta.duration && isFinite(meta.duration)) ? meta.duration : 0;
    const d1 = (activeAudio && activeAudio.duration && isFinite(activeAudio.duration)) ? activeAudio.duration : 0;
    const d = d0 || d1 || 0;
    lastfmState.duration = d;
    lastfmSendNowPlaying();
  }

  function lastfmMaybeScrobble(force){
    if(!lastfmIsEnabled()) return;
    if(lastfmState.sentScrobble) return;
    const m = lastfmState.meta;
    if(!m) return;
    if(!m.title || !m.artist) return;
    const d0 = (lastfmState.duration && isFinite(lastfmState.duration)) ? lastfmState.duration : 0;
    const d1 = (activeAudio && activeAudio.duration && isFinite(activeAudio.duration)) ? activeAudio.duration : 0;
    const d = d0 || d1 || 0;
    if(!(d > 0)) return;
    if(d < 30) return;
    const t = (activeAudio && isFinite(activeAudio.currentTime)) ? activeAudio.currentTime : 0;
    const need = Math.min(240, d * 0.5);
    if(force || t >= need){
      lastfmState.sentScrobble = true;
      lastfmPost("/api/lastfm/scrobble", {
        title: m.title || "",
        artist: m.artist || "",
        album: m.album || "",
        duration: Math.round(d),
        start_ts: lastfmState.startTs || Math.floor(Date.now()/1000)
      });
    }
  }
