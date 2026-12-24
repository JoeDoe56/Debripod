(function(){
  const root = window.DebriPod = window.DebriPod || {};
  let button = null;
  let overlay = null;
  let timer = 0;
  let buttonVisible = false;
  let tapCount = 0;
  let tapStartedAt = 0;
  let tapTimer = 0;

  function toggleOverlay(){
    const s = settings();
    if(!s) return;
    s.performanceOverlayText = !s.performanceOverlayText;
    save();
    refresh();
  }

  // Delay the normal click action until a rapid triple tap can be ruled out.
  function tapButton(event){
    const now = Number(event.timeStamp) || 0;
    if(tapCount && now - tapStartedAt > 550){
      if(tapTimer) clearTimeout(tapTimer);
      tapTimer = 0;
      tapCount = 0;
    }
    if(!tapCount) tapStartedAt = now;
    tapCount++;
    if(tapTimer) clearTimeout(tapTimer);
    if(tapCount === 3){
      tapCount = 0;
      tapTimer = 0;
      buttonVisible = !buttonVisible;
      refresh();
      return;
    }
    tapTimer = setTimeout(()=>{
      const single = tapCount === 1;
      tapCount = 0;
      tapTimer = 0;
      if(single && buttonVisible) toggleOverlay();
    }, 550 - (now - tapStartedAt));
  }

  function settings(){
    try{ return root.uiSettings && root.uiSettings.settings ? root.uiSettings.settings : window.uiSettings; }catch(e){ return null; }
  }

  function save(){
    try{ if(root.uiSettings && root.uiSettings.saveUiSettings) root.uiSettings.saveUiSettings(settings()); }catch(e){}
  }

  function ensure(){
    if(!button){
      button = document.createElement("button");
      button.type = "button";
      button.className = "dpPerfButton";
      button.setAttribute("data-liquid-overlay-exempt", "");
      button.textContent = "P";
      button.setAttribute("aria-label", "Performance overlay");
      button.style.touchAction = "manipulation";
      button.style.transition = "opacity 220ms ease";
      button.addEventListener("click", tapButton);
      document.body.appendChild(button);
      tabKeyButton = document.createElement("button");
      tabKeyButton.type = "button";
      tabKeyButton.className = "dpPerfButton dpPerfTabKey";
      tabKeyButton.setAttribute("data-liquid-overlay-exempt", "");
      tabKeyButton.textContent = "T";
      tabKeyButton.setAttribute("aria-label", "Next log tab");
      tabKeyButton.style.touchAction = "manipulation";
      tabKeyButton.addEventListener("click", tapTabKey);
      document.body.appendChild(tabKeyButton);
    }
    if(!overlay){
      overlay = document.createElement("div");
      overlay.className = "dpPerfOverlay";
      overlay.setAttribute("data-liquid-overlay-exempt", "");
      overlay.setAttribute("aria-hidden", "true");
      document.body.appendChild(overlay);
    }
  }

  function placeButton(){
    try{
      if(!button) return;
      const wheel = document.getElementById("wheel");
      const rect = wheel ? wheel.getBoundingClientRect() : null;
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      if(!rect || !rect.width || !rect.height){
        button.style.left = Math.max(8, vw - 54) + "px";
        button.style.top = Math.max(8, vh - 54) + "px";
        return;
      }
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const radius = Math.max(rect.width, rect.height) / 2;
      const dx = vw - cx;
      const dy = vh - cy;
      const len = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const edgeX = cx + (dx / len) * radius;
      const edgeY = cy + (dy / len) * radius;
      const size = 34;
      const x = Math.max(8, Math.min(vw - size - 8, (edgeX + vw) / 2 - size / 2));
      const y = Math.max(8, Math.min(vh - size - 8, (edgeY + vh) / 2 - size / 2));
      button.style.left = x.toFixed(1) + "px";
      button.style.top = y.toFixed(1) + "px";
    }catch(e){}
  }

  function compactJson(value){
    try{ return JSON.stringify(value).slice(0, 160); }catch(e){ return ""; }
  }

  let styleTable = null;
  let styleRequested = false;
  let tickCount = 0;
  let tabKeyButton = null;

  // Tall layout (phone-width) gets a T button next to P; wide layout uses the T key instead.
  function isTallLayout(){
    return (window.innerWidth || 1) <= 600;
  }

  function cycleTab(){
    const i = TAB_ORDER.indexOf(activeTab);
    activeTab = TAB_ORDER[(i + 1) % TAB_ORDER.length];
    logLines = [];
    lastLogId = 0;
    paintTabs();
    updateText();
  }
  // The T button (tall layout) and the T key (every layout) share this.
  function tapTabKey(){ cycleTab(); }
  let activeTab = "perf";
  let tabBar = null;
  let tabButtons = {};
  let lastLogId = 0;
  let logLines = [];
  let logBox = null;

  const TAB_ORDER = ["perf", "backend", "ai", "tasks", "search", "playback", "auth", "errors"];

  function tabColour(category){
    const cats = styleTable && styleTable.categories;
    const hex = cats && cats[category] && cats[category].hex;
    return hex || "#c9d1d9";
  }

  function levelColour(level){
    const lv = styleTable && styleTable.levels;
    const hex = lv && lv[level] && lv[level].hex;
    return hex || "#c9d1d9";
  }

  // Tab bar for the event categories. Built once; skipped quietly if the DOM is minimal.
  function ensureTabs(){
    if(tabBar || !overlay) return;
    try{
      tabBar = document.createElement("div");
      tabBar.className = "dpPerfTabs";
      tabBar.setAttribute("data-liquid-overlay-exempt", "");
      for(const cat of TAB_ORDER){
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = cat;
        b.addEventListener("click", ()=>{ activeTab = cat; logLines = []; lastLogId = 0; updateText(); });
        tabButtons[cat] = b;
        tabBar.appendChild(b);
      }
      overlay.appendChild(tabBar);
    }catch(e){ tabBar = null; }
  }

  function paintTabs(){
    try{
      for(const cat of TAB_ORDER){
        const b = tabButtons[cat];
        if(!b) continue;
        b.style.color = tabColour(cat);
        b.style.fontWeight = cat === activeTab ? "700" : "400";
        b.style.textDecoration = cat === activeTab ? "underline" : "none";
      }
    }catch(e){}
  }

  function spanColour(style){
    const tones = styleTable && styleTable.tones;
    const hex = tones && tones[style] && tones[style].hex;
    return hex || (styleTable && styleTable.neutral && styleTable.neutral.hex) || "#c9d1d9";
  }

  function kindColour(category, kind){
    const table = styleTable && styleTable.kinds && styleTable.kinds[category];
    const hex = table && table[kind] && table[kind].hex;
    return hex || (styleTable && styleTable.neutral && styleTable.neutral.hex) || "#c9d1d9";
  }

  // Draw log lines as coloured pieces: level badge, kind label, then the event's spans (or the message).
  function paintLogs(){
    try{
      if(!overlay) return;
      if(!logBox){
        logBox = document.createElement("div");
        logBox.className = "dpPerfLog";
      }
      // overlay.textContent = ... detaches children, so re-attach on every paint.
      overlay.appendChild(logBox);
      while(logBox.firstChild) logBox.removeChild(logBox.firstChild);
      for(const line of logLines){
        const row = document.createElement("div");
        const pieces = [
          {text: line.level.toUpperCase(), color: levelColour(line.level)},
          {text: " "}
        ];
        if(line.kind) pieces.push({text: line.kind + " ", color: kindColour(line.category, line.kind)});
        if(line.spans.length){
          for(const sp of line.spans) pieces.push({text: String(sp.text || ""), color: spanColour(sp.style)});
        } else {
          pieces.push({text: line.message, color: spanColour("neutral")});
        }
        for(const piece of pieces){
          const span = document.createElement("span");
          span.textContent = piece.text;
          if(piece.color) span.style.color = piece.color;
          row.appendChild(span);
        }
        logBox.appendChild(row);
      }
    }catch(e){}
  }

  // Pull new events for the active tab from the shared event hub (owner only; skipped otherwise).
  async function pullLogs(){
    try{
      const apiGet = root.apiClient && root.apiClient.apiGet;
      if(!apiGet) return;
      const body = await apiGet("/api/logs?categories=" + encodeURIComponent(activeTab) + "&after=" + lastLogId + "&limit=20", {networkOnly:true, skipMirror:true});
      const events = (body && body.events) || [];
      for(const ev of events){
        logLines.push({
          category: String(ev.category || activeTab),
          level: String(ev.level || "info"),
          kind: String(ev.kind || ""),
          message: String(ev.message || ""),
          spans: Array.isArray(ev.spans) ? ev.spans : []
        });
        if(ev.id > lastLogId) lastLogId = ev.id;
      }
      logLines = logLines.slice(-5);
    }catch(e){}
  }

  // Shared colour/label table from GET /api/logs/style (owner only; silently skipped otherwise).
  async function loadStyle(){
    if(styleRequested) return;
    styleRequested = true;
    try{
      const apiGet = root.apiClient && root.apiClient.apiGet;
      if(apiGet) styleTable = await apiGet("/api/logs/style", {networkOnly:true, skipMirror:true});
    }catch(e){ styleTable = null; }
  }

  // Post one perf sample to the backend event hub every 10 seconds (rate-limited server side).
  async function reportSample(stats){
    try{
      const apiPost = root.apiClient && root.apiClient.apiPost;
      if(!apiPost) return;
      await apiPost("/api/logs/client", {events:[{
        level: Number(stats.longFrames || 0) > 0 ? "warn" : "ok",
        message: "fps " + Math.round(Number(stats.fps || 0)) + " long " + Number(stats.longFrames || 0),
        source: "overlay",
        kind: "fps",
        fields: {fps: Math.round(Number(stats.fps || 0)), longFrames: Number(stats.longFrames || 0)}
      }]}, {networkOnly:true, skipMirror:true});
    }catch(e){}
  }

  async function updateText(){
    try{
      if(!overlay || overlay.hidden) return;
      if(!styleRequested) loadStyle();
      ensureTabs();
      paintTabs();
      tickCount++;
      await pullLogs();
      const stats = root.frameScheduler && root.frameScheduler.stats ? root.frameScheduler.stats() : {};
      const rows = root.listDiagnostics && root.listDiagnostics.rows ? root.listDiagnostics.rows() : {};
      const sync = root.clientSync && root.clientSync.getStateSummary ? root.clientSync.getStateSummary() : null;
      const timings = root.apiClient && root.apiClient.recentTimings ? root.apiClient.recentTimings().slice(-3).reverse() : [];
      let backend = null;
      try{
        const apiGet = root.apiClient && root.apiClient.apiGet;
        if(apiGet) backend = await apiGet("/api/performance", {networkOnly:true, skipMirror:true});
      }catch(e){ backend = null; }
      const renderers = root.liquidDiagnostics && root.liquidDiagnostics.renderers ? root.liquidDiagnostics.renderers() : [];
      const version = (backend && backend.version) || window.DEBRIPOD_APP_INFO || {};
      overlay.textContent = [
        "fps " + Math.round(Number(stats.fps || 0)) + " long " + Number(stats.longFrames || 0),
        "rows " + Number(rows.visible || 0) + "/" + Number(rows.total || 0) + (rows.virtualized ? " virtual" : ""),
        "liquid " + renderers.map(r=>String(r.key || "?") + ":" + (r.visible ? "on" : "off") + " " + Number(r.visibleLensCount || 0) + " lens " + Math.round(Number(r.averageRenderSubmissionMs || 0) * 10) / 10 + "ms " + Number(r.sourceRefreshCount || 0) + " src " + Number(r.frostSamples || 0) + " frost " + Number(r.renderScale || 1) + "x").join(" | "),
        sync ? ("sync " + compactJson(sync)) : "",
        timings.map(t=>String(t.method || "GET") + " " + String(t.status || "") + " " + Math.round(Number(t.ms || 0)) + "ms").join(" | "),
        "version " + String(version.display || version.display_version || "vdev") + " " + String(version.short_commit || "")
      ].filter(Boolean).join("\n");
      if(tabBar) overlay.appendChild(tabBar);
      paintLogs();
      if(tickCount % 10 === 0) reportSample(stats);
      placeOverlay();
    }catch(e){}
  }

  function placeOverlay(){
    try{
      if(!overlay || overlay.hidden) return;
      const wheel = document.getElementById("wheel");
      const wr = wheel ? wheel.getBoundingClientRect() : null;
      const br = button ? button.getBoundingClientRect() : null;
      const vw = window.innerWidth || 1;
      const vh = window.innerHeight || 1;
      const width = Math.min(360, Math.max(220, vw - 24));
      overlay.style.width = width + "px";
      let x = 12;
      let y = 12;
      // Wide layout: anchor the panel to the bottom so it stays off the app's top row.
      if(vw > 700) y = Math.max(12, vh - Math.min(vh * 0.46, 260) - 12);
      // Wide layout: solid backing so the log text stays readable over the menu.
      overlay.style.background = vw > 700 ? "rgba(10,12,16,0.88)" : "";
      if(wr && vw <= 700){
        const rightSpace = vw - wr.right - 16;
        const leftSpace = wr.left - 16;
        if(rightSpace >= width) x = wr.right + 8;
        else if(leftSpace >= width) x = wr.left - width - 8;
        else x = Math.max(12, Math.min(vw - width - 12, (vw - width) / 2));
        y = Math.max(12, Math.min(vh - 170, wr.top));
      }
      if(br && Math.abs(x - br.left) < 48 && Math.abs(y - br.top) < 48) y = Math.max(12, br.top - 170);
      overlay.style.left = x.toFixed(1) + "px";
      overlay.style.top = y.toFixed(1) + "px";
    }catch(e){}
  }

  function refresh(){
    ensure();
    const s = settings() || {};
    const buttonOn = buttonVisible;
    const textOn = !!s.performanceOverlayText;
    button.hidden = false;
    button.style.opacity = buttonOn ? "1" : "0";
    button.tabIndex = buttonOn ? 0 : -1;
    button.setAttribute("aria-hidden", buttonOn ? "false" : "true");
    overlay.hidden = !textOn;
    button.style.display = "block";
    overlay.style.display = textOn ? "block" : "none";
    overlay.setAttribute("aria-hidden", overlay.hidden ? "true" : "false");
    placeButton();
    if(tabKeyButton){
      // The T button goes with the P button: hidden whenever P is hidden (wide layout), and never in wide layout.
      const showTab = textOn && buttonOn && isTallLayout();
      tabKeyButton.style.display = showTab ? "block" : "none";
      tabKeyButton.style.left = ((parseFloat(button.style.left) || 0) + 38).toFixed(1) + "px";
      tabKeyButton.style.top = button.style.top || "0px";
    }
    if(timer) clearInterval(timer);
    timer = 0;
    if(!overlay.hidden){
      updateText();
      timer = setInterval(updateText, 1000);
    }
  }

  window.addEventListener("resize", refresh, {passive:true});
  window.addEventListener("orientationchange", refresh, {passive:true});
  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", refresh, {once:true});
  else refresh();
  window.addEventListener("keydown", event=>{
    if(event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    const keyName = String(event.key || "").toLowerCase();
    // T cycles the tabs in every layout while the panel is open, whether or not the T button shows.
    if(keyName !== "p" && !(keyName === "t" && overlay && !overlay.hidden)) return;
    const target = event.target;
    if(target && (target.isContentEditable || (target.closest && target.closest("input,textarea,select,[contenteditable='true']")))) return;
    event.preventDefault();
    if(keyName === "p") toggleOverlay(); else tapTabKey();
  });
  root.performanceOverlay = {refresh, toggle:toggleOverlay, testing:{tapButton, reportSample, getStyle:()=>styleTable, activeTab:()=>activeTab, setTab:(c)=>{ if(TAB_ORDER.includes(c)) activeTab = c; }, levelColour}};
})();
