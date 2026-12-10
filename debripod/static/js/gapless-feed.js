(function(root){
  "use strict";
  // Gapless queue over ONE <audio> element and ONE MediaSource (ManagedMediaSource when present).
  // Each song is the HLS fMP4 plan from /api/playback/hls_source. Its init and segments are appended with
  // timestampOffset and appendWindow set so song N+1 starts at the exact end of song N, and the AAC
  // priming (edit list media_time) is trimmed. Only the element clock is used for playback.
  const LEVEL_ORDER=["alac","flac","aac256","aac128","src"];
  const KEEP_BEHIND_SECONDS=30;
  const TICK_MS=100;
  const AAC_PRIMING_SAMPLES=1024;
  const BOUNDARY_EPSILON=0.0005;

  const MSClass=()=>root.ManagedMediaSource||root.MediaSource||null;
  const mimeFor=codecs=>'audio/mp4; codecs="'+codecs+'"';
  function isTypeSupported(mime){const M=MSClass();return !!(M&&typeof M.isTypeSupported==="function"&&M.isTypeSupported(mime));}
  function supported(){return !!(MSClass()&&root.fetch&&root.Audio);}

  // ---------------------------------------------------------------- pure helpers (unit tested)
  function resolveUrl(base,rel){try{const origin=(root.location&&root.location.href)||"http://localhost/";return new URL(rel,new URL(base,origin)).href;}catch(e){return String(rel);}}

  // Master playlist from hls.py: "#EXT-X-STREAM-INF:BANDWIDTH=..,CODECS=".." then "<name>/index.m3u8".
  function parseMaster(text,baseUrl){
    const out=[];let pending=null;
    for(const raw of String(text).split(/\r?\n/)){
      const line=raw.trim();
      if(!line)continue;
      if(line.startsWith("#EXT-X-STREAM-INF:")){
        const c=/CODECS="([^"]*)"/.exec(line),b=/BANDWIDTH=(\d+)/.exec(line);
        pending={codecs:c?c[1]:"",bandwidth:b?Number(b[1]):0};
      }else if(!line.startsWith("#")&&pending){
        out.push({name:line.split("/")[0],codecs:pending.codecs,bandwidth:pending.bandwidth,url:resolveUrl(baseUrl,line)});
        pending=null;
      }
    }
    return out;
  }

  // Lossless first, then AAC 256, AAC 128, source; the first whose MIME the browser can play wins.
  function chooseVariant(variants,supportedFn){
    const ok=v=>!!(v&&supportedFn(mimeFor(v.codecs)));
    for(const name of LEVEL_ORDER){const v=variants.find(x=>x.name===name&&ok(x));if(v)return v;}
    return variants.filter(ok).sort((a,b)=>b.bandwidth-a.bandwidth)[0]||null;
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
    return {
      timestampOffset:offset-Math.max(0,primingSamples||0)/r,
      appendWindowStart:keepPriming?offset-Math.max(0,primingSamples||0)/r:offset,
      appendWindowEnd:offset+durationSec,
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

  // ---------------------------------------------------------------- playback
  const state={session:null,listeners:new Map(),tick:null,el:null};
  function emit(name){for(const fn of state.listeners.get(name)||[]){try{fn({type:name,target:media});}catch(e){}}}
  function ensureEl(){
    if(!state.el){state.el=new root.Audio();state.el.preload="auto";}
    return state.el;
  }
  function isCurrent(s){return state.session===s;}
  function feedAbs(s){return s.base+s.el.currentTime;}
  function keyFor(item){return String(item&&item.root&&item.root.id||"")+"\u0000"+String(item&&item.rel||"");}

  async function fetchBytes(url,signal){
    const r=await root.fetch(url,signal?{signal}:undefined);
    if(!r.ok)throw new Error("request failed: "+url);
    return r.arrayBuffer();
  }
  async function fetchText(url,signal){
    const r=await root.fetch(url,signal?{signal}:undefined);
    if(!r.ok)throw new Error("request failed: "+url);
    return r.text();
  }

  // Everything for one song: master -> variant -> media playlist -> init + segments (sequential).
  async function loadSong(item,signal){
    const q="root_id="+encodeURIComponent(item.root.id)+"&rel="+encodeURIComponent(item.rel);
    const info=await root.fetch("/api/playback/hls_source?"+q,signal?{signal}:undefined);
    if(!info.ok)throw new Error("hls_source failed");
    const plan=await info.json();
    if(!plan||!plan.hls||!plan.url)throw new Error("no HLS plan for item");
    const master=parseMaster(await fetchText(plan.url,signal),plan.url);
    const variant=chooseVariant(master,isTypeSupported);
    if(!variant)throw new Error("no variant playable by this browser");
    const media_=parseMedia(await fetchText(variant.url,signal),variant.url);
    if(!media_.init||!media_.segments.length)throw new Error("empty media playlist");
    const initBuf=await fetchBytes(media_.init,signal);
    const segBufs=[];
    for(const s of media_.segments)segBufs.push(await fetchBytes(s.url,signal));
    const timing=parseTiming(initBuf)||{};
    const rate=timing.mediaTimescale||48000;
    const primingSamples=primingFor(timing,variant.codecs);
    // Exact length from the fragments' decoded sample count minus priming (not the rounded EXTINF or item duration).
    const ticks=segBufs.reduce((a,b)=>a+fragmentTicks(b),0);
    const sampleCount=ticks-primingSamples;
    const dur=ticks>0&&sampleCount>0?{seconds:sampleCount/rate,source:"fragments"}:exactDuration(timing,item.duration,media_.duration);
    return {item,mime:mimeFor(variant.codecs),codecs:variant.codecs,variant:variant.name,rate,primingSamples,
      durationSec:dur.seconds,durationSource:dur.source,initBuf,segBufs};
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

  // Serialize SourceBuffer work. run(sb) returns true when it started an update (append/remove).
  function sbOp(s,run){
    const p=s.chain.then(()=>new Promise((resolve,reject)=>{
      const sb=s.sb;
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
    sb.appendWindowEnd=win.appendWindowEnd;   // end first: the old start is always below it
    sb.appendWindowStart=win.appendWindowStart;
    sb.timestampOffset=win.timestampOffset;
  }
  function trimBehind(s,force){
    if(!s||!s.sb||!s.cur)return Promise.resolve();
    const now=feedAbs(s)-s.base;
    const from=force?now-5:now-KEEP_BEHIND_SECONDS;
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
  async function appendSong(s,song,startAbs,sameCodec){
    const win=songTiming(startAbs-s.base,song.durationSec,song.primingSamples,song.rate,sameCodec);
    await appendOne(s,song.initBuf,win);
    for(const buf of song.segBufs){
      if(!isCurrent(s))throw new Error("feed stopped");
      await appendOne(s,buf,win);
    }
  }

  async function rebuildInto(s,rec){
    // Codec change the browser cannot switch in place: a new MediaSource at the boundary (a short gap).
    const oldUrl=s.url;
    const ms=new (MSClass())();
    s.ms=ms;s.url=attach(s.el,ms);
    if(oldUrl){try{root.URL.revokeObjectURL(oldUrl);}catch(e){}}
    s.base=rec.startAbs;s.chain=Promise.resolve();s.sb=null;
    await waitOpen(ms);
    if(!isCurrent(s))return;
    s.sb=ms.addSourceBuffer(rec.mime);s.mime=rec.mime;
    await appendSong(s,rec,rec.startAbs);
    try{await s.el.play();}catch(e){}
  }

  function promote(s){
    const finished={item:s.cur.item,duration:s.cur.durationSec};
    const next=s.next;s.next=null;s.cur=next;s.endedFired=false;
    if(next.rebuild){s.gaps=(s.gaps||0)+1;s.rebuilding=rebuildInto(s,next);}
    try{if(s.onBoundary)s.onBoundary(next.item,finished);}catch(e){}
    emit("timeupdate");
  }

  function tick(s){
    if(!isCurrent(s)||!s.cur)return;
    const now=feedAbs(s);
    const end=s.cur.startAbs+s.cur.durationSec;
    // Last song queued and nearly played out: end the MediaSource so the element can reach 'ended'
    // (without endOfStream the element stalls ~50 ms before the window end and onEnded never fires).
    if(!s.next&&!s.rebuilding&&!s.eos&&s.ms&&s.ms.readyState==="open"&&now>=end-0.2){
      s.eos=true;try{s.ms.endOfStream();}catch(e){}
    }
    if(s.next&&now>=end-BOUNDARY_EPSILON&&(s.next.appended||s.next.rebuild)&&!s.rebuilding)promote(s);
    else if(!s.next&&now>=end-BOUNDARY_EPSILON&&!s.endedFired){
      s.endedFired=true;
      try{if(s.onEnded)s.onEnded(s.cur.item);}catch(e){}
    }
    trimBehind(s,false);
    emit("timeupdate");
  }
  function startTicker(s){
    stopTicker();
    state.tick=setInterval(()=>tick(s),TICK_MS);
  }
  function stopTicker(){if(state.tick){clearInterval(state.tick);state.tick=null;}}

  async function start(item,nextItem,opts){
    if(!supported()||!item)return false;
    const o=opts||{};
    stop();
    const el=ensureEl();
    const ms=new (MSClass())();
    const s={ms,el,sb:null,url:null,chain:Promise.resolve(),base:0,cur:null,next:null,mime:null,
      onBoundary:o.onBoundary,onEnded:o.onEnded,gaps:0,endedFired:false,rebuilding:null,ready:null,nextJob:null};
    state.session=s;
    s.url=attach(el,ms);
    s.ready=(async()=>{
      await waitOpen(ms);
      const song=await loadSong(item);
      if(!isCurrent(s))return false;
      s.sb=ms.addSourceBuffer(song.mime);s.mime=song.mime;
      s.cur={...song,startAbs:0};
      await appendSong(s,song,0);
      return isCurrent(s);
    })();
    s.nextJob=s.ready;
    let ok=false;
    try{ok=await s.ready;}catch(e){ok=false;}
    if(!ok){if(isCurrent(s))stop();return false;}
    if(o.offset>0)el.currentTime=Math.min(o.offset,s.cur.durationSec);
    try{await el.play();}catch(e){}
    if(nextItem)scheduleNext(nextItem);
    startTicker(s);
    emit("play");
    return true;
  }

  // Queue the song right after the current one. Resolves true once its bytes are in the buffer.
  function scheduleNext(item){
    const s=state.session;
    if(!s||!item)return Promise.resolve(false);
    const job=async()=>{
      if(!isCurrent(s)||!s.cur)return false;
      if(s.rebuilding)await s.rebuilding;
      const song=await loadSong(item);
      if(!isCurrent(s))return false;
      if(s.next&&s.next.appended){
        const from=s.next.startAbs-s.base;
        await sbOp(s,sb=>{sb.remove(from,Infinity);return true;});
      }
      s.next=null;s.endedFired=false;
      const startAbs=s.cur.startAbs+s.cur.durationSec;
      const rec={...song,startAbs,appended:false,rebuild:false};
      const sameCodec=song.mime===s.mime;
      if(song.mime!==s.mime){
        try{await sbOp(s,sb=>{sb.changeType(song.mime);return false;});s.mime=song.mime;}
        catch(e){rec.rebuild=true;}
      }
      if(!rec.rebuild){await appendSong(s,song,startAbs,sameCodec);rec.appended=true;}
      if(isCurrent(s))s.next=rec;
      return isCurrent(s);
    };
    s.nextJob=s.nextJob.then(job).catch(()=>false);
    return s.nextJob;
  }

  function cancelNext(){
    const s=state.session;
    if(!s||!s.next)return Promise.resolve(false);
    const rec=s.next;s.next=null;
    if(rec.appended){return sbOp(s,sb=>{sb.remove(rec.startAbs-s.base,Infinity);return true;}).then(()=>true,()=>false);}
    return Promise.resolve(true);
  }

  function pause(){
    const s=state.session;if(!s)return false;
    s.el.pause();emit("pause");return true;
  }
  function resume(){
    const s=state.session;if(!s)return false;
    s.el.play().catch(()=>{});emit("play");return true;
  }
  function seek(value){
    const s=state.session;if(!s||!s.cur)return false;
    const t=Math.max(0,Math.min(s.cur.durationSec,Number(value)||0));
    s.el.currentTime=s.cur.startAbs+t-s.base;
    emit("seeked");return true;
  }
  function stop(){
    const s=state.session;state.session=null;stopTicker();
    if(s)detach(s.el,s.url);
    return true;
  }
  function snapshot(){
    const s=state.session;
    if(!s||!s.cur)return null;
    return {key:keyFor(s.cur.item),item:s.cur.item,position:Math.max(0,feedAbs(s)-s.cur.startAbs),duration:s.cur.durationSec,playing:!s.el.paused};
  }

  const media={
    __gaplessFeed:true,
    get currentTime(){const sn=snapshot();return sn?sn.position:0;},
    set currentTime(v){seek(v);},
    get duration(){const s=state.session;return s&&s.cur?s.cur.durationSec:0;},
    get paused(){const s=state.session;return !s||s.el.paused;},
    get ended(){const s=state.session;return !!(s&&s.cur&&!s.next&&feedAbs(s)>=s.cur.startAbs+s.cur.durationSec-BOUNDARY_EPSILON);},
    play(){return resume()?Promise.resolve(true):Promise.resolve(false);},
    pause(){return pause();},
    addEventListener(name,fn){let a=state.listeners.get(name);if(!a){a=[];state.listeners.set(name,a);}a.push(fn);},
    removeEventListener(name,fn){const a=state.listeners.get(name);if(a){const i=a.indexOf(fn);if(i>=0)a.splice(i,1);}},
  };

  const testing={resolveUrl,mimeFor,parseMaster,chooseVariant,parseMedia,readBoxes,parseTiming,
    primingFor,exactDuration,songTiming,fragmentTicks,AAC_PRIMING_SAMPLES,KEEP_BEHIND_SECONDS};

  const api={supported,start,scheduleNext,cancelNext,pause,resume,seek,stop,snapshot,media,testing};
  root.DebriPod=root.DebriPod||{};
  root.DebriPod.gaplessFeed=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:globalThis);
