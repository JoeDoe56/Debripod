  function setGlassText(el, text){
    if(!el) return el;
    const value = String(text == null ? "" : text);
    el.classList.add("glassText");
    el.setAttribute("data-text", value);
    el.setAttribute("data-liquid-ignore", "");
    el.textContent = value;
    return el;
  }

  function syncGlassText(el){
    if(!el) return el;
    el.classList.add("glassText");
    el.setAttribute("data-text", String(el.textContent || ""));
    el.setAttribute("data-liquid-ignore", "");
    return el;
  }

  function makeGlassPillText(text, extraClass){
    const span = document.createElement("span");
    span.className = "ipodPillText glassText" + (extraClass ? (" " + extraClass) : "");
    return setGlassText(span, text);
  }

  function prepareGlassPill(el, text){
    if(!el) return el;
    el.classList.add("liquidGlass");
    el.setAttribute("data-liquid-row-pill", "");
    el.appendChild(makeGlassPillText(text));
    return el;
  }

  const dpRowHeightCache = new Map();
  const dpVirtualMetrics = {
    descriptor: "",
    byKey: new Map(),
    byIndexType: new Map(),
    fallback: 55,
    standardHeight: 55,
    prefix: null,
    prefixSignature: "",
    prefixItemsVersion: -1,
    prefixRowHeightRevision: -1,
    prefixCount: -1
  };

  function virtualViewDescriptor(){
    try{
      const cur = state && state.current ? state.current : {};
      return [
        cur.kind || "",
        cur.root && cur.root.id || cur.root_id || "",
        cur.level || "",
        cur.value || "",
        cur.rel || "",
        cur.label || ""
      ].join("|");
    }catch(e){
      return "default";
    }
  }

  function rowViewMetrics(){
    const descriptor = virtualViewDescriptor();
    if(dpVirtualMetrics.descriptor !== descriptor){
      dpVirtualMetrics.descriptor = descriptor;
      dpVirtualMetrics.byKey.clear();
      dpVirtualMetrics.byIndexType.clear();
      dpVirtualMetrics.fallback = 55;
      dpVirtualMetrics.standardHeight = 55;
      dpVirtualMetrics.prefix = null;
      dpVirtualMetrics.prefixSignature = "";
    }
    return dpVirtualMetrics;
  }

  function virtualRowType(item){
    try{
      if(!item) return "empty";
      const flags = [
        item.kind || "",
        item.media || "",
        item.forceTwoLine ? "two" : "",
        item.settingRow ? "setting" : "",
        item.sub_label ? "sub" : "",
        item.expanded ? "expanded" : "",
        item.row_layout_key || (item.sub_row ? "sub-row" : ""),
        Array.isArray(item.pills) ? "p" + item.pills.length : "p0"
      ];
      return flags.join(":");
    }catch(e){
      return "unknown";
    }
  }

  function virtualItemIdentity(item, index){
    try{
      if(!item) return "idx:" + String(index || 0);
      const rootId = item.root && item.root.id || item.rootId || item.root_id || "";
      // Rows inside one page (task files, search files) share their parent's
      // task/result id, so the per-row id must come first or every row of the
      // page collapses onto one identity and selection jumps to the last one.
      const rowId = item.file_id || item.remote_path || item.source_url || "";
      const stable = item.rel || item.value || item.cat || item.action || item.task_id || item.result_id || "";
      if(rowId) return [rootId, stable, String(item.kind || ""), rowId].join("/");
      if(stable) return [rootId, stable].join("/");
      if(item.queueKind || item.queueIndex != null) return ["queue", item.queueKind || "", item.queueIndex == null ? index : item.queueIndex].join("/");
      return "idx:" + String(index || 0);
    }catch(e){
      return "idx:" + String(index || 0);
    }
  }

  function virtualMetricKey(index, item){
    return virtualRowType(item) + "|" + virtualItemIdentity(item, index);
  }

  function rowHeightCacheKey(index, item){
    return virtualViewDescriptor() + "::" + virtualMetricKey(index, item);
  }

  function invalidateVirtualPrefix(){
    try{
      dpVirtualMetrics.prefix = null;
      dpVirtualMetrics.prefixSignature = "";
    }catch(e){}
  }

  function isStandardListItem(item){
    return !["smart_playlist_rules_text", "setup_text_input", "settings_text_input"].includes(String(item && item.kind || ""));
  }

  function cachedItemHeight(index, item){
    if(isStandardListItem(item)) return rowViewMetrics().standardHeight;

    try{
      const metrics = rowViewMetrics();
      const key = virtualMetricKey(index, item);
      const byKey = metrics.byKey.get(key);
      if(byKey && byKey > 0) return byKey;
      const byIndex = metrics.byIndexType.get(String(index) + "|" + virtualRowType(item));
      if(byIndex && byIndex > 0) return byIndex;
      const cached = dpRowHeightCache.get(rowHeightCacheKey(index, item));
      if(cached && cached > 0) return cached;
      if(metrics && metrics.fallback) return Math.max(estimatedItemHeight(item), metrics.fallback);
    }catch(e){}
    return estimatedItemHeight(item);
  }

  function virtualHeightForIndex(index){
    try{
      return cachedItemHeight(index, state.items[index]);
    }catch(e){
      return estimatedItemHeight(state.items[index]);
    }
  }

  function virtualPrefixHeights(){
    const count = state && Array.isArray(state.items) ? state.items.length : 0;
    const metrics = rowViewMetrics();
    const itemsVersion = Number(state.itemsVersion || 0);
    const heightRevision = Number(state.rowHeightRevision || 0);
    if(metrics.prefix && metrics.prefixItemsVersion === itemsVersion && metrics.prefixRowHeightRevision === heightRevision && metrics.prefixCount === count && metrics.prefix.length === count + 1){
      return metrics.prefix;
    }
    const prefix = new Array(count + 1);
    prefix[0] = 0;
    for(let i = 0; i < count; i++){
      prefix[i + 1] = prefix[i] + Math.max(1, virtualHeightForIndex(i));
    }
    metrics.prefix = prefix;
    metrics.prefixItemsVersion = itemsVersion;
    metrics.prefixRowHeightRevision = heightRevision;
    metrics.prefixCount = count;
    return prefix;
  }

  function virtualLowerBound(prefix, target){
    let lo = 0;
    let hi = prefix.length;
    const needle = Math.max(0, Number(target || 0));
    while(lo < hi){
      const mid = (lo + hi) >> 1;
      if(prefix[mid] < needle) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function measureRenderedRowHeights(){
    try{
      if(!libList || !state || !Array.isArray(state.items)) return;
      const metrics = rowViewMetrics();
      let total = 0;
      let count = 0;
      let heightsChanged = false;
      // All standard rows share the same layout token. Measuring each newly
      // exposed item used to invalidate a full-library prefix sum every frame.
      const standardRow=libList.querySelector(".dpStandardRow");
      if(standardRow){
        const height=standardRow.getBoundingClientRect().height;
        if(height>0 && Math.abs(metrics.standardHeight-height)>.1){metrics.standardHeight=height;heightsChanged=true;}
      }
      libList.querySelectorAll(".ipodItem[data-index]").forEach((row)=>{
        const idx = Number(row.dataset.index);
        if(!Number.isFinite(idx) || !state.items[idx]) return;
        if(isStandardListItem(state.items[idx])) return;
        const fixedKind = String(state.items[idx].kind || "");
        if(fixedKind === "libsearch_result" || fixedKind === "libsearch_file" || fixedKind === "libsearch_status" || fixedKind === "libsearch_filter") return;
        const h = row.getBoundingClientRect ? row.getBoundingClientRect().height : row.offsetHeight;
        if(h > 0){
          const safeH = Math.max(24, h);
          const item = state.items[idx];
          const key = virtualMetricKey(idx, item);
          dpRowHeightCache.set(rowHeightCacheKey(idx, item), safeH);
          if(Math.abs((metrics.byKey.get(key) || 0)-safeH)>.1)heightsChanged=true;
          metrics.byKey.set(key, safeH);
          metrics.byIndexType.set(String(idx) + "|" + virtualRowType(item), safeH);
          total += safeH;
          count += 1;
        }
      });
      if(count){
        metrics.fallback = Math.max(metrics.fallback || 0, Math.ceil(total / count));
      }
      if(heightsChanged){state.rowHeightRevision = Number(state.rowHeightRevision || 0) + 1;invalidateVirtualPrefix();}
      while(dpRowHeightCache.size > 600){
        const first = dpRowHeightCache.keys().next();
        if(first.done) break;
        dpRowHeightCache.delete(first.value);
      }
    }catch(e){}
  }

  function ensureLibItemVisible(el){
    try{
      if(!libList || !el) return;
      const cs = window.getComputedStyle ? window.getComputedStyle(libList) : null;
      const padTop = cs ? (parseFloat(cs.paddingTop || "0") || 0) : 0;
      const padBottom = cs ? (parseFloat(cs.paddingBottom || "0") || 0) : padTop;
      const safeTop = padTop;
      const safeBottom = padBottom;
      const top = el.getBoundingClientRect().top - libList.getBoundingClientRect().top + libList.scrollTop;
      const bottom = top + el.offsetHeight;
      const viewTop = libList.scrollTop + safeTop;
      const viewBottom = libList.scrollTop + libList.clientHeight - safeBottom;
      if(top < viewTop) animateLibListScrollTo(Math.max(0, top - safeTop));
      else if(bottom > viewBottom) animateLibListScrollTo(Math.max(0, bottom + safeBottom - libList.clientHeight));
    }catch(e){}
  }

  function cancelLibListScroll(){
    if(!libList) return;
    if(libList._dpScrollAnimFrame > 0) cancelAnimationFrame(libList._dpScrollAnimFrame);
    const scheduler = window.DebriPod && DebriPod.frameScheduler;
    if(scheduler) scheduler.cancel("list-scroll-motion");
    libList._dpScrollAnimFrame = 0;
    libList._dpScrollAnimTarget = null;
  }

  function animateLibListScrollTo(targetTop){
    if(!libList || (DebriPod.listScroll && DebriPod.listScroll.isDirectScrolling())) return;
    const target = Math.max(0, Math.min(libList.scrollHeight-libList.clientHeight, Number(targetTop)||0));
    libList._dpScrollAnimTarget = target;
    if(libList._dpScrollAnimFrame) return;
    let lastTick = 0;
    let position = libList.scrollTop;
    const schedule = ()=>{
      const scheduler = DebriPod.frameScheduler;
      if(scheduler){libList._dpScrollAnimFrame=-1;scheduler.request("list-scroll-motion", frame=>tick(frame.timestamp));}
      else libList._dpScrollAnimFrame=requestAnimationFrame(tick);
    };
    const tick = now=>{
      libList._dpScrollAnimFrame=0;
      if(libList._dpScrollAnimTarget == null) return;
      const desired=Math.max(0,Math.min(libList.scrollHeight-libList.clientHeight,libList._dpScrollAnimTarget));
      const elapsed=lastTick?Math.min(50,Math.max(1,now-lastTick)):16.67;
      lastTick=now;
      const reduced=window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
      // Keep subpixel progress independently of integer scrollTop engines.
      // Reading the rounded position back each frame can stall forever.
      position=reduced?desired:position+(desired-position)*(1-Math.exp(-elapsed/65));
      const finished=Math.abs(desired-position)<.25;
      libList._dpProgrammaticUntil=performance.now()+100;
      libList.scrollTop=finished?desired:position;
      flushLibScrollFrame();
      if(!finished) schedule();
      else libList._dpScrollAnimTarget=null;
    };
    schedule();
  }

  function estimatedItemHeight(item){
    // One standard row estimate; the multiline rule editor is a dedicated
    // input surface rather than a navigation row.
    return item && item.kind === "smart_playlist_rules_text" ? 236 : 55;
  }

  function replaceListItems(nextItems, options){
    const opts = Object.assign({preserveSelection:true, preserveScroll:true, reason:"list update"}, options || {});
    // A page's first fill (search, tasks) swaps the whole list like resetList does, so entering
    // those pages gets the same page transition as every other page instead of a row mutation.
    const overlays = window.LiquidGlassOverlays;
    if(opts.pageSwap && !replaceListItems._dpSwapping && libList && libList.childElementCount && overlays && typeof overlays.replace === "function"){
      let ran = false, result;
      replaceListItems._dpSwapping = true;
      try{ if(typeof suspendLibSelectionVisual === "function") suspendLibSelectionVisual(); }catch(e){}
      try{ replaceListAnimated(overlays, ()=>{ ran = true; result = replaceListItems(nextItems, Object.assign({}, opts, {pageSwap:false})); }, {still:true}); }
      catch(e){}
      finally{ replaceListItems._dpSwapping = false; }
      if(ran) return result;
    }
    const previous = Array.isArray(state.items) ? state.items : [];
    const next = Array.isArray(nextItems) ? nextItems.slice() : [];
    let changedRows = Math.abs(previous.length - next.length);
    for(let ci=0;ci<Math.min(previous.length,next.length) && changedRows<=100;ci++) if(virtualItemIdentity(previous[ci],ci)!==virtualItemIdentity(next[ci],ci)) changedRows++;
    const oldScroll = libList ? libList.scrollTop : 0;
    const selectedIdentity = Object.prototype.hasOwnProperty.call(opts, "transitionSelectionIdentity")
      ? String(opts.transitionSelectionIdentity || "")
      : (previous[state.sel] ? virtualItemIdentity(previous[state.sel], state.sel) : "");
    const transitionApi = window.DebriPod && DebriPod.rowTransitions;
    const reducedMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    const plan = transitionApi ? transitionApi.planRowMutation(previous, next, virtualItemIdentity, selectedIdentity, {reducedMotion:reducedMotion, selectedIndex:Object.prototype.hasOwnProperty.call(opts, "transitionSelectionIdentity") ? -1 : state.sel}) : null;
    state.items = next;
    state.itemsVersion = Number(state.itemsVersion || 0) + 1;
    if(opts.preserveSelection && plan && plan.selectionIndex >= 0) state.sel = plan.selectionIndex;
    else if(typeof opts.selectionIndex === "number") state.sel = Math.max(0, Math.min(Math.max(0, next.length - 1), opts.selectionIndex));
    else state.sel = Math.max(0, Math.min(Math.max(0, next.length - 1), state.sel || 0));
    invalidateVirtualPrefix();
    renderList({rowMutation:true, preserveEntryAnchor:!!opts.preserveEntryAnchor});
    if(opts.preserveScroll && libList) libList.scrollTop = oldScroll;
    invalidateVirtualPrefix();
    return plan;
  }

  // Texts of the pills a row shows, in render order (see renderList).
  function listRowPillTexts(it){
    const out = [];
    if(!it) return out;
    if(Array.isArray(it.pills)){
      for(const p of it.pills){
        if(!p) continue;
        const text = typeof p === "string" ? p : String(p.text || "");
        if(text.trim()) out.push(text.trim());
      }
    }
    if(it.badge) out.push(String(it.badge));
    if(it.selectable) out.push(it.selected ? "Selected" : "Select");
    return out;
  }

  // Redraw the text of rows that are on screen from state.items, without
  // replacing any DOM node. Used for live updates (task progress, selection
  // toggles) so the page never rebuilds and the selection never moves.
  function patchRenderedRows(){
    if(!libList) return;
    const rowSystem = window.DebriPod && DebriPod.rowSystem;
    libList.querySelectorAll(":scope > .ipodItem[data-index]").forEach((row)=>{
      try{
        const index = Number(row.dataset.index);
        const it = state.items[index];
        if(!it) return;
        syncSelectedRowMarkers(row, index === state.sel);
        const label = row.querySelector(".ipodLabel");
        if(label && !it.label_html && it.kind !== "album" && label.getAttribute("data-text") !== String(it.label || "")) setGlassText(label, it.label || "");
        const secondary = row.querySelector(".dpRowSecondary, .ipodSubLabel");
        if(secondary && secondary.tagName !== "INPUT"){
          const text = it.sub_label ? String(it.sub_label) : (rowSystem && rowSystem.secondaryText ? rowSystem.secondaryText(it, listRowPillTexts(it)) : null);
          if(text != null && secondary.getAttribute("data-text") !== text) setGlassText(secondary, text);
        }
        row.classList.toggle("disabled", !!it.disabled);
      }catch(e){}
    });
    try{ if(typeof refreshSelectedHScrollText === "function") refreshSelectedHScrollText(); }catch(e){}
    try{ if(rowSystem && rowSystem.updatePanel) rowSystem.updatePanel(); }catch(e){}
    try{ if(typeof markFrameWork === "function") markFrameWork({render:true, textContrast:true}); }catch(e){}
  }

  // Apply a new item list. When it has the same rows (same identities and
  // kinds, in the same order) the existing item objects are updated in place
  // and only the on-screen text is patched; otherwise this falls back to a
  // normal replaceListItems, which keeps the selection on the same row.
  function updateListItemsInPlace(nextItems, options){
    const previous = Array.isArray(state.items) ? state.items : [];
    const next = Array.isArray(nextItems) ? nextItems : [];
    let same = previous.length === next.length && previous.length > 0;
    for(let i=0; same && i<next.length; i++){
      const a = previous[i], b = next[i];
      // A loading flip needs a rebuilt row: the spinner is only drawn on creation.
      if(!a || !b || String(a.kind || "") !== String(b.kind || "") || virtualItemIdentity(a, i) !== virtualItemIdentity(b, i) || !!a.disabled !== !!b.disabled || !!a.loading !== !!b.loading) same = false;
    }
    if(!same) return replaceListItems(next, Object.assign({preserveSelection:true, preserveScroll:true}, options || {}));
    for(let i=0; i<next.length; i++){
      const target = previous[i], source = next[i];
      // Keep the same object so click handlers that closed over it see the
      // new state.
      Object.keys(target).forEach((key)=>{ if(!(key in source)) delete target[key]; });
      Object.assign(target, source);
    }
    patchRenderedRows();
    return null;
  }

  let nowPlayingListSnapshot = null;

  function suspendListRenderingForNowPlaying(){
    if(!libList || nowPlayingListSnapshot) return;
    const selected = state.items[state.sel];
    nowPlayingListSnapshot = {
      selectedIdentity:selected ? virtualItemIdentity(selected, state.sel) : "",
      selectionIndex:state.sel,
      scrollTop:libList.scrollTop,
      descriptor:virtualViewDescriptor(),
      virtualWindow:libList._dpLastVirtualWindow || null
    };
    if(libList.replaceChildren) libList.replaceChildren();
    else libList.innerHTML = "";
    libList.inert = true;
    libList.setAttribute("aria-hidden", "true");
    try{ if(typeof hideTransientListGlass === "function") hideTransientListGlass("list suspended"); }catch(e){}
    try{ if(typeof destroyLibSelectionGlass === "function") destroyLibSelectionGlass("list suspended"); }catch(e){}
    try{ if(typeof invalidateLibPillGlass === "function") invalidateLibPillGlass("list suspended"); }catch(e){}
  }

  function restoreListRenderingAfterNowPlaying(){
    if(!libList || !nowPlayingListSnapshot) return;
    const snapshot = nowPlayingListSnapshot;
    nowPlayingListSnapshot = null;
    libList.inert = false;
    libList.removeAttribute("aria-hidden");
    const found = state.items.findIndex((item, index)=>virtualItemIdentity(item, index) === snapshot.selectedIdentity);
    state.sel = found >= 0 ? found : Math.max(0, Math.min(Math.max(0, state.items.length - 1), snapshot.selectionIndex));
    libList.scrollTop = snapshot.scrollTop;
    renderList({virtualScroll:true, restoringNowPlaying:true});
    libList.scrollTop = snapshot.scrollTop;
  }

  function makeInlineLoader(label){
    const loader = document.createElement("span");
    loader.className = "dpInlineLoader";
    loader.setAttribute("role", "status");
    loader.setAttribute("aria-label", String(label || "Loading"));
    loader.setAttribute("title", String(label || "Loading"));
    return loader;
  }

  function appendExpandedSubRow(li, item){
    const sub = item && item.expanded && item.sub_row;
    if(!li || !sub) return;
    li.classList.add("isExpandedRow");
    const main = document.createElement("span");
    main.className = "ipodExpandedMain";
    while(li.firstChild) main.appendChild(li.firstChild);
    li.appendChild(main);
    const row = document.createElement("span");
    row.className = "ipodExpandedSub";
    const subText = String(sub.text || sub.label || "");
    if(sub.loading) row.appendChild(makeInlineLoader(subText || "Loading"));
    const label = document.createElement("span");
    label.className = "ipodExpandedSubLabel";
    setGlassText(label, subText);
    row.appendChild(label);
    if(Array.isArray(sub.pills)){
      const pills = document.createElement("span");
      pills.className = "ipodPills";
      for(const value of sub.pills){
        const pill = document.createElement("span");
        pill.className = "ipodPill" + (typeof value === "object" && value.tone ? " " + String(value.tone) : "");
        prepareGlassPill(pill, typeof value === "object" ? String(value.text || "") : String(value || ""));
        pills.appendChild(pill);
      }
      row.appendChild(pills);
    }
    li.appendChild(row);
  }

    function nonVirtualInfoView(kind){
      const value = String(kind || "");
    return value === "roots" || value === "libinfo" || value === "media_information" || value === "youtube_comments" ||
      value === "settings" || value === "performance" || value.indexOf("settings") === 0 || value.indexOf("setup") === 0 ||
      value.indexOf("account") === 0 || value.indexOf("libinfo") === 0 || value.indexOf("libui") === 0 ||
      value.indexOf("libadvanced") === 0 || value.indexOf("libbinds") === 0 || value.indexOf("libdatabase") === 0 ||
      value.indexOf("ui_settings") === 0 || value.indexOf("range_editor") === 0;
  }

  function canVirtualizeList(){
    try{
      if(!libList || !state || !Array.isArray(state.items)) return false;
      const cur = state.current || {};
      const kind = String(cur.kind || "");
      if(!state.items.length || !kind || nonVirtualInfoView(kind)) return false;
      // Library subpages are virtual by default. Form/info pages above opt
      // out, while the row-content guard below keeps live controls safe.
      const active = document.activeElement;
      if(active && libList.contains(active) && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/i.test(active.tagName || "")) return false;
      return !state.items.some((item)=> item && (
        item.settingRow ||
        item.kind === "range_editor_input" ||
        item.kind === "range_editor_slider" ||
        item.kind === "smart_playlist_rules_text" ||
        item.kind === "playlist_edit_name" ||
        item.kind === "setting_value" ||
        item.kind === "settings_library_folder" ||
        item.kind === "settings_library_remove"
      ));
    }catch(e){
      return false;
    }
  }

  function listVirtualWindow(){
    const count = state && Array.isArray(state.items) ? state.items.length : 0;
    const enabled = canVirtualizeList();
    if(!enabled) return {enabled:false, start:0, end:count, top:0, bottom:0, visible:count, total:count};
    const prefix = virtualPrefixHeights();
    const totalHeight = prefix[count] || 0;
    const anchorOffset = Math.max(0, Number(state.pageAnchorOffset || 0));
    const viewportTop = Math.max(0, (libList.scrollTop || 0) - anchorOffset);
    const viewportBottom = Math.max(viewportTop + 1, (libList.scrollTop || 0) + Math.max(1, libList.clientHeight || 1) - anchorOffset);
    const firstVisible = Math.max(0, virtualLowerBound(prefix, viewportTop) - 1);
    const lastVisible = Math.min(count, virtualLowerBound(prefix, viewportBottom) + 1);
      const metrics = rowViewMetrics();
      const rowHeight = Math.max(1, Number(metrics.fallback || 56));
      const viewportRows = Math.max(1, Math.ceil(Math.max(1, libList.clientHeight || 1) / rowHeight));
      const velocity = Math.abs(Number(libList._dpScrollVelocity || 0));
      const transitionApi = window.DebriPod && DebriPod.rowTransitions;
      const overscan = transitionApi && typeof transitionApi.adaptiveOverscanRows === "function"
        ? transitionApi.adaptiveOverscanRows(libList.clientHeight || 1, rowHeight, velocity)
        : Math.min(16, Math.min(4, Math.max(2, Math.ceil(viewportRows * 0.25))) + Math.min(12, Math.ceil((velocity * 100) / rowHeight)));
    const start = Math.max(0, firstVisible - overscan);
    const end = Math.max(start, Math.min(count, lastVisible + overscan));
    const top = prefix[start] || 0;
    const bottom = Math.max(0, totalHeight - (prefix[end] || top));
    return {enabled:true, start, end, top, bottom, visible:end - start, total:count, height:totalHeight};
  }

  function appendVirtualSpacer(layer, height, pos){
    if(!(height > 0)) return;
    const spacer = document.createElement("li");
    spacer.className = "ipodVirtualSpacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.dataset.virtualSpacer = pos || "";
    spacer.style.height = Math.max(0, height).toFixed(1) + "px";
    layer.appendChild(spacer);
  }

  function appendPageAnchorSpacer(layer){
    const height = Math.max(0, Number(state.pageAnchorOffset || 0));
    if(!(height > 0)) return;
    const spacer = document.createElement("li");
    spacer.className = "ipodPageAnchorSpacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.style.height = height.toFixed(1) + "px";
    layer.appendChild(spacer);
  }

  function syncVirtualSpacerHeights(virtual){
    try{
      if(!libList || !virtual || !virtual.enabled) return virtual;
      const prefix = virtualPrefixHeights();
      const count = state && Array.isArray(state.items) ? state.items.length : 0;
      const top = prefix[virtual.start] || 0;
      const bottom = Math.max(0, (prefix[count] || 0) - (prefix[virtual.end] || top));
      const topSpacer = libList.querySelector('.ipodVirtualSpacer[data-virtual-spacer="top"]');
      const bottomSpacer = libList.querySelector('.ipodVirtualSpacer[data-virtual-spacer="bottom"]');
      if(topSpacer) topSpacer.style.height = Math.max(0, top).toFixed(1) + "px";
      if(bottomSpacer) bottomSpacer.style.height = Math.max(0, bottom).toFixed(1) + "px";
      virtual.top = top;
      virtual.bottom = bottom;
      virtual.height = prefix[count] || 0;
      return virtual;
    }catch(e){
      return virtual;
    }
  }

  function appendListEndSpacer(layer){
    try{
      const spacer = document.createElement("li");
      spacer.className = "ipodListEndSpacer";
      spacer.setAttribute("aria-hidden", "true");
      const extra = Math.max(0, Number(state.pageAnchorBottomSlack || 0));
      if(extra > 0){
        const rootStyle = window.getComputedStyle ? window.getComputedStyle(document.documentElement) : null;
        const edgeRoom = rootStyle ? (parseFloat(rootStyle.getPropertyValue("--dp-selected-pill-edge-room")) || 44) : 44;
        spacer.style.height = (edgeRoom + 56 + extra).toFixed(1) + "px";
      }
      layer.appendChild(spacer);
    }catch(e){}
  }

  function syncSelectedRowMarkers(row, selected){
    try{
      if(!row) return;
      row.classList.toggle("sel", !!selected);
      if(selected) row.setAttribute("data-selected-row", "");
      else row.removeAttribute("data-selected-row");
      row.querySelectorAll("[data-selected-row-text],[data-selected-row-pill-text]").forEach((el)=>{
        el.removeAttribute("data-selected-row-text");
        el.removeAttribute("data-selected-row-pill-text");
      });
      if(!selected) return;
      row.querySelectorAll(".ipodLabel, .ipodSubLabel").forEach((el)=> el.setAttribute("data-selected-row-text", ""));
      row.querySelectorAll(".ipodPillText").forEach((el)=> el.setAttribute("data-selected-row-pill-text", ""));
    }catch(e){}
  }

  function virtualOffsetForIndex(index){
    try{
      const n = Math.max(0, Math.min((state.items.length || 1) - 1, Number(index || 0)));
      const prefix = virtualPrefixHeights();
      return Math.max(0, Number(state.pageAnchorOffset || 0)) + (prefix[n] || 0);
    }catch(e){
      return 0;
    }
  }

  // #libList is exempt from sfgl's automatic text transitions (shell.html): virtual scrolling recycles rows,
  // and the observer blurred the new text in (blank rows) and left fixed-position ghosts of the old text
  // (phantom text) on fast scrolls. Page swaps still animate: the exemption is lifted only while replace()
  // snapshots the list (synchronous; the observer is disconnected during the swap's own mutation).
  function replaceListAnimated(overlays, fn, opts){
    const had = !!(libList && libList.hasAttribute && libList.hasAttribute("data-sf-transition-exempt"));
    if(had) libList.removeAttribute("data-sf-transition-exempt");
    try{ return overlays.replace(libList, fn, opts); }
    finally{ if(had && libList) libList.setAttribute("data-sf-transition-exempt", ""); }
  }

  function renderList(options){
    const renderOptions = options || {};
    // m16494: while Now Playing covers the list, nothing redraws rows behind it (a sync or watched toggle
    // used to refill them, so their text showed through video without letterboxing). Restoring draws them.
    if(nowPlayingListSnapshot && !renderOptions.restoringNowPlaying) return;
    // A new page (items changed, not a scroll or an in-place row update) swaps the
    // whole list in one blurReplace instead of every row animating its own text.
    const overlays = window.LiquidGlassOverlays;
    if(!renderOptions.inPageTransition && !resetList._dpSwapping && overlays && typeof overlays.replace === "function" && libList &&
      !renderOptions.virtualScroll && !renderOptions.rowMutation && libList.childElementCount &&
      libList._dpRenderedItemsVersion != null && libList._dpRenderedItemsVersion !== state.itemsVersion){
      let rendered = false;
      try{ replaceListAnimated(overlays, ()=>{ rendered = true; renderList(Object.assign({}, renderOptions, {inPageTransition:true})); }, {still:true}); }catch(e){}
      if(rendered) return;
    }
    const virtual = listVirtualWindow();
    const previousWindow=libList && libList._dpLastVirtualWindow;
    const reuse=!!(renderOptions.virtualScroll && libList._dpRenderedItemsVersion===state.itemsVersion);
    if(reuse && previousWindow && previousWindow.start===virtual.start && previousWindow.end===virtual.end) return;
    const prevScroll = (libList ? libList.scrollTop : 0);
    let editInputToFocus = null;
    const finishRenderingList = ()=>{
      try{
        if(!libList) return;
        libList._dpRenderingList = false;
        libList._dpRenderGuardFrame = 0;
        if(libList._dpVirtualScrollPending && libList._dpVirtualized){
          libList._dpVirtualScrollPending = false;
          scheduleVirtualListRender("pending scroll");
        }
      }catch(e){}
    };
    if(libList){
      libList._dpRenderingList = true;
      libList.style.overflowAnchor = "none";
      if(libList._dpRenderGuardFrame){
        try{ cancelAnimationFrame(libList._dpRenderGuardFrame); }catch(e){}
        libList._dpRenderGuardFrame = 0;
      }
    }
    try{
    try{ if(!renderOptions.virtualScroll && typeof hideTransientListGlass === "function") hideTransientListGlass("before list render"); }catch(e){}
    if(libList) libList.classList.toggle("dpLibraryRoot", !!(state.current && state.current.kind === "roots"));
    const desiredNodes=[];
    const itemsLayer={appendChild(node){desiredNodes.push(node);return node;}};
    const retained=reuse?new Map(Array.from(libList.querySelectorAll(":scope > .ipodItem[data-index]")).map(row=>[Number(row.dataset.index),row])):new Map();
    if(libList) libList._dpVirtualized = !!virtual.enabled;
    appendPageAnchorSpacer(itemsLayer);
    appendVirtualSpacer(itemsLayer, virtual.top, "top");
    for(let i=virtual.start;i<virtual.end;i++){
      const it = state.items[i];
      const kept=retained.get(i);
      if(kept){syncSelectedRowMarkers(kept,i===state.sel);itemsLayer.appendChild(kept);continue;}
      const li = document.createElement("li");
      li.dataset.index = String(i);
      li.dataset.liquidKey = virtualItemIdentity(it, i);
      li.dataset.kind = String((it && it.kind) || "");
      if(it && it.row_layout_key) li.dataset.rowLayoutKey = String(it.row_layout_key);

      const isSel = (i === state.sel);
      const settingsTall = (
        it.forceTwoLine ||
        it.settingRow ||
        it.kind === "setting_value" ||
        it.kind === "settings_library_folder" ||
        it.kind === "settings_library_remove"
      );
      const twoLine = (settingsTall || it.kind === "libsearch_result" || it.kind === "libsearch_file" || it.kind === "libtask_file");
      li.className = "ipodItem" + (isSel ? " sel" : "") + ((it.kind === "info" || it.kind === "loading") ? " info" : "") + (it.kind === "random" ? " random" : "") + (twoLine ? " twoLine" : "") + (settingsTall ? " settingRow" : "");
      if(it.kind === "loading") it.disabled = true;
      if(it.disabled){
        li.classList.add("disabled");
        li.setAttribute("aria-disabled", "true");
      }
      if(isSel) li.setAttribute("data-selected-row", "");

      if(it.kind === "range_editor_input"){
        const editing = !!((state.inlineRangeEditor && state.inlineRangeEditor.rangeKeyboardOpen) || (state.current && state.current.kind === "range_editor" && state.current.rangeKeyboardOpen));
        if(editing){
          li.className += " editing";
          const inp = document.createElement("input");
          inp.type = "text";
          inp.inputMode = "decimal";
          inp.className = "libInlineInput";
          inp.value = String(it.value == null ? "" : it.value);
          inp.addEventListener("input", ()=>{
            try{
              const editor = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
              if(editor){
                const parsed = Number(inp.value);
                if(Number.isFinite(parsed)){
                  const meta = editor.rangeMeta || settingRangeMeta("", 0, 1);
                  const next = rangeEditorClamp(parsed, meta, Number(editor.rangeValue || 0));
                  editor.rangeValue = next;
                  const config = editor.rangeConfig || {};
                  if(typeof config.onPreview === "function") Promise.resolve(config.onPreview(next)).catch(()=>{});
                  if(typeof syncRangeFeedback === "function") syncRangeFeedback(editor);
                  const ring = li.querySelector(".uiRing");
                  if(ring && DebriPod.uiPrimitives) DebriPod.uiPrimitives.setRing(ring, next, meta.min, meta.max);
                  if(DebriPod.rowSystem) DebriPod.rowSystem.updatePanel();
                }
              }
            }catch(e){}
          });
          inp.addEventListener("keydown", (ev)=>{
            if(ev.key === "Enter"){
              ev.preventDefault();
              let valid = false;
              try{
                const editor = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
                const parsed = Number(inp.value);
                if(editor && Number.isFinite(parsed)){
                  const meta = editor.rangeMeta || settingRangeMeta("", 0, 1);
                  editor.rangeValue = rangeEditorClamp(parsed, meta, Number(editor.rangeValue || 0));
                  valid = true;
                }
              }catch(e){}
              if(!valid) return;
              try{
                const result = applyRangeEditor();
                if(result && typeof result.catch === "function") result.catch(()=>{});
              }catch(e){}
            }
          });
          inp.addEventListener("blur", ()=>{
            const editor = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
            if(!editor || editor.committing || editor.cancelling || !editor.rangeKeyboardOpen) return;
            setTimeout(()=>{
              const active = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
              if(active === editor && !editor.committing && !editor.cancelling) cancelRangeEditor();
            }, 0);
          });
          li.appendChild(inp);
          editInputToFocus = inp;
        }else{
          const labelWrap = document.createElement("span");
          labelWrap.className = "ipodLabelWrap";
          const labelSpan = document.createElement("span");
          labelSpan.className = "ipodLabel hScrollText";
          setGlassText(labelSpan, it.label || "Value");
          labelWrap.appendChild(labelSpan);
          li.appendChild(labelWrap);
          const wrap = document.createElement("span");
          wrap.className = "ipodPills";
          const bar = document.createElement("span");
          bar.className = "ipodPill bar";
          bar.classList.add("liquidGlass");
          bar.setAttribute("data-liquid-row-pill", "");
          const fill = document.createElement("span");
          fill.className = "pillBarFill";
          fill.style.width = (Math.max(0, Math.min(1, Number(it.bar || 0))) * 100).toFixed(1) + "%";
          const txt = makeGlassPillText(String(it.value == null ? "" : it.value), "pillBarText");
          if(isSel) txt.setAttribute("data-selected-row-pill-text", "");
          bar.appendChild(fill);
          bar.appendChild(txt);
          wrap.appendChild(bar);
          if(Array.isArray(it.pills)){
            for(const p of it.pills){
              if(!p) continue;
              const sp = document.createElement("span");
              sp.className = "ipodPill";
              prepareGlassPill(sp, String(p));
              wrap.appendChild(sp);
            }
          }
          li.appendChild(wrap);
        }
        itemsLayer.appendChild(li);
        continue;
      }

      if(it.kind === "setup_text_input" || it.kind === "settings_text_input"){
        li.className += " editing twoLine settingRow";
        const isSettingsEditor = it.kind === "settings_text_input";
        const inp = document.createElement(it.multiline ? "textarea" : "input");
        if(!it.multiline) inp.type = it.secret ? "password" : "text";
        inp.className = "libInlineInput";
        inp.placeholder = it.placeholder || "";
        inp.value = String(it.value == null ? "" : it.value);
        inp.readOnly = !!it.readOnly;
        inp.addEventListener("input", ()=>{
          try{
            if(state.current && (state.current.kind === "setup_editor" || (isSettingsEditor && state.current.kind === "settings_editor"))) state.current.editorValue = inp.value;
          }catch(e){}
        });
        inp.addEventListener("keydown", (ev)=>{
          if(ev.key === "Enter" && !it.multiline){
            ev.preventDefault();
            try{
              if(state.current && (state.current.kind === "setup_editor" || (isSettingsEditor && state.current.kind === "settings_editor"))) state.current.editorValue = inp.value;
              if(isSettingsEditor && typeof commitSettingsEditor === "function") commitSettingsEditor();
              else if(typeof commitSetupEditor === "function") commitSetupEditor();
            }catch(e){}
          }
        });
        li.appendChild(inp);
        editInputToFocus = inp;
        itemsLayer.appendChild(li);
        continue;
      }

      if(it.kind === "range_editor_slider"){
        const labelWrap = document.createElement("span");
        labelWrap.className = "ipodLabelWrap";
        const labelSpan = document.createElement("span");
        labelSpan.className = "ipodLabel hScrollText";
        setGlassText(labelSpan, it.label || "Slider");
        labelWrap.appendChild(labelSpan);
        li.appendChild(labelWrap);
        const wrap = document.createElement("span");
        wrap.className = "ipodPills";
        const sp = document.createElement("span");
        sp.className = "ipodPill bar";
        sp.classList.add("liquidGlass");
        sp.setAttribute("data-liquid-row-pill", "");
        const fill = document.createElement("span");
        fill.className = "pillBarFill";
        fill.style.width = (Math.max(0, Math.min(1, Number(it.bar || 0))) * 100).toFixed(1) + "%";
        const txt = makeGlassPillText(String(Math.round(Math.max(0, Math.min(1, Number(it.bar || 0))) * 100)) + "%", "pillBarText");
        if(isSel) txt.setAttribute("data-selected-row-pill-text", "");
        sp.appendChild(fill);
        sp.appendChild(txt);
        wrap.appendChild(sp);
        li.appendChild(wrap);
        itemsLayer.appendChild(li);
        continue;
      }

      if(it.kind === "smart_playlist_rules_text"){
        li.className += " editing";
        const ta = document.createElement("textarea");
        ta.className = "libInlineInput";
        ta.style.minHeight = "220px";
        ta.style.height = "220px";
        ta.style.whiteSpace = "pre";
        ta.value = (state.smartPlaylistRules && typeof state.smartPlaylistRules.text === "string") ? state.smartPlaylistRules.text : "";
        ta.placeholder = "Enter smart playlist rules";
        ta.addEventListener("input", ()=>{
          try{
            if(!state.smartPlaylistRules) state.smartPlaylistRules = {text:"", saving:false};
            state.smartPlaylistRules.text = ta.value || "";
          }catch(e){}
        });
        li.appendChild(ta);
        editInputToFocus = ta;
        itemsLayer.appendChild(li);
        continue;
      }

      if(it.kind === "debrid_token"){
        const view = state.current || {};
        const editing = !!(isSel && view.debridTokenEditing);
        if(editing){
          li.className += " editing";
          const inp = document.createElement("input");
          inp.type = "text";
          inp.autocomplete = "off";
          inp.autocapitalize = "none";
          inp.spellcheck = false;
          inp.className = "libInlineInput";
          inp.value = String(view.debridTokenValue || "");
          inp.placeholder = String(it.placeholder || "Paste debrid token");
          inp.addEventListener("input", ()=>{ view.debridTokenValue = inp.value || ""; });
          inp.addEventListener("keydown", (ev)=>{
            if(ev.key === "Enter"){
              ev.preventDefault();
              view.debridTokenValue = inp.value || "";
              try{ if(typeof connectDebridToken === "function") connectDebridToken(inp.value || ""); }catch(e){}
            }else if(ev.key === "Escape"){
              ev.preventDefault();
              view.debridTokenEditing = false;
              view.debridTokenValue = "";
              renderList();
            }
          });
          inp.addEventListener("blur", ()=>{
            if(view.debridTokenSubmitting) return;
            view.debridTokenEditing = false;
            view.debridTokenValue = "";
            renderList();
          });
          li.appendChild(inp);
          if(view.debridTokenSubmitting || view.debridTokenError){
            const status = document.createElement("span");
            status.className = "ipodPills";
            const pill = document.createElement("span");
            pill.className = "ipodPill " + (view.debridTokenError ? "warn" : "");
            prepareGlassPill(pill, view.debridTokenError ? String(view.debridTokenError) : "Connecting");
            status.appendChild(pill);
            li.appendChild(status);
          }
          editInputToFocus = inp;
        }else{
          li.className += " twoLine";
          const labelWrap = document.createElement("span");
          labelWrap.className = "ipodLabelWrap";
          const label = document.createElement("span");
          label.className = "ipodLabel hScrollText";
          setGlassText(label, String(it.label || "Debrid token"));
          labelWrap.appendChild(label);
          const prompt = document.createElement("span");
          prompt.className = "ipodSubLabel hScrollText";
          setGlassText(prompt, String(it.sub_label || it.placeholder || "Paste debrid token"));
          labelWrap.appendChild(prompt);
          li.appendChild(labelWrap);
          const pills = document.createElement("span");
          pills.className = "ipodPills";
          for(const p of (it.pills || [])){
            const pill = document.createElement("span");
            const tone = typeof p === "object" ? String(p.tone || "") : "";
            pill.className = "ipodPill" + (tone ? " " + tone : "");
            prepareGlassPill(pill, typeof p === "object" ? String(p.text || "") : String(p || ""));
            pills.appendChild(pill);
          }
          li.appendChild(pills);
        }
        itemsLayer.appendChild(li);
        continue;
      }

      // Special inline input rows for Library search query/filter and playlist creation
      if(it.kind === "libsearch_query" || it.kind === "libsearch_filter" || it.kind === "playlist_create" || it.kind === "smart_playlist_create" || it.kind === "playlist_edit_name"){
        const isPlaylistCreate = (it.kind === "playlist_create");
        const isSmartPlaylistCreate = (it.kind === "smart_playlist_create");
        const isPlaylistRename = (it.kind === "playlist_edit_name");
        const field = (isPlaylistCreate || isSmartPlaylistCreate || isPlaylistRename) ? "name" : ((it.kind === "libsearch_filter") ? "filter" : "q");
        const placeholder = isPlaylistCreate ? "Create playlist" : (isSmartPlaylistCreate ? "Create smart playlist" : (isPlaylistRename ? "Edit name" : ((it.kind === "libsearch_filter") ? "Enter filters" : "Enter query or link")));
        const isEditing = (isPlaylistCreate || isSmartPlaylistCreate)
          ? !!(isSel && (isSmartPlaylistCreate ? state.smartPlaylistCreate : state.playlistCreate) && (isSmartPlaylistCreate ? state.smartPlaylistCreate.editing : state.playlistCreate.editing))
          : (isPlaylistRename ? !!(isSel && state.playlistEdit && state.playlistEdit.editingName) : !!(isSel && state.libSearch && state.libSearch.editField === field));
        if(isEditing){
          li.className += " editing";
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "libInlineInput";
          inp.value = isPlaylistCreate
            ? ((state.playlistCreate && typeof state.playlistCreate.editValue === "string") ? state.playlistCreate.editValue : "")
            : (isSmartPlaylistCreate
                ? ((state.smartPlaylistCreate && typeof state.smartPlaylistCreate.editValue === "string") ? state.smartPlaylistCreate.editValue : "")
            : (isPlaylistRename
                ? ((state.playlistEdit && typeof state.playlistEdit.editNameValue === "string") ? state.playlistEdit.editNameValue : "")
                : ((state.libSearch && typeof state.libSearch.editValue === "string") ? state.libSearch.editValue : ((state.libSearch && typeof state.libSearch[field] === "string") ? state.libSearch[field] : ""))));
          inp.placeholder = placeholder;
          inp.addEventListener("click", ev=>ev.stopPropagation());
          inp.addEventListener("pointerdown", ev=>ev.stopPropagation());
          if(field === "q" && window.DebriPod && DebriPod.linkIntake){
            inp.addEventListener("paste", DebriPod.linkIntake.onPaste);
          }
          inp.addEventListener("input", ()=>{
            try{
              if(isPlaylistCreate){
                if(!state.playlistCreate) return;
                state.playlistCreate.editValue = inp.value || "";
              }else if(isSmartPlaylistCreate){
                if(!state.smartPlaylistCreate) return;
                state.smartPlaylistCreate.editValue = inp.value || "";
              }else if(isPlaylistRename){
                if(!state.playlistEdit) return;
                state.playlistEdit.editNameValue = inp.value || "";
              }else{
                if(!state.libSearch) return;
                state.libSearch.editValue = inp.value || "";
                state.libSearch[field] = inp.value || "";
                if(field === "filter" && typeof libUnifiedSearchModel === "function") libUnifiedSearchModel().applyFilters(inp.value || "");
              }
            }catch(e){}
          });
          inp.addEventListener("keydown", (ev)=>{
            if(ev.key === "Enter"){
              ev.preventDefault();
              if(isPlaylistCreate){
                try{
                  if(state.playlistCreate){
                    state.playlistCreate.editValue = inp.value || "";
                  }
                }catch(e){}
                try{ inp.blur(); }catch(e){}
                try{ submitPlaylistCreate(inp.value || ""); }catch(e){}
              }else if(isSmartPlaylistCreate){
                try{
                  if(state.smartPlaylistCreate){
                    state.smartPlaylistCreate.editValue = inp.value || "";
                  }
                }catch(e){}
                try{ inp.blur(); }catch(e){}
                try{ submitSmartPlaylistCreate(inp.value || ""); }catch(e){}
              }else if(isPlaylistRename){
                try{
                  if(state.playlistEdit){
                    state.playlistEdit.editNameValue = inp.value || "";
                  }
                }catch(e){}
                try{ inp.blur(); }catch(e){}
                try{ submitPlaylistRename(inp.value || ""); }catch(e){}
              }else{
                try{
                  if(state.libSearch){
                    state.libSearch.editValue = inp.value || "";
                    state.libSearch[field] = inp.value || "";
                  }
                }catch(e){}
                try{ inp.blur(); }catch(e){}
                if(field === "q") {
                  try{
                    const intake = window.DebriPod && DebriPod.linkIntake;
                    if(intake && intake.classify(inp.value || "") !== "query") intake.inspect(inp.value || "");
                    else libDoSearch((state.libSearch && state.libSearch.engine) ? state.libSearch.engine : "combined", inp.value || "");
                  }catch(e){}
                }else if(typeof libUnifiedSearchModel === "function") libUnifiedSearchModel().applyFilters(inp.value || "");
              }
              return;
            }
            if(ev.key === "Escape"){
              ev.preventDefault();
              if(isPlaylistCreate){
                try{
                  if(state.playlistCreate){
                    state.playlistCreate.editing = false;
                    state.playlistCreate.editValue = "";
                  }
                }catch(e){}
                try{ renderList(); }catch(e){}
              }else if(isSmartPlaylistCreate){
                try{
                  if(state.smartPlaylistCreate){
                    state.smartPlaylistCreate.editing = false;
                    state.smartPlaylistCreate.editValue = "";
                  }
                }catch(e){}
                try{ renderList(); }catch(e){}
              }else if(isPlaylistRename){
                try{
                  if(state.playlistEdit){
                    state.playlistEdit.editingName = false;
                    state.playlistEdit.editNameValue = state.playlistEdit.label || "";
                  }
                }catch(e){}
                try{ renderList(); }catch(e){}
              }else{
                try{ inp.blur(); }catch(e){}
              }
              return;
            }
          });
          inp.addEventListener("blur", ()=>{
            try{
              if(isPlaylistCreate){
                if(!state.playlistCreate) return;
                if(state.playlistCreate.editing){
                  state.playlistCreate.editing = false;
                  state.playlistCreate.editValue = "";
                }
              }else if(isSmartPlaylistCreate){
                if(!state.smartPlaylistCreate) return;
                if(state.smartPlaylistCreate.editing){
                  state.smartPlaylistCreate.editing = false;
                  state.smartPlaylistCreate.editValue = "";
                }
              }else if(isPlaylistRename){
                if(!state.playlistEdit) return;
                if(state.playlistEdit.editingName){
                  state.playlistEdit.editingName = false;
                  if(!state.playlistEdit.submitting){
                    state.playlistEdit.editNameValue = state.playlistEdit.label || "";
                  }
                }
              }else{
                if(!state.libSearch) return;
                state.libSearch[field] = inp.value || "";
                if(state.libSearch.editField === field){
                  state.libSearch.editField = "";
                  state.libSearch.editValue = "";
                }
              }
            }catch(e){}
            try{
              if(isPlaylistCreate || isSmartPlaylistCreate || isPlaylistRename){
                renderList();
              }else if(field === "filter"){
                libRefreshList(true);
              }else{
                renderList();
              }
            }catch(e){}
          });
          li.appendChild(inp);
          editInputToFocus = inp;
        }else{
          const labelSpan = document.createElement("span");
          labelSpan.className = "ipodLabel hScrollText";
          const v = isPlaylistCreate
            ? ((state.playlistCreate && typeof state.playlistCreate.editValue === "string") ? state.playlistCreate.editValue : "")
            : (isSmartPlaylistCreate
                ? ((state.smartPlaylistCreate && typeof state.smartPlaylistCreate.editValue === "string") ? state.smartPlaylistCreate.editValue : "")
            : (isPlaylistRename
                ? ((state.playlistEdit && typeof state.playlistEdit.editNameValue === "string") ? state.playlistEdit.editNameValue : ((state.playlistEdit && state.playlistEdit.label) ? state.playlistEdit.label : ""))
                : ((state.libSearch && typeof state.libSearch[field] === "string") ? state.libSearch[field] : "")));
          setGlassText(labelSpan, (v && v.trim()) ? v : placeholder);
          li.appendChild(labelSpan);

          const wrap = document.createElement("span");
          wrap.className = "ipodPills";
          if(isPlaylistCreate || isSmartPlaylistCreate || isPlaylistRename){
            const sp = document.createElement("span");
            sp.className = "ipodPill";
            prepareGlassPill(sp, isPlaylistCreate ? "New" : (isSmartPlaylistCreate ? "Smart" : "Name"));
            wrap.appendChild(sp);
          }
          // extra pills (status etc.)
          if(Array.isArray(it.pills)){
            for(const p of it.pills){
              if(!p) continue;
              const sp2 = document.createElement("span");
              if(typeof p === "string"){
                sp2.className = "ipodPill";
                prepareGlassPill(sp2, p);
              }else{
                const tone = String(p.tone || "");
                sp2.className = "ipodPill" + (tone ? (" " + tone) : "");
                prepareGlassPill(sp2, String(p.text || ""));
              }
              wrap.appendChild(sp2);
            }
          }
          if(wrap.childNodes.length) li.appendChild(wrap);
        }

        appendExpandedSubRow(li, it);

        itemsLayer.appendChild(li);
        continue;
      }

      const labelWrap = document.createElement("span");
      labelWrap.className = "ipodLabelWrap";
      const labelSpan = document.createElement("span");
      labelSpan.className = "ipodLabel hScrollText";
      if(it && it.label_html){
        labelSpan.innerHTML = String(it.label_html || "");
        syncGlassText(labelSpan);
      }else if(it && it.kind === "album") {
        let rendered = false;
        try{
          const raw = (typeof it.value === "string") ? JSON.parse(it.value) : (it.value || {});
          const artist = String((raw && raw.artist) || "").trim();
          const album = String((raw && raw.album) || "").trim();
          if(artist && album){
            setGlassText(labelSpan, album);
            rendered = true;
          }
        }catch(e){}
        if(!rendered) setGlassText(labelSpan, it.label || "");
      }else{
        setGlassText(labelSpan, it.label || "");
      }
      labelWrap.appendChild(labelSpan);
      if(isSel) labelSpan.setAttribute("data-selected-row-text", "");
      if(it && it.sub_label){
        const sub = document.createElement("span");
        sub.className = "ipodSubLabel hScrollText";
        setGlassText(sub, String(it.sub_label || ""));
        if(isSel) sub.setAttribute("data-selected-row-text", "");
        labelWrap.appendChild(sub);
      }
      li.appendChild(labelWrap);

      const pills = [];
      if(Array.isArray(it.pills)){
        for(const p of it.pills){
          if(!p) continue;
          if(typeof p === "string"){
            pills.push({text: p, tone: "", bar: null});
          }else if(typeof p === "object"){
            const bar = (p.bar != null && isFinite(Number(p.bar))) ? Math.max(0, Math.min(1, Number(p.bar))) : null;
            pills.push({text: String(p.text || ""), tone: String(p.tone || ""), bar: bar});
          }
        }
      }
      if(it.badge){
        pills.push({text: String(it.badge), tone: "warn"});
      }

      if(it.selectable){
        pills.push({text: it.selected ? "Selected" : "Select", tone: it.selected ? "ok" : "" , _selectPill: true});
      }

      try{
        if(typeof rangeEditorDisplayForIndex === "function"){
          const editorPill = rangeEditorDisplayForIndex(i);
          if(editorPill){
            const replacement = {
              text: editorPill.text,
              tone: editorPill.armed ? "ok" : "",
              bar: null,
              _rangeEditor: true,
              _keyboardOpen: editorPill.keyboardOpen
            };
            if(pills.length) pills[0] = replacement;
            else pills.push(replacement);
          }
        }
      }catch(e){}

      if(pills.length){
        const wrap = document.createElement("span");
        wrap.className = "ipodPills";
        for(const p of pills){
          const sp = document.createElement("span");
          const toneCls = p.tone ? (" " + p.tone) : "";
          if(p._rangeEditor && p._keyboardOpen){
            sp.className = "ipodPill rangeValueEditing" + toneCls;
            sp.setAttribute("data-liquid-row-pill", "");
            const inp = document.createElement("input");
            inp.type = "text";
            inp.inputMode = "decimal";
            inp.className = "libInlineInput";
            inp.value = String(p.text || "");
            let committed = false;
            const syncValue = ()=>{
              try{
                const editor = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
                const parsed = Number(inp.value);
                if(editor && Number.isFinite(parsed)){
                  const meta = editor.rangeMeta || settingRangeMeta("", 0, 1);
                  const next = rangeEditorClamp(parsed, meta, Number(editor.rangeValue || 0));
                  editor.rangeValue = next;
                  const config = editor.rangeConfig || {};
                  if(typeof config.onPreview === "function") Promise.resolve(config.onPreview(next)).catch(()=>{});
                  if(typeof syncRangeFeedback === "function") syncRangeFeedback(editor);
                  const ring = li.querySelector(".uiRing");
                  if(ring && DebriPod.uiPrimitives) DebriPod.uiPrimitives.setRing(ring, next, meta.min, meta.max);
                  if(DebriPod.rowSystem) DebriPod.rowSystem.updatePanel();
                }
              }catch(e){}
            };
            const commit = ()=>{
              if(committed) return;
              committed = true;
              syncValue();
              try{
                const result = applyRangeEditor();
                if(result && typeof result.catch === "function") result.catch(()=>{});
              }catch(e){}
            };
            inp.addEventListener("input", syncValue);
            inp.addEventListener("click", (ev)=>{ ev.stopPropagation(); });
            inp.addEventListener("pointerdown", (ev)=>{ ev.stopPropagation(); });
            inp.addEventListener("keydown", (ev)=>{
              if(ev.key === "Enter"){
                ev.preventDefault();
                commit();
              }else if(ev.key === "Escape"){
                ev.preventDefault();
                try{ cancelRangeEditor(); }catch(e){}
              }
            });
            inp.addEventListener("blur", ()=>{
              if(committed) return;
              const editor = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
              if(!editor || editor.committing || editor.cancelling) return;
              setTimeout(()=>{
                const active = state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
                if(active === editor && !editor.committing && !editor.cancelling){
                  try{ cancelRangeEditor(); }catch(e){}
                }
              }, 0);
            });
            sp.appendChild(inp);
            editInputToFocus = inp;
          }else if(p.bar != null && isFinite(Number(p.bar))){
            sp.className = "ipodPill bar" + toneCls;
            sp.classList.add("liquidGlass");
            sp.setAttribute("data-liquid-row-pill", "");
            const fill = document.createElement("span");
            fill.className = "pillBarFill";
            fill.style.width = (Math.max(0, Math.min(1, Number(p.bar))) * 100).toFixed(1) + "%";
            const txt = makeGlassPillText(p.text || "", "pillBarText");
            if(isSel) txt.setAttribute("data-selected-row-pill-text", "");
            sp.appendChild(fill);
            sp.appendChild(txt);
          }else{
            sp.className = "ipodPill" + toneCls;
            prepareGlassPill(sp, p.text || "");
            if(isSel){
              const txt = sp.querySelector(".ipodPillText");
              if(txt) txt.setAttribute("data-selected-row-pill-text", "");
            }
          }
          if(p._selectPill){
            sp.dataset.rowControl = "1";
            sp.addEventListener("click", (ev)=>{
              ev.preventDefault();
              ev.stopPropagation();
              state.sel = i;
              try{
                if(it.kind === "playlist_add_file"){
                  const act = selectItem(it);
                  if(act && typeof act.catch === "function") act.catch(()=>{});
                  return;
                }
                if(it.kind === "np_playlist_entry"){
                  const act = selectItem(it);
                  if(act && typeof act.catch === "function") act.catch(()=>{});
                  return;
                }
                if(it.kind === "playlist_remove_track"){
                  const cur = state.current || {};
                  if(!cur.selected) cur.selected = new Set();
                  const rp = String(it.rel || "");
                  if(rp){
                    if(cur.selected.has(rp)) cur.selected.delete(rp);
                    else cur.selected.add(rp);
                  }
                  const act = viewPlaylistRemoveSongs(cur.root, cur.playlistRel || "", cur.playlistLabel || "Playlist", false);
                  if(act && typeof act.catch === "function") act.catch(()=>{});
                  return;
                }
                if(typeof it.onToggle === "function"){
                  it.onToggle();
                }else{
                  it.selected = !it.selected;
                }
              }catch(e){}
              if(it.kind === "libtask_file" && typeof libTaskBuildItemsForView === "function"){
                // Selected count badges on the action rows change too.
                try{ setHeader(); updateListItemsInPlace(libTaskBuildItemsForView(state.current || {}), {reason:"task file selection"}); }catch(e){ renderList(); }
              }else{
                patchRenderedRows();
              }
            });
          }
          if(p.filter_kind){ sp.dataset.filterKind=String(p.filter_kind); sp.dataset.filterValue=String(p.filter_value || p.text || ""); }
          wrap.appendChild(sp);
        }
        li.appendChild(wrap);
      }

      if(it.loading && !it.expanded){
        labelWrap.appendChild(makeInlineLoader(it.label || "Loading"));
      }
      appendExpandedSubRow(li, it);

      itemsLayer.appendChild(li);
    }
    appendVirtualSpacer(itemsLayer, virtual.bottom, "bottom");
    if(state.items.length === 0){
      const li = document.createElement("li");
      li.className = "ipodItem info";
      const emptyText = document.createElement("span");
      emptyText.className = "ipodLabel hScrollText";
      setGlassText(emptyText, "Empty");
      li.appendChild(emptyText);
      itemsLayer.appendChild(li);
    }
    appendListEndSpacer(itemsLayer);
    if(reuse){
      // Keep retained rows attached during native momentum (including its
      // original touch target). Only insert/remove the changing window edges.
      const wanted=new Set(desiredNodes);
      Array.from(libList.childNodes).forEach(node=>{if(!wanted.has(node))node.remove();});
      let cursor=libList.firstChild;
      desiredNodes.forEach(node=>{
        if(node===cursor) cursor=cursor.nextSibling;
        else libList.insertBefore(node,cursor);
      });
    }else libList.replaceChildren(...desiredNodes);
    // Normalize every rendered item through the shared row system. The
    // renderer above still owns editing and activation behavior; this pass
    // owns the universal icon/text geometry and contextual panel metadata.
    try{
      if(window.DebriPod && DebriPod.rowSystem && typeof DebriPod.rowSystem.decorateList === "function"){
        DebriPod.rowSystem.decorateList(libList, state);
      }
    }catch(e){}
    measureRenderedRowHeights();
    syncVirtualSpacerHeights(virtual);
    if(libList){
      libList._dpRenderedItemsVersion=state.itemsVersion;
      libList._dpLastVirtualWindow = {
        start: Number(virtual.start || 0),
        end: Number(virtual.end || 0),
        top: Number(virtual.top || 0),
        bottom: Number(virtual.bottom || 0),
        height: Number(virtual.height || 0),
        visible: Number(virtual.visible || 0)
      };
    }

    // restore scroll position first, then ensure selection is visible without jumping to top
    try{
      if(libList && Math.abs(libList.scrollTop-prevScroll)>.5) libList.scrollTop = prevScroll;
    }catch(e){}
    // The replacement row receives its lens offset before the browser paints.
    if(typeof applyLibSelectionMotion === "function")applyLibSelectionMotion();
    const selEl = libList.querySelector(".ipodItem.sel");
    if(selEl && !renderOptions.virtualScroll && !renderOptions.preserveEntryAnchor){
      ensureLibItemVisible(selEl);
    }
    if(editInputToFocus){
      try{
        editInputToFocus.focus({preventScroll:true});

        const n = editInputToFocus.value.length;
        editInputToFocus.setSelectionRange(n, n);
      }catch(e){}
    }
    if(!renderOptions.virtualScroll){
    try{
      refreshSelectedHScrollText();
    }catch(e){}
    try{
      if(typeof refreshLibPillGlassLenses === "function") refreshLibPillGlassLenses("list render");
    }catch(e){}
    try{
      if(typeof invalidateLibPillGlass === "function") invalidateLibPillGlass("list render settled");
    }catch(e){}
    try{
      if(typeof updateGlassTextUnderColors === "function") updateGlassTextUnderColors();
    }catch(e){}
    }
    try{
      document.documentElement.style.setProperty("--dp-visible-row-count", String(virtual.visible || 0));
      document.documentElement.style.setProperty("--dp-total-row-count", String(virtual.total || 0));
    }catch(e){}
    }finally{
      if(libList){
        libList._dpRenderGuardFrame = requestAnimationFrame(finishRenderingList);
      }
    }
  }

  function flushLibScrollFrame(){
    if(!libList) return;
    if(libList._dpVirtualized){
      if(libList._dpRenderingList) libList._dpVirtualScrollPending=true;
      else renderList({virtualScroll:true});
    }
    if(typeof updateLibSelectionGlass === "function") updateLibSelectionGlass("scroll frame");
    if(typeof markFrameWork === "function") markFrameWork({metrics:true,render:true});
  }
  function scheduleVirtualListRender(){
    if(!libList) return;
    if(DebriPod.frameScheduler) DebriPod.frameScheduler.request("list-scroll-layout",flushLibScrollFrame);
    else if(!libList._dpVirtualFrame) libList._dpVirtualFrame=requestAnimationFrame(()=>{libList._dpVirtualFrame=0;flushLibScrollFrame();});
  }

  if(libList && DebriPod.listScrollFactory){
    const scroll=DebriPod.listScroll=DebriPod.listScrollFactory.createListScrollController({
      capture:()=>{
        const box=libList.getBoundingClientRect();
        const lens=document.getElementById("libListSelectedGlass");
        const row=libList.querySelector(".ipodItem.sel");
        const rect=lens && lens.classList.contains("isVisible")?lens.getBoundingClientRect():row?row.getBoundingClientRect():null;
        return {anchor:rect?Math.max(28,Math.min(box.height-28,rect.top+rect.height/2-box.top)):box.height/2};
      },
      cancelProgrammatic:cancelLibListScroll
    });
    scroll.subscribe(event=>{
      libList.classList.toggle("dpDirectScrolling",event.active);
      if(event.active){
        if(typeof suspendLibSelectionVisual === "function") suspendLibSelectionVisual();
        if(typeof cancelSelectionStepQueue === "function") cancelSelectionStepQueue();
      }else if(!event.cancelled && event.snapshot && state.items.length){
        // Pick the row beneath the saved screen anchor, without moving the viewport.
        if(libList._dpVirtualized) renderList({virtualScroll:true});
        const box=libList.getBoundingClientRect();
        const anchor=box.top+event.snapshot.anchor;
        let best=null, distance=Infinity;
        libList.querySelectorAll(".ipodItem[data-index]").forEach(row=>{
          const rect=row.getBoundingClientRect();
          const delta=Math.abs(rect.top+rect.height/2-anchor);
          if(delta<distance){distance=delta;best=Number(row.dataset.index);}
        });
        if(best!=null) setSelectionFast(best,{directSettle:true});
      }
      if(typeof updateLibSelectionGlass === "function") updateLibSelectionGlass("direct scroll settled");
    });
    const start=ev=>{
      if(ev.target && ev.target.closest("input,textarea,select,button")) return;
      libList._dpTouchHeld=true;
      scroll.beginDirect({top:libList.scrollTop});
    };
    const end=()=>{libList._dpTouchHeld=false;scroll.endDirect({top:libList.scrollTop});};
    libList.addEventListener("touchstart",start,{passive:true});
    libList.addEventListener("touchend",end,{passive:true});
    libList.addEventListener("touchcancel",end,{passive:true});
    libList.addEventListener("wheel",()=>{scroll.beginDirect({top:libList.scrollTop});scroll.endDirect();},{passive:true});
    libList.addEventListener("scroll",()=>{
      const programmatic=!scroll.isDirectScrolling() && (libList._dpRenderingList || libList._dpScrollAnimTarget!=null || performance.now()<Number(libList._dpProgrammaticUntil||0));
      scroll.onScroll(libList.scrollTop,{programmatic,inputActive:!!libList._dpTouchHeld});
      libList._dpScrollVelocity=Math.abs(scroll.velocity());
      scheduleVirtualListRender();
    },{passive:true});
    libList.addEventListener("scrollend",()=>{if(!libList._dpTouchHeld) scroll.settle("native-scrollend");},{passive:true});
  }

function vibeTick(){
  try{
    if(navigator && typeof navigator.vibrate === "function"){
      navigator.vibrate(8);
    }
  }catch(e){}
}

// ===== library actions (reindex, last.fm auth, forced fullscreen) =====


  const LASTFM_POLL_MS = 3000;
  const LASTFM_POLL_WINDOW_MS = 10 * 60 * 1000;

  // Redraw the page that shows the Last.fm row, if it is still open.
  async function refreshLastfmRow(){
    const cur = state.current || {};
    if(cur.kind === "settings_category" && cur.category === "services") await viewSettingsCategory("services", false);
    else if(cur.kind === "setupwizard" && cur.setupPage === "soulseek_lastfm") await viewSetupWizardPage("soulseek_lastfm", false);
  }

  function stopLastfmLogin(){
    const login = state.lastfmLogin;
    state.lastfmLogin = null;
    if(login) clearTimeout(login.timer || 0);
  }

  // Asks whether the login was approved yet. Repeats until it is approved,
  // fails, times out, or a newer login replaces it.
  async function pollLastfmLogin(login){
    if(state.lastfmLogin !== login || login.busy) return;
    clearTimeout(login.timer || 0);
    if(Date.now() >= login.expires){
      stopLastfmLogin();
      reportUiStatus("Last.fm sign-in timed out. Select Connect Last.fm to try again.", "warn");
      await refreshLastfmRow();
      return;
    }
    login.busy = true;
    let reply = null;
    try{
      const r = await fetch("/api/lastfm/auth/finish", {
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({token:login.token})
      });
      reply = await r.json();
    }catch(e){}
    login.busy = false;
    if(state.lastfmLogin !== login) return;
    // A dropped connection is not an answer; only a real reply ends the login.
    if(!reply || reply.pending){
      login.timer = setTimeout(()=>{ pollLastfmLogin(login); }, LASTFM_POLL_MS);
      return;
    }
    stopLastfmLogin();
    if(reply.ok){
      state.lastfmEnabled = true;
      reportUiStatus("Connected to Last.fm" + (reply.username ? " as " + reply.username : "") + ".", "ok");
    }else{
      reportUiStatus(String(reply.error || "Last.fm sign-in failed."), "warn");
    }
    await refreshLastfmRow();
  }

  // Timers pause while a phone shows the Last.fm page, so check on return.
  document.addEventListener("visibilitychange", ()=>{
    if(!document.hidden && state.lastfmLogin) pollLastfmLogin(state.lastfmLogin);
  });

  let lastfmLoginTappedAt = 0;
  async function startLastfmLogin(){
    // A double tap must not open a second window with a different token.
    const now = Date.now();
    if(now - lastfmLoginTappedAt < 700) return;
    lastfmLoginTappedAt = now;
    const waiting = state.lastfmLogin;
    if(waiting && Date.now() < waiting.expires){
      window.open(waiting.url, "_blank", "noopener");
      pollLastfmLogin(waiting);
      return;
    }
    stopLastfmLogin();
    // Browsers only allow a popup straight from the tap, so open it before
    // asking the server for the address. An installed iPhone app would show a
    // blank page that way, so there it opens once the address is known.
    const installed = !!(navigator.standalone || (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches));
    const popup = installed ? null : window.open("about:blank", "_blank");
    try{ if(popup) popup.opener = null; }catch(e){}
    let reply = null;
    try{ reply = await (await fetch("/api/lastfm/auth/start")).json(); }catch(e){}
    if(!reply || !reply.ok || !reply.auth_url){
      try{ if(popup) popup.close(); }catch(e){}
      reportUiStatus(String((reply && reply.error) || "Could not start the Last.fm sign-in."), "warn");
      return;
    }
    const login = state.lastfmLogin = {token:String(reply.token || ""), url:String(reply.auth_url), expires:Date.now() + LASTFM_POLL_WINDOW_MS, timer:0, busy:false};
    let opened = popup;
    if(popup) popup.location.replace(login.url);
    else opened = window.open(login.url, "_blank");
    try{ if(opened && !popup) opened.opener = null; }catch(e){}
    login.timer = setTimeout(()=>{ pollLastfmLogin(login); }, LASTFM_POLL_MS);
    reportUiStatus(opened ? "Approve DebriPod in the Last.fm window." : "The Last.fm window was blocked. Select the row again to open it.", opened ? "ok" : "warn");
  }

  async function disconnectLastfm(){
    stopLastfmLogin();
    let reply = null;
    try{ reply = await (await fetch("/api/lastfm/disconnect", {method:"POST"})).json(); }catch(e){}
    if(!reply || !reply.ok){
      reportUiStatus("Could not disconnect Last.fm.", "warn");
      return;
    }
    state.lastfmEnabled = false;
    reportUiStatus("Disconnected from Last.fm.", "ok");
  }

  async function forceFullscreenOn(){
    try{
      if(document.fullscreenElement) return true;
      const enter=document.documentElement && document.documentElement.requestFullscreen;
      if(!enter) return false;
      await enter.call(document.documentElement);
      return true;
    }catch(error){ return false; }
  }

  var selectionRefreshFrame = 0;

  function setSelectionFast(nextIndex, options){
    const directSettle=!!(options && options.directSettle);
    if(!directSettle && DebriPod.listScroll) DebriPod.listScroll.cancel("wheel-navigation");
    if(!state.items.length) return;
    const n = state.items.length;
    const prev = state.sel;
    const selectionApi = window.DebriPod && DebriPod.controlDispatcherApi;
    const delta = Number(nextIndex || 0) - state.sel;
    const next = selectionApi && typeof selectionApi.clampSelectionIndex === "function"
      ? selectionApi.clampSelectionIndex(state.sel, delta, n)
      : Math.max(0, Math.min(n - 1, Number(nextIndex || 0)));
    if(next === prev) return;
    state.sel = next;
    if(state.sel !== prev){
      try{
        if(state.playlistCreate) state.playlistCreate.editing = false;
        if(state.smartPlaylistCreate) state.smartPlaylistCreate.editing = false;
        if(state.playlistEdit) state.playlistEdit.editingName = false;
        if(state.libSearch && state.libSearch.editField) state.libSearch.editField = "";
      }catch(e){}
      vibeTick();
    }
    try{
      if(!libList) return;
      const oldEl = libList.querySelector('.ipodItem[data-index="' + prev + '"]');
      const newEl = libList.querySelector('.ipodItem[data-index="' + state.sel + '"]');
      if(oldEl) syncSelectedRowMarkers(oldEl, false);
      if(newEl){
        syncSelectedRowMarkers(newEl, true);
        if(typeof updateLibSelectionGlass === "function") updateLibSelectionGlass(directSettle?"direct scroll settled":"selection target");
        if(!directSettle) ensureLibItemVisible(newEl);
      }else if(libList._dpVirtualized && !directSettle){
        cancelLibListScroll();
        libList._dpProgrammaticUntil=performance.now()+100;
        libList.scrollTop = Math.max(0, virtualOffsetForIndex(state.sel) - Math.max(32, (libList.clientHeight || 320) * 0.35));
        renderList();
        return;
      }
      if(!selectionRefreshFrame) selectionRefreshFrame = requestAnimationFrame(()=>{
        selectionRefreshFrame = 0;
        refreshSelectedHScrollText();
        if(typeof updateLibSelectionGlass === "function") updateLibSelectionGlass("selection target settled");
        if(typeof reconcileLibPillGlassTargets === "function") reconcileLibPillGlassTargets("selection");
        if(typeof updateGlassTextUnderColors === "function") updateGlassTextUnderColors();
      });
    }catch(e){
      renderList();
    }
  }

  function scrollSel(delta){
    setSelectionFast(state.sel + delta);
  }

  function _randomEligibleItem(it){
    if(!it) return false;
    const k = (it.kind || "");
    if(!k) return false;
    if(k === "info" || k === "up" || k === "random" || k === "liked_category" || k === "playlist_create" || k === "smart_playlist_create" || k === "playlist_edit_entry") return false;
    return true;
  }

  function _shouldAddRandom(items){
    try{
      if(!state.current) return false;
      const vk = state.current.kind || "";
      // Remove Random from the top-level Browse screen
      if(vk !== "folder" && vk !== "metalist") return false;

      // Remove Random from individual album tracklists
      if(vk === "metalist" && (state.current.level || "") === "tracks") return false;

      for(const it of (items || [])){
        if(_randomEligibleItem(it)) return true;
      }
      return false;
    }catch(e){
      return false;
    }
  }

  // A page change swaps the whole list (rows, selected row, icons) in one
  // blurReplace. The new page is fully laid out and scrolled to its final
  // position inside the mutation, so nothing moves while it animates.
  // (Self-contained: tests run this function on its own in a VM.)
  function resetList(items){
    const overlays = window.LiquidGlassOverlays;
    if(!resetList._dpSwapping && libList && libList.childElementCount && overlays && typeof overlays.replace === "function"){
      let ran = false;
      resetList._dpSwapping = true;
      // Measure where the selection pill is shown BEFORE hiding it: once hidden, the anchor falls back to the
      // row's layout position, which differs from the pill while its spring is still catching up (fast
      // in/out navigation), and the new page then lands above or below where the pill was.
      try{ resetList._dpLiveAnchorY = selectedRowViewportY(); }catch(e){ resetList._dpLiveAnchorY = null; }
      // The selected-row glass is drawn by the WebGL layer, outside the list's
      // snapshot. Hide it for the swap; it fades back in on the new row as the
      // new page arrives instead of sliding across from the old one.
      try{ if(typeof suspendLibSelectionVisual === "function") suspendLibSelectionVisual(); }catch(e){}
      try{ (typeof replaceListAnimated === "function" ? replaceListAnimated(overlays, ()=>{ ran = true; resetList(items); }, {still:true}) : overlays.replace(libList, ()=>{ ran = true; resetList(items); }, {still:true})); }
      catch(e){}
      finally{ resetList._dpSwapping = false; resetList._dpLiveAnchorY = undefined; }
      if(ran) return;
    }
    // A previous page's scroll target must never move the newly anchored list.
    cancelLibListScroll();
    if(DebriPod.listScroll) DebriPod.listScroll.cancel("page-change");
    if(libList) libList._dpProgrammaticUntil=performance.now()+150;
    try{ if(typeof window.cancelSelectionStepQueue === "function") window.cancelSelectionStepQueue(); }catch(e){}
    // Capture the pill that is actually visible before changing selection or
    // replacing the list. A destination view can carry an older saved anchor
    // from when it was entered, while the live glass may have settled lower.
    const liveAnchorY = (resetList._dpLiveAnchorY !== undefined && resetList._dpLiveAnchorY !== null) ? resetList._dpLiveAnchorY : selectedRowViewportY();
    // Random is synthetic; never let a refresh feed an old control row back
    // into the logical dataset and inject another one.
    const arr = (Array.isArray(items) ? items : []).filter((item)=>!(item && item.kind === "random"));
    const oldSelectedItem = state.items && state.items[state.sel];
    const transitionSelectionIdentity = oldSelectedItem ? virtualItemIdentity(oldSelectedItem, state.sel) : "";
    // Restore selection and scroll when returning to a list via Menu/back
    let restoreSel = null;
    let restoreScroll = null;
    let restoreAnchorY = null;
    try{
      if(state.current && typeof state.current.savedSel === "number" && isFinite(state.current.savedSel)){
        restoreSel = Number(state.current.savedSel);
      }
      if(state.current && typeof state.current.savedScroll === "number" && isFinite(state.current.savedScroll)){
        restoreScroll = Number(state.current.savedScroll);
      }
      if(state.current && typeof state.current.savedAnchorY === "number" && isFinite(state.current.savedAnchorY)){
        restoreAnchorY = Number(state.current.savedAnchorY);
      }
    }catch(e){ restoreSel = null; restoreScroll = null; restoreAnchorY = null; }

    // Back restores the page as it was left. A page that shows a loading row
    // first is still returning until its real rows arrive.
    const returningView = state.current && state.current._dpReturning ? state.current : null;
    const onlyLoading = arr.length === 1 && !!arr[0] && (arr[0].kind === "loading" || !!arr[0].loading);
    let sameRows = false;
    if(returningView && !onlyLoading){
      returningView._dpReturning = false;
      const identity = returningView.savedSelIdentity;
      if(restoreSel != null && identity){
        const unmoved = !!arr[restoreSel] && virtualItemIdentity(arr[restoreSel], restoreSel) === identity;
        sameRows = unmoved && arr.length === returningView.savedCount;
        if(!unmoved){
          const found = arr.findIndex((item, index)=>virtualItemIdentity(item, index) === identity);
          if(found >= 0) restoreSel = found;
        }
      }
    }

    if(restoreSel != null){
      const max = Math.max(0, arr.length - 1);
      state.sel = Math.max(0, Math.min(max, restoreSel));
    }else{
      state.sel = 0;
    }

    // Settings edits and Back show the same rows again. Restore the actual list
    // geometry, rather than anchoring a new first row at the old selection's position.
    const savedPosition = state.current || {};
    if((sameRows || settingsViewIdentity(savedPosition)) && restoreScroll != null &&
        Number.isFinite(savedPosition.savedPageAnchorOffset)){
      state.pageAnchorOffset = savedPosition.savedPageAnchorOffset;
      state.pageAnchorBottomSlack = savedPosition.savedPageAnchorBottomSlack || 0;
      if(libList) libList.scrollTop = Math.max(0, restoreScroll);
      replaceListItems(arr, {preserveSelection:false, preserveScroll:true, preserveEntryAnchor:true, selectionIndex:state.sel, reason:"settings refresh"});
      if(libList) libList.scrollTop = Math.max(0, restoreScroll);
      if(sameRows && libList){
        // Rows far down are rendered only once the list is scrolled there, and
        // their estimated heights can be slightly off: correct before painting.
        try{
          if(libList._dpVirtualized){
            libList._dpProgrammaticUntil=performance.now()+150;
            renderList({preserveEntryAnchor:true});
          }
          const row = libList.querySelector(".ipodItem.sel");
          if(row && Number.isFinite(savedPosition.savedRowY)){
            const rowY = row.getBoundingClientRect().top - libList.getBoundingClientRect().top;
            const drift = rowY - savedPosition.savedRowY;
            if(Math.abs(drift) > .5) libList.scrollTop = Math.max(0, libList.scrollTop + drift);
          }
        }catch(e){}
      }
      setHeader();
      try{
        if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.saveRenderedViewSnapshot){
          DebriPod.clientSync.saveRenderedViewSnapshot(arr);
        }
      }catch(e){}
      return;
    }

    let preserveEntryAnchor = false;
    let requestedAnchorY = null;
    state.pageAnchorOffset = 0;
    state.pageAnchorBottomSlack = 0;
    if(libList){
      libList.classList.toggle("dpLibraryRoot", !!(state.current && state.current.kind === "roots"));
      const entryAnchorY = state.current && state.current.entryAnchorY;
      requestedAnchorY = returningView
        ? resolveListAnchorY(restoreAnchorY, entryAnchorY, liveAnchorY)
        : resolveListAnchorY(liveAnchorY, restoreAnchorY, entryAnchorY);
      if(Number.isFinite(requestedAnchorY)){
        const style = window.getComputedStyle ? window.getComputedStyle(libList) : null;
        const paddingTop = style ? (parseFloat(style.paddingTop || "0") || 0) : 0;
        // Refreshing a page around a selected row leaves the pill alone.
        if(returningView || state.sel === 0){
          const paddingBottom = style ? (parseFloat(style.paddingBottom || "0") || 0) : 0;
          requestedAnchorY = limitListAnchorY(requestedAnchorY, paddingTop, libList.clientHeight - paddingBottom,
            arr.slice(state.sel, state.sel + 4).map(estimatedItemHeight));
        }
        // Include the restored selection's natural prefix in the spacer so
        // back navigation can keep a selected row at the live glass position,
        // even when that row is not the first item in a short destination.
        let selectedPrefix = 0;
        for(let i = 0; i < Math.max(0, state.sel); i++) selectedPrefix += estimatedItemHeight(arr[i]);
        state.pageAnchorOffset = Math.max(0, requestedAnchorY - paddingTop - selectedPrefix);
        state.pageAnchorBottomSlack = Math.max(0, paddingTop + selectedPrefix - requestedAnchorY) + 48;
        // Keep the selected row at the same viewport coordinate for every
        // destination size. The spacer is laid out before the new rows, so
        // the replacement does not need a visual row transition.
        preserveEntryAnchor = true;
      }
      libList.scrollTop = 0;
    }
    replaceListItems(arr, {preserveSelection:false, preserveScroll:false, preserveEntryAnchor:preserveEntryAnchor, selectionIndex:state.sel, transitionSelectionIdentity:transitionSelectionIdentity, reason:"page load"});
    setHeader();
    if(Number.isFinite(requestedAnchorY) && libList){
      // A far-down selection is outside the window rendered at scrollTop 0.
      // Move to its virtual offset and render that window before correcting.
      try{
        if(!libList.querySelector(".ipodItem.sel") && libList._dpVirtualized){
          libList._dpProgrammaticUntil=performance.now()+150;
          libList.scrollTop = Math.max(0, virtualOffsetForIndex(state.sel) - requestedAnchorY);
          renderList();
        }
      }catch(e){}
      // Correct the estimated prefix against the actual rendered row before
      // the browser gets a chance to paint. This keeps the selected pill
      // stationary without a deferred scroll jump.
      try{
        const row = libList.querySelector(".ipodItem.sel");
        const listRect = libList.getBoundingClientRect();
        if(row && listRect){
          const actualY = row.getBoundingClientRect().top - listRect.top;
          if(Number.isFinite(actualY)) libList.scrollTop = Math.max(0, (libList.scrollTop || 0) + actualY - requestedAnchorY);
        }
      }catch(e){}
    }else if(restoreScroll != null && libList){
      const top = Math.max(0, restoreScroll);
      try{ libList.scrollTop = top; }catch(e){}
    }
    try{
      if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.saveRenderedViewSnapshot){
        DebriPod.clientSync.saveRenderedViewSnapshot(arr);
      }
    }catch(e){}
  }

  function snapshotListState(){
    try{
      if(state.current){
        state.current.savedSel = state.sel;
        state.current.savedPageAnchorOffset = Number(state.pageAnchorOffset || 0);
        state.current.savedPageAnchorBottomSlack = Number(state.pageAnchorBottomSlack || 0);
        const selected = state.items && state.items[state.sel];
        state.current.savedCount = (state.items || []).filter((item)=>!(item && item.kind === "random")).length;
        state.current.savedSelIdentity = selected ? virtualItemIdentity(selected, state.sel) : "";
        if(libList){
          // Leaving in the middle of a scroll saves where that scroll was going.
          const remaining = libList._dpScrollAnimTarget == null ? 0 : libList._dpScrollAnimTarget - libList.scrollTop;
          state.current.savedScroll = libList.scrollTop + remaining;
          state.current.savedAnchorY = selectedRowViewportY();
          const row = libList.querySelector(".ipodItem.sel");
          state.current.savedRowY = row ? row.getBoundingClientRect().top - libList.getBoundingClientRect().top - remaining : null;
        }
      }
    }catch(e){}
  }

  // A new page starts at the height the selection pill already has, unless its
  // first rows (up to four) would then not fit: it moves up just enough for them.
  function limitListAnchorY(anchorY, top, bottom, rowHeights){
    const needed = rowHeights.reduce((sum, height)=>sum + height, 0);
    return Math.min(anchorY, Math.max(top, bottom - needed));
  }

  function resolveListAnchorY(liveAnchorY, savedAnchorY, entryAnchorY){
    for(const value of [liveAnchorY, savedAnchorY, entryAnchorY]){
      if(value == null || value === "") continue;
      const number = Number(value);
      if(Number.isFinite(number)) return number;
    }
    return null;
  }

  // The glass lens has its own spring while it catches up with the selected
  // row.  The caller (liquid-glue) can pass the lens's current and target Y
  // values so the selected row's foreground follows that same spring without
  // moving the row's layout or its neighbouring rows.
  function setSelectedRowContentOffset(currentY, targetY){
    try{
      const selected = libList && libList.querySelector ? libList.querySelector(".ipodItem.sel") : null;
      const previous = libList && libList._dpSelectedContentRow;
      if(previous && previous !== selected) previous.style.removeProperty("--dp-selected-content-offset-y");
      if(!selected){
        if(libList) libList._dpSelectedContentRow = null;
        return 0;
      }
      if(currentY == null || (libList.classList && libList.classList.contains("dpSelectionSuppressed"))){
        selected.style.removeProperty("--dp-selected-content-offset-y");
        libList._dpSelectedContentRow=selected;
        return 0;
      }
      const current = Number(currentY);
      let target = Number(targetY);
      const host = typeof document !== "undefined" ? document.getElementById("ipodScreen") : null;
      if(host && selected.getBoundingClientRect)target=selected.getBoundingClientRect().top-host.getBoundingClientRect().top;
      const offset = Number.isFinite(current) && Number.isFinite(target) ? current - target : 0;
      const value = offset.toFixed(3) + "px";
      if(selected.style.getPropertyValue("--dp-selected-content-offset-y") !== value){
        selected.style.setProperty("--dp-selected-content-offset-y", value);
      }
      libList._dpSelectedContentRow = selected;
      return offset;
    }catch(e){
      return 0;
    }
  }
  try{ window.setSelectedRowContentOffset = setSelectedRowContentOffset; }catch(e){}
  try{ window.replaceListItems = replaceListItems; }catch(e){}

  function selectedRowViewportY(){
    try{
      if(!libList) return null;
      const listRect = libList.getBoundingClientRect();
      const glass = document.getElementById("libListSelectedGlass");
      if(glass && glass.classList && glass.classList.contains("isVisible")){
        const glassRect = glass.getBoundingClientRect();
        if(glassRect && glassRect.height > 0){
          const glassY = glassRect.top - listRect.top;
          if(Number.isFinite(glassY)) return Math.max(0, glassY);
        }
      }
      const row = libList.querySelector(".ipodItem.sel");
      if(!row) return null;
      const rowRect = row.getBoundingClientRect();
      const y = rowRect.top - listRect.top;
      return Number.isFinite(y) ? Math.max(0, y) : null;
    }catch(e){
      return null;
    }
  }

  function settingsViewIdentity(view){
    if(!view || !/^(settings(?:_|$)|libuisettings$|libadvanced(?:settings|category)$|libdatabasebackups$|account_settings$|setupwizard$|setup_editor$)/.test(view.kind || "")) return "";
    return JSON.stringify([view.kind, view.category, view.advancedCategory, view.setupPage, view.folderPath, view.label]);
  }

  async function setView(view, push){
    const settingsIdentity = settingsViewIdentity(view);
    let position = null;
    if(!push && settingsIdentity){
      if(settingsIdentity === settingsViewIdentity(state.current)){
        snapshotListState();
        position = state.current;
      }else if(state.current && ["settings_editor", "setup_editor"].includes(state.current.kind) &&
          settingsIdentity === settingsViewIdentity(state.history[state.history.length - 1])){
        // Saving a separate editor returns to its parent, just like Cancel.
        position = state.history.pop();
      }
      if(position){
        for(const key of ["savedSel", "savedScroll", "savedAnchorY", "savedPageAnchorOffset", "savedPageAnchorBottomSlack"]){
          view[key] = position[key];
        }
      }
    }
    if(push && state.current){
      const entryAnchorY = selectedRowViewportY();
      if(entryAnchorY != null) view.entryAnchorY = entryAnchorY;
      snapshotListState();
      state.history.push(state.current);
    }
    state.current = view;
    setHeader();
    try{
      await view.load();
    }catch(loadErr){
      let restored = false;
      try{
        if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.restoreCachedView){
          restored = await DebriPod.clientSync.restoreCachedView(view);
        }
      }catch(e){ restored = false; }
      if(!restored) throw loadErr;
    }
    setHeader();
    try{
      if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.saveCurrentViewState){
        DebriPod.clientSync.saveCurrentViewState();
      }
    }catch(e){}
  }

  function rootViewObj(){
    return {
      kind: "roots",
      label: "",
      savedSel: 0,
      savedScroll: 0,
      load: async function(){
        await showRoots(false);
      }
    };
  }

  try{
    if(libList && !libList._dpUnifiedSearchDelegated){
      libList._dpUnifiedSearchDelegated = true;
      libList.addEventListener("click", function(event){
        const pill = event.target && event.target.closest ? event.target.closest(".ipodPill[data-filter-kind]") : null;
        if(pill && libList.contains(pill)){
          event.preventDefault();
          event.stopPropagation();
          if(typeof libUnifiedSearchModel === "function"){
            libUnifiedSearchModel().toggleFilter(String(pill.dataset.filterKind || ""), String(pill.dataset.filterValue || ""));
          }
          return;
        }
      });
    }
    DebriPod.listDiagnostics = {
      rows: function(){
        const virtual = listVirtualWindow();
        return {
          visible:Number(virtual.visible || 0),
          total:Number(virtual.total || (state && state.items ? state.items.length : 0) || 0),
          start:Number(virtual.start || 0),
          end:Number(virtual.end || 0),
          top:Number(virtual.top || 0),
          bottom:Number(virtual.bottom || 0),
          virtualized:!!virtual.enabled,
          virtualHeight:Number(virtual.height || (libList ? libList.scrollHeight : 0) || 0),
          scrollTop:Number((libList && libList.scrollTop) || 0),
          scrollHeight:Number((libList && libList.scrollHeight) || 0),
          rendering:!!(libList && libList._dpRenderingList)
        };
      }
    };
  }catch(e){}
