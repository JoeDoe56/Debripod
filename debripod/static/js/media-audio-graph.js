(function(root){
  "use strict";

  const records = new WeakMap();
  const knownRecords = new Set();
  let audioContext = null;
  let activeElement = null;
  let volume = 1;

  function clampVolume(value){
    const n = Number(value);
    return Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0));
  }

  function getContext(){
    if(audioContext) return audioContext;
    const AudioContextClass = root.AudioContext || root.webkitAudioContext;
    if(!AudioContextClass) return null;
    try{
      audioContext = new AudioContextClass();
      if(audioContext.addEventListener)audioContext.addEventListener("statechange",()=>{
        if(activeElement && !activeElement.paused && ["suspended","interrupted"].includes(audioContext.state)) unlock();
      });
      return audioContext;
    }catch(error){
      return null;
    }
  }

  function setNativeVolume(element, value){
    if(!element) return;
    try{
      element.muted = false;
      element.volume = clampVolume(value);
    }catch(error){}
  }

  // A parked record keeps its source (createMediaElementSource is once per element)
  // but is silenced, disconnected from the destination and dropped from knownRecords.
  function parkRecord(record){
    if(!record || record.parked) return;
    try{ record.gain.gain.value = 0; }catch(error){}
    try{ if(audioContext) record.gain.disconnect(audioContext.destination); }catch(error){}
    knownRecords.delete(record);
    record.parked = true;
  }

  function unparkRecord(record){
    if(!record || !record.parked || !audioContext) return;
    try{ record.gain.connect(audioContext.destination); }catch(error){ return; }
    knownRecords.add(record);
    record.parked = false;
  }

  function ensureRecord(element){
    if(!element || element.__gapless) return null;
    const existing = records.get(element);
    if(existing){
      unparkRecord(existing);
      return existing;
    }
    const context = getContext();
    if(!context) return null;
    try{
      const source = context.createMediaElementSource(element);
      const delay = typeof context.createDelay === "function" ? context.createDelay(2) : null;
      const analyser = context.createAnalyser();
      const transportGain = context.createGain();
      const gain = context.createGain();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.62;
      if(delay){ source.connect(delay); delay.connect(analyser); }
      else source.connect(analyser);
      analyser.connect(transportGain);
      transportGain.connect(gain);
      gain.connect(context.destination);
      const record = {
        element: element,
        source: source,
        delay: delay,
        analyser: analyser,
        transportGain: transportGain,
        gain: gain,
        frequencyData: new Uint8Array(analyser.frequencyBinCount),
        timeData: new Uint8Array(analyser.fftSize),
        parked: false
      };
      records.set(element, record);
      knownRecords.add(record);
      return record;
    }catch(error){
      return null;
    }
  }

  function applyActiveVolume(){
    knownRecords.forEach((record)=>{
      try{ record.gain.gain.value = record.element === activeElement ? volume : 0; }catch(error){}
    });
    const activeRecord = activeElement ? records.get(activeElement) : null;
    if(activeElement){
      if(activeElement.__gapless){activeElement.volume=volume;return;}
      if(activeRecord){
        try{
          activeElement.muted = false;
          activeElement.volume = 1;
        }catch(error){}
      }else{
        setNativeVolume(activeElement, volume);
      }
    }
  }

  function setActiveElement(element){
    const previous = activeElement;
    activeElement = element || null;
    if(activeElement && audioContext) ensureRecord(activeElement);
    if(previous && previous !== activeElement) parkRecord(records.get(previous));
    applyActiveVolume();
    return !!(activeElement && records.get(activeElement));
  }

  function setVolume(value){
    volume = clampVolume(value);
    applyActiveVolume();
    return volume;
  }

  function setTransportLevel(element, value, immediate){
    const targetElement=element || activeElement;
    if(targetElement && targetElement.__gapless)return targetElement.setTransportLevel(value);
    const record = records.get(targetElement);
    if(!record || !record.transportGain) return false;
    try{
      const target = clampVolume(value);
      const param = record.transportGain.gain;
      if(immediate && param && typeof param.cancelScheduledValues === "function" && audioContext) param.cancelScheduledValues(Number(audioContext.currentTime) || 0);
      if(immediate && param && typeof param.setValueAtTime === "function" && audioContext){
        param.setValueAtTime(target, Number(audioContext.currentTime) || 0);
      }else if(param && typeof param.setTargetAtTime === "function" && audioContext && Number.isFinite(Number(audioContext.currentTime))){
        param.setTargetAtTime(target, Number(audioContext.currentTime), 0.004);
      }else param.value = target;
      return true;
    }catch(error){ return false; }
  }

  function varispeedReady(element){
    const t = element || activeElement;
    if(t && t.__gapless) return !!(t.varispeedReady && t.varispeedReady());
    const record = records.get(t);
    if(!(record && record.delay && audioContext && audioContext.state !== "closed")) return false;
    if(audioContext.state !== "running") unlock();
    return true;
  }
  function audioInfo(element){
    const t = element || activeElement;
    if(t && t.__gapless) return t.audioInfo ? t.audioInfo() : {engine:"gapless"};
    const record = records.get(t);
    return {engine:"element", state:audioContext ? audioContext.state : "none", routed:!!record, delay:!!(record && record.delay)};
  }
  function varispeed(element, makeCurve, seconds){
    const t = element || activeElement;
    if(t && t.__gapless) return !!(t.varispeed && t.varispeed(makeCurve, seconds));
    const record = records.get(t);
    if(!record || !record.delay || !audioContext) return false;
    try{
      const p = record.delay.delayTime, now = audioContext.currentTime;
      const d0 = Number(p.value) || 0;
      p.cancelScheduledValues(now);
      p.setValueCurveAtTime(makeCurve(d0), now, seconds);
      return true;
    }catch(error){ return false; }
  }
  // After a paused ramp: drop the delay and move the element back by it, so playback resumes where it was heard.
  function settleVarispeed(element){
    const t = element || activeElement;
    if(t && t.__gapless) return !!(t.settleVarispeed && t.settleVarispeed());
    const record = records.get(t);
    if(!record || !record.delay || !audioContext) return false;
    const p = record.delay.delayTime;
    const d = Number(p.value) || 0;
    try{ p.cancelScheduledValues(audioContext.currentTime); p.setValueAtTime(0, audioContext.currentTime); }catch(error){}
    try{ if(d > 0) t.currentTime = Math.max(0, Number(t.currentTime || 0) - d); }catch(error){}
    return true;
  }

  function resetTransportLevel(element){
    const target=element || activeElement;
    if(target && target.__gapless)return target.setTransportLevel(1);
    const record = records.get(element || activeElement);
    if(record && record.transportGain){
      try{
        const param = record.transportGain.gain;
        if(param && typeof param.cancelScheduledValues === "function" && audioContext) param.cancelScheduledValues(Number(audioContext.currentTime) || 0);
        if(param && typeof param.setValueAtTime === "function" && audioContext) param.setValueAtTime(1, Number(audioContext.currentTime) || 0);
        else param.value = 1;
        return true;
      }catch(error){}
    }
    return false;
  }

  function unlock(){
    const context = getContext();
    if(!context) return Promise.resolve(false);
    if(activeElement) ensureRecord(activeElement);
    applyActiveVolume();
    try{
      if(["suspended","interrupted"].includes(context.state) && typeof context.resume === "function"){
        return Promise.resolve(context.resume()).then(()=>true).catch(()=>false);
      }
    }catch(error){}
    return Promise.resolve(true);
  }

  function getFrequencyData(element){
    const target=element || activeElement;
    if(target && target.__gapless)return target.getFrequencyData();
    const record = records.get(element || activeElement);
    if(!record) return null;
    try{
      record.analyser.getByteFrequencyData(record.frequencyData);
      return record.frequencyData;
    }catch(error){
      return null;
    }
  }

  function getRms(element){
    const target=element || activeElement;
    if(target && target.__gapless)return target.getRms();
    const record = records.get(element || activeElement);
    if(!record) return 0;
    try{
      record.analyser.getByteTimeDomainData(record.timeData);
      let total = 0;
      for(let index = 0; index < record.timeData.length; index++){
        const sample = (Number(record.timeData[index]) - 128) / 128;
        total += sample * sample;
      }
      return Math.min(1, Math.sqrt(total / Math.max(1, record.timeData.length)));
    }catch(error){
      return 0;
    }
  }

  root.DebriPod = root.DebriPod || {};
  root.DebriPod.mediaAudioGraph = {
    unlock: unlock,
    setActiveElement: setActiveElement,
    setVolume: setVolume,
    setTransportLevel: setTransportLevel,
    resetTransportLevel: resetTransportLevel,
    varispeedReady: varispeedReady,
    audioInfo: audioInfo,
    varispeed: varispeed,
    settleVarispeed: settleVarispeed,
    getFrequencyData: getFrequencyData,
    getRms: getRms,
    isRouted: (element)=>!!records.get(element),
    testing: {
      getRecord: (element)=>records.get(element) || null,
      getActiveElement: ()=>activeElement,
      isParked: (element)=>{ const record = records.get(element); return !!(record && record.parked); },
      isKnown: (element)=>{ const record = records.get(element); return !!(record && knownRecords.has(record)); },
      getContext: ()=>audioContext
    }
  };
  try{
    if(root.document) root.document.addEventListener("visibilitychange", ()=>{ if(!root.document.hidden) unlock(); });
    root.addEventListener("pageshow", unlock);
  }catch(error){}
})(window);
