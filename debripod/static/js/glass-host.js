/* DebriPod's instances of sfgl's reusable pieces: the frame scheduler, the
 * light (device tilt with the pointer as the alternative), the motion clock,
 * content transitions and the row-text underlay. Loaded after ui-settings.js
 * and before anything that uses them; the glass itself starts in
 * liquid-glue.js. */
(function(){
  const root = window.DebriPod = window.DebriPod || {};
  const SF = window.SFGL;
  if(!SF){
    try{ document.documentElement.classList.add("liquidGlassFallback"); }catch(e){}
    return;
  }
  const appSettings = ()=> (root.uiSettings && root.uiSettings.settings) || {};
  const deviceUserId = ()=> String(window.DEBRIPOD_DEVICE_SETTINGS_USER_ID || "anonymous").trim() || "anonymous";

  root.frameScheduler = SF.createScheduler();

  root.glassLighting = SF.createLighting({
    fps: ()=> appSettings().glassInteractionFps,
    multiplier: ()=> appSettings().glassMotionEffectMultiplier,
    storage: {
      getItem: (key)=>{ try{ return window.localStorage ? window.localStorage.getItem(key) : null; }catch(e){ return null; } },
      setItem: (key, value)=>{ try{ if(window.localStorage) window.localStorage.setItem(key, value); }catch(e){} }
    },
    storageKey: ()=> "debripod_glass_orientation_permission:v1:" + deviceUserId(),
    // A light change only needs a draw; geometry is unchanged.
    onChange: ()=>{ root.frameScheduler.mark({render:true, keepAlive:true}); }
  });

  window.LiquidGlassMotion = SF.motion;

  // Below the full WebGL tiers, text changes fade without the blur and scale.
  const transitionEffects = ()=>{
    try{
      const tier = root.glass && root.glass.instance ? root.glass.instance.tier() : null;
      return tier && (!tier.webgl || tier.name === "lite") ? "opacity" : "full";
    }catch(e){ return "full"; }
  };
  const transitions = SF.createContentTransitions({root: document.body, effects: transitionEffects});
  window.LiquidGlassOverlays = transitions;
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", ()=> transitions.start(), {once:true});
  else transitions.start();
  // WebKit pays a long frame the first time it animates a blur filter: run one invisible blur once the page is idle,
  // so the first real swap (a wheel icon, a label) does not stall.
  const warmBlur = ()=>{
    try{
      const d = document.createElement("div");
      d.setAttribute("aria-hidden", "true");
      d.setAttribute("data-sf-transition-exempt", "");
      d.style.cssText = "position:fixed;left:0;top:0;width:4px;height:4px;opacity:.01;pointer-events:none;background:#000;z-index:-1";
      document.body.appendChild(d);
      const a = d.animate([{filter:"blur(0px)", opacity:.01, scale:"1"}, {filter:"blur(2px)", opacity:.02, scale:"1.04"}], {duration:120});
      a.finished.then(()=>d.remove(), ()=>d.remove());
    }catch(e){}
  };
  const idle = window.requestIdleCallback ? (fn)=>window.requestIdleCallback(fn, {timeout:2000}) : (fn)=>setTimeout(fn, 800);
  if(document.readyState === "complete") idle(warmBlur); else window.addEventListener("load", ()=>idle(warmBlur), {once:true});

  root.rowRefraction = SF.createTextUnderlay({
    container: ()=> document.getElementById("libList"),
    textSelector: ".ipodItem:not(.sel) .glassText, .ipodItem:not(.sel) .dpRowPrimary, .ipodItem:not(.sel) .dpRowSecondary",
    sampleRowSelector: ".dpStandardRow, .ipodItem",
    fadeHostSelector: ".dpRowText, .hScrollTextScrollable",
    fadeVariable: "--path-text-fade",
    fadeDefaultPx: 18,
    leftFade: (host)=> !!(host.dataset && host.dataset.scrollAway === "true")
  });
})();
