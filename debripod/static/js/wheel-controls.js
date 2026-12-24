  var btnFwd = document.getElementById("btnFwd");
  var btnPlay = document.getElementById("btnPlay");
  var btnCenter = document.getElementById("btnCenter");
  // Loaded by bootstrap before this file.  The controller owns edge pulls and
  // contextual center holds; this file retains the existing click/rotation
  // plumbing and simply yields once that controller resolves a gesture.
  var wheelInteraction = (window.DebriPod && window.DebriPod.wheelInteraction) || null;

  
  var copyStreamBtn = document.getElementById("copyStreamBtn");
  if(copyStreamBtn){
    copyStreamBtn.addEventListener("click", ()=>{
      const el = document.getElementById("directStreamLink");
      if(!el) return;
      try{
        el.focus();
        el.select();
        el.setSelectionRange(0, el.value.length);
      }catch(e){}
      const txt = el.value;
      if(navigator.clipboard && navigator.clipboard.writeText){
        navigator.clipboard.writeText(txt).catch(()=>{ try{ document.execCommand("copy"); }catch(e){} });
      }else{
        try{ document.execCommand("copy"); }catch(e){}
      }
    });
  }
  var keyboardChord = null;
  var keyboardHoldTimer = 0;
  function cancelKeyboardHold(){
    if(keyboardHoldTimer) clearTimeout(keyboardHoldTimer);
    keyboardHoldTimer = 0;
  }
  // Shift + key1 runs its hold action after 320 ms unless a chord key arrives first.
  function startKeyboardHold(control){
    cancelKeyboardHold();
    keyboardHoldTimer = setTimeout(()=>{
      keyboardHoldTimer = 0;
      if(keyboardChord) keyboardChord.clear();
      dispatchControl("hold", control).catch(()=>{});
    }, 320);
  }
  function keyboardWheel(){ return (window.DebriPod && DebriPod.wheelInteraction) || null; }
  function keyboardActionOpen(){
    const w = keyboardWheel();
    return !!(w && typeof w.keyboardActionActive === "function" && w.keyboardActionActive());
  }
  // Z, C, X and F run the same commands as their touch gestures.
  function runKeyboardToggle(name){
    const root = window.DebriPod || {};
    const dispatcher = root.controlDispatcher;
    const kbWheel = keyboardWheel();
    if(name === "lyrics"){
      if(!nowPlaying || nowPlaying.style.display !== "block") return;
      const open = !!(root.lyrics && root.lyrics.isOpen && root.lyrics.isOpen());
      if(dispatcher) Promise.resolve(dispatcher.execute(open ? "close_lyrics" : "open_lyrics")).catch(()=>{});
    }else if(name === "info_panel"){
      const open = !!(root.rowSystem && root.rowSystem.isPanelOpen && root.rowSystem.isPanelOpen());
      if(dispatcher) Promise.resolve(dispatcher.execute(open ? "close_info_panel" : "open_info_panel")).catch(()=>{});
    }else if(name === "random"){
      if(kbWheel) Promise.resolve(kbWheel.triggerRandom()).catch(()=>{});
    }else if(name === "pills"){
      if(typeof root.togglePlaybackPillsFromArt === "function") root.togglePlaybackPillsFromArt();
    }else if(name === "fullscreen"){
      if(kbWheel) Promise.resolve(kbWheel.requestFullscreen()).catch(()=>{});
    }
  }

  function dispatchControl(gesture, control, details){
    try{
      const dispatcher = window.DebriPod && DebriPod.controlDispatcher;
      if(!dispatcher || typeof dispatcher.dispatch !== "function") return Promise.resolve();
      return dispatcher.dispatch(gesture, control, details || {});
    }catch(error){
      return Promise.reject(error);
    }
  }

  // Preserve every wheel detent, but apply at most one selection update per
  // paint. A direction reversal cancels pending distance rather than leaving
  // a timed backlog that continues after the finger lifts.
  let selectionStepFrame=0, selectionStepDelta=0;
  function cancelSelectionStepQueue(){
    if(selectionStepFrame) cancelAnimationFrame(selectionStepFrame);
    selectionStepFrame=0;selectionStepDelta=0;
  }
  function flushSelectionStepQueue(){
    const delta=selectionStepDelta;
    cancelSelectionStepQueue();
    if(delta) dispatchControl("wheel_step",delta>0?"scroll_forward":"scroll_back",{steps:Math.abs(delta)}).catch(()=>{});
  }
  function queueSelectionStep(control, steps){
    const count=Math.max(1,Number(steps)||1);
    if(control!=="scroll_forward" && control!=="scroll_back") return dispatchControl("wheel_step",control);
    if(nowPlaying && nowPlaying.style.display==="block") return dispatchControl("wheel_step",control,{steps:count});
    const direction=control==="scroll_forward"?1:-1;
    if(selectionStepDelta && Math.sign(selectionStepDelta)!==direction) selectionStepDelta=0;
    selectionStepDelta+=direction*count;
    if(!selectionStepFrame) selectionStepFrame=requestAnimationFrame(flushSelectionStepQueue);
    return Promise.resolve();
  }
  window.cancelSelectionStepQueue=cancelSelectionStepQueue;

  var wheelCenterAnimation = null;
  function pulseWheelCenter(){
    try{
      if(!btnCenter) return;
      if(wheelCenterAnimation) wheelCenterAnimation.cancel();
      const amount = clampNumber(uiSettings.centerBounceAmount, DEFAULT_UI_SETTINGS.centerBounceAmount, 0, .3);
      const duration = clampNumber(uiSettings.centerBounceDuration, DEFAULT_UI_SETTINGS.centerBounceDuration, 0, 1000);
      const overshoot = clampNumber(uiSettings.centerBounceOvershoot, DEFAULT_UI_SETTINGS.centerBounceOvershoot, 0, 1.4);
      const initialScale=parseFloat(btnCenter.style.scale)||1;
      const pose=scale=>({scaleX:scale,scaleY:scale});
      wheelCenterAnimation=window.LiquidGlassMotion.animate({duration,visible:()=>btnCenter.getClientRects().length>0,frames:[
        {value:pose(initialScale),offset:0},{value:pose(1+amount),offset:.32},
        {value:pose(1-amount*.28*overshoot),offset:.66},{value:pose(1+amount*.08*overshoot),offset:.86},{value:pose(1),offset:1}
      ],update:geometry=>{
        btnCenter.style.scale=geometry.scaleX+" "+geometry.scaleY;
        markFrameWork({metrics:true,render:true,keepAlive:true});
      },complete:()=>{btnCenter.style.scale="";markFrameWork({metrics:true,render:true});}});
    }catch(e){}
  }

  function triggerWheelClickTilt(zone){
    try{
      cacheWheelGlassTiltRect();
      const maxTilt = normalizeWheelRotationMaxDegrees(wheelRotationMaxDegrees) * clampNumber(uiSettings.wheelClickTiltAmount, DEFAULT_UI_SETTINGS.wheelClickTiltAmount, 0, 1);
      let rotX = 0;
      let rotY = 0;
      const z = String(zone || "");
      if(z === "top") rotX = maxTilt;
      else if(z === "bottom") rotX = -maxTilt;
      else if(z === "left") rotY = -maxTilt;
      else if(z === "right") rotY = maxTilt;
      else rotX = -maxTilt * 0.35;
      setWheelTiltTarget(rotX, rotY, Math.max(20, clampNumber(uiSettings.wheelTiltRampDuration, DEFAULT_UI_SETTINGS.wheelTiltRampDuration, 0, 1000) * 0.65));
      setTimeout(()=>{
        try{ setWheelTiltTarget(0, 0, clampNumber(uiSettings.wheelTiltReleaseDuration, DEFAULT_UI_SETTINGS.wheelTiltReleaseDuration, 0, 1200)); }catch(e){}
      }, Math.max(45, clampNumber(uiSettings.wheelTiltRampDuration, DEFAULT_UI_SETTINGS.wheelTiltRampDuration, 0, 1000)));
    }catch(e){}
  }

  btnCenter.addEventListener("animationend", (ev)=>{
    try{ if(ev.animationName === "wheelCenterPulse") btnCenter.classList.remove("centerPulse"); }catch(e){}
  });

  function performWheelButtonTap(zone, control, options){
    cancelSelectionStepQueue();
    triggerWheelClickTilt(zone);
    if(options && options.pulse) pulseWheelCenter();
    vibeTick();
    if(nowPlaying.style.display === "block" && !(options && options.skipPlaybackPill)) playbackPillActivity(false, "wheel button");
    dispatchControl("tap", control).catch(()=>{});
  }

  function bindWheelButton(el, zone, control, options){
    if(!el) return;
    let active = null;
    const clear = ()=>{
      if(active && active.timer) clearTimeout(active.timer);
      active = null;
    };
    el.addEventListener("pointerdown", (ev)=>{
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(e){}
      if(active) clear();
      const startX = ev.clientX;
      const startY = ev.clientY;
      active = {id:ev.pointerId, long:false, moved:false, timer:0, x:startX, y:startY};
      try{ el.setPointerCapture(ev.pointerId); }catch(e){}
      triggerWheelClickTilt(zone);
      if(options && options.pulse) pulseWheelCenter();
      startWheelRotationPointer(ev, true);
      active.timer = setTimeout(()=>{
        if(!active || active.moved) return;
        active.long = true;
        suppressWheelClicks(700);
        vibeTick();
        if(control === "center" && !(typeof activeRangeEditor === "function" && activeRangeEditor()) && wheelInteraction && typeof wheelInteraction.enterActionMode === "function"){
          const wheelState = typeof wheelInteraction.state === "function" ? wheelInteraction.state() : "";
          if(wheelState !== "contextual_wheel_action_mode" && wheelState !== "action_dead_zone" && wheelState !== "action_target_selected") wheelInteraction.enterActionMode();
        }else{
          dispatchControl("hold", control).catch(()=>{});
        }
      }, 320);
    }, {passive:false});
    el.addEventListener("pointermove", (ev)=>{
      if(!active || active.id !== ev.pointerId) return;
      // No button held (trackpad hover after a missed pointerup): never turn the wheel.
      if(ev.pointerType === "mouse" && !ev.buttons) return;
      const dist = Math.hypot((ev.clientX || 0) - active.x, (ev.clientY || 0) - active.y);
      // Same 8 px slop as wheel rotation (dragPx) and the centre-hold check in wheel-interaction.js.
      if(dist >= 8){
        active.moved = true;
        if(active.timer){
          clearTimeout(active.timer);
          active.timer = 0;
        }
        moveWheelRotationPointer(ev);
      }
      try{ ev.preventDefault(); ev.stopPropagation(); }catch(e){}
    }, {passive:false});
    const finish = (ev)=>{
      if(active && active.id === ev.pointerId){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(e){}
        const controllerConsumed = wheelInteraction && typeof wheelInteraction.consumePointer === "function" ? wheelInteraction.consumePointer() : false;
        const shouldTap = !controllerConsumed && !active.long && !active.moved;
        const wasDrag = active.moved;
        clear();
        suppressWheelClicks(500);
        // Always end the press: a tap left wheelPointerDown set, so later pointer moves (a trackpad
        // reporting buttons on hover) turned the wheel without a click (volume/seek on Now Playing).
        wheelPointerEnd();
        if(shouldTap) performWheelButtonTap(zone, control, options);
      }
    };
    el.addEventListener("pointerup", finish, {passive:false});
    el.addEventListener("pointercancel", (ev)=>{ try{ ev.stopPropagation(); }catch(e){} clear(); wheelPointerEnd(ev); }, {passive:false});
    el.addEventListener("click", (ev)=>{
      if(isWheelClickSuppressed()){
        try{ ev.preventDefault(); ev.stopPropagation(); }catch(e){}
        return;
      }
      performWheelButtonTap(zone, control, options);
    });
  }

  bindWheelButton(btnMenu, "top", "top", {skipPlaybackPill:true});
  bindWheelButton(btnRev, "left", "left");
  bindWheelButton(btnFwd, "right", "right");
  bindWheelButton(btnPlay, "bottom", "bottom");
  bindWheelButton(btnCenter, "center", "center", {pulse:true});

  updateWheelLabels();

  function keyboardInputTarget(tgt){
    return !!(tgt && (tgt.tagName === "INPUT" || tgt.tagName === "TEXTAREA" || tgt.tagName === "SELECT" || tgt.isContentEditable));
  }

  function rowFromEventTarget(tgt){
    try{
      return tgt && tgt.closest ? tgt.closest(".ipodItem[data-index]") : null;
    }catch(e){
      return null;
    }
  }

  if(libList && !libList._dpContextMenuBound){
    libList._dpContextMenuBound = true;
    libList.addEventListener("contextmenu", (ev)=>{
      try{
        if(keyboardInputTarget(ev.target)) return;
        ev.preventDefault();
        ev.stopPropagation();
        const row = rowFromEventTarget(ev.target);
        if(row && row.dataset && row.dataset.index != null){
          const idx = Number(row.dataset.index);
          if(Number.isFinite(idx) && idx >= 0 && idx < (state.items || []).length){
            setSelectionFast(idx);
          }
        }
        if(DebriPod.rowSystem && nowPlaying.style.display !== "block") DebriPod.rowSystem.setPanelOpen(true);
      }catch(e){}
    });
  }

  // The only place a tap or click on a list row runs its action. Rows must not
  // add their own handlers for that: the action would then run twice.
  function activateListRow(target){
    if(keyboardInputTarget(target)) return false;
    const row = rowFromEventTarget(target);
    if(!row || !row.dataset || row.dataset.index == null) return false;
    const index = Number(row.dataset.index);
    if(!Number.isFinite(index) || index < 0 || index >= (state.items || []).length) return false;
    const item = state.items[index];
    if(!item) return false;
    setSelectionFast(index);
    if(item.disabled) return true;
    // A second tap on an open slider switches between the wheel and typing.
    if(typeof rangeEditorOwnsIndex === "function" && rangeEditorOwnsIndex(index)){
      if(rangeEditorWheelActive()) openRangeEditorKeyboard();
      else armRangeEditorWheel();
      return true;
    }
    Promise.resolve(selectItem(item)).catch((error)=>{
      reportUiStatus(String(error && error.message ? error.message : error), "warn");
    });
    return true;
  }

  if(libList && !libList._dpDirectTapBound){
    libList._dpDirectTapBound = true;
    let tap = null;
    libList.addEventListener("touchstart", (ev)=>{
      const touch = ev.touches.length === 1 ? ev.touches[0] : null;
      tap = touch && !keyboardInputTarget(ev.target) ? {x:touch.clientX, y:touch.clientY} : null;
    }, {passive:true});
    libList.addEventListener("touchmove", (ev)=>{
      const touch = ev.touches[0];
      if(tap && touch && (Math.abs(touch.clientX - tap.x) > 9 || Math.abs(touch.clientY - tap.y) > 9)) tap = null;
    }, {passive:true});
    libList.addEventListener("touchcancel", ()=>{ tap = null; }, {passive:true});
    libList.addEventListener("touchend", (ev)=>{
      if(!tap || !ev.cancelable) return;
      tap = null;
      // Without this the browser follows up with mouse events and a click. They
      // would activate the row again, or whatever replaced it on screen, and
      // take focus away from an input the tap just opened.
      ev.preventDefault();
      // That also skips the usual blur of the input that was being edited.
      const editing = document.activeElement;
      if(keyboardInputTarget(editing)) editing.blur();
      activateListRow(ev.target);
    }, {passive:false});
    // Mouse and pen, and touches the browser did not let us handle above.
    libList.addEventListener("click", (ev)=>{ activateListRow(ev.target); });
  }
  // rotation scroll on wheel ring
  var wheelPointerDown = false;
  var dragging = false;
  var lastAngle = 0;
  var accum = 0;
  var wheelStartX = 0;
  var wheelStartY = 0;
  var wheelDownOnButton = false;
  var wheelClickSuppressUntil = 0;
  var wheelPointerRect = null;
  var step = 18;
  var dragPx = 8;

  // A long press on a wheel label must remain a wheel gesture rather than
  // starting native text selection or drag handling.
  ["selectstart", "dragstart", "contextmenu"].forEach((eventName)=>{
    wheel.addEventListener(eventName, (ev)=>{
      ev.preventDefault();
    });
  });

  function isWheelClickSuppressed(){
    return Date.now() < wheelClickSuppressUntil;
  }
  function suppressWheelClicks(ms){
    const dur = Number(ms || 0);
    const until = Date.now() + (dur > 0 ? dur : 0);
    if(until > wheelClickSuppressUntil) wheelClickSuppressUntil = until;
  }

  function angleFromEvent(ev){
    const rect = wheelPointerRect || wheel.getBoundingClientRect();
    const cx = rect.left + rect.width/2;
    const cy = rect.top + rect.height/2;
    const x = (ev.clientX - cx);
    const y = (ev.clientY - cy);
    return Math.atan2(y, x) * 180 / Math.PI;
  }

  function normDelta(a, b){
    let d = a - b;
    while(d > 180) d -= 360;
    while(d < -180) d += 360;
    return d;
  }

  function startWheelRotationPointer(ev, downOnButton){
    wheelPointerDown = true;
    dragging = false;
    wheelDownOnButton = !!downOnButton;
    wheelStartX = ev.clientX;
    wheelStartY = ev.clientY;
    wheelPointerRect = wheel.getBoundingClientRect();
    lastAngle = angleFromEvent(ev);
    accum = 0;
    cacheWheelGlassTiltRect();
  }

  function moveWheelRotationPointer(ev){
    if(!wheelPointerDown) return;
    if(wheelInteraction && wheel.classList.contains("wheelInteractionResolved")) return;
    // Wait for edge intent before allowing the same motion to scroll rows.
    if(wheelInteraction && [wheelInteraction.STATES.POTENTIAL_EDGE,wheelInteraction.STATES.POTENTIAL_VERTICAL].includes(wheelInteraction.state())) return;
    const events = (typeof ev.getCoalescedEvents === "function") ? ev.getCoalescedEvents() : null;
    const moveEvents = (events && events.length) ? events : [ev];
    const latestEv = moveEvents[moveEvents.length - 1] || ev;

    if(!dragging){
      const dx = (latestEv.clientX - wheelStartX);
      const dy = (latestEv.clientY - wheelStartY);
      const dist = Math.hypot(dx, dy);
      if(dist < dragPx) return;

      dragging = true;
      if(wheelDownOnButton){
        // User started on a button area but is dragging, treat as wheel rotation.
        suppressWheelClicks(450);
      }
      try{ wheel.setPointerCapture(ev.pointerId); }catch(e){}
      try{ ev.preventDefault(); }catch(e){}
    }

    if(!dragging) return;
    applyWheelGlassTilt(latestEv);

    for(const mev of moveEvents){
      const ang = angleFromEvent(mev);
      const d = normDelta(ang, lastAngle);
      lastAngle = ang;
      accum += d;
    }

    if(Math.abs(accum) >= step){
      const steps = Math.trunc(accum / step);
      const count = Math.abs(steps);
      const control = steps > 0 ? "scroll_forward" : "scroll_back";
      for(let i = 0; i < count; i++) queueSelectionStep(control).catch(()=>{});
      accum -= steps * step;
      if(nowPlaying.style.display === "block" && seekMode) showPlaybackPills(true, "seek wheel step");
      if(nowPlaying.style.display !== "block"){
        try{ if(typeof setLibSelectionStretch === "function") setLibSelectionStretch(accum / step); }catch(e){}
      }
    }else if(nowPlaying.style.display !== "block"){
      try{ if(typeof setLibSelectionStretch === "function") setLibSelectionStretch(accum / step); }catch(e){}
    }
  }

  wheel.addEventListener("pointerdown", (ev)=>{
    let downOnButton = false;
    try{
      if(ev.target === btnCenter) downOnButton = true;
      else if(ev.target && ev.target.closest && ev.target.closest(".wheelBtn")) downOnButton = true;
    }catch(e){
      downOnButton = false;
    }
    startWheelRotationPointer(ev, downOnButton);

    // Avoid capturing immediately so taps on buttons stay reliable.
    // If the user drags, we will capture on move after a small threshold.
  }, {passive:false});

  wheel.addEventListener("pointermove", (ev)=>{
    // A mouse with no button held is only hovering; it must not turn the wheel. If a drag is still
    // marked as down here, its pointerup was lost (Safari tap-to-click): end it instead of rotating.
    if(ev.pointerType === "mouse" && !ev.buttons){
      if(wheelPointerDown) wheelPointerEnd(ev);
      return;
    }
    moveWheelRotationPointer(ev);
  }, {passive:false});

  function wheelPointerEnd(event){
    if(event && event.type === "pointercancel") cancelSelectionStepQueue();
    else flushSelectionStepQueue();
    wheelPointerDown = false;
    dragging = false;
    wheelDownOnButton = false;
    wheelPointerRect = null;
    try{ if(typeof setLibSelectionStretch === "function") setLibSelectionStretch(0); }catch(e){}
    resetWheelGlassTilt();
  }

  wheel.addEventListener("pointerup", wheelPointerEnd, {passive:false});
  wheel.addEventListener("pointercancel", wheelPointerEnd, {passive:false});
  // A release anywhere ends the press, also when it happens off the wheel before capture
  // (otherwise the wheel stays "pressed" and plain pointer moves keep turning it).
  ["pointerup", "pointercancel"].forEach((type)=>{
    window.addEventListener(type, (ev)=>{ if(wheelPointerDown) wheelPointerEnd(ev); }, {capture:true, passive:true});
  });

  // keyboard and mouse wheel bindings
  window.addEventListener("wheel", (ev)=>{
    // Let normal browser zoom and text input scrolling work.
    if(ev.ctrlKey) return;
    const tgt = ev.target;
    if(keyboardInputTarget(tgt)) return;
    if(tgt && tgt.closest && tgt.closest(".npLyrics")) return;

    try{ if(isLibraryTabActive()) pathPillActivity(false); }catch(e){}

    // An open info panel scrolls with the wheel instead of moving the selection.
    try{
      const panelEl = tgt && tgt.closest ? tgt.closest(".dpContextPanel") : null;
      const rowApi = window.DebriPod && DebriPod.rowSystem;
      if(panelEl && rowApi && typeof rowApi.isPanelOpen === "function" && rowApi.isPanelOpen()){
        ev.preventDefault();
        if(typeof rowApi.scrollPanel === "function") rowApi.scrollPanel(ev.deltaY);
        return;
      }
    }catch(e){}

    try{
      const overList = !!(libList && tgt && tgt.closest && tgt.closest("#libList"));
      if(overList && nowPlaying.style.display !== "block") return;
    }catch(e){}

    ev.preventDefault();
    const dir = ev.deltaY > 0 ? 1 : -1;
    queueSelectionStep(dir > 0 ? "scroll_forward" : "scroll_back").catch(()=>{});
    if(nowPlaying.style.display !== "block"){
      try{ if(typeof setLibSelectionStretch === "function") setLibSelectionStretch(dir * 0.35); }catch(e){}
      setTimeout(()=>{ try{ if(typeof setLibSelectionStretch === "function") setLibSelectionStretch(0); }catch(e){} }, 90);
    }
  }, {passive:false});

  window.addEventListener("keydown", (ev)=>{

    // Don't hijack typing inside inputs/textareas/selects/contenteditable elements
    const tgt = ev.target;
    if(tgt && tgt.closest && tgt.closest(".npLyrics")) return;
    if(keyboardInputTarget(tgt)){
      if(typeof rangeEditorWheelActive === "function" && rangeEditorWheelActive() && (ev.key === "ArrowUp" || ev.key === "ArrowDown")){
        ev.preventDefault();
        adjustRangeEditor(ev.key === "ArrowUp" ? -1 : 1);
      }
      return;
    }

    try{ if(isLibraryTabActive()) pathPillActivity(false); }catch(e){}

    const api = window.DebriPod && DebriPod.controlDispatcherApi;
    if(!keyboardChord && api && api.createShiftChord) keyboardChord = api.createShiftChord();
    const keyFlags = {
      shift:ev.shiftKey, ctrl:ev.ctrlKey, alt:ev.altKey, meta:ev.metaKey, repeat:ev.repeat, actionOpen:keyboardActionOpen(),
    };
    // A new key press (not auto-repeat) ends a pending Shift hold; a chord key decides below.
    if(!ev.repeat) cancelKeyboardHold();
    const binding = keyboardChord ? keyboardChord.keydown(ev.key, keyFlags) : (api && api.resolveKeyboardBinding ? api.resolveKeyboardBinding(ev.key, keyFlags) : null);
    if(!binding){
      // A held Space repeats without a binding. Block it, or a focused video toggles itself (m23601).
      if(ev.key === " " && !ev.ctrlKey && !ev.altKey && !ev.metaKey) ev.preventDefault();
      return;
    }
    ev.preventDefault();
    // Shift + direction starts a chord; its hold runs after 320 ms unless a chord key arrives first.
    if(binding.type === "chord_start"){ startKeyboardHold(binding.control); return; }
    if(binding.type === "hold"){ dispatchControl("hold", binding.control).catch(()=>{}); return; }
    if(binding.type === "toggle"){ runKeyboardToggle(binding.name); return; }
    if(binding.type === "action_open"){ const kbWheel = keyboardWheel(); if(kbWheel) kbWheel.beginKeyboardAction(); return; }
    if(binding.type === "action_pick"){ const kbWheel = keyboardWheel(); if(kbWheel) kbWheel.pickKeyboardAction(binding.position); return; }
    if(binding.type === "action_cancel"){ const kbWheel = keyboardWheel(); if(kbWheel) kbWheel.cancelKeyboardAction("escape"); return; }
    const control = binding.type === "tap" ? binding.control : "";
    if(!control) return;
    if(control === "center") pulseWheelCenter();
    if(control === "scroll_forward" || control === "scroll_back") queueSelectionStep(control, binding.steps).catch(()=>{});
    else dispatchControl("keyboard", control).catch(()=>{});
  });

  // A focused video's own controls toggle it when Space is released (m23601). They act before the
  // event bubbles up to window, so this has to run in the capture phase.
  window.addEventListener("keyup", (ev)=>{
    if(ev.key !== " " || ev.ctrlKey || ev.altKey || ev.metaKey) return;
    const tgt = ev.target;
    if(keyboardInputTarget(tgt) || (tgt && tgt.closest && tgt.closest(".npLyrics"))) return;
    ev.preventDefault();
  }, {capture:true, passive:false});

  window.addEventListener("keyup", (ev)=>{
    if(ev.key === "q" || ev.key === "Q" || ev.key === "e" || ev.key === "E") cancelSelectionStepQueue();
    // Releasing the chord key before 320 ms cancels its hold; releasing Shift ends the chord.
    if(keyboardChord && keyboardChord.keyup(ev.key)) cancelKeyboardHold();
    if(ev.key === "Shift"){ cancelKeyboardHold(); if(keyboardChord) keyboardChord.clear(); }
    // Releasing Shift without a pick cancels keyboard action mode.
    if(ev.key === "Shift"){ const kbWheel = keyboardWheel(); if(kbWheel) kbWheel.cancelKeyboardAction("shift_released"); }
  }, {passive:true});



async function maybeOpenFromUrl(){
  try{
    if(window.DebriPod && DebriPod.linkIntake && typeof DebriPod.linkIntake.consumeDeepLinks === "function"){
      await DebriPod.linkIntake.consumeDeepLinks();
    }
    const p = new URLSearchParams(location.search || "");
    const rid = (p.get("root_id") || "").trim();
    if(!rid) return;
    const rel = (p.get("rel") || "").trim();
    const cfg = await loadConfig();
    const root = (cfg.roots || []).find(r => r.id === rid);
    if(!root) return;
    await viewFolder(root, rel, rel ? rel.split("/").pop() : root.name, false);
  }catch(e){}
}
