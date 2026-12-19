(function(root){
  "use strict";
  // Gapless queue over ONE <audio> element and ONE MediaSource (ManagedMediaSource when present).
  // Each song is the HLS fMP4 plan from /api/playback/hls_source. Its init and segments are appended with
  // timestampOffset and appendWindow set so song N+1 starts at the exact end of song N, and the AAC
  // priming (edit list media_time) is trimmed. Only the element clock is used for playback.
  // Decoded output (the default where Web Audio can decode the pieces): the same plan, cache, quality levels and
  // queue, but each segment is decoded with decodeAudioData and played as an AudioBufferSourceNode on the
  // AudioContext clock. All sound then goes through one Web Audio chain (volume, tape, visualizer) on every
  // browser; WebKit sends MediaSource audio past Web Audio, which left the tape silent and iPhone volume dead.
  // The MediaSource element output stays as the fallback when decoding fails.
  const KEEP_BEHIND_SECONDS=30;
  // Behind the play position keep at most this many bytes (a 24/96 lossless song is 3-5 Mbit/s, and WebKit's
  // audio SourceBuffer is small), so the room goes to data ahead of the play position.
  const KEEP_BEHIND_BYTES=3000000;
  const MIN_AHEAD_SECONDS=8;
  // Downloaded segments are kept in memory (all tracks together up to CACHE_BUDGET bytes), so the whole track
  // fills in while it plays, seeks inside it are instant, and the next track's first segments are ready for a skip.
  // The browser's SourceBuffer still only holds a window around the play position.
  const CACHE_BUDGET=160000000;
  const NEXT_PREFETCH_SEGMENTS=3;
  const segCache=new Map();
  const TICK_MS=100;
  const AAC_PRIMING_SAMPLES=1024;
  const WA_EDGE_SAMPLES=2048;   // decoded output: joins sit this far before a segment boundary (inside the overlap)
  const WA_AHEAD_SECONDS=20;    // decoded audio kept ahead of the play position
  const BOUNDARY_EPSILON=0.0005;

  const MSClass=()=>root.ManagedMediaSource||root.MediaSource||null;
  const mimeFor=codecs=>'audio/mp4; codecs="'+codecs+'"';
  function isTypeSupported(mime){const M=MSClass();return !!(M&&typeof M.isTypeSupported==="function"&&M.isTypeSupported(mime));}
  function supportedElement(){return !!(MSClass()&&root.fetch&&root.Audio);}
  // Called inside the user's gesture (engine choice): unlock the decoded output's context and iOS bridge then.
  function supported(){
    const wa=useWa();
    if(wa&&!state.waUnlocked){state.waUnlocked=true;unlockWa();}
    if(!state.unlocked&&supportedElement()&&!state.session){state.unlocked=true;try{const el=ensureEl(),p=el.play();if(p&&p.catch)p.catch(()=>{});el.pause();}catch(e){}}
    return wa||supportedElement();
  }

  // ---------------------------------------------------------------- pure helpers (unit tested)
  function resolveUrl(base,rel){try{const origin=(root.location&&root.location.href)||"http://localhost/";return new URL(rel,new URL(base,origin)).href;}catch(e){return String(rel);}}

  // Master playlist from hls.py: "#EXT-X-STREAM-INF:BANDWIDTH=..,CODECS=".." then "<name>/index.m3u8".
  // A level's name is the folder its playlist sits in ("aac128" in "/hls/<key>/aac128/index.m3u8?access_token=...").
  // It keys the segment cache, so it must differ per level: taking the first path part gave "" for every level
  // once the server wrote absolute URLs, and a level switch then reused the old level's cached bytes (m16313).
  function levelName(uri){
    const parts=String(uri).split(/[?#]/)[0].split("/").filter(Boolean);
    return parts.length>1?parts[parts.length-2]:(parts[0]||String(uri));
  }
  function parseMaster(text,baseUrl){
    const out=[];let pending=null;
    for(const raw of String(text).split(/\r?\n/)){
      const line=raw.trim();
      if(!line)continue;
      if(line.startsWith("#EXT-X-STREAM-INF:")){
        const c=/CODECS="([^"]*)"/.exec(line),b=/BANDWIDTH=(\d+)/.exec(line);
        pending={codecs:c?c[1]:"",bandwidth:b?Number(b[1]):0};
      }else if(!line.startsWith("#")&&pending){
        out.push({name:levelName(line),codecs:pending.codecs,bandwidth:pending.bandwidth,url:resolveUrl(baseUrl,line)});
        pending=null;
      }
    }
    return out;
  }

  // Lossless first, then AAC 256, AAC 128, source; the first whose MIME the browser can play wins.
  function chooseVariant(variants,supportedFn){
    const ok=v=>!!(v&&supportedFn(mimeFor(v.codecs)));
    // The server lists levels in preference order (the source copied as it is first, then a lossless re-wrap, then
    // AAC fallbacks), so the first one this browser decodes is the best one.
    return variants.find(ok)||null;
  }
  // Quality level (m15872). Levels are in preference order. With the speed already measured a song starts at the
  // best level that fits (m16478); otherwise it starts at the level nearest AAC 128,
  // so sound comes first; its first pieces are timed (and the network checks below keep the speed known before
  // anything plays), so the following pieces move up as soon as the speed carries a higher level: at once with
  // double headroom, else once ABR_UP_AHEAD seconds are buffered. A level is kept while it needs at most 90% of
  // the speed; above that, or after a stall, it drops right away to the best level that fits in 70%.
  // An estimate older than ABR_STALE_MS counts as unknown (then the level stays as it is).
  const ABR_SHARE=0.7,ABR_KEEP_SHARE=0.9,ABR_UP_AHEAD=6,ABR_START_BANDWIDTH=150000,ABR_STALL_HOLD_MS=30000,ABR_STALE_MS=120000;
  // A failed quality switch is tried again after this long (it used to be given up for the rest of the song).
  const SWITCH_RETRY_MS=30000;
  function switchBlocked(rec){return !!(rec.switchFailedAt&&Date.now()-rec.switchFailedAt<SWITCH_RETRY_MS);}
  const bwOf=l=>Number(l&&l.bandwidth)||0;
  function startLevel(levels){
    let pick=-1;
    for(let i=0;i<levels.length;i++){
      const b=bwOf(levels[i]);
      if(b<=ABR_START_BANDWIDTH&&(pick<0||b>bwOf(levels[pick])))pick=i;
    }
    if(pick>=0)return pick;
    pick=0;for(let i=1;i<levels.length;i++)if(bwOf(levels[i])<bwOf(levels[pick]))pick=i;
    return pick;
  }
  function pickLevel(levels,bw,current,ahead,stalled,holdUp){
    if(!levels||!levels.length)return null;
    // A new song starts at AAC 128 unless the speed is already measured (the song before, or a network check):
    // then it starts straight at the best level that fits, with no switch a few seconds in (m16478). A
    // latency-bound estimate or a recent stall still starts low.
    const fits=()=>{
      let t=levels.findIndex(l=>bwOf(l)<=bw*ABR_SHARE);
      if(t<0){t=0;for(let i=1;i<levels.length;i++)if(bwOf(levels[i])<bwOf(levels[t]))t=i;}
      return t;
    };
    if(current==null){
      if(!(bw>0)||stalled||holdUp)return startLevel(levels);
      const t=fits(),low=startLevel(levels);
      return bwOf(levels[t])>bwOf(levels[low])?t:low;
    }
    const cur=current;
    if(!(bw>0))return cur;
    const target=fits();
    if(target===cur)return cur;
    if(bwOf(levels[target])<bwOf(levels[cur]))return bwOf(levels[cur])<=bw*ABR_KEEP_SHARE&&!stalled?cur:target;
    if(stalled||holdUp)return cur;
    return ahead>=ABR_UP_AHEAD||bwOf(levels[target])<=bw*0.5?target:cur;
  }

  function parseMedia(text,baseUrl){
    let init=null,pending=null,duration=0;const segments=[];
    for(const raw of String(text).split(/\r?\n/)){
      const line=raw.trim();
      if(!line)continue;
      if(line.startsWith("#EXT-X-MAP:")){const m=/URI="([^"]+)"/.exec(line);if(m)init=resolveUrl(baseUrl,m[1]);}
      else if(line.startsWith("#EXTINF:")){pending=parseFloat(line.slice(8))||0;}
      else if(!line.startsWith("#")){const d=pending||0;segments.push({url:resolveUrl(baseUrl,line),duration:d});duration+=d;pending=null;}
    }
    return {init,segments,duration};
  }

  function readBoxes(view,start,end){
    const out=[];let o=start;
    while(o+8<=end){
      let size=view.getUint32(o);
      const type=String.fromCharCode(view.getUint8(o+4),view.getUint8(o+5),view.getUint8(o+6),view.getUint8(o+7));
      let hdr=8;
      if(size===1){if(o+16>end)break;size=Number(view.getBigUint64(o+8));hdr=16;}
      else if(size===0)size=end-o;
      if(size<hdr||o+size>end)break;
      out.push({type,body:o+hdr,end:o+size});
      o+=size;
    }
    return out;
  }
  function child(view,box,type){return readBoxes(view,box.body,box.end).find(b=>b.type===type)||null;}

  // From the init segment: movie timescale, first track's media timescale (= sample rate for audio),
  // and the first edit list entry (segment duration in movie units, media_time in media samples).
  function parseTiming(buf){
    const view=new DataView(buf);
    const moov=readBoxes(view,0,view.byteLength).find(b=>b.type==="moov");
    if(!moov)return null;
    let movieTimescale=1000,mediaTimescale=0,elst=null;
    const mvhd=child(view,moov,"mvhd");
    if(mvhd){const v=view.getUint8(mvhd.body);movieTimescale=v===1?view.getUint32(mvhd.body+20):view.getUint32(mvhd.body+12);}
    for(const trak of readBoxes(view,moov.body,moov.end).filter(b=>b.type==="trak")){
      const mdia=child(view,trak,"mdia"),mdhd=mdia&&child(view,mdia,"mdhd");
      if(!mdhd)continue;
      const ts=view.getUint8(mdhd.body)===1?view.getUint32(mdhd.body+20):view.getUint32(mdhd.body+12);
      if(!mediaTimescale)mediaTimescale=ts;
      const edts=child(view,trak,"edts"),e=edts&&child(view,edts,"elst");
      if(e&&!elst&&view.getUint32(e.body+4)>0){
        const p=e.body+8;
        const v1=view.getUint8(e.body)===1;
        const segDur=v1?Number(view.getBigUint64(p)):view.getUint32(p);
        const mediaTime=v1?Number(view.getBigInt64(p+8)):view.getInt32(p+4);
        elst={segmentSeconds:segDur/movieTimescale,mediaTime,mediaTimescale:ts};
      }
      break;
    }
    return {movieTimescale,mediaTimescale,elst};
  }

  // Samples to drop from the start of the stream: the edit list's media_time when present, else the
  // 1024-sample AAC priming frame for mp4a, else none (FLAC has no priming).
  function primingFor(timing,codecs){
    const isAac=/^mp4a/i.test(String(codecs||""));
    const signaled=timing&&timing.elst?Math.max(0,timing.elst.mediaTime||0):0;
    // ffmpeg's fMP4 re-encodes carry an edit list with media_time 0 although the AAC encoder delay is in the data.
    if(signaled>0)return signaled;
    return isAac?AAC_PRIMING_SAMPLES:0;
  }

  // Exact duration: the edit list (encoder padding already removed), else the caller's known duration,
  // else the playlist sum (rounded EXTINF, last resort).
  function exactDuration(timing,itemDuration,listDuration){
    const e=timing&&timing.elst&&timing.elst.segmentSeconds;
    if(e>0)return {seconds:e,source:"elst"};
    if(Number(itemDuration)>0)return {seconds:Number(itemDuration),source:"item"};
    return {seconds:listDuration,source:"extinf"};
  }

  // Song placed at absolute feed time `offset` (seconds from the MediaSource base).
  // The stream's first real sample is media sample `priming`; shifting by -priming/rate puts it on `offset`.
  // The window keeps [offset, offset+duration): priming before it and padding after it are dropped.
  // sameCodec=false (a codec switch at the join) keeps the old window start: only same-codec joins keep the
  // priming-straddling frame (FLAC->AAC regressed when the window start moved).
  function songTiming(offset,durationSec,primingSamples,rate,sameCodec){
    if(!(durationSec>0))throw new Error("empty song");
    const r=rate>0?rate:48000;
    const keepPriming=offset>0&&sameCodec!==false;
    // Half a sample of slack on both edges: WebKit drops a whole coded frame whose start lands even a rounding
    // error before appendWindowStart (measured: one 4096-sample FLAC frame lost at the join), Chromium does not.
    const slack=0.5/r;
    return {
      timestampOffset:offset-Math.max(0,primingSamples||0)/r,
      appendWindowStart:Math.max(0,(keepPriming?offset-Math.max(0,primingSamples||0)/r:offset)-slack),
      appendWindowEnd:offset+durationSec+slack,
    };
  }

  // Total decoded ticks (media timescale) of the fragments in a segment: sum of trun sample durations,
  // using the tfhd default duration when a trun does not carry per-sample durations.
  function fragmentTicks(buf){
    const view=new DataView(buf);let total=0;
    for(const moof of readBoxes(view,0,view.byteLength).filter(b=>b.type==="moof")){
      for(const traf of readBoxes(view,moof.body,moof.end).filter(b=>b.type==="traf")){
        let def=0;const tfhd=child(view,traf,"tfhd");
        if(tfhd){const fl=view.getUint32(tfhd.body)&0xffffff;let p=tfhd.body+8;if(fl&0x1)p+=8;if(fl&0x2)p+=4;if(fl&0x8)def=view.getUint32(p);}
        for(const trun of readBoxes(view,traf.body,traf.end).filter(b=>b.type==="trun")){
          const fl=view.getUint32(trun.body)&0xffffff;const n=view.getUint32(trun.body+4);let p=trun.body+8;
          if(fl&0x1)p+=4;if(fl&0x4)p+=4;
          for(let i=0;i<n;i++){
            let d=def;
            if(fl&0x100){d=view.getUint32(p);p+=4;}
            if(fl&0x200)p+=4;if(fl&0x400)p+=4;if(fl&0x800)p+=4;
            total+=d;
          }
        }
      }
    }
    return total;
  }

  // baseMediaDecodeTime (tfdt) of a segment's first fragment, in media timescale ticks; null when missing.
  function fragmentStartTicks(buf){
    try{
      const view=new DataView(buf);
      const moof=readBoxes(view,0,view.byteLength).find(b=>b.type==="moof");if(!moof)return null;
      const traf=child(view,moof,"traf"),tfdt=traf&&child(view,traf,"tfdt");if(!tfdt)return null;
      return view.getUint8(tfdt.body)===1?Number(view.getBigUint64(tfdt.body+4)):view.getUint32(tfdt.body+4);
    }catch(e){return null;}
  }
  // Where a decoded piece sits in its song (seconds). The decode covered stream ticks [prevStart|curStart, curEnd);
  // decoders that return less audio than that dropped it at the start (Apple's AAC decoder: 2112 samples), so
  // the buffer's first sample is at curEnd - decodedSec. Joins between pieces sit `edge` seconds before the
  // segment boundary: inside the overlap the next piece decoded, away from decoder and resampler edges.
  function pieceSpan(o){
    const ts=o.ts>0?o.ts:48000,prime=Math.max(0,o.priming||0)/ts;
    const curStart=o.curStart/ts,curEnd=(o.curStart+o.curTicks)/ts;
    const spanStart=(o.prevStart!=null?o.prevStart:o.curStart)/ts;
    const bufStream0=o.decodedSec<=curEnd-spanStart?curEnd-o.decodedSec:spanStart;
    const bufSong0=bufStream0-prime;
    let a=o.first?0:curStart-prime-(o.prevStart!=null?o.edge:0);
    let b=o.last?o.durationSec:curEnd-prime-o.edge;
    a=Math.max(a,bufSong0,0);
    b=Math.min(b,o.durationSec,bufSong0+o.decodedSec);
    return {bufSong0,a,b};
  }
  // End of the contiguous run of pieces from x (abs seconds). Holes up to `tol` count as covered (an AAC song
  // start, where the decoder dropped a few ms that no piece can supply).
  function coveredEnd(pieces,x,tol){
    const t=tol==null?0.05:tol;
    const list=pieces.slice().sort((p,q)=>p.A-q.A);
    for(const p of list){if(p.B<=x)continue;if(p.A<=x+t)x=p.B;else break;}
    return x;
  }

  // ---------------------------------------------------------------- playback
  // Songs stream in: playlists and init are fetched up front, media segments only while they are within
  // AHEAD_SECONDS of the play position (a 24/192 FLAC track is ~250 MB, too much to load whole).
  // Song N+1 is placed at the exact end of song N: from the source's sample count when the server knows it
  // (lossless sources), else the edit list, else the fragments' own sample counts.
  const AHEAD_SECONDS=30;
  const BRIDGE_PAUSE_DELAY_MS=500;
  const state={session:null,listeners:new Map(),tick:null,el:null,chain:null,volume:1,level:1,unlocked:false,bw:0,
    waBroken:false,bridge:null,rate:1};
  // Speed estimate (bits/s) from downloads big enough to measure (small ones are mostly latency). The time is
  // from the response headers to the last byte plus one round trip, so the server preparing a piece (ffmpeg)
  // never reads as a slow network. A slower sample pulls harder than a faster one pushes.
  // A transfer shorter than one round trip is limited by latency, not speed (an AAC 128 piece is ~64 KB: on a
  // 120 ms link it read as 3.9 Mb/s on a far faster network, so Blew stepped to AAC 256 before FLAC, m16350).
  // Such a sample only says "at least this fast": it never lowers the estimate, and when it is all there is,
  // stepping up waits for a proper speed test (asked for at once) instead of settling on a middle level.
  function noteThroughput(bytes,ms,probe){
    if(!(bytes>=32000)||!(ms>=0))return;
    const sample=bytes*8/((Math.max(1,ms)+(state.rtt||0))/1000);
    const old=currentBw();
    const bound=!probe&&state.rtt>0&&ms<state.rtt;
    if(bound){
      if(old>0&&sample<=old)return;
      if(!(old>0)){state.bwBound=true;state.bwBoundAt=Date.now();state.probeWanted=true;netWatch(0);}
    }else if(state.bwBound){
      // The estimate so far was only a lower bound: a real measurement above it replaces it outright.
      state.bwBound=false;
      if(sample>old){state.bw=sample;state.bwAt=Date.now();return;}
    }
    state.bw=!(old>0)?sample:sample<old?old*0.4+sample*0.6:old*0.7+sample*0.3;
    state.bwAt=Date.now();
  }
  const BOUND_HOLD_MS=8000;
  function upHeld(){return !!(state.bwBound&&Date.now()-(state.bwBoundAt||0)<BOUND_HOLD_MS);}
  // A download that failed or timed out (no HTTP status: the network, not the server) halves the estimate.
  function noteFailure(){
    state.fails=(state.fails||0)+1;
    const old=currentBw();
    state.bw=old>0?old*0.5:ABR_START_BANDWIDTH;state.bwAt=Date.now();
  }
  // Playback ran out of data: the estimate was too high. Cap it below the playing level and hold off stepping up.
  function noteStall(rec){
    state.stallAt=Date.now();state.stalls=(state.stalls||0)+1;
    const lb=rec&&rec.levels&&rec.levels[rec.level]?bwOf(rec.levels[rec.level]):0;
    const old=currentBw();
    if(lb>0){state.bw=Math.min(old>0?old:lb,lb*0.8);state.bwAt=Date.now();}
    logLine("net stall level="+(rec&&rec.variant)+" "+netSummary());
  }
  function currentBw(){return state.bw>0&&Date.now()-(state.bwAt||0)<ABR_STALE_MS?state.bw:0;}
  function recentStall(){return Date.now()-(state.stallAt||0)<ABR_STALL_HOLD_MS;}
  function netSummary(){
    return "bw="+Math.round(currentBw()/1000)+"k rtt="+Math.round(state.rtt||0)+"ms stalls="+(state.stalls||0)+" fails="+(state.fails||0);
  }
  function emit(name){for(const fn of state.listeners.get(name)||[]){try{fn({type:name,target:media});}catch(e){}}}
  function ensureEl(){
    if(!state.el){
      const el=new root.Audio();el.preload="auto";
      try{el.playsInline=true;if(el.setAttribute)el.setAttribute("playsinline","");}catch(e){}
      // ManagedMediaSource (iOS) only attaches when remote playback is off.
      try{el.disableRemotePlayback=true;}catch(e){}
      state.el=el;
    }
    return state.el;
  }
  // input (delay) -> analyser -> gain -> destination (or the iOS bridge). Sources: decoded pieces, or the element.
  // Volume uses the gain: iOS ignores element.volume.
  function ensureChain(){
    if(state.chain!==null)return state.chain;
    const C=root.AudioContext||root.webkitAudioContext;
    if(!C){state.chain=false;return false;}
    try{
      const ctx=new C();
      const analyser=ctx.createAnalyser();analyser.fftSize=256;analyser.smoothingTimeConstant=0.62;
      const gain=ctx.createGain();
      const delay=typeof ctx.createDelay==="function"?ctx.createDelay(2):null;   // tape varispeed (playback-transport.js)
      if(delay)delay.connect(analyser);
      analyser.connect(gain);gain.connect(ctx.destination);
      state.chain={ctx,src:null,analyser,gain,delay,input:delay||analyser,outTo:ctx.destination};
      // iOS interrupts or suspends the context (lock, calls, other audio): resume while a decoded session plays.
      if(ctx.addEventListener)ctx.addEventListener("statechange",()=>{
        const s=state.session;
        if(s&&s.wa&&s.want&&(ctx.state==="interrupted"||ctx.state==="suspended")){try{const p=ctx.resume();if(p&&p.catch)p.catch(()=>{});}catch(e){}}
      });
    }catch(e){state.chain=false;}
    applyGain();
    return state.chain;
  }
  // The element output (fallback) feeds the chain once; from then on WebKit routes the element through it.
  function ensureElSource(){
    const c=ensureChain();
    if(!c||c.src)return c;
    try{c.src=c.ctx.createMediaElementSource(ensureEl());c.src.connect(c.input);}catch(e){}
    return c;
  }
  function waCapable(){
    const C=root.AudioContext||root.webkitAudioContext;
    return !!(C&&root.fetch&&C.prototype&&typeof C.prototype.decodeAudioData==="function");
  }
  // localStorage debripod_audio_output=element forces the MediaSource element output (for comparison).
  function forcedElement(){try{return !!(root.localStorage&&root.localStorage.getItem("debripod_audio_output")==="element");}catch(e){return false;}}
  function useWa(){return !state.waBroken&&waCapable()&&!forcedElement();}
  function isIos(){
    try{const n=root.navigator||{};return /iPad|iPhone|iPod/.test(String(n.userAgent||""))||(n.platform==="MacIntel"&&Number(n.maxTouchPoints||0)>1);}catch(e){return false;}
  }
  // iOS: the chain's output plays through a hidden <audio> element (a MediaStream). That keeps playback going
  // with the screen locked and gives the lock screen a playing element, as the old decoded engine did.
  function ensureBridge(){
    if(state.bridge)return state.bridge;
    const c=ensureChain(),doc=root.document;
    if(!c||!isIos()||typeof c.ctx.createMediaStreamDestination!=="function"||!doc||typeof doc.createElement!=="function")return null;
    try{
      const dest=c.ctx.createMediaStreamDestination();
      const el=doc.createElement("audio");
      el.autoplay=true;el.playsInline=true;el.controls=false;
      try{el.setAttribute("playsinline","");el.setAttribute("aria-hidden","true");el.style.display="none";}catch(e){}
      el.srcObject=dest.stream;
      (doc.body||doc.documentElement).appendChild(el);
      state.bridge={el,dest};
    }catch(e){state.bridge=null;}
    return state.bridge;
  }
  function routeOut(toBridge){
    const c=state.chain,b=state.bridge;if(!c)return;
    const target=toBridge&&b?b.dest:c.ctx.destination;
    if(c.outTo===target)return;
    try{c.gain.disconnect();}catch(e){}
    try{c.gain.connect(target);c.outTo=target;}catch(e){try{c.gain.connect(c.ctx.destination);c.outTo=c.ctx.destination;}catch(_e){}}
  }
  function playBridge(){
    cancelBridgePause();
    const b=ensureBridge();if(!b)return;
    routeOut(true);
    // A play() cut short by a pause rejects with AbortError: that is not a broken bridge, keep the route.
    try{const p=b.el.play();if(p&&p.catch)p.catch(err=>{if(!(err&&err.name==="AbortError"))routeOut(false);});}catch(e){routeOut(false);}
  }
  function cancelBridgePause(){if(state.bridgePause){clearTimeout(state.bridgePause);state.bridgePause=null;}}
  function pauseBridge(){cancelBridgePause();try{if(state.bridge)state.bridge.el.pause();}catch(e){}}
  // iOS: the bridge element buffers a moment of the stream. Paused right away, that buffer (the faded tail of
  // the tape slowdown) can play again as a short quiet blip. Let silence flow through it first, then pause.
  function pauseBridgeLater(){
    cancelBridgePause();
    if(!state.bridge)return;
    state.bridgePause=setTimeout(()=>{state.bridgePause=null;const s=state.session;if(!s||!s.want)pauseBridge();},BRIDGE_PAUSE_DELAY_MS);
  }
  // Called from supported(), which runs inside the user's gesture: create and start the context and bridge then.
  function unlockWa(){
    const c=ensureChain();if(!c)return;
    try{if(c.ctx.state!=="running"&&typeof c.ctx.resume==="function"){const p=c.ctx.resume();if(p&&p.catch)p.catch(()=>{});}}catch(e){}
    playBridge();
    // Unlocked, not playing: without a song that wants sound the bridge must not keep running. A playing hidden
    // element keeps the iPhone's media controls (and the app) alive after a video, and takes audio back from
    // other apps. startDecoded cancels this pause when a song starts right away.
    pauseBridgeLater();
  }
  // True while the element plays well into a song but Web Audio reads exact silence: WebKit is sending the
  // MediaSource audio straight to the output, so the gain node can't change the level. Cleared by any signal.
  function graphBypassed(){
    const c=state.chain,el=state.el,s=state.session;
    if(s&&s.wa)return false;
    if(!c||!c.src||!el||c.ctx.state!=="running"||el.paused||!(Number(el.currentTime)>1.5))return !!state.bypass;
    try{state.bypass=getRms()===0;}catch(e){}
    return !!state.bypass;
  }
  function applyGain(){
    const v=Math.max(0,Math.min(1,state.volume*state.level));
    const c=state.chain;
    // iOS ignores element.volume, so the bypass path would leave a silent stretch at full volume there: gain only.
    const ios=(()=>{try{const n=root.navigator||{};return /iPad|iPhone|iPod/.test(String(n.userAgent||""))||(n.platform==="MacIntel"&&Number(n.maxTouchPoints||0)>1);}catch(e){return false;}})();
    if(c&&!ios&&graphBypassed()){try{c.gain.gain.value=1;}catch(e){}try{if(state.el)state.el.volume=v;}catch(e){}}
    else if(c){try{c.gain.gain.value=v;}catch(e){}try{if(state.el)state.el.volume=1;}catch(e){}}
    else if(state.el){try{state.el.volume=v;}catch(e){}}
  }
  function resumeContext(){
    const ses=state.session;
    if(ses?ses.wa:useWa()){
      const c=ensureChain();if(!c)return Promise.resolve(false);
      if(ses&&ses.want)playBridge();
      try{if(c.ctx.state!=="running"&&typeof c.ctx.resume==="function")return Promise.resolve(c.ctx.resume()).then(()=>true,()=>false);}
      catch(e){return Promise.resolve(false);}
      return Promise.resolve(true);
    }
    const el=ensureEl();
    // Called inside a user gesture: lets iOS start this element later from script.
    if(!state.unlocked&&!state.session){state.unlocked=true;try{const p=el.play();if(p&&p.catch)p.catch(()=>{});el.pause();}catch(e){}}
    const c=ensureElSource();
    if(!c)return Promise.resolve(true);
    try{
      if(c.ctx.state!=="running"&&typeof c.ctx.resume==="function")return Promise.resolve(c.ctx.resume()).then(()=>true,()=>false);
    }catch(e){return Promise.resolve(false);}
    return Promise.resolve(true);
  }
  // One line to the server log (tape source; also in debripod.log).
  function logLine(message){
    try{const D=root.DebriPod||{},c=D.apiClient;if(!c||!c.apiPost)return;
      const p=c.apiPost("/api/logs/client",{events:[{level:"info",source:"tape",message:String(message).slice(0,290)}]},{networkOnly:true,skipMirror:true});
      if(p&&p.catch)p.catch(()=>{});}catch(e){}
  }
  function isCurrent(s){return state.session===s;}
  function feedAbs(s){return s.wa?clockAbs(s):s.base+s.el.currentTime;}
  function keyFor(item){return String(item&&item.root&&item.root.id||"")+"\u0000"+String(item&&item.rel||"");}

  // Every request (headers and body) gives up after FETCH_TIMEOUT_MS. On a weak signal a request could hang
  // without ever failing, and since each segment has one shared download, every retry waited on that same
  // request: playback stopped for good at a segment boundary (the 4 s / 12 s stalls).
  const FETCH_TIMEOUT_MS=20000;
  async function withTimeout(signal,run){
    const AC=root.AbortController,st=root.setTimeout,ct=root.clearTimeout;
    if(typeof AC!=="function"||typeof st!=="function")return run(signal);
    const ac=new AC();
    const onAbort=()=>{try{ac.abort();}catch(e){}};
    if(signal){if(signal.aborted)onAbort();else if(signal.addEventListener)signal.addEventListener("abort",onAbort);}
    const timer=st(onAbort,FETCH_TIMEOUT_MS);
    try{return await run(ac.signal);}
    finally{try{ct(timer);}catch(e){}try{if(signal&&signal.removeEventListener)signal.removeEventListener("abort",onAbort);}catch(e){}}
  }
  function httpError(r,url){const e=new Error("request failed ("+r.status+"): "+url);e.status=r.status;return e;}
  async function fetchBytes(url,signal,timing){
    return withTimeout(signal,async sig=>{
      const r=await root.fetch(url,sig?{signal:sig}:undefined);
      if(!r.ok)throw httpError(r,url);
      if(timing)timing.headersAt=Date.now();
      return r.arrayBuffer();
    });
  }
  function cacheKey(rec){return keyFor(rec.item)+"|"+rec.variant;}
  function cacheFor(rec){
    const k=cacheKey(rec);let c=segCache.get(k);
    if(!c){c={key:k,bufs:new Map(),inflight:new Map(),bytes:0,used:0};segCache.set(k,c);}
    c.used=Date.now();return c;
  }
  function cacheTotal(){let t=0;for(const c of segCache.values())t+=c.bytes;return t;}
  function cacheRoom(){return cacheTotal()<CACHE_BUDGET*0.95;}
  function protectedKeys(){
    const s=state.session,out=new Set();
    if(s)for(const r of [s.cur,s.next])if(r)out.add(cacheKey(r));
    return out;
  }
  // Over budget: drop whole tracks other than the current and next (least recently used first), then the
  // current track's segments furthest behind the play position. Trims to 90% so filling doesn't thrash.
  function trimCache(){
    let total=cacheTotal();
    const goal=CACHE_BUDGET*0.9;
    if(total<=CACHE_BUDGET)return;
    const keep=protectedKeys();
    const others=[...segCache.values()].filter(c=>!keep.has(c.key)&&!c.inflight.size).sort((a,b)=>a.used-b.used);
    for(const c of others){if(total<=goal)break;total-=c.bytes;segCache.delete(c.key);}
    const s=state.session;
    if(total<=goal||!s||!s.cur)return;
    const c=segCache.get(cacheKey(s.cur));if(!c)return;
    const here=segmentAt(s.cur,Math.max(0,feedAbs(s)-s.cur.startAbs));
    for(const i of [...c.bufs.keys()].filter(i=>i<here-2).sort((a,b)=>a-b)){
      if(total<=goal)break;
      const b=c.bufs.get(i);c.bufs.delete(i);c.bytes-=b.byteLength;total-=b.byteLength;
    }
  }
  // One download per segment however many callers want it (player, background fill, next-track prefetch).
  function segmentBytes(rec,idx){
    const c=cacheFor(rec);
    const have=c.bufs.get(idx);if(have)return Promise.resolve(have);
    let p=c.inflight.get(idx);
    if(!p){
      const t0=Date.now(),timing={};
      p=fetchBytes(rec.segments[idx].url,undefined,timing).then(buf=>{
        c.inflight.delete(idx);
        noteThroughput(buf.byteLength,Date.now()-(timing.headersAt||t0));
        if(!c.bufs.has(idx)&&segCache.get(c.key)===c){c.bufs.set(idx,buf);c.bytes+=buf.byteLength;trimCache();}
        return buf;
      },e=>{
        c.inflight.delete(idx);
        // 404: the server no longer knows this stream (restarted, or the session was dropped); the old URLs
        // will never work again, so the next pump asks for a fresh plan instead of retrying them forever.
        if(e&&(e.status===404||e.status===410||e.status===403))rec.needsReplan=true;
        if(!(e&&e.status))noteFailure();
        throw e;
      });
      c.inflight.set(idx,p);
    }
    return p;
  }
  function prefetchStart(plan){
    for(let i=0;i<Math.min(NEXT_PREFETCH_SEGMENTS,plan.segments.length);i++)segmentBytes(plan,i).catch(()=>{});
  }
  // What the background fill downloads next: the current track from the play position to its end, then the
  // next track's first segments, then the current track before the play position.
  function nextFillJob(s){
    const rec=s.cur;if(!rec)return null;
    const c=cacheFor(rec),n=rec.segments.length;
    const here=s.anchor!=null?s.anchor-rec.startAbs:feedAbs(s)-rec.startAbs;
    const from=segmentAt(rec,Math.max(0,here));
    for(let i=from;i<n;i++)if(!c.bufs.has(i)){
      if(!cacheRoom())trimCache();
      return cacheRoom()?{rec,idx:i}:null;
    }
    if(!cacheRoom())return null;
    if(s.next&&!s.next.rebuild){
      const cn=cacheFor(s.next);
      for(let i=0;i<Math.min(NEXT_PREFETCH_SEGMENTS,s.next.segments.length);i++)if(!cn.bufs.has(i))return {rec:s.next,idx:i};
    }
    for(let i=0;i<from;i++)if(!c.bufs.has(i))return {rec,idx:i};
    return null;
  }
  async function fill(s){
    for(;;){
      if(!isCurrent(s))return;
      const job=nextFillJob(s);if(!job)return;
      try{await segmentBytes(job.rec,job.idx);}catch(e){s.fillRetryAt=Date.now()+2000;return;}
    }
  }
  async function fetchText(url,signal){
    return withTimeout(signal,async sig=>{
      const r=await root.fetch(url,sig?{signal:sig}:undefined);
      if(!r.ok)throw httpError(r,url);
      return r.text();
    });
  }

  // One song's plan: master -> variant -> media playlist -> init. Segments are fetched later, as needed.
  async function loadPlan(item,signal){
    const q="root_id="+encodeURIComponent(item.root.id)+"&rel="+encodeURIComponent(item.rel);
    const info=await root.fetch("/api/playback/hls_source?"+q,signal?{signal}:undefined);
    if(!info.ok)throw new Error("hls_source failed");
    const plan=await info.json();
    if(!plan||!plan.hls||!plan.url)throw new Error("no HLS plan for item");
    const master=parseMaster(await fetchText(plan.url,signal),plan.url);
    // Without MediaSource (decoded output only) every level is tried; a level Web Audio can't decode falls back.
    const levels=master.filter(v=>MSClass()?isTypeSupported(mimeFor(v.codecs)):true);
    if(!levels.length)throw new Error("no variant playable by this browser");
    const level=pickLevel(levels,currentBw(),null,0,recentStall(),upHeld());
    const variant=levels[level];
    const list=parseMedia(await fetchText(variant.url,signal),variant.url);
    if(!list.init||!list.segments.length)throw new Error("empty media playlist");
    const initBuf=await fetchBytes(list.init,signal);
    const timing=parseTiming(initBuf)||{};
    const rate=timing.mediaTimescale||48000;
    const primingSamples=primingFor(timing,variant.codecs);
    const exact=Number(plan.samples)>0&&Number(plan.sample_rate)>0;
    const dur=exact?{seconds:Number(plan.samples)/Number(plan.sample_rate),source:"samples"}:exactDuration(timing,item.duration,list.duration);
    let t=0;
    const segments=list.segments.map(seg=>{const out={url:seg.url,start:t,duration:seg.duration};t+=seg.duration;return out;});
    const out={__feedPlan:true,item,mime:mimeFor(variant.codecs),codecs:variant.codecs,variant:variant.name,rate,primingSamples,
      durationSec:dur.seconds,durationSource:dur.source,exact,initBuf,segments,levels,level};
    prefetchStart(out);
    return out;
  }
  // Move a song's not-yet-fetched segments to another quality level. All levels share the server's segment
  // grid, so only URLs, init, codec timing and MIME change; the new init is appended before its next segment.
  async function switchLevel(s,rec,index){
    const v=rec.levels[index];
    const mime=mimeFor(v.codecs);
    if(!s.wa&&mime!==s.mime&&!(s.sb&&s.sb.changeType))return false;
    const list=parseMedia(await fetchText(v.url,s.abort.signal),v.url);
    if(!list.init||list.segments.length!==rec.segments.length)return false;
    const initBuf=await fetchBytes(list.init,s.abort.signal);
    if(!isCurrent(s))return false;
    const timing=parseTiming(initBuf)||{};
    list.segments.forEach((seg,i)=>{rec.segments[i].url=seg.url;});
    rec.initBuf=initBuf;rec.mime=mime;rec.codecs=v.codecs;rec.variant=v.name;rec.level=index;
    rec.rate=timing.mediaTimescale||rec.rate;rec.primingSamples=primingFor(timing,v.codecs);
    rec.held=null;rec.bps=0;
    if(!rec.exact)rec.tickNext=-1;   // fragment sample counts would mix timescales
    if(s.lastInit===rec)s.lastInit=null;
    logLine("net level "+v.name+" at piece "+rec.nextSeg+" "+netSummary());
    return true;
  }
  // Fresh master and media playlists for a song whose segment URLs stopped working (HTTP 404). The server
  // rebuilds its session from the master request; the song keeps its level and its cached segments.
  async function replan(s,rec){
    let fresh=null;
    try{fresh=await loadPlan(rec.item,s.abort.signal);}catch(e){return false;}
    if(!isCurrent(s)||!fresh||fresh.segments.length!==rec.segments.length)return false;
    rec.levels=fresh.levels;
    let index=fresh.levels.findIndex(l=>l.name===rec.variant);
    if(index<0)index=fresh.level;
    try{return await switchLevel(s,rec,index);}catch(e){return false;}
  }
  function record(song,startAbs){
    return Object.assign({},song,{startAbs,nextSeg:0,complete:false,rebuild:false,placed:false,sameCodec:true,tickNext:0,ticks:0});
  }

  function attach(el,ms){
    if(root.ManagedMediaSource&&ms instanceof root.ManagedMediaSource){el.srcObject=ms;return null;}
    const url=root.URL.createObjectURL(ms);el.src=url;return url;
  }
  function detach(el,url){
    try{el.pause();el.removeAttribute("src");el.srcObject=null;el.load();}catch(e){}
    if(url){try{root.URL.revokeObjectURL(url);}catch(e){}}
  }
  function waitOpen(ms){
    if(ms.readyState==="open")return Promise.resolve();
    return new Promise(res=>ms.addEventListener("sourceopen",()=>res(),{once:true}));
  }
  const delay=ms=>new Promise(res=>setTimeout(res,ms));

  // Serialize SourceBuffer work. run(sb) returns true when it started an update (append/remove).
  function sbOp(s,run){
    const p=s.chain.then(()=>new Promise((resolve,reject)=>{
      const sb=s.sb;
      if(!sb){reject(new Error("no SourceBuffer"));return;}
      const cleanup=()=>{sb.removeEventListener("updateend",ok);sb.removeEventListener("error",bad);};
      const ok=()=>{cleanup();resolve();};
      const bad=()=>{cleanup();reject(new Error("SourceBuffer error"));};
      sb.addEventListener("updateend",ok);sb.addEventListener("error",bad);
      let busy=false;
      try{busy=run(sb);}catch(e){cleanup();reject(e);return;}
      if(!busy){cleanup();resolve();}
    }));
    s.chain=p.catch(()=>{});
    return p;
  }

  function setWindow(sb,win){
    if(!win)return;
    // Widen first so the new start is never above the old end (or the new end below the old start).
    sb.appendWindowEnd=Infinity;
    sb.appendWindowStart=win.appendWindowStart;
    sb.appendWindowEnd=win.appendWindowEnd;
    sb.timestampOffset=win.timestampOffset;
  }
  function songWindow(s,rec){return songTiming(rec.startAbs-s.base,rec.durationSec,rec.primingSamples,rec.rate,rec.sameCodec);}
  // Whether [a,b) (SourceBuffer time) is buffered, with a small tolerance at both ends.
  function rangeBuffered(s,a,b){
    try{
      const r=s.sb&&s.sb.buffered;if(!r)return false;
      for(let i=0;i<r.length;i++)if(r.start(i)<=a+0.05&&r.end(i)>=Math.max(a,b-0.05))return true;
    }catch(e){}
    return false;
  }
  function bufferedEnd(s,at){
    if(s.wa)return coveredEnd(s.pieces,at);
    try{const r=s.sb&&s.sb.buffered;if(r)for(let i=0;i<r.length;i++)if(r.start(i)<=at+0.05&&r.end(i)>=at)return r.end(i);}catch(e){}
    return at;
  }
  function segmentAt(rec,t){let k=0;for(let i=0;i<rec.segments.length;i++)if(rec.segments[i].start<=t+1e-6)k=i;return k;}
  function aheadSeconds(s){return Math.min(AHEAD_SECONDS,(s&&s.aheadCap)||AHEAD_SECONDS);}
  function behindSeconds(rec){
    const bps=rec&&rec.bps;
    return bps>0?Math.max(5,Math.min(KEEP_BEHIND_SECONDS,KEEP_BEHIND_BYTES/bps)):KEEP_BEHIND_SECONDS;
  }
  function trimBehind(s,force){
    if(!s||!s.sb||!s.cur)return Promise.resolve();
    const now=feedAbs(s)-s.base;
    const from=force?now-5:now-behindSeconds(s.cur);
    if(!(from>0))return Promise.resolve();
    let start=0;
    try{if(s.sb.buffered.length)start=s.sb.buffered.start(0);}catch(e){}
    if(from<=start+0.001)return Promise.resolve();
    return sbOp(s,sb=>{sb.remove(start,from);return true;}).catch(()=>{});
  }
  async function appendOne(s,buf,win){
    try{await sbOp(s,sb=>{setWindow(sb,win);sb.appendBuffer(buf);return true;});}
    catch(e){
      if(e&&e.name==="QuotaExceededError"){
        await trimBehind(s,true);
        await sbOp(s,sb=>{setWindow(sb,win);sb.appendBuffer(buf);return true;});
      }else throw e;
    }
  }

  // The song whose bytes go in next: the current one until all its segments are in, then the queued one.
  function pending(s){
    if(s.cur&&!s.cur.complete)return s.cur;
    if(s.next&&!s.next.rebuild&&!s.next.complete)return s.next;
    return null;
  }
  function kick(s){
    if(!isCurrent(s))return;
    if(s.pumping){s.again=true;return;}
    s.pumping=pump(s).then(()=>{s.failures=0;},()=>{s.failures=(s.failures||0)+1;s.retryAt=Date.now()+Math.min(8000,500*s.failures);})
      .then(()=>{s.pumping=null;if(s.again&&isCurrent(s)){s.again=false;kick(s);}});
  }
  async function pump(s){
    if(s.wa)return pumpDecoded(s);
    for(;;){
      s.again=false;
      if(!isCurrent(s)||!s.sb||s.rebuilding)return;
      const rec=pending(s);
      if(!rec)return;
      if(rec.nextSeg>=rec.segments.length){rec.complete=true;continue;}
      if(rec.needsReplan){rec.needsReplan=false;if(!(await replan(s,rec)))throw new Error("replan failed");continue;}
      const seg=rec.segments[rec.nextSeg];
      const playAbs=s.anchor!=null?s.anchor:feedAbs(s);
      if(rec.placed&&rec.startAbs+seg.start-playAbs>aheadSeconds(s))return;   // far enough ahead; the ticker calls again
      if(rec.placed){
        const a=rec.startAbs-s.base+seg.start,b=a+Math.min(seg.duration,Math.max(0,rec.durationSec-seg.start));
        if(rangeBuffered(s,a,b)){rec.nextSeg++;continue;}
      }
      if(rec.levels&&rec.levels.length>1&&!(rec.held&&rec.held.idx===rec.nextSeg)&&rec.placed){
        const want=pickLevel(rec.levels,currentBw(),rec.level,rec.startAbs+seg.start-playAbs,recentStall(),upHeld());
        if(want!==rec.level&&!switchBlocked(rec)){
          let ok=false;try{ok=await switchLevel(s,rec,want);}catch(e){}
          if(!ok)rec.switchFailedAt=Date.now();
          continue;
        }
      }
      const idx=rec.nextSeg;
      // A segment the full buffer turned away is kept and appended once there is room, never fetched again.
      const held=rec.held&&rec.held.idx===idx?rec.held.buf:null;
      const buf=held||await segmentBytes(rec,idx);
      rec.held=null;
      if(!held&&seg.duration>0){const bps=buf.byteLength/seg.duration;rec.bps=rec.bps?rec.bps*0.7+bps*0.3:bps;}
      if(!isCurrent(s)||pending(s)!==rec||rec.nextSeg!==idx)continue;
      if(s.lastInit!==rec){
        if(rec.mime!==s.mime){
          try{
            if(!s.sb.changeType)throw new Error("changeType unsupported");
            await sbOp(s,sb=>{sb.changeType(rec.mime);return false;});s.mime=rec.mime;
          }catch(e){if(rec===s.next){rec.rebuild=true;continue;}throw e;}
        }
        if(!rec.placed&&rec===s.next){rec.startAbs=s.cur.startAbs+s.cur.durationSec;rec.sameCodec=rec.mime===s.cur.mime;}
        await appendOne(s,rec.initBuf,songWindow(s,rec));
        if(!isCurrent(s))return;
        s.lastInit=rec;rec.placed=true;
      }
      if(idx===rec.tickNext){
        rec.ticks+=fragmentTicks(buf);rec.tickNext++;
        // No exact length from the server: the fragments' sample count minus priming, known with the last one.
        if(!rec.exact&&rec.tickNext===rec.segments.length){
          const samples=rec.ticks-rec.primingSamples;
          if(samples>0)rec.durationSec=samples/rec.rate;
        }
      }
      try{await appendOne(s,buf,songWindow(s,rec));}
      catch(e){
        if(!(e&&e.name==="QuotaExceededError"))throw e;
        // The browser's buffer is full even after trimming behind: hold the segment, look less far ahead, and
        // let playback free room. No failure count, so no growing backoff and no refetch.
        rec.held={idx,buf};
        s.aheadCap=Math.max(MIN_AHEAD_SECONDS,Math.min(s.aheadCap||AHEAD_SECONDS,rec.startAbs+seg.start-playAbs-2));
        return;
      }
      if(rec.nextSeg===idx)rec.nextSeg=idx+1;
    }
  }

  async function rebuildInto(s,rec){
    // Codec change the browser cannot switch in place: a new MediaSource at the boundary (a short gap).
    const oldUrl=s.url;
    const ms=new (MSClass())();
    s.ms=ms;s.url=attach(s.el,ms);
    if(oldUrl){try{root.URL.revokeObjectURL(oldUrl);}catch(e){}}
    s.base=rec.startAbs;s.chain=Promise.resolve();s.sb=null;s.lastInit=null;s.eos=false;
    await waitOpen(ms);
    if(!isCurrent(s))return;
    s.sb=ms.addSourceBuffer(rec.mime);s.mime=rec.mime;
    rec.rebuild=false;rec.placed=false;rec.nextSeg=0;rec.complete=false;rec.sameCodec=false;
    s.rebuilding=null;
    kick(s);
    const at=0;
    for(let i=0;i<400&&isCurrent(s)&&!rangeBuffered(s,at,at+0.2);i++)await delay(25);
    try{await s.el.play();}catch(e){}
  }
  function promote(s){
    const finished={item:s.cur.item,duration:s.cur.durationSec};
    const next=s.next;s.next=null;s.cur=next;s.endedFired=false;s.eos=false;
    if(next.rebuild){s.gaps=(s.gaps||0)+1;s.rebuilding=rebuildInto(s,next).catch(()=>{s.rebuilding=null;});}
    try{if(s.onBoundary)s.onBoundary(next.item,finished);}catch(e){}
    emit("timeupdate");
  }

  function tick(s){
    if(!isCurrent(s)||!s.cur)return;
    if(s.wa){tickDecoded(s);return;}
    const now=feedAbs(s);
    const end=s.cur.startAbs+s.cur.durationSec;
    // Last song fully queued and nearly played out: end the MediaSource so the element reaches 'ended'.
    if(!s.next&&s.cur.complete&&!s.rebuilding&&!s.eos&&s.ms&&s.ms.readyState==="open"&&now>=end-0.2&&!s.pumping){
      s.eos=true;try{s.ms.endOfStream();}catch(e){}
    }
    if(s.next&&now>=end-BOUNDARY_EPSILON&&!s.rebuilding)promote(s);
    else if(!s.next&&now>=end-BOUNDARY_EPSILON&&!s.endedFired){
      s.endedFired=true;
      try{if(s.onEnded)s.onEnded(s.cur.item);}catch(e){}
    }
    // Data at the play position was evicted (ManagedMediaSource may do that): fetch it again.
    if(s.cur&&s.cur.placed&&!s.rebuilding&&!s.seeking){
      const at=now-s.base,pos=now-s.cur.startAbs;
      if(pos>=0&&pos<s.cur.durationSec-0.3&&!rangeBuffered(s,at,at+0.3)){
        const k=segmentAt(s.cur,pos);
        if(k<s.cur.nextSeg){s.cur.nextSeg=k;s.cur.complete=false;}
      }
    }
    trimBehind(s,false);
    if(Date.now()>=(s.retryAt||0))kick(s);
    if(!s.filling&&Date.now()>=(s.fillRetryAt||0))s.filling=fill(s).catch(()=>{}).then(()=>{s.filling=null;});
    emit("timeupdate");
  }
  function startTicker(s){
    stopTicker();
    state.tick=setInterval(()=>tick(s),TICK_MS);
  }
  function stopTicker(){if(state.tick){clearInterval(state.tick);state.tick=null;}}

  // ---------------------------------------------------------------- decoded output
  // Clock: while running, feed time = abs0 + (ctx.currentTime - ctx0). Paused or stalled: pausedAt.
  function clockAbs(s){
    const c=state.chain;
    if(!s.want||s.stalled||!c)return s.pausedAt;
    return s.abs0+Math.max(0,c.ctx.currentTime-s.ctx0);
  }
  function stopNodes(s){
    for(const p of s.pieces)if(p.node){p.node.onended=null;try{p.node.stop();}catch(e){}try{p.node.disconnect();}catch(e){}p.node=null;}
  }
  function removePieces(s,pred){
    s.pieces=s.pieces.filter(p=>{
      if(!pred(p))return true;
      if(p.node){p.node.onended=null;try{p.node.stop();}catch(e){}try{p.node.disconnect();}catch(e){}p.node=null;}
      return false;
    });
  }
  function schedulePiece(s,p){
    const c=state.chain;
    if(!c||p.node||!s.want||s.stalled||p.B<=s.abs0+1e-4)return;
    const now=c.ctx.currentTime;
    let at=s.ctx0+(p.A-s.abs0),skip=0;
    if(at<s.ctx0){skip=s.ctx0-at;at=s.ctx0;}
    if(at<now+0.002){skip+=now+0.002-at;at=now+0.002;}
    const len=p.B-p.A-skip;if(!(len>0.0005))return;
    try{
      const n=c.ctx.createBufferSource();n.buffer=p.buffer;n.connect(c.input);
      // Each finished piece wakes the feed: with the phone locked iOS throttles timers, but audio events still
      // arrive, so the next song is fetched, decoded and promoted without waiting for the page to be opened.
      n.onended=()=>{if(isCurrent(s)&&s.want)tick(s);};
      n.start(at,Math.max(0,p.A-p.bufAbs0+skip),len);p.node=n;
    }catch(e){}
  }
  // Start (or restart) the clock at pausedAt, 30 ms from now, and schedule every piece from there.
  function startClock(s){
    const c=state.chain;if(!c)return;
    s.stalled=false;s.abs0=s.pausedAt;s.ctx0=c.ctx.currentTime+0.03;
    for(const p of s.pieces)schedulePiece(s,p);
  }
  function hasPiece(s,rec,idx){return s.pieces.some(p=>p.rec===rec&&p.idx===idx);}
  function decodeBytes(ctx,bytes){
    return new Promise((res,rej)=>{try{const p=ctx.decodeAudioData(bytes,res,rej);if(p&&p.then)p.then(res,rej);}catch(e){rej(e);}});
  }
  function segTicks(rec,idx,buf){
    const ts=rec.rate,seg=rec.segments[idx];
    let start=Math.round(seg.start*ts);
    const tf=fragmentStartTicks(buf);
    if(tf!=null&&Math.abs(tf/ts-seg.start)<0.5)start=tf;
    let len=fragmentTicks(buf);if(!(len>0))len=Math.round(seg.duration*ts);
    return {start,len};
  }
  // Decode init + (previous segment) + segment. The previous segment primes the decoder (AAC frames overlap)
  // and keeps the resampler's edge away from the join. decodeAudioData detaches its input: always a copy.
  async function decodePiece(s,rec,idx,buf,prev){
    const c=state.chain;
    const parts=[rec.initBuf].concat(prev?[prev]:[],[buf]);
    const joined=new Uint8Array(parts.reduce((n,b)=>n+b.byteLength,0));
    let o=0;for(const b of parts){joined.set(new Uint8Array(b),o);o+=b.byteLength;}
    const audio=await decodeBytes(c.ctx,joined.buffer);
    const ts=rec.rate,cur=segTicks(rec,idx,buf);
    const prevStart=prev?segTicks(rec,idx-1,prev).start:null;
    const span=pieceSpan({ts,priming:rec.primingSamples,curStart:cur.start,curTicks:cur.len,prevStart,decodedSec:audio.duration,
      first:idx===0,last:idx===rec.segments.length-1,durationSec:rec.durationSec,edge:WA_EDGE_SAMPLES/ts});
    return {rec,idx,A:rec.startAbs+span.a,B:rec.startAbs+span.b,bufAbs0:rec.startAbs+span.bufSong0,buffer:audio,node:null};
  }
  // Decoding failed: element (MediaSource) output from here on, at the same place.
  function fallBack(s,why){
    if(!state.waBroken)logLine("decoded output failed, using element output: "+why);
    state.waBroken=true;
    s.waFailed=true;
    if(s.starting||!isCurrent(s)||!s.cur)return;
    const pos=Math.max(0,clockAbs(s)-s.cur.startAbs),wasPlaying=s.want;
    const next=s.next&&s.next.item;
    startElement(s.cur.item,null,next||null,null,Object.assign({},s.opts,{offset:pos})).then(ok=>{if(ok){emit("play");if(!wasPlaying)pause();}}).catch(()=>{});
  }
  async function pumpDecoded(s){
    for(;;){
      s.again=false;
      if(!isCurrent(s)||s.waFailed)return;
      const rec=pending(s);
      if(!rec)return;
      if(rec.nextSeg>=rec.segments.length){rec.complete=true;continue;}
      if(rec.needsReplan){rec.needsReplan=false;if(!(await replan(s,rec)))throw new Error("replan failed");continue;}
      if(rec===s.next&&!s.pieces.some(p=>p.rec===rec)){rec.startAbs=s.cur.startAbs+s.cur.durationSec;rec.placed=true;}
      const seg=rec.segments[rec.nextSeg];
      const playAbs=s.anchor!=null?s.anchor:clockAbs(s);
      if(rec.startAbs+seg.start-playAbs>waAhead(s))return;
      if(hasPiece(s,rec,rec.nextSeg)){rec.nextSeg++;continue;}
      if(rec.levels&&rec.levels.length>1&&rec.nextSeg>0){
        const want=pickLevel(rec.levels,currentBw(),rec.level,coveredEnd(s.pieces,playAbs)-playAbs,recentStall(),upHeld());
        if(want!==rec.level&&!switchBlocked(rec)){
          let ok=false;try{ok=await switchLevel(s,rec,want);}catch(e){}
          if(!ok)rec.switchFailedAt=Date.now();
          continue;
        }
      }
      const idx=rec.nextSeg;
      const buf=await segmentBytes(rec,idx);
      const prev=idx>0?await segmentBytes(rec,idx-1).catch(()=>null):null;
      if(seg.duration>0){const bps=buf.byteLength/seg.duration;rec.bps=rec.bps?rec.bps*0.7+bps*0.3:bps;}
      if(!isCurrent(s)||pending(s)!==rec||rec.nextSeg!==idx)continue;
      if(idx===rec.tickNext){
        rec.ticks+=fragmentTicks(buf);rec.tickNext++;
        if(!rec.exact&&rec.tickNext===rec.segments.length){
          const samples=rec.ticks-rec.primingSamples;
          if(samples>0)rec.durationSec=samples/rec.rate;
        }
      }
      let piece=null,err=null;
      try{piece=await decodePiece(s,rec,idx,buf,prev);}
      catch(e){err=e;if(prev){try{piece=await decodePiece(s,rec,idx,buf,null);err=null;}catch(e2){err=e2;}}}
      if(!isCurrent(s))return;
      if(err){fallBack(s,rec.codecs+" "+String(err&&(err.name||err.message)||err).slice(0,60));return;}
      if(rec.nextSeg!==idx||hasPiece(s,rec,idx))continue;
      alignToPrev(s.pieces,piece);
      if(piece.B>piece.A){s.pieces.push(piece);schedulePiece(s,piece);}
      rec.nextSeg=idx+1;
    }
  }
  // A piece starts exactly where the song's previous piece ends. Within one level the two already meet; across a
  // quality switch they don't (AAC ends 1024+2048 samples at 48 kHz before its boundary, FLAC starts 2048 at
  // 96 kHz before it), which left a 43 ms hole at the AAC 128 -> FLAC step ~4 s into each song (m16426), or a
  // 43 ms doubled overlap when stepping down. The piece's decoded buffer reaches back over the join.
  function alignToPrev(pieces,piece){
    const before=pieces.find(p=>p.rec===piece.rec&&p.idx===piece.idx-1);
    if(!before||!(Math.abs(before.B-piece.A)<0.25))return;
    const a=Math.max(before.B,piece.bufAbs0);
    if(a<piece.B)piece.A=a;
  }
  // Decoded audio kept ahead: more while the page is hidden (timers throttled), so the next song's start is
  // already decoded and scheduled when the current one ends.
  function waAhead(s){
    const hidden=!!(root.document&&root.document.hidden);
    return hidden?Math.max(aheadSeconds(s),45):Math.min(aheadSeconds(s),WA_AHEAD_SECONDS);
  }
  // Pitch blips: log when the audio clock runs off real time by over 3% (catch-up after a gap would show here).
  function watchSkew(s){
    const c=state.chain;
    if(!c||!s.want||s.stalled||!root.performance){s.skW=null;return;}
    const w=root.performance.now()/1000,a=c.ctx.currentTime;
    if(s.skW==null){s.skW=w;s.skA=a;return;}
    if(w-s.skW<2)return;
    const r=(a-s.skA)/(w-s.skW);
    if(r>1.03||r<0.97)logLine("clock skew "+r.toFixed(3)+" over "+(w-s.skW).toFixed(1)+"s hidden="+!!(root.document&&root.document.hidden)+" ctx="+c.ctx.state);
    s.skW=w;s.skA=a;
  }
  function tickDecoded(s){
    watchSkew(s);
    let now=clockAbs(s);
    const end=s.cur.startAbs+s.cur.durationSec;
    if(s.next&&now>=end-BOUNDARY_EPSILON)promote(s);
    else if(!s.next&&now>=end-BOUNDARY_EPSILON&&!s.endedFired){
      s.endedFired=true;s.pausedAt=end;s.want=false;s.stalled=false;stopNodes(s);
      try{if(s.onEnded)s.onEnded(s.cur.item);}catch(e){}
    }
    if(!isCurrent(s)||!s.cur)return;
    now=clockAbs(s);
    const tail=s.next?s.next:s.cur;
    const qEnd=tail.startAbs+tail.durationSec;
    const allIn=!!tail.complete||tail.nextSeg>=tail.segments.length;
    const songEnd=s.cur.startAbs+s.cur.durationSec;
    if(s.want){
      const cov=coveredEnd(s.pieces,now);
      const atEnd=allIn&&cov>=qEnd-0.02;
      if(!s.stalled){
        if(cov-now<0.1&&!atEnd){s.pausedAt=Math.min(now,cov);stopNodes(s);s.stalled=true;noteStall(s.cur);emit("waiting");}
      }else if(cov>s.pausedAt+0.01&&(cov-s.pausedAt>=0.5||atEnd)){
        startClock(s);
        if(s.seeking){s.anchor=null;s.seeking=null;emit("seeked");}
        emit("playing");
      }
    }else if(s.seeking&&coveredEnd(s.pieces,s.pausedAt)>=Math.min(s.pausedAt+0.3,songEnd)-0.01){
      s.anchor=null;s.seeking=null;emit("seeked");
    }
    // Played pieces go (decoded PCM is large); a few seconds stay for a short seek back.
    const keep=clockAbs(s)-3;
    if(s.pieces.some(p=>p.B<keep))removePieces(s,p=>p.B<keep);
    if(Date.now()>=(s.retryAt||0))kick(s);
    if(!s.filling&&Date.now()>=(s.fillRetryAt||0))s.filling=fill(s).catch(()=>{}).then(()=>{s.filling=null;});
    emit("timeupdate");
  }
  async function startDecoded(item,plan,nextItem,nextPlan,o){
    stopSession();
    const c=ensureChain();
    if(!c){state.waBroken=true;return "fallback";}
    const s={wa:true,pieces:[],want:true,stalled:true,pausedAt:0,abs0:0,ctx0:0,base:0,el:null,ms:null,sb:null,cur:null,next:null,
      mime:null,lastInit:null,opts:o,onBoundary:o.onBoundary,onEnded:o.onEnded,gaps:0,endedFired:false,rebuilding:null,pumping:null,
      again:false,eos:false,retryAt:0,failures:0,nextJob:Promise.resolve(),
      abort:typeof AbortController!=="undefined"?new AbortController():{signal:undefined,abort(){}}};
    state.session=s;
    playBridge();
    try{if(c.ctx.state!=="running"&&typeof c.ctx.resume==="function"){const p=c.ctx.resume();if(p&&p.catch)p.catch(()=>{});}}catch(e){}
    try{
      const song=plan&&plan.__feedPlan?plan:await loadPlan(item,s.abort.signal);
      if(!isCurrent(s))return false;
      s.cur=record(song,0);s.cur.placed=true;
      const offset=Math.max(0,Math.min(s.cur.durationSec,Number(o.offset)||0));
      s.cur.nextSeg=segmentAt(s.cur,offset);
      if(s.cur.nextSeg>0)s.cur.tickNext=-1;
      s.pausedAt=offset;s.anchor=offset;s.starting=true;
      kick(s);
      const need=Math.min(offset+0.5,s.cur.durationSec)-0.01;
      const deadline=Date.now()+30000;
      while(isCurrent(s)&&!s.waFailed&&coveredEnd(s.pieces,offset)<need){
        if(Date.now()>deadline||(s.failures||0)>=3)break;
        await delay(20);
      }
      s.starting=false;
      if(s.waFailed){if(isCurrent(s))stopSession();return "fallback";}
      const ok=isCurrent(s)&&coveredEnd(s.pieces,offset)>=need;
      if(isCurrent(s))s.anchor=null;
      if(!ok){if(isCurrent(s))stopSession();return false;}
      startClock(s);
      startTicker(s);
      if(nextItem)scheduleNext(nextItem,nextPlan);
      return true;
    }catch(e){if(isCurrent(s))stopSession();return false;}
  }

  // Same call shape as gapless-audio.js: decode() returns this engine's "buffer" (the song's plan).
  function decode(item,signal){return loadPlan(item,signal);}

  async function start(item,plan,nextItem,nextPlan,opts){
    if(!item)return false;
    const o=opts||{};
    if(useWa()){
      const r=await startDecoded(item,plan,nextItem,nextPlan,o);
      if(r!=="fallback"){if(r)emit("play");return r;}
    }
    return startElement(item,plan,nextItem,nextPlan,o);
  }
  async function startElement(item,plan,nextItem,nextPlan,o){
    if(!supportedElement()||!item)return false;
    stopSession();
    const el=ensureEl();ensureElSource();routeOut(false);pauseBridge();
    const ms=new (MSClass())();
    const s={ms,el,sb:null,url:null,chain:Promise.resolve(),base:0,cur:null,next:null,mime:null,lastInit:null,
      onBoundary:o.onBoundary,onEnded:o.onEnded,gaps:0,endedFired:false,rebuilding:null,pumping:null,again:false,
      eos:false,retryAt:0,failures:0,nextJob:Promise.resolve(),abort:typeof AbortController!=="undefined"?new AbortController():{signal:undefined,abort(){}}};
    s.opts=o;
    state.session=s;
    s.url=attach(el,ms);
    let ok=false;
    try{
      const results=await Promise.all([plan&&plan.__feedPlan?plan:loadPlan(item,s.abort.signal),waitOpen(ms)]);
      const song=results[0];
      if(!isCurrent(s))return false;
      s.sb=ms.addSourceBuffer(song.mime);s.mime=song.mime;
      s.cur=record(song,0);
      const offset=Math.max(0,Math.min(s.cur.durationSec,Number(o.offset)||0));
      s.cur.nextSeg=segmentAt(s.cur,offset);
      if(s.cur.nextSeg>0)s.cur.tickNext=-1;   // started mid-song: no complete fragment count
      // The element is still at 0, so pump() would not fetch segments more than AHEAD_SECONDS past it. Anchor
      // the look-ahead at the start position until the start completes.
      s.anchor=offset;
      kick(s);
      const deadline=Date.now()+30000;
      while(isCurrent(s)&&!rangeBuffered(s,offset,Math.min(offset+0.2,s.cur.durationSec))){
        if(Date.now()>deadline||(s.failures||0)>=3)break;
        await delay(20);
      }
      ok=isCurrent(s)&&rangeBuffered(s,offset,Math.min(offset+0.2,s.cur.durationSec));
      if(isCurrent(s))s.anchor=null;
      if(ok){
        el.currentTime=offset;
        startTicker(s);
        try{await el.play();}catch(e){}
        if(nextItem)scheduleNext(nextItem,nextPlan);
      }
    }catch(e){ok=false;}
    if(!ok){if(isCurrent(s))stopSession();return false;}
    emit("play");
    return true;
  }

  // Queue the song right after the current one; its bytes go in once the current song's are all in.
  function scheduleNext(item,plan){
    const s=state.session;
    if(!s||!item)return Promise.resolve(false);
    const job=async()=>{
      if(!isCurrent(s)||!s.cur)return false;
      const song=plan&&plan.__feedPlan?plan:await loadPlan(item,s.abort.signal);
      if(!isCurrent(s)||!s.cur)return false;
      if(s.next&&keyFor(s.next.item)===keyFor(item))return true;
      await dropNext(s);
      const rec=record(song,s.cur.startAbs+s.cur.durationSec);
      rec.sameCodec=song.mime===s.cur.mime;
      s.next=rec;s.endedFired=false;s.eos=false;
      kick(s);
      return true;
    };
    s.nextJob=s.nextJob.then(job).catch(()=>false);
    return s.nextJob;
  }
  function dropNext(s){
    const rec=s.next;s.next=null;
    if(!rec)return Promise.resolve(false);
    if(s.lastInit===rec)s.lastInit=null;
    if(s.wa){removePieces(s,p=>p.rec===rec);return Promise.resolve(true);}
    if(rec.placed&&!rec.rebuild&&s.sb){return sbOp(s,sb=>{sb.remove(Math.max(0,rec.startAbs-s.base),Infinity);return true;}).then(()=>true,()=>false);}
    return Promise.resolve(true);
  }
  function cancelNext(){
    const s=state.session;
    if(!s)return Promise.resolve(false);
    return dropNext(s);
  }
  function setGap(){return false;}   // always gapless: a gap would need silence appended

  function pause(){
    const s=state.session;if(!s)return false;
    if(s.wa){
      if(s.want){s.pausedAt=clockAbs(s);s.want=false;s.stalled=false;stopNodes(s);pauseBridgeLater();}
      emit("pause");return true;
    }
    s.el.pause();emit("pause");return true;
  }
  function resume(){
    const s=state.session;if(!s)return false;
    if(s.wa){
      if(!s.want){
        s.want=true;
        if(s.endedFired&&s.cur&&!s.next&&s.pausedAt>=s.cur.startAbs+s.cur.durationSec-BOUNDARY_EPSILON){s.want=false;return false;}
        resumeContext();
        if(coveredEnd(s.pieces,s.pausedAt)>s.pausedAt+0.05)startClock(s);else{s.stalled=true;kick(s);}
      }
      emit("play");return true;
    }
    resumeContext();
    s.el.play().catch(()=>{});emit("play");return true;
  }
  function seek(value){
    const s=state.session;if(!s||!s.cur)return false;
    const rec=s.cur;
    const t=Math.max(0,Math.min(rec.durationSec,Number(value)||0));
    if(s.wa){
      const abs=rec.startAbs+t,songEnd=rec.startAbs+rec.durationSec;
      stopNodes(s);s.pausedAt=abs;s.seekGen=(s.seekGen||0)+1;
      const covered=coveredEnd(s.pieces,abs)>=Math.min(abs+0.3,songEnd)-0.01;
      if(covered){s.anchor=null;s.seeking=null;}
      else{
        rec.nextSeg=segmentAt(rec,t);rec.complete=false;s.retryAt=0;s.failures=0;
        if(rec.nextSeg>0)rec.tickNext=rec.tickNext===rec.segments.length?rec.tickNext:-1;
        s.anchor=abs;s.seeking={position:t};
      }
      if(s.want){if(covered)startClock(s);else s.stalled=true;}
      kick(s);emit(covered?"seeked":"seeking");emit("timeupdate");
      return true;
    }
    const at=rec.startAbs+t-s.base;
    const end=Math.min(at+0.3,rec.startAbs-s.base+rec.durationSec);
    const gen=s.seekGen=(s.seekGen||0)+1;
    if(rangeBuffered(s,at,end)){
      s.anchor=null;s.seeking=null;
      s.el.currentTime=at;kick(s);emit("seeked");return true;
    }
    // Not buffered: fetch from the target first and move the element only once the target is in. Setting
    // currentTime earlier lands it outside the buffered range, where WebKit snaps to the buffered end.
    rec.nextSeg=segmentAt(rec,t);rec.complete=false;rec.held=null;s.retryAt=0;s.failures=0;
    s.anchor=rec.startAbs+t;s.seeking={position:t};
    // Room in the SourceBuffer for the target: drop what is more than 1 s before it.
    sbOp(s,sb=>{try{const r=sb.buffered;if(r.length&&r.start(0)<at-1){sb.remove(r.start(0),at-1);return true;}}catch(e){}return false;}).catch(()=>{});
    kick(s);emit("seeking");emit("timeupdate");
    (async()=>{
      const deadline=Date.now()+20000;
      while(isCurrent(s)&&s.seekGen===gen&&!rangeBuffered(s,at,end)&&Date.now()<deadline)await delay(20);
      if(!isCurrent(s)||s.seekGen!==gen)return;
      s.anchor=null;s.seeking=null;
      if(rangeBuffered(s,at,end))s.el.currentTime=at;
      kick(s);emit("seeked");emit("timeupdate");
    })();
    return true;
  }
  function stopSession(){
    const s=state.session;state.session=null;stopTicker();
    if(s){try{s.abort.abort();}catch(e){}if(s.wa)removePieces(s,()=>true);else detach(s.el,s.url);}
    return true;
  }
  // Bridge paused a moment later, and only if no new session wants sound: a track change (stop, then start)
  // keeps the bridge, and with it the lock-screen controls, alive.
  function stop(){stopSession();pauseBridgeLater();return true;}
  function snapshot(){
    const s=state.session;
    if(!s||!s.cur)return null;
    const pos=s.seeking?s.seeking.position:feedAbs(s)-s.cur.startAbs;
    return {key:keyFor(s.cur.item),item:s.cur.item,position:Math.max(0,Math.min(s.cur.durationSec,pos)),duration:s.cur.durationSec,playing:s.wa?!!s.want:!s.el.paused};
  }
  function takePrestarted(item){const s=state.session;return !!(s&&s.cur&&keyFor(s.cur.item)===keyFor(item));}
  function setVolume(value){state.volume=Math.max(0,Math.min(1,Number(value)||0));applyGain();return state.volume;}
  function setTransportLevel(value){state.level=Math.max(0,Math.min(1,Number(value)));if(!Number.isFinite(state.level))state.level=1;applyGain();return true;}
  function getFrequencyData(){const c=state.chain;if(!c)return null;const d=new Uint8Array(c.analyser.frequencyBinCount);c.analyser.getByteFrequencyData(d);return d;}
  function getRms(){const c=state.chain;if(!c)return 0;const d=new Float32Array(c.analyser.fftSize);c.analyser.getFloatTimeDomainData(d);return Math.sqrt(d.reduce((a,v)=>a+v*v,0)/d.length);}
  function sourceUrl(item){return item&&item.root&&item.rel?"/stream/"+encodeURIComponent(item.root.id)+"/"+String(item.rel).split("\\").join("/").split("/").map(encodeURIComponent).join("/"):"";}

  const media={
    __gapless:true,__gaplessFeed:true,muted:false,
    get preservesPitch(){return !!(state.el&&state.el.preservesPitch);},set preservesPitch(v){try{ensureEl().preservesPitch=!!v;}catch(e){}},
    get currentTime(){const sn=snapshot();return sn?sn.position:0;},
    set currentTime(v){seek(v);},
    get duration(){const s=state.session;return s&&s.cur?s.cur.durationSec:0;},
    get paused(){const s=state.session;return !s||(s.wa?!s.want:s.el.paused);},
    get ended(){const s=state.session;return !!(s&&s.cur&&!s.next&&feedAbs(s)>=s.cur.startAbs+s.cur.durationSec-BOUNDARY_EPSILON);},
    get playbackRate(){return state.el?state.el.playbackRate:1;},set playbackRate(v){try{ensureEl().playbackRate=Math.max(0.0625,Number(v)||1);}catch(e){}},
    get volume(){return state.volume;},set volume(v){setVolume(v);},
    get src(){const s=state.session;return s&&s.cur?sourceUrl(s.cur.item):"";},get currentSrc(){return this.src;},
    get readyState(){const s=state.session;return s?(s.wa?(s.stalled?1:4):s.el.readyState):0;},
    get buffered(){
      const s=state.session;
      if(!s||!s.cur)return {length:0,start:()=>0,end:()=>0};
      const start=s.cur.startAbs-s.base;
      let end=Math.max(0,Math.min(s.cur.durationSec,bufferedEnd(s,feedAbs(s)-s.base)-start));
      // Downloaded counts as buffered: the cached run of segments from the play position on.
      const c=segCache.get(cacheKey(s.cur));
      if(c){
        const n=s.cur.segments.length;let i=segmentAt(s.cur,Math.max(0,feedAbs(s)-s.cur.startAbs));
        while(i<n&&c.bufs.has(i))i++;
        end=Math.max(end,i>=n?s.cur.durationSec:s.cur.segments[i].start);
      }
      return {length:1,start:()=>0,end:()=>end};
    },
    play(){if(!state.session)return Promise.resolve(false);return resumeContext().then(()=>{resume();return true;});},
    pause(){return pause();},
    addEventListener(name,fn){let a=state.listeners.get(name);if(!a){a=[];state.listeners.set(name,a);}a.push(fn);},
    removeEventListener(name,fn){const a=state.listeners.get(name);if(a){const i=a.indexOf(fn);if(i>=0)a.splice(i,1);}},
    setTransportLevel,getFrequencyData,getRms,
    // Ready unless the context is closed: a suspended/interrupted context (WebKit after a pause or a lock) is
    // resumed here, so the tape ramp still runs in Web Audio instead of falling back to playbackRate.
    varispeedReady(){const c=state.chain;if(!(c&&c.delay&&c.ctx.state!=="closed"))return false;if(c.ctx.state!=="running")resumeContext();
      // Some WebKit builds play MediaSource audio straight to the output and hand Web Audio exact silence: a delay
      // ramp is then inaudible. While the element plays well into a song and the chain reads digital zero, use
      // the playbackRate fallback instead.
      try{if(graphBypassed())return false;}catch(e){}
      return true;},
    audioInfo(){const c=state.chain,el=state.el,s=state.session;
      if(s&&s.wa)return {engine:"decoded",state:c?c.ctx.state:"none",delay:!!(c&&c.delay),elPaused:!s.want,elTime:Number(clockAbs(s)-(s.cur?s.cur.startAbs:0)).toFixed(2),ready:s.stalled?1:4,gain:c?Number(c.gain.gain.value).toFixed(2):"",session:true,bridge:!!state.bridge,pieces:s.pieces.length};
      return {engine:"feed",state:c?c.ctx.state:(c===false?"nochain":"none"),delay:!!(c&&c.delay),elPaused:el?!!el.paused:null,elTime:el?Number(el.currentTime||0).toFixed(2):"",ready:el?el.readyState:-1,gain:c?Number(c.gain.gain.value).toFixed(2):"",session:!!state.session};},
    varispeed(makeCurve,seconds){
      const c=state.chain;if(!c||!c.delay)return false;
      try{const p=c.delay.delayTime,now=c.ctx.currentTime,d0=Number(p.value)||0;p.cancelScheduledValues(now);p.setValueCurveAtTime(makeCurve(d0),now,seconds);return true;}
      catch(e){return false;}
    },
    settleVarispeed(){
      const c=state.chain,s=state.session;if(!c||!c.delay)return false;
      const p=c.delay.delayTime,d=Number(p.value)||0;
      try{p.cancelScheduledValues(c.ctx.currentTime);p.setValueAtTime(0,c.ctx.currentTime);}catch(e){}
      if(s&&s.wa&&s.cur&&d>0){
        if(s.want&&!s.stalled){const pos=clockAbs(s);stopNodes(s);s.pausedAt=Math.max(s.cur.startAbs,pos-d);startClock(s);}
        else s.pausedAt=Math.max(s.cur.startAbs,s.pausedAt-d);
        return true;
      }
      if(s&&s.cur&&d>0){try{s.el.currentTime=Math.max(s.cur.startAbs-s.base,s.el.currentTime-d);}catch(e){}}
      return true;
    },
    removeAttribute(){},load(){},tick(){emit("timeupdate");}
  };

  // Network checks (m15872), so the speed is known before a song plays and stays current when nothing downloads:
  // a tiny ping every PING_MS (round trip; no answer counts as a bad signal), and a PROBE_BYTES speed test when
  // the estimate is older than PROBE_MS and no piece is downloading. Only while DebriPod is on screen or playing,
  // to spare mobile data and battery. While playing, a summary goes to the server log every NET_LOG_MS.
  const PING_MS=10000,PING_TIMEOUT_MS=4000,PROBE_MS=60000,PROBE_BYTES=200000,NET_LOG_MS=60000;
  async function fetchProbe(bytes,timeoutMs,timing){
    const AC=root.AbortController,ac=typeof AC==="function"?new AC():null;
    const timer=ac&&typeof root.setTimeout==="function"?root.setTimeout(()=>{try{ac.abort();}catch(e){}},timeoutMs):null;
    try{
      const r=await root.fetch("/api/playback/netprobe?bytes="+bytes+"&t="+Date.now(),{cache:"no-store",signal:ac?ac.signal:undefined});
      if(!r.ok)throw httpError(r,"netprobe");
      if(timing)timing.headersAt=Date.now();
      return await r.arrayBuffer();
    }finally{if(timer!=null){try{root.clearTimeout(timer);}catch(e){}}}
  }
  function playing(){const s=state.session;return !!(s&&(s.wa?s.want:s.el&&!s.el.paused));}
  function netActive(){
    if(playing())return true;
    const d=root.document;return !!(d&&d.visibilityState!=="hidden");
  }
  function downloading(){for(const c of segCache.values())if(c.inflight.size)return true;return false;}
  async function netCheck(){
    const t0=Date.now();
    try{await fetchProbe(0,PING_TIMEOUT_MS);const ms=Date.now()-t0;state.rtt=state.rtt>0?state.rtt*0.7+ms*0.3:ms;}
    catch(e){if(!(e&&e.status))noteFailure();return;}
    const wanted=!!state.probeWanted;state.probeWanted=false;
    if(!wanted&&(Date.now()-(state.bwAt||0)<PROBE_MS||downloading()))return;
    const timing={},t1=Date.now();
    try{const buf=await fetchProbe(PROBE_BYTES,FETCH_TIMEOUT_MS,timing);noteThroughput(buf.byteLength,Date.now()-(timing.headersAt||t1),true);}
    catch(e){if(!(e&&e.status))noteFailure();}
  }
  function netReport(){
    const s=state.session;
    if(!playing()||Date.now()-(state.netLogAt||0)<NET_LOG_MS)return;
    state.netLogAt=Date.now();
    let ahead="";
    if(s&&s.wa){const now=clockAbs(s);ahead=" ahead="+(coveredEnd(s.pieces,now)-now).toFixed(1)+"s";}
    logLine("net "+netSummary()+ahead+" level="+(s&&s.cur&&s.cur.variant));
  }
  function netWatch(delayMs){
    if(typeof root.setTimeout!=="function"||typeof root.fetch!=="function")return;
    if(state.netTimer!=null){try{root.clearTimeout(state.netTimer);}catch(e){}}
    state.netTimer=root.setTimeout(async()=>{
      state.netTimer=null;
      if(netActive()){try{await netCheck();netReport();}catch(e){}}
      if(state.netTimer==null)netWatch(PING_MS);
    },delayMs||0);
  }
  // A new network (Wi-Fi to mobile data, back online): forget the old speed and measure again now.
  function netReset(){state.bw=0;state.bwAt=0;state.rtt=0;netWatch(0);}
  if(root.document&&typeof root.addEventListener==="function"){
    try{
      root.addEventListener("online",netReset);root.addEventListener("offline",()=>{state.bw=0;state.bwAt=0;});
      const conn=root.navigator&&root.navigator.connection;if(conn&&conn.addEventListener)conn.addEventListener("change",netReset);
      // Back on screen (or restored from the page cache): resume a suspended context and catch up at once.
      const wake=()=>{const s=state.session;if(s&&s.wa&&s.want){try{const p=resumeContext();if(p&&p.catch)p.catch(()=>{});}catch(e){}tick(s);}};
      root.document.addEventListener("visibilitychange",()=>{if(root.document.visibilityState==="visible"){netWatch(0);wake();}});
      root.addEventListener("pageshow",wake);
    }catch(e){}
    netWatch(0);
  }

  const testing={resolveUrl,mimeFor,parseMaster,chooseVariant,parseMedia,readBoxes,parseTiming,
    primingFor,exactDuration,songTiming,fragmentTicks,fragmentStartTicks,pieceSpan,coveredEnd,alignToPrev,WA_EDGE_SAMPLES,segmentAt,keyFor,AAC_PRIMING_SAMPLES,KEEP_BEHIND_SECONDS,AHEAD_SECONDS,
    aheadSeconds,behindSeconds,KEEP_BEHIND_BYTES,MIN_AHEAD_SECONDS,pickLevel,startLevel,switchBlocked,noteThroughput,upHeld,noteFailure,noteStall,currentBw,net:()=>state,ABR_STALE_MS,segmentBytes,fetchBytes,FETCH_TIMEOUT_MS,segCache,CACHE_BUDGET,
    session:()=>state.session,chain:()=>state.chain};

  const api={streams:true,supported,decode,start,scheduleNext,cancelNext,setGap,pause,resume,resumeContext,seek,stop,snapshot,
    takePrestarted,setVolume,sourceUrl,media,testing};
  root.DebriPod=root.DebriPod||{};
  root.DebriPod.gaplessFeed=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:globalThis);
