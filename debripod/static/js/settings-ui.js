  const DEFAULT_AGGREGATE_ROOT = {id:"__all__", name:"Library", mode:"metadata"};

  // Builds the top-level Library rows. counts is a Map of category key -> count
  // (may be empty); counts only feed item.count, shown in the info panel.
  function rootItems(roots, counts, aggregateRoot){
    const agg = aggregateRoot || DEFAULT_AGGREGATE_ROOT;
    const items = [
      {kind:"libsearch_entry", label:"Search"},
      {kind:"libtasks_entry", label:"Tasks"},
      {kind:"metacat", label:"Artists", cat:"artists", root:agg},
      {kind:"metacat", label:"Albums", cat:"albums", root:agg},
      {kind:"metacat", label:"Songs", cat:"songs", root:agg},
      {kind:"metacat", label:"Genres", cat:"genres", root:agg},
      {kind:"metacat", label:"Playlists", cat:"playlists", root:agg},
      {kind:"metacat", label:"Movies", cat:"movies", root:agg},
      {kind:"metacat", label:"Shows", cat:"shows", root:agg},
      {kind:"metacat", label:"Videos", cat:"videos", root:agg},
      {kind:"folder_sources", label:"Folders", root:agg}
    ];
    if(!(roots || []).length){
      items.push({kind:"info", label:"No library folders yet. Add one in Library settings or run setup."});
    }
    items.push({kind:"libinfo_entry", label:"Info"});
    if(counts){
      items.forEach(item=>{if(item.cat && counts.get(item.cat) != null) item.count=counts.get(item.cat);});
    }
    return items;
  }

  async function showRoots(resetHistory){
    const shouldResetHistory = (resetHistory !== false);
    showNowPlaying(false);
    state.root = null;
    if(shouldResetHistory){
      state.history = [];
    }
    if(!state.rootView){
      state.rootView = rootViewObj();
    }
    state.current = state.rootView;
    const firstLoad = !state.rootsLoaded;
    if(firstLoad){
      // First ever draw: the "No library folders yet" row depends on the roots list.
      await loadConfig();
    }
    const aggregateRoot = state.aggregateRoot || DEFAULT_AGGREGATE_ROOT;
    const drawnEmpty = !(state.roots || []).length;
    // Draw immediately from the roots already known; counts fill in below.
    resetList(rootItems(state.roots || [], state.rootCategoryCounts || new Map(), aggregateRoot));
    await Promise.allSettled([
      firstLoad ? Promise.resolve() : loadConfig(),
      syncPlaybackFromServer(),
      apiGet("/api/library/metadata?root_id=" + encodeURIComponent(aggregateRoot.id) + "&level=top")
    ]).then(results=>{
      const summaryResult = results[2];
      if(summaryResult && summaryResult.status === "fulfilled"){
        const summary = summaryResult.value || {};
        state.rootCategoryCounts = new Map((summary.categories || []).map(category=>[category.key,category.count]));
      }
      if(state.current !== state.rootView) return;
      const counts = state.rootCategoryCounts || new Map();
      const nowEmpty = !(state.roots || []).length;
      if(nowEmpty !== drawnEmpty){
        resetList(rootItems(state.roots || [], counts, aggregateRoot));
        return;
      }
      (state.items || []).forEach(item=>{
        if(item && item.cat && counts.get(item.cat) != null) item.count = counts.get(item.cat);
      });
      try{ if(window.DebriPod && DebriPod.rowSystem && DebriPod.rowSystem.updatePanel) DebriPod.rowSystem.updatePanel(); }catch(e){}
    });
    try{ await maybeStartSetupWizard(); }catch(e){}
  }

  async function settingsLoad(){
    const js = await apiGet("/api/settings");
    state.settingsData = js || {};
    state.appSettings = Object.assign({}, (js && js.settings) || {});
    if(window.DebriPod && DebriPod.uiSettings && DebriPod.uiSettings.setDeviceSettingsUserId){
      uiSettings = DebriPod.uiSettings.setDeviceSettingsUserId(js && js.device_settings_user_id);
      liquidGlassElements = cloneGlassElementSettings(uiSettings.liquidGlassElements);
      applyUiTuningCss();
      applyLiquidGlassStyleOptions();
    }
    state.startupSettings = Object.assign({}, (js && js.startup) || {});
    state.serverControlsOwner = !!(js && js.server_controls_owner);
    state.toolStatus = Object.assign({}, (js && js.tools) || {});
    state.connectionStatus = Object.assign({}, (js && js.connections) || {});
    return js;
  }

  async function authStatusLoad(){
    try{
      const js = await apiGet("/api/auth/status");
      state.authRole = String((js && js.role) || "");
      return js;
    }catch(e){
      return {ok:false, logged_in:false, username:"", users:[]};
    }
  }

  function settingsRestartPill(){
    return {text:"Restart after save", tone:"warn"};
  }

  function settingSavePill(row){
    const key = String((row && row.key) || "");
    if(key.indexOf("SOULSEEK_") === 0) return {text:"Applied after save"};
    if((row && row.type) === "startup_number") return settingsRestartPill();
    if(key === "ENABLE_MCP") return {text:"Applied after save"};
    return {text:"Saved after edit"};
  }

  async function settingsSave(updates, startupUpdates){
    const res = await apiPost("/api/settings/save", {settings: updates || {}, startup: startupUpdates || {}});
    const js = (res && res.json) ? res.json : {};
    if(!res || !res.ok || !js.ok){
      throw new Error((js && js.error) ? js.error : "Failed to save settings");
    }
    await settingsLoad();
    return js;
  }

  function settingValueLabel(value){
    if(Array.isArray(value)) return value.length ? (String(value.length) + " hosts") : "Unset";
    if(value && typeof value === "object") return JSON.stringify(value);
    if(value === true) return "On";
    if(value === false) return "Off";
    if(value == null || value === "") return "Unset";
    if(value === "***") return "Saved";
    return String(value);
  }

  async function setupStatusLoad(){
    try{
      const js = await apiGet("/api/setup/status");
      state.setupStatus = js || {};
      return js || {};
    }catch(e){
      state.setupStatus = {};
      return {};
    }
  }

  async function maybeStartSetupWizard(){
    const js = await setupStatusLoad();
    if(js && js.ok && js.should_show && !(state.current && String(state.current.kind || "").indexOf("setupwizard") === 0)){
      await viewSetupWizardPage("library", false);
    }
  }

  function numberSettingRangeMeta(key, type){
    const k = String(key || "");
    if(k === "PORT" || k === "SOULSEEK_LISTENING_PORT" || k === "SOULSEEK_OBFUSCATED_PORT") return {min:0, max:65535, step:1, integer:true};
    if(k === "SOULSEEK_SEARCH_TIMEOUT_SEC" || k === "SOULSEEK_SEARCH_HARD_MAX_SEC") return {min:1, max:600, step:1, integer:false};
    if(k === "SOULSEEK_SEARCH_MAX_RESULTS") return {min:0, max:10000, step:1, integer:true};
    if(k === "SOULSEEK_SEARCH_IDLE_STOP_SEC") return {min:0.1, max:600, step:0.1, integer:false};
    if(k === "TASKS_POLL_MS") return {min:250, max:60000, step:250, integer:true};
    if(k === "REQUEST_TIMEOUT_SECONDS") return {min:1, max:600, step:1, integer:false};
    if(k === "WHEEL_ROTATION_MAX_DEGREES") return {min:0, max:12, step:0.1, integer:false};
    const fixed = {
      MAX_FILES_PER_TORRENT:[0, 1000, 1], MAX_TORRENT_WAIT_SECONDS:[0, 86400, 10], POLL_INTERVAL_SECONDS:[1, 60, 1],
      SEARCH_HISTORY_MAX_ITEMS:[1, 1000, 1], SEARCH_DISK_CACHE_TTL_SECONDS:[0, 2592000, 3600], SEARCH_STREAM_SESSION_TTL_SECONDS:[60, 604800, 60],
      MCP_YOUTUBE_SEARCH_LIMIT:[0, 1000, 1], MCP_SOULSEEK_SEARCH_LIMIT:[0, 1000, 1], MCP_TORRENT_SEARCH_LIMIT:[0, 1000, 1],
      YOUTUBE_SEARCH_LIMIT:[0, 1000, 1], TORRENT_SEARCH_MAX_RESULTS:[0, 1000, 1], YOUTUBE_CHANNEL_BROWSE_LIMIT:[0, 1000, 1], LASTFM_REQUEST_TIMEOUT_SECONDS:[1, 120, 1]
    }[k];
    if(fixed) return {min:fixed[0], max:fixed[1], step:fixed[2], integer:true};
    return {min:0, max:10000, step:(type === "startup_number" ? 1 : 0.1), integer:false};
  }

  function settingPathBase(value){
    const s = String(value || "");
    if(!s) return "Unset";
    const parts = s.replace(/\\/g, "/").split("/").filter(Boolean);
    return parts.length ? parts[parts.length - 1] : s;
  }

  function settingConnectionPills(row){
    const key = String((row && row.key) || "");
    const type = String((row && row.type) || "");
    const connections = state.connectionStatus || {};
    if(type === "secret"){
      const status = connections[key] || {};
      const isSet = !!status.set || row.value === "***" || (row.value != null && row.value !== "");
      const pills = [{text: isSet ? "Set for current user" : "Not set for current user", tone: isSet ? "ok" : "warn"}];
      if(key === "SOULSEEK_USERNAME" || key === "SOULSEEK_PASSWORD"){
        const slsk = connections.SOULSEEK || {};
        if(slsk.set) pills.push({text: slsk.connected ? "Connected" : "Not connected", tone: slsk.connected ? "ok" : "warn"});
      }
      return pills;
    }
    if(type === "mcp_token"){
      const isSet = row.value === "Saved" || row.value === "***";
      return [{text: isSet ? "Set locally" : "Not set", tone: isSet ? "ok" : "warn"}];
    }
    return null;
  }

  function libraryFolders(){
    const s = state.appSettings || {};
    return Array.isArray(s.LIBRARY_FOLDERS) ? s.LIBRARY_FOLDERS.slice() : [];
  }

  function canEditLibraryFolders(){
    return !(window.DebriPodPlatform && window.DebriPodPlatform.canEditLibraryFolders === false);
  }

  function libraryFolderDesktopMessage(){
    return "Library folders can be changed from a desktop browser.";
  }

  // Only a known non-owner account skips the system picker; an unknown role still tries it and falls back to manual entry on 403.
  function nonOwnerAccount(){
    return !!state.authRole && state.authRole !== "owner";
  }

  function manualFolderHint(){
    if(state.pickerDenied) return " The system folder picker is only available to the owner. Enter the path manually.";
    return nonOwnerAccount() ? " Folders must be inside the locations the owner allows." : "";
  }

  const DEBRID_PROVIDER_ROWS = [
    {id:"real_debrid", label:"Real Debrid", key:"REAL_DEBRID_API_KEY"},
    {id:"alldebrid", label:"AllDebrid", key:"ALLDEBRID_API_KEY"},
    {id:"premiumize", label:"Premiumize", key:"PREMIUMIZE_API_KEY"},
    {id:"torbox", label:"TorBox", key:"TORBOX_API_KEY"}
  ];

  function settingRowsForCategory(cat){
    const s = state.appSettings || {};
    const startup = state.startupSettings || {};
    const connections = state.connectionStatus || {};
    const slsk = connections.SOULSEEK || {};
    const slskStatus = slsk.startup_status || {};
    const tools = state.toolStatus || {};
    const ffmpeg = tools.ffmpeg || {};
    const ffprobe = tools.ffprobe || {};
    const canManageServer = !!state.serverControlsOwner;
    const groups = {
      ui: [
        {key:"TASKS_POLL_MS", label:"Task refresh", type:"number", value:s.TASKS_POLL_MS, advanced:true}
      ],
      downloads: [
        {key:"DOWNLOAD_DIR", label:"Debrid folder", type:"directory", value:s.DOWNLOAD_DIR},
        {key:"SOULSEEK_DOWNLOAD_DIR", label:"Soulseek folder", type:"directory", value:s.SOULSEEK_DOWNLOAD_DIR},
        {key:"YOUTUBE_DOWNLOAD_DIR", label:"YouTube folder", type:"directory", value:s.YOUTUBE_DOWNLOAD_DIR},
        {key:"USER_ALLOWED_FOLDERS", label:"Folders users may use", type:"csv_list", value:s.USER_ALLOWED_FOLDERS, ownerOnly:true, sub_label:"Non-owner users can only add library or download folders inside these paths."}
      ],
      services: [
        {key:"SOULSEEK_USERNAME", label:"Soulseek username", type:"secret", value:s.SOULSEEK_USERNAME},
        {key:"SOULSEEK_PASSWORD", label:"Soulseek password", type:"secret", value:s.SOULSEEK_PASSWORD, sub_label: slsk.set ? (slsk.connected ? "Soulseek is connected for this account." : "Soulseek is configured but not connected. Check username, password, and listening port in Services.") : "Set username and password to connect Soulseek for this account."},
        {key:"YTDLP_CMD", label:"yt-dlp command", type:"text", value:s.YTDLP_CMD},
        {key:"FFMPEG_PATH", label:"ffmpeg", type:"tool_path", value:s.FFMPEG_PATH, tool:"ffmpeg", toolStatus:ffmpeg, sub_label: ffmpeg.ok ? ("Detected: " + (ffmpeg.found || "ffmpeg")) : "ffmpeg was not found."},
        {key:"FFPROBE_PATH", label:"ffprobe", type:"tool_path", value:s.FFPROBE_PATH, tool:"ffprobe", toolStatus:ffprobe, sub_label: ffprobe.ok ? ("Detected: " + (ffprobe.found || "ffprobe")) : (ffprobe.install_hint || "Install ffprobe or set a path.")}
      ],
      playback: [
        {key:"PRELOAD_NEXT_FOR_GAPLESS", label:"Preload next", type:"bool", value:s.PRELOAD_NEXT_FOR_GAPLESS},
        {key:"ENABLE_GAPLESS_PLAYBACK", label:"Enable gapless playback", type:"bool", value:s.ENABLE_GAPLESS_PLAYBACK, disabled:!s.PRELOAD_NEXT_FOR_GAPLESS, sub_label:s.PRELOAD_NEXT_FOR_GAPLESS ? "Plays the next track with no gap between them." : "Requires Preload next."},
        {key:"HLS_DATA_SAVING", label:"Data saving", type:"bool", value:(s.HLS_DATA_SAVING !== false), sub_label:(s.HLS_DATA_SAVING !== false) ? "Streams may drop to a lower quality when the connection is slow." : "Streams stay at a quality that loses nothing against the file (FLAC and WAV as ALAC, MP3 320 as AAC 320)."},
      ],
      advanced: [
      {key:"PORT", label:"Port", type:"startup_number", value:startup.PORT, ownerOnly:true},
      {key:"WHEEL_ROTATION_MAX_DEGREES", label:"Wheel tilt max", type:"number", value:(s.WHEEL_ROTATION_MAX_DEGREES == null ? 10 : s.WHEEL_ROTATION_MAX_DEGREES)},
      {key:"MAX_FILES_PER_TORRENT", label:"Max files per torrent", type:"number", value:s.MAX_FILES_PER_TORRENT},
      {key:"MAX_TORRENT_WAIT_SECONDS", label:"Max torrent wait", type:"number", value:s.MAX_TORRENT_WAIT_SECONDS},
      {key:"SEARCH_HISTORY_MAX_ITEMS", label:"Search history max", type:"number", value:s.SEARCH_HISTORY_MAX_ITEMS},
      {key:"SEARCH_DISK_CACHE_TTL_SECONDS", label:"Search cache TTL", type:"number", value:s.SEARCH_DISK_CACHE_TTL_SECONDS},
      {key:"SEARCH_STREAM_SESSION_TTL_SECONDS", label:"Search stream TTL", type:"number", value:s.SEARCH_STREAM_SESSION_TTL_SECONDS},
      {key:"POLL_INTERVAL_SECONDS", label:"Poll interval", type:"number", value:s.POLL_INTERVAL_SECONDS},
      {key:"SOULSEEK_LISTENING_PORT", label:"Soulseek listen port", type:"number", value:s.SOULSEEK_LISTENING_PORT, sub_label:"Effective: " + String(slskStatus.listening_port == null ? s.SOULSEEK_LISTENING_PORT : slskStatus.listening_port)},
      {key:"SOULSEEK_OBFUSCATED_PORT", label:"Soulseek obfuscated port", type:"number", value:s.SOULSEEK_OBFUSCATED_PORT, sub_label:"Effective: " + String(slskStatus.obfuscated_port == null ? s.SOULSEEK_OBFUSCATED_PORT : slskStatus.obfuscated_port)},
      {key:"SOULSEEK_SEARCH_TIMEOUT_SEC", label:"Soulseek search timeout", type:"number", value:s.SOULSEEK_SEARCH_TIMEOUT_SEC},
      {key:"SOULSEEK_SEARCH_MAX_RESULTS", label:"Soulseek search limit", type:"number", value:s.SOULSEEK_SEARCH_MAX_RESULTS},
      {key:"SOULSEEK_SEARCH_IDLE_STOP_SEC", label:"Soulseek idle stop", type:"number", value:s.SOULSEEK_SEARCH_IDLE_STOP_SEC},
      {key:"SOULSEEK_SEARCH_HARD_MAX_SEC", label:"Soulseek hard max", type:"number", value:s.SOULSEEK_SEARCH_HARD_MAX_SEC},
      {key:"AIOSLSK_LOGGING_ENABLED", label:"aioslsk diagnostic logging", type:"bool", value:s.AIOSLSK_LOGGING_ENABLED, sub_label:"Writes verbose Soulseek protocol diagnostics to a dedicated log file. Keep off unless troubleshooting."},
      {key:"YOUTUBE_STREAM_CACHE_SUBDIR", label:"YouTube stream cache", type:"text", value:s.YOUTUBE_STREAM_CACHE_SUBDIR},
      {key:"YOUTUBE_WEB_BASE", label:"YouTube web base", type:"text", value:s.YOUTUBE_WEB_BASE, ownerOnly:true},
      {key:"TORRENT_SEARCH_MAX_RESULTS", label:"Torrent search limit", type:"number", value:s.TORRENT_SEARCH_MAX_RESULTS},
      {key:"YOUTUBE_SEARCH_LIMIT", label:"YouTube search limit", type:"number", value:s.YOUTUBE_SEARCH_LIMIT},
      {key:"YOUTUBE_CHANNEL_BROWSE_LIMIT", label:"YouTube channel limit", type:"number", value:s.YOUTUBE_CHANNEL_BROWSE_LIMIT},
      {key:"YOUTUBE_REQUEST_HEADERS", label:"YouTube request headers", type:"json", value:s.YOUTUBE_REQUEST_HEADERS},
      {key:"RD_BASE", label:"Real Debrid API base", type:"text", value:s.RD_BASE, ownerOnly:true},
      {key:"ALLDEBRID_BASE", label:"AllDebrid API base", type:"text", value:s.ALLDEBRID_BASE, ownerOnly:true},
      {key:"PREMIUMIZE_BASE", label:"Premiumize API base", type:"text", value:s.PREMIUMIZE_BASE, ownerOnly:true},
      {key:"TORBOX_BASE", label:"TorBox API base", type:"text", value:s.TORBOX_BASE, ownerOnly:true},
      {key:"LASTFM_SIGNER_URL", label:"Last.fm signing server", type:"text", value:s.LASTFM_SIGNER_URL, ownerOnly:true},
      {key:"LASTFM_API_ROOT", label:"Last.fm API root", type:"text", value:s.LASTFM_API_ROOT, ownerOnly:true},
      {key:"LASTFM_REQUEST_TIMEOUT_SECONDS", label:"Last.fm timeout", type:"number", value:s.LASTFM_REQUEST_TIMEOUT_SECONDS},
      {key:"ENABLE_MCP", label:"MCP enabled", type:"startup_bool", value:startup.ENABLE_MCP, ownerOnly:true},
      {key:"MCP_TOKEN", label:"Reset MCP token", type:"mcp_token", value:startup.MCP_TOKEN_SET ? "Saved" : "Unset", ownerOnly:true},
      {key:"MCP_YOUTUBE_SEARCH_LIMIT", label:"MCP YouTube limit", type:"number", value:s.MCP_YOUTUBE_SEARCH_LIMIT, ownerOnly:true},
      {key:"MCP_SOULSEEK_SEARCH_LIMIT", label:"MCP Soulseek limit", type:"number", value:s.MCP_SOULSEEK_SEARCH_LIMIT, ownerOnly:true},
      {key:"MCP_TORRENT_SEARCH_LIMIT", label:"MCP torrent limit", type:"number", value:s.MCP_TORRENT_SEARCH_LIMIT, ownerOnly:true},
      {key:"STREAM_PROXY_ALLOWED_HOST_SUFFIXES", label:"Stream proxy hosts", type:"csv_list", value:s.STREAM_PROXY_ALLOWED_HOST_SUFFIXES},
      {key:"REQUEST_TIMEOUT_SECONDS", label:"Request timeout", type:"number", value:s.REQUEST_TIMEOUT_SECONDS}
      ]
    };
    if(cat === "advanced"){
      return groups.advanced.concat(groups.ui, groups.downloads, groups.services, groups.playback).filter(r => r && (!r.ownerOnly || canManageServer) && (r.advanced || groups.advanced.indexOf(r) >= 0));
    }
    return (groups[cat] || []).filter(r => r && !r.advanced);
  }

  function reportUiStatus(message, tone){
    const text = String(message || "").trim();
    if(!text) return;
    try{ libSetStatus(text, tone || "warn"); }catch(e){}
    try{
      let status = document.getElementById("debripodInlineStatus");
      if(!status){
        status = document.createElement("div");
        status.id = "debripodInlineStatus";
        status.className = "debripodInlineStatus";
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        (document.querySelector(".ipodStage") || document.body).appendChild(status);
      }
      status.textContent = text;
      status.dataset.tone = tone || "warn";
      status.hidden = false;
      clearTimeout(reportUiStatus.timer || 0);
      reportUiStatus.timer = setTimeout(()=>{ try{ status.hidden = true; }catch(e){} }, 5000);
    }catch(e){}
  }
  try{ window.reportUiStatus = reportUiStatus; }catch(e){}

  // The old copy command also works on plain http, where browsers hide navigator.clipboard.
  function copyWithCommand(text){
    const previous = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.readOnly = true;   // keeps the phone keyboard closed
    area.setAttribute("aria-hidden", "true");
    area.setAttribute("data-liquid-ignore", "");
    area.setAttribute("data-sf-transition-exempt", "");
    area.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px;-webkit-user-select:text;user-select:text";
    document.body.appendChild(area);
    try{
      area.focus({preventScroll:true});
      area.select();
      area.setSelectionRange(0, text.length);
      return !!document.execCommand("copy");
    }catch(e){
      return false;
    }finally{
      area.remove();
      try{ if(previous && previous !== document.body && previous.focus) previous.focus({preventScroll:true}); }catch(e){}
    }
  }

  // Call this before any await in a tap, click or key handler: browsers (Safari
  // above all) only allow a copy while that input is being handled, so both ways
  // start at once. Resolves to whether either one worked.
  async function copyTextToClipboard(value){
    const text = String(value == null ? "" : value);
    if(!text) return false;
    let modern = Promise.resolve(false);
    try{
      if(navigator.clipboard && navigator.clipboard.writeText){
        modern = navigator.clipboard.writeText(text).then(()=>true, ()=>false);
      }
    }catch(e){}
    return copyWithCommand(text) || await modern;
  }

  // Same strength and format as the server's token_urlsafe(48).
  function newMcpToken(){
    const bytes = crypto.getRandomValues(new Uint8Array(48));
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");
  }

  // Holds a new token only when the browser refused the copy, so it is not lost.
  let uncopiedMcpToken = "";

  // The token is made here, not on the server, so it can be copied during the
  // tap itself; waiting for a server reply first would lose the right to copy.
  async function resetMcpToken(){
    const view = state.current;
    if(!view || view.mcpResetRunning) return;
    view.mcpResetRunning = true;
    const token = newMcpToken();
    const copying = copyTextToClipboard(token);
    let error = "";
    try{
      const res = await apiPost("/api/settings/mcp_reset_token", {token});
      const js = (res && res.json) ? res.json : {};
      if(!res || !res.ok || !js.ok) error = String(js.error || "the server refused the change");
    }catch(e){
      error = String(e && e.message ? e.message : e);
    }
    const copied = await copying;
    if(!error) uncopiedMcpToken = copied ? "" : token;
    if(state.current === view) await goBack();
    if(error) reportUiStatus("MCP token was not reset: " + error, "warn");
    else if(copied) reportUiStatus("New MCP token copied to clipboard.", "ok");
    else reportUiStatus("MCP token reset, but this browser blocked the copy. Select Copy new MCP token.", "warn");
  }

  async function copyUncopiedMcpToken(){
    if(!await copyTextToClipboard(uncopiedMcpToken)){
      reportUiStatus("This browser blocked the copy.", "warn");
      return;
    }
    uncopiedMcpToken = "";
    await viewLibAdvancedCategory("mcp", false);
    reportUiStatus("New MCP token copied to clipboard.", "ok");
  }

  async function viewSettingsEditor(options, push){
    const opts = options || {};
    await setView({
      kind:"settings_editor",
      label:String(opts.label || "Edit setting"),
      editorValue:String(opts.value == null ? "" : opts.value),
      settingsEditorOptions:opts,
      settingsEditorIncludeSecrets:!!opts.includeSecrets,
      load: async function(){
        libControlsHide();
        const current = state.current || {};
        const rows = [
          {kind:"info", label:String(opts.label || "Edit setting"), sub_label:String(opts.description || "Edit the value, then select Save."), pills:[opts.secret ? "Secret" : "Edit"], forceTwoLine:true},
          {kind:"settings_text_input", label:String(opts.label || "Value"), value:current.editorValue, secret:!!opts.secret, multiline:!!opts.multiline, readOnly:!!opts.readOnly, placeholder:String(opts.placeholder || ""), forceTwoLine:true}
        ];
        if(opts.includeSecretsOption) rows.push({kind:"libinfo_action", label:"Include service secrets", action:"settings_editor_toggle_secrets", pills:[current.settingsEditorIncludeSecrets ? "On" : "Off"]});
        rows.push({kind:"libinfo_action", label:String(opts.saveLabel || "Save"), action:"settings_editor_save", pills:[opts.savePill || "Save"]});
        rows.push({kind:"libinfo_action", label:"Cancel", action:"settings_editor_cancel"});
        resetList(rows);
      }
    }, !!push);
  }

  async function commitSettingsEditor(){
    const current = state.current || {};
    if(current.kind !== "settings_editor") return false;
    const options = current.settingsEditorOptions || {};
    if(typeof options.onSave !== "function") return false;
    try{
      return (await options.onSave(String(current.editorValue == null ? "" : current.editorValue), {includeSecrets:!!current.settingsEditorIncludeSecrets})) !== false;
    }catch(e){
      reportUiStatus(String(e && e.message ? e.message : e), "warn");
      return false;
    }
  }
  try{ window.commitSettingsEditor = commitSettingsEditor; }catch(e){}

  async function viewAccountDeleteConfirmation(password){
    await setView({
      kind:"account_delete_confirm",
      label:"Delete user",
      deleteCurrentUserPassword:String(password || ""),
      load: async function(){
        libControlsHide();
        resetList([
          {kind:"info", label:"Delete the current DebriPod user?", sub_label:"This immediately signs you out and removes this user's DebriPod data. Media files are never deleted.", pills:[{text:"Danger", tone:"warn"}], forceTwoLine:true},
          {kind:"libinfo_action", label:"Delete current user", action:"account_delete_confirmed", pills:[{text:"Delete", tone:"warn"}]},
          {kind:"libinfo_action", label:"Cancel", action:"account_delete_cancel"}
        ]);
      }
    }, true);
  }

  async function viewAccountSettings(push){
    showNowPlaying(false);
    await setView({
      kind:"account_settings",
      label:"Account",
      load: async function(){
        libControlsHide();
        const js = await authStatusLoad();
        const items = [];
        const username = String((js && js.username) || "");
        items.push({kind:"info", label:"Signed in", pills:[username || "Unknown"]});
        items.push({kind:"account_action", label:"Create user", action:"create_user", description:"Adds another local user with their own library view and settings"});
        items.push({kind:"account_action", label:"Export settings", action:"settings_export", pills:["No secrets"]});
        items.push({kind:"account_action", label:"Import settings", action:"settings_import", description:"Loads settings from an exported file"});
        items.push({kind:"account_action", label:"Log out", action:"logout", description:"Signs this device out"});
        const users = Array.isArray(js.users) ? js.users : [];
        const isOwner = String((js && js.role) || "") === "owner";
        if(users.length){
          items.push({kind:"info", label:"Users", description:"Users on this server"});
          users.forEach((u)=>{
            const name = String((u && u.username) || "");
            if(!name) return;
            items.push({kind:"info", label:name, pills:[name === username ? "current" : "user"]});
            if(isOwner) items.push({kind:"libinfo_action", label:"New login token for "+name, action:"issue_login_token:"+name, pills:["New"]});
          });
        }
        items.push({kind:"account_action", label:"Delete current user", sub_label:"Requires a passkey sign-in made in the last few minutes. This removes the current local login and signs you out.", action:"delete_current_user", pills:[{text:"Danger", tone:"warn"}]});
        resetList(items);
      }
    }, !!push);
  }

  async function createUserFromInfo(){
    window.location.href = "/account/create";
  }

  async function deleteCurrentUserFromInfo(){
    await viewAccountDeleteConfirmation("");
  }


  async function exportUserSettings(){
    const js = await apiGet("/api/settings/export");
    const text = JSON.stringify(js, null, 2);
    await viewSettingsEditor({
      label:"Settings export",
      description:"Copy the export below. It excludes secrets unless you deliberately add them elsewhere.",
      value:text,
      multiline:true,
      readOnly:true,
      saveLabel:"Copy export",
      savePill:"Copy",
      onSave: async function(value){
        if(await copyTextToClipboard(value)){
          reportUiStatus("Settings export copied to clipboard.", "ok");
          return true;
        }
        reportUiStatus("Select and copy the export text from this page.", "warn");
        return false;
      }
    }, true);
    return true;
  }

  async function importUserSettings(){
    await viewSettingsEditor({
      label:"Import settings",
      description:"Paste a DebriPod settings export. It is validated before anything is saved.",
      multiline:true,
      includeSecretsOption:true,
      saveLabel:"Validate and import",
      onSave: async function(raw, editor){
        let parsed = null;
        try{ parsed = JSON.parse(raw); }catch(e){ throw new Error("Invalid JSON."); }
        const res = await apiPost("/api/settings/import", {settings:(parsed && parsed.settings) || parsed, include_secrets:!!editor.includeSecrets});
        const js = res && res.json ? res.json : {};
        if(!res || !res.ok || !js.ok) throw new Error((js && js.error) ? js.error : "Settings import failed.");
        await settingsLoad();
        reportUiStatus("Settings imported.", "ok");
        await viewAccountSettings(false);
        return true;
      }
    }, true);
    return true;
  }

  async function setupFinish(){
    const res = await apiPost("/api/setup/finish", {});
    const js = res && res.json ? res.json : {};
    if(!res || !res.ok || !js.ok){
      libSetStatus((js && js.error) ? js.error : "Setup is not complete yet.", "warn");
      await viewSetupWizardPage("library", false);
      return false;
    }
    await showRoots(true);
    return true;
  }

  async function setupSkipMany(services, nextPage){
    const list = Array.isArray(services) ? services : [services];
    for(const service of list){
      const key = String(service || "").trim();
      if(!key) continue;
      const res = await apiPost("/api/setup/skip", {service:key});
      const js = res && res.json ? res.json : {};
      if(!res || !res.ok || !js.ok){
        libSetStatus((js && js.error) ? js.error : "Could not skip setup step.", "warn");
        return false;
      }
    }
    if(nextPage === "finish") return await setupFinish();
    await viewSetupWizardPage(nextPage || "library", true);
    return true;
  }

  async function viewSettingsCategory(category, push){
    const labels = {ui:"Visualizer", downloads:"Downloads", services:"Services", playback:"Playback", advanced:"Advanced"};
    const view = {
      kind:"settings_category",
      category:category,
      label:labels[category] || "Settings",
      load: async function(){
        await settingsLoad();
        let services = {};
        if(category === "services") try{ const js = await apiGet("/api/services/status"); services = (js && js.services) || {}; }catch(e){}
        const debrid = (services && services.debrid) || (state.connectionStatus && state.connectionStatus.DEBRID) || {};
        const activeProvider = String(debrid.active_provider || "");
        const activeInfo = (debrid.providers || {})[activeProvider] || {};
        const rows = settingRowsForCategory(category).map(r=>Object.assign(settingRowToListItem(r), {
          sub_label: r.sub_label || (r.advanced ? "Advanced" : ""),
          disabled:!!r.disabled || !!(r.provider && activeProvider && r.provider !== activeProvider)
        }));
        if(category === "services"){
          rows.unshift({kind:"libinfo_action",label:"Torrent Sources",action:"torrent_sources",pills:["Local + 7 remote"]});
          const connectedLabel = String(activeInfo.label || activeProvider || "");
          rows.unshift({
            kind:"debrid_token",
            label:"Debrid token",
            placeholder:"Paste RealDebrid, AllDebrid, Torbox, or Premiumize token",
            // Standard rows drop pills, so the connection state has to be the
            // visible secondary line.
            sub_label:activeProvider ? ("Connected to " + connectedLabel + " · Select to replace token") : "Not connected · Paste RealDebrid, AllDebrid, Torbox, or Premiumize token",
            active:!!activeProvider,
            panel:{description:"API token from your debrid service. DebriPod detects which service it belongs to.", current:activeProvider ? ("Connected to " + connectedLabel) : "Not connected", accepts:"A Real Debrid, AllDebrid, TorBox or Premiumize token"},
            pills:[activeProvider ? {text:"Connected to " + connectedLabel, tone:"ok"} : {text:"Not connected", tone:"warn"}]
          });
          rows.push(lastfmAccountRow(await lastfmConnection()));
          rows.push({kind:"libui_action", label:"Limits and ports", sub_label:"Soulseek, YouTube, Last.fm and debrid connection limits", action:"advanced_category:service_limits", pills:[String(advancedRowsForCategory("service_limits").length)], forceTwoLine:true});
          const mcpCount = advancedRowsForCategory("mcp").length;
          if(mcpCount) rows.push({kind:"libui_action", label:"MCP", sub_label:"Lets AI clients search and control DebriPod", action:"advanced_category:mcp", pills:[String(mcpCount)], forceTwoLine:true});
          const slsk = services.soulseek || {};
          rows.push({kind:"info", label:"Soulseek status", sub_label:[slsk.connected ? "Connected" : "Not connected", slsk.listening_port != null ? ("Listening port " + slsk.listening_port) : "", slsk.obfuscated_port != null ? ("Obfuscated port " + slsk.obfuscated_port) : "", slsk.warning || "", slsk.error || ""].filter(Boolean).join("  "), forceTwoLine:true});
          const youtube = services.youtube || {};
          rows.push({kind:"info", label:"YouTube status", sub_label:(youtube.tool && youtube.tool.ok) ? ("yt-dlp detected: " + String(youtube.tool.found || "yt-dlp")) : "yt-dlp was not found.", forceTwoLine:true});
        }
        if(category === "downloads") rows.push(await taskNotificationRow());
        resetList(rows);
      }
    };
    await setView(view, !!push);
  }

  async function viewTorrentSources(push){
    showNowPlaying(false);
    await setView({kind:"settings_torrent_sources",label:"Torrent Sources",load:async function(){
      await settingsLoad();
      const enabled=new Set(((state.appSettings||{}).TORRENT_SEARCH_ENABLED_SOURCES||[]).map(String));
      const labels={knaben:"Knaben",bitsearch:"BitSearch",magnetz:"Magnetz",torlock:"TorLock",bt4g:"BT4G",torrentclaw:"TorrentClaw",torapi:"TorAPI"};
      const rows=[];
      Object.keys(labels).forEach(function(sourceId){
        const on=enabled.has(sourceId);
        rows.push({kind:"settings_torrent_source_toggle",label:labels[sourceId],sourceId:sourceId,enabled:on,pills:[{text:on?"Enabled":"Disabled",tone:on?"ok":""}],settingRow:true});
      });
      resetList(rows);
    }},!!push);
  }

  function beginDebridTokenEdit(){
    const view = state.current || {};
    view.debridTokenEditing = true;
    view.debridTokenValue = "";
    view.debridTokenError = "";
    renderList();
    requestAnimationFrame(()=>{
      try{
        const input = libList && libList.querySelector(".ipodItem.sel .libInlineInput");
        if(input){ input.focus({preventScroll:true}); input.click(); }
      }catch(e){}
    });
  }
  try{ window.beginDebridTokenEdit = beginDebridTokenEdit; }catch(e){}

  async function connectDebridToken(value){
    const token = String(value || "").trim();
    if(!token) return;
    const view = state.current || {};
    view.debridTokenSubmitting = true;
    view.debridTokenError = "";
    renderList();
    try{
      const res = await apiPost("/api/debrid/connect_token", {token:token});
      const js = (res && res.json) ? res.json : {};
      if(!res || !res.ok || !js.ok) throw new Error(String(js.error || "Could not connect the debrid token."));
      view.debridTokenValue = "";
      view.debridTokenEditing = false;
      await viewSettingsCategory("services", false);
    }catch(e){
      view.debridTokenSubmitting = false;
      view.debridTokenEditing = true;
      view.debridTokenValue = token;
      view.debridTokenError = String((e && e.message) || e || "Could not connect the debrid token.");
      renderList();
    }
  }
  try{ window.connectDebridToken = connectDebridToken; }catch(e){}

  async function viewSettingsLibrary(push){
    const view = {
      kind:"settings_library",
      label:"Library",
      load: async function(){
        await settingsLoad();
        await authStatusLoad();
        const folders = libraryFolders();
        const editable = canEditLibraryFolders();
        const items = [{kind:"settings_add_library_folder", label:"Add folder", disabled:!editable, description:"Choose a folder to index for music, movies, shows, videos, and folder browsing"}];
        if(!editable) items.push({kind:"info", label:"Library folders are read-only on this device", sub_label:libraryFolderDesktopMessage(), forceTwoLine:true});
        if(nonOwnerAccount()) items.push({kind:"info", label:"Folders must be inside the locations the owner allows.", forceTwoLine:true});
        folders.forEach((f, idx)=>{
          items.push({
            kind:"settings_library_folder",
            label:settingPathBase(f && f.path),
            sub_label:String((f && f.path) || ""),
            folderIndex:idx,
            pills:["Indexed"],
            disabled:!editable
          });
        });
        if(!folders.length) items.push({kind:"info", label:"No library folders yet. Add one in Library settings or run setup."});
        resetList(items);
      }
    };
    await setView(view, !!push);
  }

  async function viewSettingsLibraryDetail(folderPath, folderIndex, push, setupReturnOverride){
    const isExisting = typeof folderIndex === "number" && folderIndex >= 0;
    const setupReturnPage = setupReturnOverride ? String(setupReturnOverride) : ((state.current && state.current.setupReturnPage) ? String(state.current.setupReturnPage) : ((state.current && state.current.kind === "setup_editor") ? String(state.current.setupEditorReturnPage || "") : ""));
    const view = {
      kind:"settings_library_detail",
      label:"Library folder",
      folderPath:String(folderPath || ""),
      folderIndex:isExisting ? folderIndex : -1,
      setupReturnPage:setupReturnPage,
      load: async function(){
        resetList([
          {kind:"info", label:"Indexed library folder", sub_label:String(folderPath || ""), forceTwoLine:true},
          ...(canEditLibraryFolders() && isExisting ? [{kind:"settings_library_remove", label:"Remove folder", sub_label:String(folderPath || ""), pills:[{text:"Delete", tone:"warn"}]}] : []),
          ...(!canEditLibraryFolders() ? [{kind:"info", label:"Library folders are read-only on this device", sub_label:libraryFolderDesktopMessage(), forceTwoLine:true}] : [])
        ]);
      }
    };
    await setView(view, !!push);
  }

  async function viewSetupRemoveFolderConfirm(folderIndex, folderPath, returnPage, push){
    await setView({
      kind:"setupwizard_confirm",
      setupPage:"remove_library_folder_confirm",
      setupReturnPage:String(returnPage || "library"),
      setupFolderIndex:Number(folderIndex),
      label:"Remove folder?",
      load: async function(){
        resetList([
          {kind:"info", label:"Remove folder?", sub_label:"This removes the folder from DebriPod setup. It does not delete files from disk.", pills:[{text:"Delete", tone:"warn"}], forceTwoLine:true},
          {kind:"libinfo_action", label:"Remove folder", action:"setup_remove_library_folder_confirmed", sub_label:String(folderPath || ""), pills:[{text:"Delete", tone:"warn"}], forceTwoLine:true},
          {kind:"libinfo_action", label:"Go back", action:"setup_remove_library_folder_cancel"}
        ]);
      }
    }, !!push);
  }

  async function settingsPickPath(kind){
    if((kind || "directory") === "directory" && !canEditLibraryFolders()) return "";
    if(!state.authRole) await authStatusLoad();
    if(nonOwnerAccount()) return "";
    const res = await apiPost("/api/settings/pick_path", {kind:kind || "directory"});
    if(res && res.status === 403 && res.json && res.json.manual){ state.authRole = "user"; state.pickerDenied = true; }
    const js = (res && res.json) ? res.json : {};
    if(res && res.ok && js && js.ok && js.path) return String(js.path || "");
    return "";
  }

  async function setupPickPath(kind){
    if((kind || "directory") === "directory" && !canEditLibraryFolders()) return "";
    if(!state.authRole) await authStatusLoad();
    if(nonOwnerAccount()) return "";
    const res = await apiPost("/api/settings/pick_path", {kind:kind || "directory"});
    if(res && res.status === 403 && res.json && res.json.manual){ state.authRole = "user"; state.pickerDenied = true; }
    const js = (res && res.json) ? res.json : {};
    if(res && res.ok && js && js.ok && js.path) return String(js.path || "");
    return "";
  }

  async function viewSetupEditor(opts, push){
    const options = opts || {};
    const key = String(options.key || "");
    const label = String(options.label || key || "Value");
    const returnPage = String(options.returnPage || "library");
    const current = options.value == null ? "" : String(options.value);
    await setView({
      kind:"setup_editor",
      label:label,
      setupEditorKey:key,
      setupEditorSecret:!!options.secret,
      setupEditorReturnPage:returnPage,
      setupEditorIsDirectory:!!options.directory,
      setupEditorLibraryPath:!!options.libraryPath,
      setupEditorExtraSettings:options.extraSettings || {},
      setupEditorProvider:String(options.provider || ""),
      editorValue:current,
      load: async function(){
        libControlsHide();
        const rows = [
          {kind:"info", label:label, sub_label:options.directory ? "Enter a local folder path. This stays inside DebriPod when the system picker is unavailable or canceled." : "Enter the value, then select Save.", pills:[options.secret ? "Secret" : "Edit"], forceTwoLine:true},
          {kind:"setup_text_input", label:label, value:current, secret:!!options.secret, placeholder:label, forceTwoLine:true},
          {kind:"libinfo_action", label:"Save", action:"setup_editor_save", pills:["Save"]},
          {kind:"libinfo_action", label:"Cancel", action:"setup_editor_cancel"}
        ];
        resetList(rows);
      }
    }, !!push);
  }

  async function commitSetupEditor(){
    const cur = state.current || {};
    if(cur.kind !== "setup_editor") return false;
    const value = String(cur.editorValue == null ? "" : cur.editorValue).trim();
    const returnPage = String(cur.setupEditorReturnPage || "library");
    if(cur.setupEditorLibraryPath){
      if(!canEditLibraryFolders()) return false;
      if(!value){
        libSetStatus("Enter a folder path first.", "warn");
        return false;
      }
      const folders = libraryFolders();
      if(!folders.some(item=>String((item && item.path) || "").toLowerCase() === value.toLowerCase())) folders.push({path:value, mode:"meta"});
      await settingsSave({LIBRARY_FOLDERS:folders}, {});
      await viewSetupWizardPage(returnPage, false);
      return true;
    }
    const key = String(cur.setupEditorKey || "");
    if(!key) return false;
    const updates = {[key]: value};
    if(cur.setupEditorProvider) updates.DEBRID_PROVIDER = String(cur.setupEditorProvider);
    Object.assign(updates, cur.setupEditorExtraSettings || {});
    await settingsSave(updates, {});
    await viewSetupWizardPage(returnPage, false);
    return true;
  }
  try{ window.commitSetupEditor = commitSetupEditor; }catch(e){}

  async function editSettingRow(row){
    if(row && row.disabled) return;
    const key = String(row.key || "");
    const type = String(row.settingType || "text");
    if(!key) return;
    const returnKind = state.current && state.current.kind;
    const returnAdvancedCategory = state.current && state.current.advancedCategory;
    const returnSettingsCategory = state.current && state.current.category;
    const refreshAfterSettingEdit = async ()=>{
      if(returnKind === "libadvancedsettings") await viewLibAdvancedSettings(false);
      else if(returnKind === "libadvancedcategory") await viewLibAdvancedCategory(returnAdvancedCategory || "system", false);
      else await viewSettingsCategory(returnSettingsCategory || "advanced", false);
    };
    if(type === "mcp_token"){
      await setView({
        kind:"mcp_token_reset_confirm",
        label:"Reset MCP token",
        load: async function(){
          libControlsHide();
          resetList([
            {kind:"info", label:"Reset the MCP token?", sub_label:"Yes copies a new token to your clipboard. Connected MCP clients stop working until you give them the new one.", pills:[{text:"Owner", tone:"warn"}], forceTwoLine:true},
            {kind:"libinfo_action", label:"Yes", action:"mcp_token_reset_confirmed"},
            {kind:"libinfo_action", label:"No", action:"mcp_token_reset_cancel"}
          ]);
        }
      }, true);
      return;
    }
    if(type === "bool" || type === "startup_bool"){
      const next = !(row.value === true || String(row.value).toLowerCase() === "true");
      if(type === "startup_bool") await settingsSave({}, {[key]: next});
      else await settingsSave({[key]: next}, {});
      await refreshAfterSettingEdit();
      return;
    }
    if(type === "choice"){
      const choices = Array.isArray(row.choices) ? row.choices : [];
      const current = String(row.value || "");
      const idx = choices.indexOf(current);
      const next = choices[(idx + 1 + choices.length) % choices.length] || current;
      await settingsSave({[key]: next}, {});
      await refreshAfterSettingEdit();
      return;
    }
    if(type === "tool_path"){
      const status = row.toolStatus || {};
      const platform = String(status.platform || "");
      let picked = "";
      if(platform.indexOf("win") === 0){
        picked = await settingsPickPath("file");
      }else{
        const current = (row.value === "***") ? "" : String(row.value == null ? "" : row.value);
        await viewSettingsEditor({
          label:row.label || key,
          description:status.install_hint || "Enter a command or executable path.",
          value:current || String(row.tool || row.key || ""),
          onSave: async function(value){ await settingsSave({[key]:String(value).trim()}, {}); await refreshAfterSettingEdit(); return true; }
        }, true);
        return;
      }
      if(!picked){
        await viewSettingsEditor({label:row.label || key, description:"Enter a local file path.", value:String(row.value == null || row.value === "***" ? "" : row.value), onSave:async function(value){ await settingsSave({[key]:String(value).trim()}, {}); await refreshAfterSettingEdit(); return true; }}, true);
        return;
      }
      await settingsSave({[key]: String(picked).trim()}, {});
      await refreshAfterSettingEdit();
      return;
    }
    if(type === "directory" || type === "file"){
      const picked = await settingsPickPath(type === "file" ? "file" : "directory");
      if(!picked){
        await viewSettingsEditor({label:row.label || key, description:"Enter a local " + (type === "file" ? "file" : "folder") + " path." + (type === "file" ? "" : manualFolderHint()), value:String(row.value == null || row.value === "***" ? "" : row.value), onSave:async function(value){ await settingsSave({[key]:String(value).trim()}, {}); await refreshAfterSettingEdit(); return true; }}, true);
        return;
      }
      await settingsSave({[key]: picked}, {});
      await refreshAfterSettingEdit();
      return;
    }
    if(type === "csv_list"){
      const current = Array.isArray(row.value) ? row.value.join(", ") : String(row.value == null ? "" : row.value);
      await viewSettingsEditor({label:row.label || key, description:"Enter comma-separated values.", value:current, onSave:async function(raw){ const values=String(raw || "").split(",").map(x=>x.trim()).filter(Boolean); await settingsSave({[key]:values}, {}); await refreshAfterSettingEdit(); return true; }}, true);
      return;
    }
    if(type === "json"){
      await viewSettingsEditor({label:row.label || key, description:"Enter valid JSON.", value:JSON.stringify(row.value == null ? {} : row.value, null, 2), multiline:true, onSave:async function(raw){ let value={}; try{ value=JSON.parse(raw); }catch(e){ throw new Error("Invalid JSON."); } await settingsSave({[key]:value}, {}); await refreshAfterSettingEdit(); return true; }}, true);
      return;
    }
    if(type === "number" || type === "startup_number"){
      await viewRangeEditor({
        label: row.label || key,
        current: Number(row.value == null ? 0 : row.value),
        meta: numberSettingRangeMeta(key, type),
        onCommit: async function(value){
          const next = numberSettingRangeMeta(key, type).integer ? Math.trunc(value) : value;
          if(type === "startup_number") await settingsSave({}, {[key]: next});
          else await settingsSave({[key]: next}, {});
        },
        onReturn: refreshAfterSettingEdit
      }, true);
      return;
    }
    await viewSettingsEditor({
      label:row.label || key,
      description:"Edit the value, then select Save.",
      value:(row.value === "***") ? "" : String(row.value == null ? "" : row.value),
      secret:!!row.secret,
      onSave:async function(value){
        if(type === "startup_number") await settingsSave({}, {[key]:value});
        else{
          const updates = {[key]:value};
          const currentDebrid = state.connectionStatus && state.connectionStatus.DEBRID;
          if(row.provider && !(currentDebrid && currentDebrid.active_provider)) updates.DEBRID_PROVIDER = String(row.provider);
          await settingsSave(updates, {});
        }
        await refreshAfterSettingEdit();
        return true;
      }
    }, true);
  }


  
  

  function libControlsHide(){}


  function libSetStatus(msg, tone){
    try{
      if(!state.libSearch) state.libSearch = DebriPod.createSearchResultsState();
      state.libSearch.status_msg = msg ? String(msg) : "";
      state.libSearch.status_tone = tone ? String(tone) : "";
    }catch(e){}
  }

  function libSetFileStatus(msg, tone){
    const view = state.current || null;
    if(view){
      view._fileStatus = msg ? String(msg) : "";
      view._fileStatusTone = tone ? String(tone) : "";
      const target = (view._searchResult || view._slsk || view._slskbrowse || null);
      if(target && typeof target.buildItems === "function"){
        try{ libSearchRebuildFilesList(target.buildItems()); }catch(e){}
      }
    }
  }

  function libParseFilter(q){
    const s = String(q || "").trim().toLowerCase();
    const tokens = s.split(/\s+/).filter(Boolean);

    const out = {exts: new Set(), bitDepth: 0, sampleRate: 0, source: "", rest: []};

    for(const t of tokens){
      if(t === "source:torrent" || t === "src:torrent"){ out.source = "torrent"; continue; }
      else if(t === "source:soulseek" || t === "src:soulseek" || t === "source:slsk" || t === "src:slsk"){ out.source = "soulseek"; continue; }
      else if(t === "source:youtube" || t === "src:youtube" || t === "source:yt" || t === "src:yt"){ out.source = "youtube"; continue; }
      else if(t === "source:library" || t === "src:library" || t === "source:local" || t === "src:local" || t === "library" || t === "local"){ out.source = "library"; continue; }
      else if(t === "source:combined" || t === "src:combined"){ out.source = "combined"; continue; }
      if(t === "flac" || t === ".flac") out.exts.add("flac");
      else if(t === "mp3" || t === ".mp3") out.exts.add("mp3");
      else if(t === "m4a" || t === ".m4a") out.exts.add("m4a");
      else if(t === "aac" || t === ".aac") out.exts.add("aac");
      else if(t === "ogg" || t === ".ogg") out.exts.add("ogg");
      else if(t === "wav" || t === ".wav") out.exts.add("wav");
      else if(t === "alac" || t === ".alac") out.exts.add("alac");
      else if(t === "opus" || t === ".opus") out.exts.add("opus");
      else if(t === "16" || t === "16bit" || t === "16-bit") out.bitDepth = 16;
      else if(t === "24" || t === "24bit" || t === "24-bit") out.bitDepth = 24;
      else if(t === "32" || t === "32bit" || t === "32-bit") out.bitDepth = 32;
      else if(t === "44" || t === "44.1" || t === "44100" || t === "44khz" || t === "44.1khz") out.sampleRate = 44100;
      else if(t === "48" || t === "48000" || t === "48khz") out.sampleRate = 48000;
      else if(t === "88" || t === "88.2" || t === "88200" || t === "88khz" || t === "88.2khz") out.sampleRate = 88200;
      else if(t === "96" || t === "96000" || t === "96khz") out.sampleRate = 96000;
      else if(t === "176" || t === "176.4" || t === "176khz" || t === "176.4khz") out.sampleRate = 176400;
      else if(t === "192" || t === "192000" || t === "192khz") out.sampleRate = 192000;
      else out.rest.push(t);
    }
    return out;
  }

  function libTextHasAllTokens(text, tokens){
    const t = String(text || "").toLowerCase();
    for(const x of (tokens || [])){
      if(!x) continue;
      if(!t.includes(x)) return false;
    }
    return true;
  }

  function libGuessFromName(name){
    const s = String(name || "").toLowerCase();
    const mExt = s.match(/\.([a-z0-9]{2,5})$/);
    const ext = mExt ? mExt[1] : "";
    let bd = 0;
    let sr = 0;
    if(/\b24\s*bit\b/.test(s) || /\b24bit\b/.test(s)) bd = 24;
    else if(/\b16\s*bit\b/.test(s) || /\b16bit\b/.test(s)) bd = 16;
    else if(/\b32\s*bit\b/.test(s) || /\b32bit\b/.test(s)) bd = 32;

    const mK = s.match(/\b(44\.1|48|88\.2|96|176\.4|192)\s*k(?:hz)?\b/);
    if(mK){
      const v = mK[1];
      if(v === "44.1") sr = 44100;
      else if(v === "48") sr = 48000;
      else if(v === "88.2") sr = 88200;
      else if(v === "96") sr = 96000;
      else if(v === "176.4") sr = 176400;
      else if(v === "192") sr = 192000;
    }
    return {ext: ext, bitDepth: bd, sampleRate: sr};
  }

  function libHumanSpeed(v){
    const n = Number(v || 0);
    if(!n) return "";
    if(n >= 1000000) return (n/1000000).toFixed(1) + " MBps";
    if(n >= 1000) return (n/1000).toFixed(0) + " KBps";
    return String(Math.round(n)) + " Bps";
  }

  let _libUnifiedSearchModel = null;
  let _libUnifiedSearchAbortController = null;
  function libUnifiedSearchModel(){
    if(!state.libSearch) state.libSearch = DebriPod.createSearchResultsState();
    if(!_libUnifiedSearchModel || _libUnifiedSearchModel.state !== state.libSearch){
      _libUnifiedSearchModel = new DebriPod.SearchResultsModel(state.libSearch,{onChange:function(){ if(state.current && state.current.kind === "libsearch") libRefreshList(true); }});
    }
    return _libUnifiedSearchModel;
  }

  function libResultsToItems(){
    if(DebriPod.SearchResultsModel){
      const model = libUnifiedSearchModel();
      const items = [];
      items.push({kind:"libsearch_query",row_layout_key:"search-query",label:"Enter query or link",pills:[]});
      items.push({kind:"libsearch_action",label:"Search history"});
      const activeCount=Object.values(state.libSearch.filters||{}).reduce((n,set)=>n+(set instanceof Set?set.size:0),0);
      items.push({kind:"libsearch_filter",row_layout_key:"search-filter-fixed",label:"Enter filters",pills:activeCount?[{text:String(activeCount)+" active"}]:[]});
      items.push({kind:"libsearch_action",label:"Clear"});
      // "Search results: N" sits right under Clear and opens the per-provider
      // submenu. The spinner shows while any source is still searching.
      const total = DebriPod.searchTotalCount(state.libSearch.providerStatus, state.libSearch.allResults, state.libSearch.running);
      items.push({kind:"libsearch_results_summary", label:"Search results: " + String(total), loading:!!state.libSearch.running, sub_label:""});
      // Results are listed directly in the search menu, after the rows above.
      model.resultRows().forEach((row)=>items.push(row));
      return items;
    }
    const q = state.libSearch.q || "";
    const filt = libParseFilter(state.libSearch.filter || "");
    const items = [];

    const sourceRows = Object.values((state.libSearch && state.libSearch.sourceStatus) || {});
    const sourceMap = {};
    sourceRows.forEach(src=>{ if(src && src.source) sourceMap[String(src.source).toLowerCase()] = src; });
    const sourcePills = ["library", "torrent", "soulseek", "youtube"].map(source=>{
      const src = sourceMap[source] || {};
      const label = source === "soulseek" ? "Soulseek" : source.charAt(0).toUpperCase() + source.slice(1);
      if(String(src.error || "")) return {text:label + " ×", tone:"warn"};
      if(src.done === false || !sourceMap[source]) return {text:label + " …", tone:""};
      return {text:label + " " + String(Number(src.result_count || 0)), tone:"ok"};
    });
    items.push({
      kind:"libsearch_query",
      label:"Enter query or link",
      pills: [],
      expanded:false,
      sub_row:null
    });
    items.push({kind:"libsearch_action", label:"Search history"});
    items.push({kind:"libsearch_filter", label:"Enter filters"});

    items.push({kind:"libsearch_action", label:"Clear"});
    items.push({kind:"libsearch_status", row_layout_key:"search-sources", label:"", pills:sourcePills});

    for(const r of (state.libSearch.results || [])){
      const source = String(r.source || "").toLowerCase();
      if(filt.source && source !== filt.source) continue;

      const title = String(r.title || r.label || "Result");
      const user = String(r.user || "").trim();
      const searchable = [
        source,
        user,
        title,
        String(r.directory || ""),
        String(r.infohash || ""),
        String(r.category || ""),
        ...(Array.isArray(r.files) ? r.files.map(f => [f.name || "", f.ext || "", f.quality || ""].join(" ")) : [])
      ].join(" ").toLowerCase();
      if(filt.rest.length && !libTextHasAllTokens(searchable, filt.rest)) continue;

      const files = Array.isArray(r.files) ? r.files : [];
      if(filt.exts.size || filt.bitDepth || filt.sampleRate){
        let ok = false;
        for(const f of files){
          const ext = String(f.ext || "").toLowerCase();
          const bd = Number(f.bit_depth || 0);
          const sr = Number(f.sample_rate || 0);
          if(filt.exts.size && (!ext || !filt.exts.has(ext))) continue;
          if(filt.bitDepth && (!bd || bd !== filt.bitDepth)) continue;
          if(filt.sampleRate && (!sr || sr !== filt.sampleRate)) continue;
          ok = true;
          break;
        }
        if(!ok) continue;
      }

      const pills = [];
      pills.push({text: String(r.source_label || source || "source")});
      if(Number(r.file_count || 0) > 0) pills.push({text: String(r.file_count) + " files"});
      if(Number(r.size || 0) > 0) pills.push({text: humanBytes(Number(r.size || 0))});
      if(source === "soulseek" && Number(r.speed || 0) > 0){
        pills.push({text: libHumanSpeed(Number(r.speed || 0))});
      }else if(source === "torrent"){
        const s = Number(r.seeders || 0);
        const l = Number(r.leechers || 0);
        pills.push({text: "S " + String(s) + " L " + String(l)});
      }else if(source === "youtube"){
        if(r.length) pills.push({text: String(r.length)});
        if(r.published) pills.push({text: String(r.published)});
      }else if(source === "library"){
        if(r.media) pills.push({text:String(r.media)});
        if(r.quality) pills.push({text:String(r.quality)});
        if(Number(r.completion || 0) > 0) pills.push({text:String(Math.round(Number(r.completion || 0))) + "%"});
      }

      let primary = user ? ('<span class="artistStrong">' + escapeHtml(user) + '</span>') : ('<span class="artistStrong">' + escapeHtml(title) + '</span>');
      let sub = user ? title : String(r.directory_title || r.directory || r.category || "");
      if(source === "library" && String(r.media || "") === "audio"){
        primary = (user ? '<span class="artistStrong">' + escapeHtml(user) + '</span>   ' : "") + escapeHtml(title);
        sub = [String(r.album || ""), String(r.quality || "")].filter(Boolean).join(" · ");
      }else if(source === "library" && String(r.media || "") === "video"){
        primary = '<span class="artistStrong">' + escapeHtml(title) + '</span>';
        sub = String(r.directory || r.name || "");
      }

      items.push({
        kind:"libsearch_result",
        label: user || title,
        label_html: primary,
        sub_label: sub || "",
        source: source,
        result_id: r.result_id || "",
        raw: r,
        pills: pills
      });
    }

    return items;
  }

  // Search updates arrive while the user may be on another page; they must
  // never draw search rows over it. Returning to Search rebuilds from state.
  function libRefreshSearchIfVisible(){
    if(state.current && state.current.kind === "libsearch") libRefreshList(true);
    else if(state.current && state.current.kind === "libsearch_result_groups" && typeof state.current.load === "function") state.current.load();
  }

  function libRefreshList(preserveSel){
    const items = libResultsToItems();
    const prevSel = state.sel;
    const prevScroll = (libList ? libList.scrollTop : 0);

    let restoreSel = null;
    let restoreScroll = null;
    try{
      if(state.current && typeof state.current.savedSel === "number" && isFinite(state.current.savedSel)){
        restoreSel = Number(state.current.savedSel);
      }
      if(state.current && typeof state.current.savedScroll === "number" && isFinite(state.current.savedScroll)){
        restoreScroll = Number(state.current.savedScroll);
      }
    }catch(e){ restoreSel = null; restoreScroll = null; }

    const nextItems = Array.isArray(items) ? items : [];
    if(!preserveSel && state.current && !state.current._dpFilled){
      // Entering the page (also with Back) places its rows like every other page.
      state.current._dpFilled = true;
      resetList(nextItems);
      return;
    }
    if(preserveSel){
      // Selection follows the row's identity (see updateListItemsInPlace).
    }else if(restoreSel != null){
      const max = Math.max(0, nextItems.length - 1);
      state.sel = Math.max(0, Math.min(max, restoreSel));
    }else{
      state.sel = 0;
    }

    setHeader();
    if(preserveSel){
      // Status changes patch rows in place; new results replace only rows.
      updateListItemsInPlace(nextItems, {animate:true, selectionIndex:state.sel, reason:"search results"});
      return;
    }
    replaceListItems(nextItems, {animate:true, preserveSelection:false, preserveScroll:true, selectionIndex:state.sel, reason:"search results"});

    if(!preserveSel && restoreScroll != null && libList){
      const top = Math.max(0, restoreScroll);
      requestAnimationFrame(()=>{ try{ libList.scrollTop = top; }catch(e){} });
    }else{
      try{ if(libList) libList.scrollTop = prevScroll; }catch(e){}
    }
  }

  function libSearchRebuildFilesList(items){
    const prevSel = state.sel;
    const prevScroll = (libList ? libList.scrollTop : 0);
    const arr = Array.isArray(items) ? items : [];
    const max = Math.max(0, arr.length - 1);
    state.sel = Math.max(0, Math.min(max, prevSel));
    setHeader();
    replaceListItems(arr, {animate:true, preserveSelection:true, preserveScroll:true, selectionIndex:state.sel, reason:"search detail"});
    try{ if(libList) libList.scrollTop = prevScroll; }catch(e){}
  }



  async function viewLibSearch(push){
    showNowPlaying(false);
    await setView({
      kind:"libsearch",
      label:"Search",
      load: async function(){
        if(state.current) state.current._dpFilled = false; // each entry (also Back) gets the page swap
        libControlsHide();
        // keep existing query/filter text; list rows handle editing/focus
        state.libSearch.engine = state.libSearch.engine || "";
        libRefreshList(false);
      }
    }, push);
  }

// Library-root Tasks view (parity with Tasks tab, but in the iPod list UI)
async function viewLibTasks(push){
  showNowPlaying(false);
  await setView({
    kind:"libtasks",
    label:"Tasks",
    load: async function(){
      if(state.current) state.current._dpFilled = false; // each entry (also Back) gets the page swap
      libControlsHide();
      try{
        const js = await apiGet("/api/tasks");
        state.libTasks.tasks = (js && js.tasks) ? js.tasks : [];
      }catch(e){
        state.libTasks.tasks = [];
      }
      libTasksRefreshList(false);
    }
  }, push);
}

// Every state a download can report (task or file, any source), as shown in its row.
const DOWNLOAD_STATE_LABELS = {
  queued:"Queued", adding:"Adding to debrid", waiting:"Waiting for debrid", requesting:"Requesting link",
  connecting:"Connecting", initializing:"Connecting", downloading:"Downloading", uploading:"Uploading",
  paused:"Paused", incomplete:"Interrupted, retrying", interrupted:"Interrupted", canceling:"Canceling",
  canceled:"Canceled", cancelled:"Canceled", aborted:"Canceled", failed:"Failed", error:"Failed",
  complete:"Done", completed:"Done", done:"Done"
};

function downloadStateLabel(value){
  const key = String(value || "queued").toLowerCase();
  return DOWNLOAD_STATE_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1);
}

// The left icon of a download row: "done", "failed" and "canceled" have their own symbol.
function downloadProgressFor(value, percent){
  const label = downloadStateLabel(value);
  const state = ["Done", "Failed", "Canceled"].indexOf(label) >= 0 ? label.toLowerCase() : "active";
  return {state:state, percent:percent};
}

// Files queued from search results. Their rows follow the real download by task id.
const searchDownloads = new Map();

function searchDownloadKey(target, key){
  const result = target.result || {};
  const source = String(target.source || "soulseek");
  const scope = source === "soulseek" ? (target.user || result.user) : (result.result_id || target.result_id || result.canonical_url || result.url);
  return [source, String(scope || ""), String(key || "")].join("\n");
}

function searchDownloadFile(mark){
  const files = libTaskFilesForTask(mark.task);
  if(mark.index != null) return files[mark.index];
  if(mark.file_id) return files.find(f=>identifierText(f && f.file_id) === mark.file_id);
  const path = value=>String(value || "").replace(/\//g, "\\").toLowerCase();
  return files.find(f=>path(f && f.remote_path) === path(mark.remote_path));
}

// The left icon of a search result file, or null when it was never queued.
function searchDownloadProgress(target, key, serverState){
  const mark = searchDownloads.get(searchDownloadKey(target, key));
  if(!mark) return serverState ? downloadProgressFor(serverState, null) : null;
  if(!mark.task) return {state:"active", percent:null};
  const task = mark.task;
  const whole = downloadProgressFor(task.state, task.overall_percent == null ? null : Number(task.overall_percent));
  const file = searchDownloadFile(mark);
  if(!file){
    if(whole.state === "failed" && task.message) whole.note = String(task.message);
    return whole;
  }
  const total = Number(file.total || 0), done = Number(file.done || 0);
  const waiting = ["queued", "requesting", "initializing"].indexOf(String(file.state || "queued").toLowerCase()) >= 0;
  const progress = downloadProgressFor(file.state, waiting && !done ? null : (total > 0 ? Math.max(0, Math.min(100, Math.floor(done / total * 100))) : 0));
  // A task that ended early leaves files behind that never started.
  if(progress.state === "active" && (whole.state === "failed" || whole.state === "canceled")) progress.state = whole.state;
  if(progress.state === "failed") progress.note = String(file.error || task.message || "Failed");
  return progress;
}

// The left icon of "Download selected": busy until the task really starts, then a check mark.
function searchRequestIcon(target){
  const request = target && target.downloadRequest;
  if(!request) return null;
  if(request.state === "failed") return {state:"failed", percent:null};
  if(request.state === "sending") return {state:"busy"};
  if(request.mark && request.mark.gone) return null;
  const task = request.mark && request.mark.task;
  const value = String(task && task.state || "queued").toLowerCase();
  if(["queued", "adding", "waiting"].indexOf(value) >= 0) return {state:"busy"};
  const state = downloadProgressFor(value, null).state;
  return {state:state === "active" ? "done" : state, percent:null};
}

function searchDownloadSending(target){
  return !!(target.downloadRequest && target.downloadRequest.state === "sending");
}

// The selection changed: the last request's icon no longer describes it.
function searchDownloadTouched(target){
  if(target && !searchDownloadSending(target)) target.downloadRequest = null;
}

function searchDownloadTarget(){
  const view = state.current || {};
  const target = view._searchResult || view._slsk || view._slskbrowse;
  return target && typeof target.buildItems === "function" ? target : null;
}

function searchDownloadsRefresh(){
  const target = searchDownloadTarget();
  if(target) updateListItemsInPlace(target.buildItems(), {animate:true, reason:"search downloads"});
}

function searchDownloadBegin(target){
  const request = target.downloadRequest = {state:"sending", mark:null};
  if(state.current && state.current._fileStatus) libSetFileStatus("", "");
  else searchDownloadsRefresh();
  return request;
}

// marks: [selection key, how to find the file in the task] for every file sent.
function searchDownloadQueued(target, request, taskId, marks){
  for(const [key, how] of marks){
    const mark = Object.assign({task_id:String(taskId || ""), task:null}, how);
    searchDownloads.set(searchDownloadKey(target, key), mark);
    if(!request.mark) request.mark = mark;
    target.selected.delete(key);
  }
  request.state = "queued";
  searchDownloadsRefresh();
  scheduleLibTasksPoll(500);
}

function searchDownloadFailed(request){
  request.state = "failed";
  searchDownloadsRefresh();
}

function searchDownloadsActive(){
  return Array.from(searchDownloads.values()).some(mark=>!mark.task || ["done", "error", "canceled"].indexOf(String(mark.task.state || "")) < 0);
}

async function searchDownloadsPollTick(){
  if(!searchDownloads.size || !searchDownloadTarget()) return;
  const marks = Array.from(searchDownloads.entries());   // only files queued before this answer
  const js = await apiGet("/api/tasks", {networkOnly:true});
  if(!js || !Array.isArray(js.tasks)) return;
  for(const [key, mark] of marks){
    const task = js.tasks.find(t=>String(t.id || "") === mark.task_id);
    if(task) mark.task = task;
    else{
      mark.gone = true;
      if(searchDownloads.get(key) === mark) searchDownloads.delete(key);
    }
  }
  searchDownloadsRefresh();
}

function libTasksBuildItems(){
  var tasks = Array.isArray(state.libTasks.tasks) ? state.libTasks.tasks : [];
  var items = [];
  items.push({kind:"libtasks_action", label:"Clear all tasks", action:"clear_all"});
  for(const t of tasks){
    const id = String(t.id || "");
    const title = String(t.title || "Task");
    const src = String(t.source || "debrid").toLowerCase();
    const stLower = String(t.state || "").toLowerCase();
    const pills = [];
    pills.push(src === "soulseek" ? "Soulseek" : (src === "youtube" ? "YouTube" : "Debrid"));
    const finished = ["done", "error", "canceled", "canceling"].indexOf(stLower) >= 0;
    const shown = t.paused && !finished ? "paused" : stLower;
    pills.push(downloadStateLabel(shown));
    if(stLower === "error" && t.message) pills.push(String(t.message));
    items.push({kind:"libtask_entry", label:title, task_id:id, pills:pills,
      downloadProgress:downloadProgressFor(shown, t.overall_percent == null ? null : Number(t.overall_percent))});
  }
  if(tasks.length === 0){
    items.push({kind:"info", label:"No tasks"});
  }
  return items;
}

function libTasksRefreshList(preserveSel){
  var items = libTasksBuildItems();
  var prevSel = state.sel;
  var prevScroll = (libList ? libList.scrollTop : 0);

  var restoreSel = null;
  var restoreScroll = null;
  try{
    if(state.current && typeof state.current.savedSel === "number" && isFinite(state.current.savedSel)){
      restoreSel = Number(state.current.savedSel);
    }
    if(state.current && typeof state.current.savedScroll === "number" && isFinite(state.current.savedScroll)){
      restoreScroll = Number(state.current.savedScroll);
    }
  }catch(e){ restoreSel = null; restoreScroll = null; }

  const nextItems = Array.isArray(items) ? items : [];
  if(!preserveSel && state.current && !state.current._dpFilled){
    // Entering the page (also with Back) places its rows like every other page.
    state.current._dpFilled = true;
    resetList(nextItems);
    return;
  }
  if(preserveSel){
    // Selection follows the row's identity (see updateListItemsInPlace).
  }else if(restoreSel != null){
    const max = Math.max(0, nextItems.length - 1);
    state.sel = Math.max(0, Math.min(max, restoreSel));
  }else{
    state.sel = 0;
  }

  setHeader();
  if(preserveSel){
    updateListItemsInPlace(nextItems, {animate:true, selectionIndex:state.sel, reason:"task list"});
    return;
  }
  replaceListItems(nextItems, {animate:true, preserveSelection:false, preserveScroll:true, selectionIndex:state.sel, reason:"task list"});

  if(!preserveSel && restoreScroll != null && libList){
    const top = Math.max(0, restoreScroll);
    requestAnimationFrame(()=>{ try{ libList.scrollTop = top; }catch(e){} });
  }else{
    try{ if(libList) libList.scrollTop = prevScroll; }catch(e){}
  }
}

function libTaskFilesForTask(t){
  var src = String((t && t.source) || "debrid").toLowerCase();
  if(src === "soulseek"){
    return Array.isArray(t.slsk_files) ? t.slsk_files : [];
  }
  if(src === "youtube") return Array.isArray(t.youtube_files) ? t.youtube_files : [];
  return Array.isArray(t.debrid_files) ? t.debrid_files : [];
}

function libTaskBuildItemsForView(view){
  var t = (view && view.task) ? view.task : {};
  var files = libTaskFilesForTask(t);
  var items = [];
  var selCount = (view && view.selected && view.selected.size) ? view.selected.size : 0;
  var taskState = String((t && t.state) || "").toLowerCase();
  var canRestart = ["interrupted", "error", "failed", "canceled", "queued"].indexOf(taskState) >= 0;

  items.push({kind:"libtask_action", label:"Pause selected", action:"pause_selected", badge: selCount ? String(selCount) : ""});
  items.push({kind:"libtask_action", label:"Resume selected", action:"resume_selected", badge: selCount ? String(selCount) : ""});
  items.push({kind:"libtask_action", label:"Cancel selected", action:"cancel_selected", badge: selCount ? String(selCount) : ""});
  if(canRestart) items.push({kind:"libtask_action", label:"Restart task", action:"restart_task", pills:["New attempt"]});
  items.push({kind:"libtask_action", label:"Select all", action:"selectall"});
  items.push({kind:"libtask_action", label:"Clear task", action:"clear_task"});
  const libraryNav = (t && t.library_nav) || {};
  items.push({kind:"libtask_action", label:"Open library location", action:"open_library_location", library_nav:libraryNav, disabled:!libraryNav.available, pills:libraryNav.available ? [] : [{text:"Not indexed", tone:"warn"}]});

  var msg = String((t && t.message) || "");
  if(msg){
    // Soulseek tasks: show the combined speed of the files transferring now.
    // Kept in the label so in-place task updates patch it every poll.
    if(String((t && t.source) || "").toLowerCase() === "soulseek" && taskState === "downloading"){
      var bps = 0;
      files.forEach(function(f){
        var st = String((f && f.state) || "").toLowerCase();
        if(st === "complete" || st === "done" || st === "paused" || st === "canceled" || st === "failed" || st === "error") return;
        var s = Number((f && f.speed) || 0);
        if(isFinite(s) && s > 0) bps += s;
      });
      msg += " · " + humanBytes(bps) + "/s";
    }
    items.push({kind:"info", label: msg});
  }

  for(const f of files){
    const fid = identifierText(f && f.file_id);
    const rp = String((f && (f.name || f.remote_path || f.out_path)) || "");
    const name = (rp.split("\\").pop() || rp || fid || "File");
    const stLower = String((f && f.state) || "queued").toLowerCase();
    const done = Number((f && f.done) || 0);
    const total = Number((f && f.total) || 0);

    const progress = downloadProgressFor(stLower, total > 0 ? Math.max(0, Math.min(100, Math.floor((done / total) * 100))) : 0);
    const pills = [downloadStateLabel(stLower)];
    const error = String((f && f.error) || "").trim();
    if(error && (progress.state === "failed" || stLower === "incomplete")) pills.push(error);

    const item = {
      kind:"libtask_file",
      label:name,
      task_id:String(view.task_id || ""),
      file_id:fid,
      selectable:true,
      selected:(view && view.selected && fid) ? view.selected.has(fid) : false,
      pills:pills,
      downloadProgress:progress
    };
    item.onToggle = ()=>{
      if(!view.selected) view.selected = new Set();
      if(view.selected.has(fid)) view.selected.delete(fid);
      else view.selected.add(fid);
      item.selected = view.selected.has(fid);
    };
    items.push(item);
  }

  if(!files.length){
    items.push({kind:"info", label:"No files"});
  }
  return items;
}

async function viewLibTask(push, taskId){
  showNowPlaying(false);
  await setView({
    kind:"libtask",
    label:"Task",
    task_id: String(taskId || ""),
    task: null,
    selected: new Set(),
    load: async function(){
      libControlsHide();
      try{
        const js = await apiGet("/api/tasks");
        const tasks = (js && js.tasks) ? js.tasks : [];
        const t = tasks.find(x => String(x.id || "") === String(this.task_id || ""));
        this.task = t || this.task || null;
        if(t && t.title){
          this.label = String(t.title);
        }
      }catch(e){}
      setHeader();
      resetList(libTaskBuildItemsForView(this));
    }
  }, push);
}

async function libTasksPollTick(){
  let vk = (state.current && state.current.kind) ? state.current.kind : "";
  if(vk !== "libtasks" && vk !== "libtask") return;
  try{
    if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.isServerUnavailable && DebriPod.clientSync.isServerUnavailable()){
      return;
    }
  }catch(e){}
  try{
    // Always ask the server: the local mirror would hand back stale progress.
    const js = await apiGet("/api/tasks", {networkOnly:true});
    const tasks = (js && js.tasks) ? js.tasks : [];
    vk = (state.current && state.current.kind) ? state.current.kind : "";
    if(vk !== "libtasks" && vk !== "libtask") return;
    const signature = JSON.stringify(tasks.map(t=>({
      id:t.id || "",
      state:t.state || "",
      paused:!!t.paused,
      message:t.message || "",
      overall_done:t.overall_done || 0,
      overall_total:t.overall_total || 0,
      debrid_files:(t.debrid_files || []).map(f=>[f.file_id, f.state, f.done, f.total]),
      youtube_files:(t.youtube_files || []).map(f=>[f.file_id, f.state, f.done, f.total]),
      slsk_files:(t.slsk_files || []).map(f=>[f.file_id, f.state, f.done, f.total, Math.round(Number(f.speed || 0))])
    })));
    if(state.libTasks && state.libTasks.lastSignature === signature) return;
    if(!state.libTasks) state.libTasks = {tasks:[]};
    state.libTasks.lastSignature = signature;
    if(vk === "libtasks"){
      state.libTasks.tasks = tasks;
      libTasksRefreshList(true);
    }else if(vk === "libtask"){
      const view = state.current;
      const t = tasks.find(x => String(x.id || "") === String(view.task_id || ""));
      if(t){
        view.task = t;
        if(t.title) view.label = String(t.title);
      }
      setHeader();
      updateListItemsInPlace(libTaskBuildItemsForView(view), {animate:true, reason:"task polling"});
    }
  }catch(e){}
}

// start/refresh library tasks poller
if(window.dpLibTasksTimer) clearTimeout(window.dpLibTasksTimer);
function scheduleLibTasksPoll(delay){
  try{
    if(window.dpLibTasksTimer) clearTimeout(window.dpLibTasksTimer);
    window.dpLibTasksTimer = setTimeout(async ()=>{
      try{ await libTasksPollTick(); }catch(e){}
      try{ await searchDownloadsPollTick(); }catch(e){}
      const visible = !!(state.current && (state.current.kind === "libtasks" || state.current.kind === "libtask")) || searchDownloadsActive();
      const base = Number(window.DEBRIPOD_TASKS_POLL_MS || 1200);
      const next = visible ? base : Math.max(15000, base * 6);
      scheduleLibTasksPoll(document.hidden ? Math.max(30000, next) : next);
    }, Math.max(500, Number(delay || window.DEBRIPOD_TASKS_POLL_MS || 1200)));
  }catch(e){}
}
scheduleLibTasksPoll(window.DEBRIPOD_TASKS_POLL_MS || 1200);
try{
  document.addEventListener("visibilitychange", ()=>{
    scheduleLibTasksPoll(document.hidden ? 30000 : 500);
  });
}catch(e){}

async function libDoSearch(engine, q){
    const qq = String(q || "").trim();
    if(!qq){
      libSetStatus("Enter a query", "warn");
      return;
    }
    try{
      if(window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.isServerUnavailable && DebriPod.clientSync.isServerUnavailable()){
        libSetStatus(DebriPod.clientSync.serverRequiredMessage ? DebriPod.clientSync.serverRequiredMessage("Search") : "Search requires the local DebriPod server.", "warn");
        if(state.libSearch){ state.libSearch.searching = false; state.libSearch.running = false; }
        libRefreshSearchIfVisible();
        return;
      }
    }catch(e){}
    const useEngine = "combined";
    state.libSearch.q = qq;
    state.libSearch.engine = useEngine;
    const searchToken = Date.now() + ":" + Math.random().toString(16).slice(2);
    state.libSearch.search_token = searchToken;
    state.libSearch.searching = true;
    state.libSearch.running = true;
    state.libSearch.sourceStatus = {};
    state.libSearch.cached = false;
    state.libSearch.showSourceStatus = true;
    libSetStatus("Searching", "");
    libRefreshSearchIfVisible();
    try{
      const js = await libSearchCombinedProgressive(qq, searchToken);
      if(state.libSearch.search_token !== searchToken) return;
      if(!js || !js.ok){
        throw new Error((js && js.error) ? js.error : "Search failed");
      }
      state.libSearch.result_source = useEngine;
      state.libSearch.cache_key = js.cache_key || "";
      if(Array.isArray(js.results)) libUnifiedSearchModel().ingestFinal({search_id:libUnifiedSearchModel().state.searchId,results:js.results,provider_status:js.provider_status||[],cached:js.cached});
      state.libSearch.last_count = Number(js.result_count || state.libSearch.results.length || 0);
      state.libSearch.searching = false;
      state.libSearch.running = false;
      if(Array.isArray(js.source_status)){
      state.libSearch.sourceStatus = {};
        js.source_status.forEach(row=>{ if(row && row.source) state.libSearch.sourceStatus[String(row.source)] = Object.assign({state:row.error ? "error" : "ready", done:true}, row); });
      }
      state.libSearch.cached = !!js.cached;
      libSetStatus(String(state.libSearch.last_count) + " results" + (state.libSearch.cached ? " · Cached" : ""), "ok");
      libRefreshSearchIfVisible();
    }catch(e){
      if(state.libSearch.search_token !== searchToken || (e && e.name === "AbortError")) return;
      state.libSearch.searching = false;
      state.libSearch.running = false;
      libSetStatus("Error", "warn");
      libRefreshSearchIfVisible();
      reportUiStatus(String(e && e.message ? e.message : e), "warn");
    }
  }

  // Show a history entry's saved results at once. Returns false when nothing
  // is saved (expired or never finished), so the caller can search again.
  async function libRestoreSearchFromHistory(q, cacheKey){
    const qq = String(q || "").trim(), key = String(cacheKey || "").trim();
    if(!qq || !key) return false;
    let js = null;
    try{ js = await apiGet("/api/search_history/results?key=" + encodeURIComponent(key), {networkOnly:true}); }catch(e){ js = null; }
    if(!js || !js.ok || !Array.isArray(js.results)) return false;
    if(_libUnifiedSearchAbortController){ try{ _libUnifiedSearchAbortController.abort(); }catch(e){} }
    const model = libUnifiedSearchModel();
    state.libSearch.q = qq;
    state.libSearch.engine = "combined";
    state.libSearch.search_token = "history:" + key;
    model.reset(qq, key);
    model.ingestFinal({search_id:key, results:js.results, provider_status:js.provider_status || [], cached:true});
    state.libSearch.result_source = "combined";
    state.libSearch.cache_key = key;
    state.libSearch.sourceStatus = {};
    state.libSearch.last_count = js.results.length;
    state.libSearch.searching = false;
    state.libSearch.running = false;
    state.libSearch.cached = true;
    libSetStatus(String(js.results.length) + " results · Cached", "ok");
    libRefreshSearchIfVisible();
    return true;
  }
  try{ window.libRestoreSearchFromHistory = libRestoreSearchFromHistory; }catch(e){}

  async function viewLibSearchHistory(push){
    showNowPlaying(false);
    await setView({
      kind:"libsearch_history",
      label:"Search history",
      load: async function(){
        libControlsHide();
        let items = [];
        items.push({kind:"libsearch_history_action", label:"Clear", action:"clear_history"});
        try{
          const js = await apiGet("/api/search_history");
          const hist = (js && js.ok && Array.isArray(js.items)) ? js.items : [];
          for(const h of hist){
            const q = h.q || "";
            const engine = h.engine || "";
            const when = Number(h.ts || 0) > 0 ? new Date(Number(h.ts) * 1000).toLocaleString() : "";
            const lbl = q ? q : "(empty)";
            const pills = [];
            if(when) pills.push(String(when));
            items.push({kind:"libsearch_history_entry", label: lbl, engine: engine, q: q, cache_key:String(h.cache_key || ""), pills: pills});
          }
          if(!hist.length){
            items.push({kind:"info", label:"No search history"});
          }
        }catch(e){
          items = [{kind:"info", label:"Failed to load history"}];
        }
        resetList(items);
      }
    }, push);
  }
  
  // Info root. About comes first; settings groups follow in daily-use order.
  async function viewLibInfo(push){
    showNowPlaying(false);
    await setView({
      kind:"libinfo",
      label:"Info",
      load: async function(){
        libControlsHide();
        try{
          await settingsLoad();
        }catch(e){}
        const items = [];
        items.push({kind:"libinfo_action", label:"About", action:"about_menu", description:"Version, server address and control binds"});
        items.push({kind:"libinfo_action", label:"Playback", action:"settings_playback"});
        items.push({kind:"libinfo_action", label:"Visualizer", action:"ui_settings_menu"});
        items.push({kind:"libinfo_action", label:"Library", action:"settings_library"});
        items.push({kind:"libinfo_action", label:"Downloads", action:"settings_downloads"});
        items.push({kind:"libinfo_action", label:"Services", action:"settings_services"});
        items.push({kind:"libinfo_action", label:"Account", action:"account_settings"});
        items.push({kind:"libinfo_action", label:"Advanced", action:"settings_advanced"});
        resetList(items);
      }
    }, push);
  }

  // About: version, where the server runs, and the control bindings.
  async function viewLibAbout(push){
    showNowPlaying(false);
    await setView({
      kind:"libinfo_about",
      label:"About",
      load: async function(){
        libControlsHide();
        const items = [];

        const commit = (APP_INFO && APP_INFO.short_commit) ? String(APP_INFO.short_commit) : "unknown commit";
        const vPills = [commit];
        if(APP_INFO && APP_INFO.dirty) vPills.push({text:"dirty", tone:"warn"});
        items.push({kind:"info", label:"DebriPod", pills: vPills});

        const host = (APP_INFO && APP_INFO.host) ? String(APP_INFO.host) : (location.hostname || "");
        const port = (APP_INFO && (APP_INFO.port !== undefined && APP_INFO.port !== null)) ? String(APP_INFO.port) : (location.port || "");
        const hp = [];
        if(host) hp.push(host);
        if(port) hp.push(port);
        items.push({kind:"info", label:"Host and port", symbol:"network", pills: hp});

        items.push({kind:"libinfo_action", label:"Binds", action:"binds_menu"});
        resetList(items);
      }
    }, push);
  }

  async function taskNotificationRow(){
    let notificationStatus = "unavailable";
    try{
      if(window.DebriPod && DebriPod.pwaNotifications) notificationStatus = await DebriPod.pwaNotifications.status();
    }catch(e){}
    return {kind:"libinfo_action", label:notificationStatus === "enabled" ? "Disable task notifications" : "Enable task notifications", action:notificationStatus === "enabled" ? "disable_task_notifications" : "enable_task_notifications", notificationStatus:notificationStatus, pills:[notificationStatus.charAt(0).toUpperCase() + notificationStatus.slice(1)]};
  }

  // Settings pages draw from the client cache first, which would show the old
  // state right after connecting. This request always goes to the server.
  async function lastfmConnection(){
    try{ return await apiGet("/api/lastfm/status", {networkOnly:true, skipMirror:true}); }catch(e){}
    const saved = (state.connectionStatus || {}).LASTFM_SESSION || {};
    return {available:!!saved.available, enabled:!!saved.set, username:saved.username};
  }

  // One row for the whole Last.fm connection: connect, waiting, or disconnect.
  function lastfmAccountRow(connection){
    const lf = connection || {};
    if(lf.enabled) return {kind:"libinfo_action", label:"Disconnect Last.fm", sub_label:"Connected" + (lf.username ? " as " + lf.username : ""), action:"lastfm_disconnect", active:true, forceTwoLine:true};
    if(!lf.available) return {kind:"libinfo_action", label:"Connect Last.fm", sub_label:"Not set up on this server yet", action:"lastfm_login", disabled:true, forceTwoLine:true};
    if(state.lastfmLogin) return {kind:"libinfo_action", label:"Waiting for Last.fm", sub_label:"Approve it there, or select to reopen", action:"lastfm_login", forceTwoLine:true};
    return {kind:"libinfo_action", label:"Connect Last.fm", sub_label:"Sign in to scrobble what you play", action:"lastfm_login", forceTwoLine:true};
  }

  function glassElementLabel(key){
    const settings = cloneGlassElementSettings(uiSettings.liquidGlassElements);
    return (settings[key] && settings[key].label) || key;
  }

  async function viewSetupWizard(push){
    return viewSetupWizardPage("library", push);
  }

  function setupRequiredPill(status, skipped){
    return status.library_folder_count ? "Configured" : "Required";
  }

  function setupToolStatus(status, key){
    const tools = (status && status.tools) || {};
    const services = (status && status.services) || {};
    if(key === "ytdlp") return tools.ytdlp || tools.yt_dlp || (services.youtube && services.youtube.tool) || {};
    return tools[key] || services[key] || {};
  }

  function setupConfigured(status, path, fallback){
    let cur = status || {};
    String(path || "").split(".").forEach((part)=>{ cur = cur && cur[part]; });
    if(cur === undefined || cur === null) cur = fallback;
    return !!cur;
  }

  function setupDisplayPath(value){
    return value ? String(value) : "Not set";
  }

  function setupFolderRows(folders){
    return (Array.isArray(folders) ? folders : []).map((f, idx)=>{
      const path = String((f && f.path) || f || "");
      return {
        kind:"settings_library_folder",
        setupReturnPage:"library",
        label:settingPathBase(path),
        sub_label:path,
        folderIndex:idx,
        pills:["Indexed"],
        disabled:!canEditLibraryFolders(),
        forceTwoLine:true
      };
    });
  }

  function setupPageLabel(page){
    const p = String(page || "library");
    if(p === "library") return "Add a library folder (required)";
    if(p === "tools") return "Optional tools";
    if(p === "soulseek_lastfm") return "Soulseek and Last.fm";
    if(p === "debrid") return "Debrid";
    if(p === "skip_tools_confirm") return "Skip optional tools?";
    if(p === "skip_soulseek_lastfm_confirm") return "Skip Soulseek and Last.fm?";
    if(p === "skip_debrid_confirm") return "Skip Debrid?";
    return "Setup";
  }

  async function viewSetupWizardPage(page, push){
    const setupPage = String(page || "library");
    showNowPlaying(false);
    await setView({
      kind:"setupwizard",
      setupPage:setupPage,
      label:setupPageLabel(setupPage),
      load: async function(){
        libControlsHide();
        const status = await setupStatusLoad();
        const skipped = (status && status.skipped) || {};
        const setup = (status && status.setup) || {};
        const settings = (status && status.settings) || {};
        const folders = (status && (status.library_folders || status.folders)) || [];
        const items = [];
        const ffmpeg = setupToolStatus(status, "ffmpeg");
        const ffprobe = setupToolStatus(status, "ffprobe");
        const ytdlp = setupToolStatus(status, "ytdlp");
        const youtubeFolderSet = setupConfigured(status, "setup.youtube_download_folder_configured", !!settings.YOUTUBE_DOWNLOAD_DIR);
        const slUser = setupConfigured(status, "setup.soulseek_username_configured", false);
        const slPass = setupConfigured(status, "setup.soulseek_password_configured", false);
        const slDir = setupConfigured(status, "setup.soulseek_download_folder_configured", !!settings.SOULSEEK_DOWNLOAD_DIR);
        const lastfm = setupPage === "soulseek_lastfm" ? await lastfmConnection() : {};
        const debrid = (status && status.debrid) || ((status && status.services) ? status.services.debrid : {}) || {};
        const activeProvider = String(debrid.active_provider || setup.debrid_provider || "");
        const providerRows = debrid.providers || {};
        const anyProviderConfigured = !!activeProvider || DEBRID_PROVIDER_ROWS.some(p=>providerRows[p.id] && providerRows[p.id].configured);
        const debridDir = setupConfigured(status, "setup.debrid_download_folder_configured", !!settings.DOWNLOAD_DIR);
        const toolsDone = !!ffmpeg.ok && !!ffprobe.ok && !!ytdlp.ok && youtubeFolderSet;
        const soulLastDone = slUser && slPass && slDir && (lastfm.enabled || !lastfm.available);
        if(setupPage === "library"){
          items.push({kind:"info", label:"Why this is required", sub_label:"DebriPod needs at least one local folder for initial library indexing. This enables local browsing, artwork palettes, playback history, and precomputed local audio analysis. You can add more folders later from Library settings.", pills:[setupRequiredPill(status, skipped)], forceTwoLine:true});
          if(!canEditLibraryFolders()) items.push({kind:"info", label:"Library folders are read-only on this device", sub_label:libraryFolderDesktopMessage(), forceTwoLine:true});
          items.push({kind:"settings_add_library_folder", setupReturnPage:"library", label:"Add folder", sub_label:"Choose a folder to index for music, movies, shows, videos, and folder browsing.", pills:["Required"], disabled:!canEditLibraryFolders(), forceTwoLine:true});
          setupFolderRows(folders).forEach((row)=>items.push(row));
          if(status.library_folder_count){
            items.push({kind:"libinfo_action", label:"Continue", sub_label:"Move to optional tool setup.", action:"setup_page:tools", pills:["Ready"]});
          }else{
            items.push({kind:"info", label:"Required", sub_label:"Add at least one local library folder before setup can continue.", pills:[{text:"Required", tone:"warn"}], forceTwoLine:true});
          }
        }else if(setupPage === "tools"){
          items.push({kind:"info", label:"Optional tools", sub_label:"ffmpeg, ffprobe, and yt-dlp improve metadata, thumbnails, transcoding, compatibility conversion, external downloads, and precompute features. The app can still run if they are skipped, but some features will be limited.", pills:["Optional"], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"ffmpeg", sub_label:ffmpeg.ok ? ("Detected: " + String(ffmpeg.path || ffmpeg.found || "ffmpeg")) : "Missing. Select to set a command or path.", action:"setup_edit:FFMPEG_PATH:ffmpeg:tools", pills:[ffmpeg.ok ? "Detected" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"ffprobe", sub_label:ffprobe.ok ? ("Detected: " + String(ffprobe.path || ffprobe.found || "ffprobe")) : "Missing. Select to set a command or path.", action:"setup_edit:FFPROBE_PATH:ffprobe:tools", pills:[ffprobe.ok ? "Detected" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"yt-dlp", sub_label:ytdlp.ok ? ("Detected: " + String(ytdlp.path || ytdlp.found || "yt-dlp")) : "Missing. Select to set a command or path.", action:"setup_edit:YTDLP_CMD:yt-dlp:tools", pills:[ytdlp.ok ? "Detected" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"yt-dlp download folder", sub_label:setupDisplayPath(settings.YOUTUBE_DOWNLOAD_DIR), action:"setup_dir:YOUTUBE_DOWNLOAD_DIR:yt-dlp download folder:tools", pills:[youtubeFolderSet ? "Configured" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:toolsDone ? "Finish tools" : "Skip tools", sub_label:toolsDone ? "Continue to Soulseek and Last.fm." : "Missing tools may limit thumbnails, metadata extraction, transcoding, compatibility conversion, downloads, and precompute.", action:toolsDone ? "setup_page:soulseek_lastfm" : "setup_page:skip_tools_confirm", pills:[toolsDone ? "Finish" : "Optional"], forceTwoLine:true});
        }else if(setupPage === "soulseek_lastfm"){
          items.push({kind:"info", label:"Soulseek and Last.fm", sub_label:"Soulseek enables Soulseek search and downloads when credentials are configured. Last.fm scrobbles what you play and syncs loved tracks once you sign in. Both are optional and can be configured later from Services settings.", pills:["Optional"], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"Soulseek username", sub_label:slUser ? "Configured" : "Missing", action:"setup_edit:SOULSEEK_USERNAME:Soulseek username:soulseek_lastfm", pills:[slUser ? "Configured" : {text:"Missing", tone:"warn"}]});
          items.push({kind:"libinfo_action", label:"Soulseek password", sub_label:slPass ? "Configured" : "Missing", action:"setup_secret:SOULSEEK_PASSWORD:Soulseek password:soulseek_lastfm", pills:[slPass ? "Configured" : {text:"Missing", tone:"warn"}]});
          items.push({kind:"libinfo_action", label:"Soulseek download folder", sub_label:setupDisplayPath(settings.SOULSEEK_DOWNLOAD_DIR), action:"setup_dir:SOULSEEK_DOWNLOAD_DIR:Soulseek download folder:soulseek_lastfm", pills:[slDir ? "Configured" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push(lastfmAccountRow(lastfm));
          items.push({kind:"libinfo_action", label:soulLastDone ? "Finish Soulseek and Last.fm" : "Skip Soulseek and Last.fm", sub_label:soulLastDone ? "Continue to Debrid." : "Skipping keeps these features unavailable until you set them up in Services settings.", action:soulLastDone ? "setup_page:debrid" : "setup_page:skip_soulseek_lastfm_confirm", pills:[soulLastDone ? "Finish" : "Optional"], forceTwoLine:true});
        }else if(setupPage === "debrid"){
          items.push({kind:"info", label:"Debrid", sub_label:"Choose one debrid provider for streaming and downloads. Only one provider can be active at a time.", forceTwoLine:true});
          const activeLabel = String(((providerRows[activeProvider] || {}).label) || activeProvider);
          DEBRID_PROVIDER_ROWS.forEach((p)=>{
            const info = providerRows[p.id] || {};
            const isActive = p.id === activeProvider;
            const isConfigured = !!info.configured;
            const isDisabled = !!activeProvider && !isActive;
            items.push({kind:"libinfo_action", label:p.label + " token", sub_label:isActive ? "Active provider" : (isDisabled ? ("Disabled because " + activeLabel + " is active.") : (isConfigured ? "Configured" : "Missing")), action:isDisabled ? "" : ("setup_debrid_provider:" + p.id + ":" + p.key + ":" + p.label), disabled:isDisabled, forceTwoLine:true});
          });
          items.push({kind:"libinfo_action", label:"Debrid folder", sub_label:setupDisplayPath(settings.DOWNLOAD_DIR), action:"setup_dir:DOWNLOAD_DIR:Debrid folder:debrid", pills:[debridDir ? "Configured" : {text:"Missing", tone:"warn"}], forceTwoLine:true});
          items.push(anyProviderConfigured ? {kind:"libinfo_action", label:"Finish setup", action:"setup_finish", forceTwoLine:true} : {kind:"libinfo_action", label:"Skip Debrid", action:"setup_page:skip_debrid_confirm", forceTwoLine:true});
        }else if(setupPage === "skip_tools_confirm"){
          items.push({kind:"info", label:"Skip optional tools?", sub_label:"Missing tools may limit thumbnails, metadata extraction, transcoding, compatibility conversion, YouTube/local video downloads, and precompute features.", pills:["Optional"], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"Skip and continue", action:"setup_skip_tools_confirmed", pills:["Skipped"]});
          items.push({kind:"libinfo_action", label:"Go back", action:"setup_page:tools"});
        }else if(setupPage === "skip_soulseek_lastfm_confirm"){
          items.push({kind:"info", label:"Skip Soulseek and Last.fm?", sub_label:"Soulseek search/downloads remain unavailable until credentials and folders are configured. Scrobbling and loved track sync remain unavailable until you connect Last.fm.", pills:["Optional"], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"Skip and continue", action:"setup_skip_soulseek_lastfm_confirmed", pills:["Skipped"]});
          items.push({kind:"libinfo_action", label:"Go back", action:"setup_page:soulseek_lastfm"});
        }else if(setupPage === "skip_debrid_confirm"){
          items.push({kind:"info", label:"Skip Debrid?", sub_label:"Debrid streaming, downloads, and torrent lookup actions will remain unavailable until a provider token is configured in Services.", pills:["Optional"], forceTwoLine:true});
          items.push({kind:"libinfo_action", label:"Skip and finish setup", action:"setup_skip_debrid_confirmed", pills:["Finish"]});
          items.push({kind:"libinfo_action", label:"Go back", action:"setup_page:debrid"});
        }else{
          items.push({kind:"libinfo_action", label:"Add a library folder (required)", action:"setup_page:library", pills:[setupRequiredPill(status, skipped)]});
        }
        resetList(items);
      }
    }, !!push);
  }

  function glassMaterialLabel(value){
    const material = normalizeLiquidGlassMaterial(value, 0);
    const signed = (material > 0 ? "+" : "") + material.toFixed(2);
    if(material < -0.005) return signed + " Dark";
    if(material > 0.005) return signed + " Light";
    return "0.00 Transparent";
  }

  function glassElementSummary(key){
    const settings = cloneGlassElementSettings(uiSettings.liquidGlassElements);
    const item = settings[key] || {};
    return [glassMaterialLabel(item.material)];
  }

  async function viewLibUiSettings(push){
    showNowPlaying(false, {immediate:true});
    try{ if(libList) libList.style.display = "block"; }catch(e){}
    const restoreSel = (!push && state.current && state.current.kind === "libuisettings") ? state.sel : null;
    const restoreScroll = (!push && state.current && state.current.kind === "libuisettings" && libList) ? libList.scrollTop : null;
    await setView({
      kind:"libuisettings",
      label:"Visualizer",
      savedSel: restoreSel,
      savedScroll: restoreScroll,
      load: async function(){
        libControlsHide();
        const items = [];
        const vizOn = (typeof visualizerEnabled === "boolean") ? visualizerEnabled : !!uiSettings.visualizer;
        const fps = (typeof visualizerFpsLock !== "undefined") ? visualizerFpsLock : uiSettings.visualizerFpsLock;
        items.push({kind:"libui_action", label:"Visualizer", action:"toggle_visualizer", pills:[vizOn ? "On" : "Off"]});
        items.push({kind:"libui_action", label:"Upload Wallpaper", action:"upload_test_wallpaper", sub_label:"Choose a photo for glass comparison. Turning Visualizer on clears it.", forceTwoLine:true});
        items.push({
          kind:"libui_action",
          label:"Max visualizer brightness",
          sub_label:"Caps the brightest blurred-artwork output.",
          action:"set_visualizer_max_brightness",
          pills:[String(normalizeVisualizerMaxBrightnessPct(uiSettings.visualizerMaxBrightnessPct)) + "% cap"],
          forceTwoLine:true,
          settingRow:true
        });
        items.push({kind:"libui_action", label:"FPS Lock", action:"cycle_visualizer_fps_lock", pills:[String(normalizeVisualizerFpsLock(fps)) + " FPS"]});
        items.push({kind:"libui_action", label:"Rotations per song", sub_label:"Integer number of artwork rotations during each song.", action:"set_visualizer_rotations", pills:[String(normalizeVisualizerRotationsPerTrack(uiSettings.visualizerRotationsPerTrack))], forceTwoLine:true, settingRow:true});
        [
          ["frequency", "Frequency response", uiSettings.visualizerFrequencyResponse],
          ["energy", "Energy response", uiSettings.visualizerEnergyResponse],
          ["beat", "Beat response", uiSettings.visualizerBeatResponse]
        ].forEach((entry)=>{
          ["brightness", "opacity", "saturation", "contrast"].forEach((channel)=>{
            items.push({kind:"libui_action", label:entry[1] + " " + channel, sub_label:"Direct visualizer response amount", action:"set_visualizer_response:" + entry[0] + ":" + channel, pills:[String(Math.round(Number((entry[2] || {})[channel] || 0) * 100)) + "%"], forceTwoLine:true, settingRow:true});
          });
        });
        uiTuningRows().slice(6).forEach((row)=>{
          items.push({kind:"libui_action", label:row.label, sub_label:"Info pill glass strength", action:row.action, pills:[String(row.value)], forceTwoLine:true, settingRow:true});
        });
        const ambient = uiSettings.videoAmbient || {};
        items.push({kind:"libui_action", label:"Video ambient lighting", action:"toggle_video_ambient", pills:[ambient.enabled ? "On" : "Off"]});
        [["sampleFps", "Video ambient sample FPS", 1, 30, true], ["brightness", "Video ambient brightness", 0, 2], ["saturation", "Video ambient saturation", 0, 2], ["audioEnergyBrightness", "Video ambient audio brightness", 0, 2], ["smoothing", "Video ambient smoothing", 0, 0.99]].forEach((entry)=>{
          items.push({kind:"libui_action", label:entry[1], action:"set_video_ambient:" + entry[0], pills:[entry[4] ? String(Math.round(Number(ambient[entry[0]] || 0))) + " FPS" : String(Math.round(Number(ambient[entry[0]] || 0) * 100)) + "%"], forceTwoLine:true, settingRow:true});
        });
        resetList(items);
      }
    }, push);
  }

  async function viewPerformancePanel(push){
    showNowPlaying(false);
    await setView({
      kind:"performance",
      label:"Performance",
      load: async function(){
        libControlsHide();
        const items = [];
        let backend = null;
        try{ backend = await apiGet("/api/performance", {networkOnly:true, skipMirror:true}); }catch(e){ backend = null; }
        const schedulerStats = (window.DebriPod && DebriPod.frameScheduler && DebriPod.frameScheduler.stats) ? DebriPod.frameScheduler.stats() : {};
        items.push({kind:"info", label:"FPS", pills:[String(Math.round(Number(schedulerStats.fps || 0))), "long " + String(Number(schedulerStats.longFrames || 0))]});
        const glassStats = (window.DebriPod && DebriPod.glass && DebriPod.glass.stats) ? DebriPod.glass.stats() : null;
        if(glassStats){
          items.push({kind:"info", label:"Glass", pills:[String(glassStats.tier || ""), "scale " + Number(glassStats.renderScale || 0).toFixed(2), String(glassStats.lenses || 0) + " lenses"]});
          items.push({kind:"info", label:"Glass frames", pills:[String(glassStats.renders || 0) + " drawn", String(glassStats.prepares || 0) + " backdrops", String(glassStats.copies || 0) + " copies"]});
        }
        const rows = (window.DebriPod && DebriPod.listDiagnostics && DebriPod.listDiagnostics.rows) ? DebriPod.listDiagnostics.rows() : {visible:0,total:(state.items || []).length};
        items.push({kind:"info", label:"Rows", pills:[String(rows.visible || 0) + " visible", String(rows.total || 0) + " total"]});
        const sync = (window.DebriPod && DebriPod.clientSync && DebriPod.clientSync.getStateSummary) ? DebriPod.clientSync.getStateSummary() : null;
        const versions = (backend && backend.library_versions) || (sync && sync.library_versions) || {};
        Object.keys(versions).forEach((rootId)=>{
          items.push({kind:"info", label:"Library root " + rootId, pills:["v" + String(versions[rootId] || 0)]});
        });
        if(sync) items.push({kind:"info", label:"Last sync", pills:[sync.server_version ? String(new Date(Number(sync.server_version) * 1000).toLocaleTimeString()) : "Unknown"]});
        const indexing = (backend && backend.indexing) || {};
        items.push({kind:"info", label:"Indexing", pills:[indexing.any_building ? "building" : "idle"]});
        const services = (backend && backend.services) || {};
        Object.keys(services).forEach((name)=>{
          const svc = services[name] || {};
          const pills = [svc.connected ? "connected" : (svc.configured ? "configured" : (svc.status || "not configured"))];
          if(svc.error) pills.push({text:String(svc.error), tone:"warn"});
          items.push({kind:"info", label:"Service " + name, pills:pills});
        });
        const clientTimings = (window.DebriPod && DebriPod.apiClient && DebriPod.apiClient.recentTimings) ? DebriPod.apiClient.recentTimings().slice(-8).reverse() : [];
        clientTimings.forEach((t)=>{
          items.push({kind:"info", label:String(t.method || "GET") + " " + String(t.url || ""), pills:[String(Math.round(Number(t.ms || 0))) + " ms", String(t.status || "")]});
        });
        const serverTimings = (backend && Array.isArray(backend.api_timings)) ? backend.api_timings.slice(-8).reverse() : [];
        serverTimings.forEach((t)=>{
          items.push({kind:"info", label:"Server " + String(t.path || ""), pills:[String(t.ms || 0) + " ms", String(t.status || "")]});
        });
        const version = (backend && backend.version) || APP_INFO || {};
        items.push({kind:"info", label:"Version", pills:[String(version.display || version.display_version || "vdev"), String(version.source || ""), String(version.short_commit || ""), version.dirty ? {text:"dirty", tone:"warn"} : "clean"]});
        resetList(items);
      }
    }, push);
  }

  function uiTuningRows(){
    return [
      {action:"set_center_bounce_amount", label:"Center bounce amount", value:uiSettings.centerBounceAmount},
      {action:"set_center_bounce_duration", label:"Center bounce duration", value:uiSettings.centerBounceDuration},
      {action:"set_center_bounce_overshoot", label:"Center bounce overshoot", value:uiSettings.centerBounceOvershoot},
      {action:"set_wheel_click_tilt_amount", label:"Tilt on click", value:uiSettings.wheelClickTiltAmount},
      {action:"set_wheel_tilt_ramp_duration", label:"Wheel tilt ramp duration", value:uiSettings.wheelTiltRampDuration},
      {action:"set_wheel_tilt_release_duration", label:"Wheel tilt release duration", value:uiSettings.wheelTiltReleaseDuration}
    ];
  }

  const ANIMATION_FPS_ORDER = [30, 60, 120];

  function textModeRows(){
    return [{
      kind:"libui_action",
      label:"Text Opacity",
      sub_label:"Base foreground opacity used to derive text and symbol emphasis",
      action:"set_text_opacity",
      pills:[String(Math.round(normalizeTextOpacity(uiSettings.textOpacity == null ? uiSettings.textTransparency : uiSettings.textOpacity) * 100)) + "%"],
      forceTwoLine:true,
      settingRow:true
    }];
  }

  function animationRows(){
    const fps = cloneAnimationFps(uiSettings.animationFps);
    const rows = [
      {key:"selectedRow", label:"Selected row FPS"},
      {key:"wheelTilt", label:"Wheel tilt FPS"},
      {key:"libraryList", label:"Library list FPS"},
      {key:"infoPill", label:"Info pill FPS"},
      {key:"pathPill", label:"Path pill FPS"},
      {key:"rowInsertion", label:"Row insertion FPS"}
    ].map((row)=>({
      kind:"libui_action",
      label:row.label,
      sub_label:"Animation frame cap",
      action:"cycle_animation_fps:" + row.key,
      pills:[String(normalizeAnimationFps(fps[row.key])) + " FPS"],
      forceTwoLine:true,
      settingRow:true
    }));
    const motion = uiTuningRows().slice(0, 6).map((row)=>({kind:"libui_action", label:row.label, sub_label:"Motion and timing", action:row.action, pills:[String(row.value)], forceTwoLine:true, settingRow:true}));
    const tiltMax = settingRowsForCategory("advanced").filter((row)=> row && row.key === "WHEEL_ROTATION_MAX_DEGREES").map(settingRowToListItem);
    motion.splice(4, 0, ...tiltMax);
    return rows.concat(motion);
  }

  function advancedCategoryLabels(){
    return {
      glass:"Glass",
      animations:"Animations",
      search:"Search",
      system:"System",
      developer:"Developer",
      mcp:"MCP",
      service_limits:"Limits and ports"
    };
  }

  function glassQualitySummary(){
    const names = {auto:"Auto", superfluid:"Superfluid", glass:"Glass", lite:"Lite", frost:"Frost", static:"Solid"};
    const chosen = uiSettings.glassQuality || "auto";
    if(chosen !== "auto") return names[chosen] || chosen;
    let active = "";
    try{ active = DebriPod.glass.instance.tier().name; }catch(e){}
    return active ? "Auto · " + (names[active] || active) : "Auto";
  }

  function advancedRowsForCategory(category){
    const cat = String(category || "system");
    if(cat === "glass"){
      const items = [];
      items.push({kind:"libui_action", label:"Enable device motion", sub_label:"Allow tilt lighting and wheel motion; tap to retry permission", action:"enable_glass_motion", pills:[window.DebriPod && DebriPod.glassLighting ? DebriPod.glassLighting.status() : "Unavailable"], forceTwoLine:true, settingRow:true});
      items.push({kind:"libui_action", label:"Motion effect", sub_label:"Device-motion lighting and wheel strength", action:"set_glass_quality:glassMotionEffectMultiplier", pills:[String(Number(uiSettings.glassMotionEffectMultiplier == null ? 1 : uiSettings.glassMotionEffectMultiplier).toFixed(2)) + "x"], forceTwoLine:true, settingRow:true});
      GLASS_ELEMENT_KEYS.forEach((key)=>{
        items.push({kind:"libui_action", label:glassElementLabel(key), sub_label:"Dark ↔ transparent ↔ light", action:"set_glass_value:" + key + ":material", pills:glassElementSummary(key), forceTwoLine:true, settingRow:true});
      });
      items.push({kind:"libui_action", label:"Glass quality", sub_label:"Auto picks a level for this device and steps down if frames run slow", action:"cycle_glass_quality", pills:[glassQualitySummary()], forceTwoLine:true, settingRow:true});
      items.push({kind:"libui_action", label:"Glass interaction FPS", action:"set_glass_quality:glassInteractionFps", pills:[String(normalizeAnimationFps(uiSettings.glassInteractionFps)) + " FPS"], forceTwoLine:true, settingRow:true});
      return items.concat(textModeRows());
    }
    if(cat === "developer"){
      return settingRowsForCategory("advanced").filter((row)=>{
        const key = String((row && row.key) || "");
        return key === "AIOSLSK_LOGGING_ENABLED" || key === "POLL_INTERVAL_SECONDS" || key === "TASKS_POLL_MS";
      }).map(settingRowToListItem).concat([
        {kind:"libui_action", label:"Render scale", sub_label:"Glass backing-resolution scale", action:"set_glass_quality:glassRenderScale", pills:[String(Number(uiSettings.glassRenderScale || 1).toFixed(2)) + "x"], forceTwoLine:true, settingRow:true},
        {kind:"libui_action", label:"Frost samples", sub_label:"Deterministic frost kernel samples", action:"set_glass_quality:glassFrostSamples", pills:[String(Math.round(Number(uiSettings.glassFrostSamples || 8)))], forceTwoLine:true, settingRow:true}
      ]);
    }
    if(cat === "mcp"){
      const mcpKeys = new Set(["ENABLE_MCP", "MCP_TOKEN", "MCP_YOUTUBE_SEARCH_LIMIT", "MCP_SOULSEEK_SEARCH_LIMIT", "MCP_TORRENT_SEARCH_LIMIT"]);
      const rows = settingRowsForCategory("advanced").filter((row)=> row && mcpKeys.has(String(row.key || ""))).map(settingRowToListItem);
      if(uncopiedMcpToken) rows.push({kind:"libinfo_action", label:"Copy new MCP token", action:"mcp_token_copy", pills:["Copy"]});
      return rows;
    }
    if(cat === "animations") return animationRows();
    if(cat === "system"){
      const systemKeys = new Set(["PORT", "STREAM_PROXY_ALLOWED_HOST_SUFFIXES", "REQUEST_TIMEOUT_SECONDS"]);
      const reindex = state.fullReindexStatus || {};
      const pct = Math.max(0, Math.min(100, Number(reindex.percent || 0)));
      const reindexPill = reindex.running ? (String(Math.round(pct)) + "%") : (reindex.error ? {text:"Error", tone:"warn"} : (pct >= 100 ? "Complete" : "Idle"));
      const reindexRow = {
        kind:"libui_action",
        label:"Full reindex",
        sub_label:reindex.running ? ("Running " + String(reindex.phase || "index") + (reindex.root ? (" for " + reindex.root) : "")) : "Rebuilds all library folders, artwork palettes, audio analysis, and client sync data",
        action:"full_reindex",
        pills:[reindexPill],
        forceTwoLine:true,
        settingRow:true
      };
      const backupRows = state.serverControlsOwner ? [{
        kind:"libui_action", label:"Database backups", sub_label:"Create a verified backup or restore an existing local backup", action:"database_backups", pills:["Owner"], forceTwoLine:true, settingRow:true
      }] : [];
      return [reindexRow].concat(backupRows, settingRowsForCategory("advanced").filter((row)=> row && systemKeys.has(String(row.key || ""))).map(settingRowToListItem));
    }
    return settingRowsForCategory("advanced").filter((row)=>{
      const key = String((row && row.key) || "");
      if(cat === "search") return key === "MAX_FILES_PER_TORRENT" || key === "MAX_TORRENT_WAIT_SECONDS" || key === "SEARCH_HISTORY_MAX_ITEMS" || key === "SEARCH_DISK_CACHE_TTL_SECONDS" || key === "SEARCH_STREAM_SESSION_TTL_SECONDS";
      if(cat === "service_limits") return key.indexOf("SOULSEEK_") === 0 || key.indexOf("TORRENT_SEARCH_") === 0 || key.indexOf("LASTFM_") === 0 || key.indexOf("YOUTUBE_") === 0 || /^(RD|ALLDEBRID|PREMIUMIZE|TORBOX)_BASE$/.test(key);
      return false;
    }).map(settingRowToListItem);
  }

  // Side panel contract (row-system.js panelEntries): what a setting does, its
  // current value, and what it can be set to. Navigation rows return null.
  const SETTING_KEY_HELP = {
    DOWNLOAD_DIR:"Where debrid downloads are saved.",
    SOULSEEK_DOWNLOAD_DIR:"Where Soulseek downloads are saved.",
    YOUTUBE_DOWNLOAD_DIR:"Where YouTube downloads are saved.",
    USER_ALLOWED_FOLDERS:"Paths that non-owner users may use for library and download folders.",
    SOULSEEK_USERNAME:"Your Soulseek account name.",
    SOULSEEK_PASSWORD:"Your Soulseek account password.",
    YTDLP_CMD:"Command used to run yt-dlp for YouTube search, streaming and downloads.",
    FFMPEG_PATH:"ffmpeg converts and streams audio and video.",
    FFPROBE_PATH:"ffprobe reads codec, duration and bitrate from media files.",
    PRELOAD_NEXT_FOR_GAPLESS:"Loads the next track before the current one ends.",
    ENABLE_GAPLESS_PLAYBACK:"Plays tracks back to back with no silence between them.",
    HLS_DATA_SAVING:"Lets streams drop to a lower quality when the connection is slow. Off keeps a quality that loses nothing against the file.",
    PORT:"Port the DebriPod server listens on.",
    WHEEL_ROTATION_MAX_DEGREES:"Largest angle the click wheel tilts when pressed.",
    MAX_FILES_PER_TORRENT:"Most files taken from one torrent when downloading.",
    MAX_TORRENT_WAIT_SECONDS:"How long to wait for a debrid service to finish caching a torrent.",
    SEARCH_HISTORY_MAX_ITEMS:"How many past searches are kept.",
    SEARCH_DISK_CACHE_TTL_SECONDS:"How long saved search results are kept on disk.",
    SEARCH_STREAM_SESSION_TTL_SECONDS:"How long a debrid stream link from a search stays valid before it is fetched again.",
    POLL_INTERVAL_SECONDS:"How often the server checks debrid downloads for progress.",
    SOULSEEK_LISTENING_PORT:"Port other Soulseek users connect to.",
    SOULSEEK_OBFUSCATED_PORT:"Second port for obfuscated Soulseek connections. 0 leaves it off.",
    SOULSEEK_SEARCH_TIMEOUT_SEC:"How long a Soulseek search waits for results.",
    SOULSEEK_SEARCH_MAX_RESULTS:"Most Soulseek users whose results are kept from one search in the app. 0 means no limit.",
    TORRENT_SEARCH_MAX_RESULTS:"Most results from each torrent source in one search in the app. 0 means no limit.",
    SOULSEEK_SEARCH_IDLE_STOP_SEC:"Ends a Soulseek search early after this long with no new results.",
    SOULSEEK_SEARCH_HARD_MAX_SEC:"Longest a Soulseek search may run.",
    AIOSLSK_LOGGING_ENABLED:"Writes detailed Soulseek protocol logs to a separate file. Keep off unless troubleshooting.",
    YOUTUBE_STREAM_CACHE_SUBDIR:"Folder name for cached YouTube streams.",
    YOUTUBE_WEB_BASE:"Base address used for YouTube pages.",
    YOUTUBE_SEARCH_LIMIT:"Most results per category (songs, videos, playlists and so on) in one search in the app. Higher is slower. 0 means no limit.",
    YOUTUBE_CHANNEL_BROWSE_LIMIT:"Most videos listed when browsing a YouTube channel.",
    YOUTUBE_REQUEST_HEADERS:"Extra HTTP headers sent with YouTube requests.",
    RD_BASE:"Real Debrid API address. Change only for a proxy or mirror.",
    ALLDEBRID_BASE:"AllDebrid API address. Change only for a proxy or mirror.",
    PREMIUMIZE_BASE:"Premiumize API address. Change only for a proxy or mirror.",
    TORBOX_BASE:"TorBox API address. Change only for a proxy or mirror.",
    LASTFM_SIGNER_URL:"Server that signs Last.fm requests, so users can connect without an API key. Empty uses DebriPod's own.",
    LASTFM_API_ROOT:"Last.fm API address.",
    LASTFM_REQUEST_TIMEOUT_SECONDS:"How long to wait for Last.fm before giving up.",
    ENABLE_MCP:"Turns on the MCP server so AI clients can search and control DebriPod. Takes effect right away.",
    MCP_TOKEN:"Token MCP clients use to connect. Resetting copies a new one to your clipboard.",
    MCP_YOUTUBE_SEARCH_LIMIT:"Most YouTube results an AI client gets from one search. 0 means no limit.",
    MCP_SOULSEEK_SEARCH_LIMIT:"Most Soulseek folders an AI client gets from one search. 0 means no limit.",
    MCP_TORRENT_SEARCH_LIMIT:"Most torrents an AI client gets from one search. 0 means no limit.",
    STREAM_PROXY_ALLOWED_HOST_SUFFIXES:"Hosts DebriPod may proxy streams from.",
    REQUEST_TIMEOUT_SECONDS:"How long to wait for debrid services before giving up.",
    TASKS_POLL_MS:"How often the Tasks page refreshes."
  };
  const SETTING_KEY_NOTES = {
    ENABLE_GAPLESS_PLAYBACK:"Needs Preload next."
  };
  const SETTING_ACCEPTS = {
    directory:"A folder path on the server",
    file:"A file path on the server",
    tool_path:"A command on PATH or a full path to the program",
    secret:"Text. Stored, never shown again",
    text:"Text",
    csv_list:"Comma-separated values",
    json:"A JSON object"
  };
  const SETTING_KEY_ACCEPTS = {
    STREAM_PROXY_ALLOWED_HOST_SUFFIXES:"Host suffixes, comma-separated (e.g. real-debrid.com)",
    USER_ALLOWED_FOLDERS:"Folder paths on the server, comma-separated",
    YTDLP_CMD:"A command on PATH or a full path to yt-dlp",
    YOUTUBE_WEB_BASE:"A web address (https://…)",
    RD_BASE:"A web address (https://…)", ALLDEBRID_BASE:"A web address (https://…)", PREMIUMIZE_BASE:"A web address (https://…)", TORBOX_BASE:"A web address (https://…)",
    LASTFM_SIGNER_URL:"A web address (https://…), or empty", LASTFM_API_ROOT:"A web address (https://…)",
    YOUTUBE_STREAM_CACHE_SUBDIR:"A folder name",
    YOUTUBE_REQUEST_HEADERS:"A JSON object of header names to values"
  };
  const ACTION_HELP = {
    toggle_visualizer:"Animates blurred album art behind the player in time with the music.",
    upload_test_wallpaper:"Uses a photo as the background to compare glass looks. Turning Visualizer on clears it.",
    set_visualizer_max_brightness:"Caps how bright the visualizer can get.",
    cycle_visualizer_fps_lock:"Frame rate of the visualizer.",
    set_visualizer_rotations:"How many times the artwork turns during one song.",
    toggle_video_ambient:"Lights the screen around a video with the video's colors.",
    set_center_bounce_amount:"How far the center button bounces when pressed.",
    set_center_bounce_duration:"How long the center button bounce lasts.",
    set_center_bounce_overshoot:"How far the bounce springs past its rest point.",
    set_wheel_click_tilt_amount:"How much of Wheel tilt max a click uses.",
    set_wheel_tilt_ramp_duration:"Time the wheel takes to tilt in.",
    set_wheel_tilt_release_duration:"Time the wheel takes to settle back.",
    enable_glass_motion:"Lets glass lighting and the wheel react when you tilt the device. Select to ask for motion permission again.",
    cycle_glass_quality:"How glass is drawn. Auto picks a level for this device and steps down when frames run slow.",
    set_text_opacity:"Base opacity for text and symbols.",
    full_reindex:"Rebuilds every library folder, artwork palette, audio analysis and client sync data. Can take a long time.",
    lastfm_login:"Connects your Last.fm account so your plays are scrobbled.",
    lastfm_disconnect:"Stops scrobbling and signs DebriPod out of your Last.fm account. Your scrobbles stay on Last.fm.",
    enable_task_notifications:"Sends a notification when a download finishes.",
    disable_task_notifications:"Sends a notification when a download finishes."
  };
  const ACTION_UNITS = {set_visualizer_max_brightness:"%", set_center_bounce_duration:"ms", set_wheel_tilt_ramp_duration:"ms", set_wheel_tilt_release_duration:"ms", cycle_visualizer_fps_lock:"FPS"};
  const FPS_OPTIONS = [30, 60, 120];

  function panelPillText(item){
    const pill = item && Array.isArray(item.pills) ? item.pills[0] : null;
    if(pill == null) return "";
    return String(typeof pill === "object" ? (pill.text || "") : pill);
  }
  function panelOptions(values, current){
    return values.map((value)=>({label:String(value), current:String(value) === String(current)}));
  }
  function panelRange(meta, unit){
    if(!meta || !Number.isFinite(Number(meta.min)) || !Number.isFinite(Number(meta.max))) return undefined;
    const out = {min:Number(meta.min), max:Number(meta.max), step:Number(meta.step || 1)};
    if(unit) out.unit = unit;
    return out;
  }
  function settingKeyUnit(key){
    if(/_MS$/.test(key)) return "ms";
    if(/_(SECONDS|SEC)$/.test(key)) return "s";
    if(key === "WHEEL_ROTATION_MAX_DEGREES") return "°";
    return "";
  }

  function settingPanelForValue(item){
    const key = String(item.key || "");
    const type = String(item.settingType || "");
    const panel = {description:SETTING_KEY_HELP[key] || item.sub_label || ""};
    const notes = [];
    if(SETTING_KEY_NOTES[key]) notes.push(SETTING_KEY_NOTES[key]);
    if(type === "bool" || type === "startup_bool"){
      const on = item.value === true || String(item.value).toLowerCase() === "true";
      panel.current = on ? "On" : "Off";
      panel.options = panelOptions(["On", "Off"], panel.current);
    }else if(type === "choice"){
      const labels = item.choiceLabels || {};
      panel.current = labels[item.value] || settingValueLabel(item.value);
      panel.options = (item.choices || []).map((value)=>({label:String(labels[value] || value), current:String(value) === String(item.value)}));
    }else if(type === "number" || type === "startup_number"){
      panel.current = settingValueLabel(item.value) + (settingKeyUnit(key) ? " " + settingKeyUnit(key) : "");
      panel.range = panelRange(item.rangeMeta || numberSettingRangeMeta(key, type), settingKeyUnit(key));
    }else if(type === "secret" || type === "mcp_token"){
      const set = item.value === "***" || item.value === "Saved" || (item.value != null && item.value !== "" && item.value !== "Unset");
      panel.current = set ? "Saved" : "Not set";
      panel.accepts = type === "mcp_token" ? "Select to reset; the new token is copied to your clipboard" : SETTING_ACCEPTS.secret;
    }else{
      panel.current = Array.isArray(item.value) ? (item.value.length ? item.value.join(", ") : "None") : settingValueLabel(item.value);
      if(type === "json" && item.value && typeof item.value === "object") panel.current = Object.keys(item.value).length ? Object.keys(item.value).join(", ") : "None";
      panel.accepts = SETTING_KEY_ACCEPTS[key] || SETTING_ACCEPTS[type] || SETTING_ACCEPTS.text;
    }
    if(type === "tool_path"){
      const status = item.toolStatus || {};
      notes.push(status.ok ? ("Found: " + String(status.found || item.tool || key)) : (status.install_hint || "Not found on this server."));
    }
    if(type === "startup_number") notes.push("Takes effect after the server restarts.");
    else if(key.indexOf("SOULSEEK_") === 0) notes.push("Applied when saved. Soulseek reconnects.");
    if(item.ownerOnly) notes.push("Only the owner can change this.");
    if(item.disabled && !SETTING_KEY_NOTES[key]) notes.push("Unavailable right now.");
    if(notes.length) panel.note = notes.join(" ");
    return panel;
  }

  function settingPanelForAction(item){
    const action = String(item.action || "");
    const [kind, key, field] = action.split(":");
    const current = panelPillText(item);
    let description = ACTION_HELP[action] || "";
    const panel = {};
    if(kind === "cycle_animation_fps"){
      description = {selectedRow:"Frame-rate cap for the selected row's movement.", wheelTilt:"Frame-rate cap for the wheel tilt.", libraryList:"Frame-rate cap for scrolling and moving the library list.", infoPill:"Frame-rate cap for info pill animations.", pathPill:"Frame-rate cap for path pill animations.", rowInsertion:"Frame-rate cap for rows sliding in."}[key] || "Frame-rate cap for animations.";
      panel.options = FPS_OPTIONS.map((fps)=>({label:fps + " FPS", current:current === fps + " FPS"}));
    }else if(action === "cycle_visualizer_fps_lock"){
      panel.options = FPS_OPTIONS.map((fps)=>({label:fps + " FPS", current:current === fps + " FPS"}));
    }else if(action === "toggle_visualizer" || action === "toggle_video_ambient"){
      panel.options = panelOptions(["On", "Off"], current);
    }else if(action === "cycle_glass_quality"){
      const names = {auto:"Auto", superfluid:"Superfluid", glass:"Glass", lite:"Lite", frost:"Frost", static:"Solid"};
      const levels = (window.DebriPod && DebriPod.uiSettings && DebriPod.uiSettings.GLASS_QUALITY_LEVELS) || Object.keys(names);
      const chosen = uiSettings.glassQuality || "auto";
      panel.options = levels.map((level)=>({label:names[level] || level, current:level === chosen}));
    }else if(action === "enable_task_notifications" || action === "disable_task_notifications"){
      const status = String(item.notificationStatus || current || "").toLowerCase();
      panel.options = panelOptions(["Enabled", "Disabled"], status === "enabled" ? "Enabled" : "Disabled");
      if(status === "blocked") panel.note = "Notifications are blocked in this browser's settings.";
      if(status === "unavailable") panel.note = "This browser can't show notifications. On iPhone, add DebriPod to the Home Screen first.";
    }else if(action === "lastfm_login" || action === "lastfm_disconnect"){
      panel.current = action === "lastfm_disconnect" ? String(item.sub_label || "Connected") : "Not connected";
      if(item.disabled) panel.note = state.serverControlsOwner ? "Add a signing server under Limits and ports first." : "The owner of this server has to set it up first.";
      return Object.assign(panel, {description:description});
    }else if(kind === "set_visualizer_response"){
      description = "How strongly the visualizer's " + field + " follows the music's " + key + ".";
    }else if(kind === "set_video_ambient"){
      description = {sampleFps:"How often the video's colors are sampled.", brightness:"Brightness of the ambient light.", saturation:"Color strength of the ambient light.", audioEnergyBrightness:"How much loud moments brighten the ambient light.", smoothing:"How slowly the ambient light changes."}[key] || "";
    }else if(kind === "set_glass_value"){
      description = "Tint of the " + glassElementLabel(key).toLowerCase() + " glass, from dark (-1) through clear (0) to light (+1).";
    }else if(kind === "set_glass_quality"){
      description = {glassMotionEffectMultiplier:"Strength of the tilt lighting and wheel motion.", glassRenderScale:"Resolution the glass is drawn at. Higher is sharper and uses more power.", glassFrostSamples:"Samples used for the frosted blur. More is smoother and uses more power.", glassInteractionFps:"Frame rate of the glass while you scroll or press."}[key] || "";
    }
    if(!description) return null;
    panel.description = description;
    if(panel.current == null && current) panel.current = current;
    if(!panel.options){
      const numeric = numericActionState(action);
      if(numeric && numeric.rangeMeta){
        let unit = ACTION_UNITS[action] || "";
        if(kind === "set_video_ambient" && key === "sampleFps") unit = "FPS";
        if(kind === "set_glass_quality" && key === "glassInteractionFps") unit = "FPS";
        panel.range = panelRange(numeric.rangeMeta, unit);
        // Rows that show a percentage get their range in percent too.
        if(panel.range && /%$/.test(current) && !unit && Math.abs(panel.range.max) <= 4){
          panel.range = {min:Math.round(panel.range.min * 100), max:Math.round(panel.range.max * 100), step:Math.max(1, Math.round(panel.range.step * 100)), unit:"%"};
        }
      }
    }
    if(action === "full_reindex" || action === "upload_test_wallpaper") delete panel.range;
    return panel;
  }

  function settingPanelFor(item){
    if(!item || typeof item !== "object") return null;
    if(item.kind === "setting_value") return settingPanelForValue(item);
    if(item.kind === "settings_torrent_source_toggle"){
      const current = item.enabled ? "On" : "Off";
      return {description:"Search " + String(item.label || "this site") + " for torrents.", current:current, options:panelOptions(["On", "Off"], current)};
    }
    if(item.action) return settingPanelForAction(item);
    return null;
  }
  try{ window.settingPanelFor = settingPanelFor; }catch(e){}

  function settingRowToListItem(r){
    const rangeMeta = (r.type === "number" || r.type === "startup_number") ? numberSettingRangeMeta(r.key, r.type) : null;
    return {
      kind:"setting_value",
      label:r.label,
      sub_label:r.sub_label || "",
      key:r.key,
      settingType:r.type,
      choices:r.choices || [],
      value:r.value,
      active:(r.type === "bool" || r.type === "startup_bool") && !!r.value,
      provider:r.provider || "",
      ownerOnly:!!r.ownerOnly,
      choiceLabels:r.choiceLabels || null,
      disabled:!!r.disabled,
      rangeMeta:rangeMeta,
      min:rangeMeta ? rangeMeta.min : undefined,
      max:rangeMeta ? rangeMeta.max : undefined,
      tool:r.tool || "",
      toolStatus:r.toolStatus || null,
      pills:(settingConnectionPills(r) || [{text:(r.choiceLabels && r.choiceLabels[r.value]) || settingValueLabel(r.value)}]).concat([settingSavePill(r)]),
      forceTwoLine:true,
      settingRow:true
    };
  }

  async function viewLibAdvancedSettings(push){
    showNowPlaying(false);
    await setView({
      kind:"libadvancedsettings",
      label:"Advanced",
      load: async function(){
        libControlsHide();
        await settingsLoad();
        const labels = advancedCategoryLabels();
        const items = [
        ].concat(["glass", "animations", "search", "system", "developer"].map((key)=>({
          kind:"libui_action",
          label:labels[key],
          sub_label:"Advanced " + String(labels[key] || key).toLowerCase() + " settings",
          action:"advanced_category:" + key,
          pills:[String(advancedRowsForCategory(key).length)]
        })));
        resetList(items);
      }
    }, push);
  }

  async function viewLibAdvancedCategory(category, push){
    const labels = advancedCategoryLabels();
    const cat = String(category || "system");
    showNowPlaying(false);
    await setView({
      kind:"libadvancedcategory",
      label:labels[cat] || "Advanced",
      advancedCategory:cat,
      load: async function(){
        libControlsHide();
        await settingsLoad();
        if(cat === "system"){
          try{
            const js = await apiGet("/api/library/reindex/status", {networkOnly:true, cache:"no-store"});
            state.fullReindexStatus = (js && js.status) ? js.status : {};
          }catch(e){}
          scheduleFullReindexPoll();
        }
        const items = advancedRowsForCategory(cat);
        if(!items.length) items.push({kind:"info", label:"No advanced settings"});
        resetList(items);
      }
    }, push);
  }

  var fullReindexPollTimer = 0;
  async function refreshFullReindexStatus(){
    try{
      const js = await apiGet("/api/library/reindex/status", {networkOnly:true, cache:"no-store"});
      state.fullReindexStatus = (js && js.status) ? js.status : {};
      if(state.current && state.current.kind === "libadvancedcategory" && state.current.advancedCategory === "system"){
        snapshotListState();
        resetList(advancedRowsForCategory("system"));
      }
      scheduleFullReindexPoll();
    }catch(e){
      scheduleFullReindexPoll();
    }
  }

  function scheduleFullReindexPoll(){
    try{
      if(fullReindexPollTimer) clearTimeout(fullReindexPollTimer);
      const s = state.fullReindexStatus || {};
      if(s.running || (state.current && state.current.kind === "libadvancedcategory" && state.current.advancedCategory === "system")){
        fullReindexPollTimer = setTimeout(()=>{ refreshFullReindexStatus(); }, s.running ? 1500 : 8000);
      }
    }catch(e){}
  }

  async function startFullReindex(){
    try{
      const res = await apiPost("/api/library/reindex", {});
      const js = res && res.json ? res.json : {};
      if(!res || !res.ok || !js.ok) throw new Error((js && js.error) ? js.error : "Failed to start full reindex");
      state.fullReindexStatus = js.status || {running:true, percent:0, phase:"starting"};
      await viewLibAdvancedCategory("system", false);
      scheduleFullReindexPoll();
      return true;
    }catch(e){
      reportUiStatus(String(e && e.message ? e.message : e), "warn");
      return true;
    }
  }


  // Shows icons/binds.svg over the list while the Binds page is current, with the same
  // blurReplace fade as Now Playing (.bindsPicture / .isActive / .isLeaving in debripod.css).
  // Called from setHeader, which runs on every page change, including Back.
  let bindsFadeTimer = 0;
  function syncBindsPicture(){
    const host = document.querySelector(".ipodScreenContent");
    if(!host) return;
    let el = document.getElementById("bindsPicture");
    const on = !!(state.current && state.current.kind === "libbinds");
    if(!el){
      if(!on) return;
      el = document.createElement("div");
      el.id = "bindsPicture";
      el.className = "bindsPicture";
      el.setAttribute("data-liquid-ignore", "");
      el.setAttribute("data-sf-transition-exempt", "");
      const img = document.createElement("img");
      img.alt = "Touch gestures and their keyboard equivalents";
      img.src = "/static/icons/binds.svg" + (window.DEBRIPOD_ASSET_VERSION ? "?v=" + encodeURIComponent(window.DEBRIPOD_ASSET_VERSION) : "");
      el.appendChild(img);
      host.appendChild(el);
    }
    if(bindsFadeTimer){ clearTimeout(bindsFadeTimer); bindsFadeTimer = 0; }
    if(on){
      if(el.classList.contains("isActive")) return;
      el.classList.remove("isLeaving");
      el.style.display = "block";
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if(state.current && state.current.kind === "libbinds") el.classList.add("isActive");
      }));
    }else if(el.style.display === "block"){
      el.classList.remove("isActive");
      el.classList.add("isLeaving");
      bindsFadeTimer = setTimeout(()=>{ bindsFadeTimer = 0; el.style.display = "none"; el.classList.remove("isLeaving"); }, 340);
    }
  }
  window.syncBindsPicture = syncBindsPicture;

  async function viewLibBinds(push){
    showNowPlaying(false);
    await setView({
      kind:"libbinds",
      label:"Binds",
      load: async function(){
        libControlsHide();
        const items = [];

        // The page is one picture (icons/binds.svg), shown over the list like the album cover; see syncBindsPicture.
        items.push({kind:"info", label:"Binds", description:"Touch gestures and their keyboard equivalents"});

        resetList(items);
      }
    }, push);
  }

  async function issueLoginTokenForUser(username){
    const res = await apiPost("/api/auth/users/token", {username});
    const js = (res && res.json) ? res.json : {};
    if(!res || !res.ok || !js.ok){
      reportUiStatus(String((js && js.error) ? js.error : "Could not issue a login token"), "warn");
      return false;
    }
    await viewSettingsEditor({label:"New login token for "+username, description:"Copy this token now. It is not shown again. Older login tokens for this user no longer work.", value:String(js.login_token || ""), multiline:true, readOnly:true, saveLabel:"Copy token", savePill:"Copy", onSave:async function(value){ if(await copyTextToClipboard(value)){ reportUiStatus("Login token copied to clipboard.", "ok"); return true; } reportUiStatus("Select and copy the token from this page.", "warn"); return false; }}, false);
    return true;
  }

  async function handleLibInfoAction(action){
    if(String(action || "").startsWith("issue_login_token:")) return await issueLoginTokenForUser(String(action).slice("issue_login_token:".length));
    if(action === "settings_editor_save") return await commitSettingsEditor();
    if(action === "settings_editor_cancel"){
      const options = (state.current && state.current.settingsEditorOptions) || {};
      if(typeof options.onCancel === "function") await options.onCancel();
      else if(typeof goBack === "function") await goBack();
      else await viewAccountSettings(false);
      return true;
    }
    if(action === "settings_editor_toggle_secrets"){
      const current = state.current || {};
      const options = Object.assign({}, current.settingsEditorOptions || {}, {includeSecrets:!current.settingsEditorIncludeSecrets, value:current.editorValue});
      await viewSettingsEditor(options, false);
      return true;
    }
    if(action === "account_delete_confirmed"){
      const current = state.current || {};
      const res = await apiPost("/api/auth/users/delete_current", {});
      const js = (res && res.json) ? res.json : {};
      if(!res || !res.ok || !js.ok){
        reportUiStatus(String((js && js.error) ? js.error : "Could not delete user"), "warn");
        return false;
      }
      window.location.href = js.setup_required ? "/setup" : "/login";
      return true;
    }
    if(action === "account_delete_cancel"){
      await viewAccountSettings(false);
      return true;
    }
    if(action === "mcp_token_reset_confirmed"){
      await resetMcpToken();
      return true;
    }
    if(action === "mcp_token_reset_cancel"){
      await goBack();
      return true;
    }
    if(action === "mcp_token_copy"){
      await copyUncopiedMcpToken();
      return true;
    }
    if(String(action || "").indexOf("setup_page:") === 0){
      await viewSetupWizardPage(String(action).split(":")[1] || "library", true);
      return true;
    }
    if(String(action || "").indexOf("setup_debrid_provider:") === 0){
      const parts = String(action).split(":");
      const provider = parts[1] || "";
      const key = parts[2] || "";
      const label = parts.slice(3).join(":") || "Debrid provider";
      await viewSetupEditor({key:key, label:label + " token", returnPage:"debrid", secret:true, provider:provider}, true);
      return true;
    }
    if(String(action || "").indexOf("setup_edit:") === 0 || String(action || "").indexOf("setup_secret:") === 0){
      const parts = String(action || "").split(":");
      const secret = parts[0] === "setup_secret";
      const key = parts[1] || "";
      const label = parts[2] || key;
      const returnPage = parts[3] || "library";
      await settingsLoad();
      const value = secret ? "" : String((state.appSettings || {})[key] || "");
      await viewSetupEditor({key:key, label:label, value:value, secret:secret, returnPage:returnPage}, true);
      return true;
    }
    if(String(action || "").indexOf("setup_dir:") === 0){
      const parts = String(action || "").split(":");
      const key = parts[1] || "";
      const label = parts[2] || key;
      const returnPage = parts[3] || "library";
      await settingsLoad();
      await authStatusLoad();
      const picked = await setupPickPath("directory");
      if(picked){
        await settingsSave({[key]: picked}, {});
        await viewSetupWizardPage(returnPage, false);
      }else{
        await viewSetupEditor({key:key, label:label, value:String((state.appSettings || {})[key] || ""), directory:true, returnPage:returnPage}, true);
      }
      return true;
    }
    switch(action){
      case "lastfm_login":
        await startLastfmLogin();
        await refreshLastfmRow();
        return true;
      case "lastfm_disconnect":
        await disconnectLastfm();
        await refreshLastfmRow();
        return true;
      case "about_menu":
        await viewLibAbout(true);
        return true;
      case "force_fullscreen":
        await forceFullscreenOn();
        await viewLibInfo(false);
        return true;
      case "ui_settings_menu":
        await viewLibUiSettings(true);
        return true;
      case "account_settings":
        await viewAccountSettings(true);
        return true;
      case "enable_task_notifications":
        try{ await DebriPod.pwaNotifications.enable(); }catch(e){ reportUiStatus(String(e && e.message || e), "warn"); }
        await viewSettingsCategory("downloads", false);
        return true;
      case "disable_task_notifications":
        try{ await DebriPod.pwaNotifications.disable(); }catch(e){}
        await viewSettingsCategory("downloads", false);
        return true;
      case "settings_library":
        await viewSettingsLibrary(true);
        return true;
      case "settings_downloads":
        await viewSettingsCategory("downloads", true);
        return true;
      case "settings_services":
        await viewSettingsCategory("services", true);
        return true;
      case "torrent_sources":
        await viewTorrentSources(true);
        return true;
      case "settings_playback":
        await viewSettingsCategory("playback", true);
        return true;
      case "settings_advanced":
        await viewLibAdvancedSettings(true);
        return true;
      case "binds_menu":
        await viewLibBinds(true);
        return true;
      case "setup_wizard":
        await viewSetupWizard(true);
        return true;
      case "setup_library":
        await viewSettingsLibrary(true);
        return true;
      case "setup_editor_save":
        return await commitSetupEditor();
      case "setup_editor_cancel":
        await viewSetupWizardPage((state.current && state.current.setupEditorReturnPage) || "library", false);
        return true;
      case "setup_remove_library_folder_confirmed": {
        const cur = state.current || {};
        const folders = libraryFolders();
        const idx = Number(cur.setupFolderIndex);
        if(Number.isFinite(idx) && idx >= 0 && idx < folders.length){
          folders.splice(idx, 1);
          await settingsSave({LIBRARY_FOLDERS: folders}, {});
        }
        await viewSetupWizardPage(String(cur.setupReturnPage || "library"), false);
        return true;
      }
      case "setup_remove_library_folder_cancel":
        await viewSetupWizardPage((state.current && state.current.setupReturnPage) || "library", false);
        return true;
      case "setup_skip_tools_confirmed":
        return await setupSkipMany(["ffmpeg", "ffprobe", "ytdlp", "youtube"], "soulseek_lastfm");
      case "setup_skip_soulseek_lastfm_confirmed":
        return await setupSkipMany(["soulseek", "lastfm"], "debrid");
      case "setup_skip_debrid_confirmed":
        return await setupSkipMany(["debrid"], "finish");
      case "setup_finish":
        return await setupFinish();
      default:
        return false;
    }
  }


  async function viewLibDatabaseBackups(push){
    showNowPlaying(false);
    await setView({
      kind:"libdatabasebackups",
      label:"Database backups",
      load: async function(){
        libControlsHide();
        let backups = [];
        try{
          const js = await apiGet("/api/system/backups", {networkOnly:true, cache:"no-store"});
          backups = Array.isArray(js && js.backups) ? js.backups : [];
        }catch(e){}
        state.databaseBackups = backups;
        const items = [{kind:"libui_action", label:"Create backup", sub_label:"Creates and verifies a local SQLite backup", action:"database_backup_create", pills:["Backup"], forceTwoLine:true, settingRow:true}];
        backups.forEach((backup, index)=>{
          const name = String((backup && backup.path) || "").split(/[\\/]/).pop() || "Backup";
          const created = Number((backup && backup.created_at) || 0);
          const when = created ? new Date(created * 1000).toLocaleString() : "";
          items.push({kind:"libui_action", label:"Restore " + name, sub_label:"Restores this backup after making a safety backup. Restart DebriPod after restoring." + (when ? (" Created " + when + ".") : ""), action:"database_backup_restore:" + String(index), pills:["Restore"], forceTwoLine:true, settingRow:true});
        });
        if(!backups.length) items.push({kind:"info", label:"No backups yet."});
        resetList(items);
      }
    }, push);
  }

  function libSearchCombinedStatusText(status){
    const list = Array.isArray(status) ? status : Object.values(status || {});
    if(!list.length) return "Searching";
    const done = list.filter(x=>x && x.done !== false).length;
    const total = Math.max(4, list.length);
    const count = list.reduce((n, x)=> n + Number((x && x.result_count) || 0), 0);
    return String(done) + "/" + String(total) + " sources, " + String(count) + " results";
  }

  async function libUnifiedSearchStream(qq, searchToken){
    const url="/api/libsearch/combined?q="+encodeURIComponent(qq)+"&stream=1";
    const model=libUnifiedSearchModel(); model.reset(qq,"");
    if(_libUnifiedSearchAbortController) _libUnifiedSearchAbortController.abort();
    const controller = new AbortController();
    _libUnifiedSearchAbortController = controller;
    try{
      const response=await fetch(url,{cache:"no-store",signal:controller.signal});
      if(!response.ok || !response.body || !window.TextDecoder){
        const fallbackResponse=await fetch("/api/libsearch/combined?q="+encodeURIComponent(qq),{cache:"no-store",signal:controller.signal});
        const fallback=await fallbackResponse.json();
        if(!fallbackResponse.ok || !fallback || !fallback.ok) throw new Error((fallback && fallback.error) || "Search failed");
        model.setSearchId(fallback.search_id || searchToken);
        model.ingestFinal({search_id:model.state.searchId,results:fallback.results||[],provider_status:fallback.provider_status||[],cached:fallback.cached});
        return fallback;
      }
      const decoder=new TextDecoder(),reader=response.body.getReader(); let buffer="",finalPayload=null,validSources=0,parseErrors=0;
      // Results from each source are held here, not shown: the page keeps a
      // spinner until every source has answered, then shows one ranked list.
      const pending=new Map();
      function handle(line){
        if(!line || state.libSearch.search_token!==searchToken)return;
        let event=null; try{event=JSON.parse(line);}catch(_error){parseErrors++;return;}
        if(event.event==="source"){
          if(!model.ingestSourceStatus(event)) return;
          validSources++;
          (event.results||[]).forEach(raw=>{ if(raw && raw.result_id){ const id=String(raw.result_id), prev=pending.get(id); pending.set(id, prev ? Object.assign({}, prev, raw) : raw); } });
          libSetStatus(libSearchCombinedStatusText(model.state.providerStatus),event.error?"warn":"");
          libRefreshSearchIfVisible();
        }else if(event.event==="done"){
          if(!model.ingestFinal(event)) return;
          finalPayload=event;
          libSetStatus(String(model.state.allResults.length)+" results"+(event.cached?" · Cached":""),"ok");
          libRefreshSearchIfVisible();
        }else if(event.event==="start"){
          model.setSearchId(event.search_id || searchToken);
          state.libSearch.cached=!!event.cached; libSetStatus(event.cached?"Loading cached results":"Searching",""); libRefreshSearchIfVisible();
        }
      }
      try{
        while(true){const chunk=await reader.read();if(chunk.done)break;buffer+=decoder.decode(chunk.value,{stream:true});const lines=buffer.split(/\n/);buffer=lines.pop()||"";lines.forEach(handle);}
        if(buffer)handle(buffer);
      }catch(error){
        if(error && error.name === "AbortError") throw error;
        if(!validSources) throw error;
      }
      if(!finalPayload && !validSources && parseErrors) throw new Error("Search stream was incomplete");
      if(!finalPayload){
        const ranked=Array.from(pending.values()).sort((a,b)=>Number(b.rank_score||0)-Number(a.rank_score||0)||String(a.result_id).localeCompare(String(b.result_id)));
        model.ingestFinal({search_id:model.state.searchId,results:ranked,provider_status:model.state.providerStatus,cached:false});
      }
      return finalPayload||{ok:true,search_id:model.state.searchId,q:qq,cache_key:"",results:model.state.allResults,result_count:model.state.allResults.length,provider_status:model.state.providerStatus};
    }finally{
      if(_libUnifiedSearchAbortController === controller) _libUnifiedSearchAbortController = null;
    }
  }

  async function libSearchCombinedProgressive(qq, searchToken){
    return await libUnifiedSearchStream(qq, searchToken);
  }

  function settingRangeMeta(field, fallbackMin, fallbackMax){
    const ranges = {
      material: {min:-1, max:1, step:0.01}
    };
    if(ranges[field]) return ranges[field];
    const min = Number.isFinite(Number(fallbackMin)) ? Number(fallbackMin) : 0;
    const max = Number.isFinite(Number(fallbackMax)) ? Number(fallbackMax) : 1;
    const span = Math.abs(max - min);
    return {min:min, max:max, step: span >= 100 ? 1 : (span >= 10 ? 0.1 : 0.01)};
  }

  function rangeEditorValueLabel(value, meta){
    const n = Number(value);
    const step = Number((meta && meta.step) || 0.01);
    if(!Number.isFinite(n)) return "0";
    if(step >= 1) return String(Math.round(n));
    const decimals = step < 0.01 ? 3 : (step < 0.1 ? 2 : 1);
    return String(Number(n.toFixed(decimals)));
  }

  function rangeEditorClamp(value, meta, fallback){
    const range = meta || settingRangeMeta("", 0, 1);
    const next = clampNumber(Number(value), fallback == null ? 0 : fallback, Number(range.min), Number(range.max));
    return range.integer ? Math.trunc(next) : next;
  }

  // One normalized state drives the persistent row ring, the range editor,
  // and the temporary precise adjustment feedback. Consumers should use this
  // helper instead of guessing whether a value is already a percentage.
  function numericActionState(action){
    const simple = {
      set_text_opacity:["textOpacity",0,1,.01], set_text_transparency:["textOpacity",0,1,.01],
      set_center_bounce_amount:["centerBounceAmount",0,.3,.01], set_center_bounce_duration:["centerBounceDuration",0,1000,1],
      set_center_bounce_overshoot:["centerBounceOvershoot",0,1.4,.01], set_wheel_click_tilt_amount:["wheelClickTiltAmount",0,1,.01],
      set_wheel_tilt_ramp_duration:["wheelTiltRampDuration",0,1000,1], set_wheel_tilt_release_duration:["wheelTiltReleaseDuration",0,1200,1],
      set_visualizer_max_brightness:["visualizerMaxBrightnessPct",0,200,1], set_visualizer_rotations:["visualizerRotationsPerTrack",1,12,1],
      cycle_visualizer_fps_lock:["visualizerFpsLock",30,120,30]
    };
    const spec = simple[action];
    if(spec) return {value:uiSettings[spec[0]],rangeMeta:{min:spec[1],max:spec[2],step:spec[3]}};
    const [kind,key,field] = String(action || "").split(":");
    if(kind === "cycle_animation_fps") return {value:uiSettings.animationFps[key],rangeMeta:{min:30,max:120,step:30}};
    if(kind === "set_glass_value") return {value:uiSettings.liquidGlassElements[key][field],rangeMeta:settingRangeMeta(field,0,1)};
    if(kind === "set_visualizer_response"){
      const group={frequency:"visualizerFrequencyResponse",energy:"visualizerEnergyResponse",beat:"visualizerBeatResponse"}[key];
      if(group) return {value:uiSettings[group][field],rangeMeta:{min:["saturation","contrast"].includes(field)?-1:0,max:field==="brightness"?2:1,step:.01}};
    }
    const ranges=kind === "set_glass_quality" ? {glassRenderScale:[.5,2,.01],glassFrostSamples:[0,16,1],glassIdleFps:[30,120,30],glassInteractionFps:[30,120,30],glassMotionEffectMultiplier:[0,2,.01]}
      : kind === "set_video_ambient" ? {sampleFps:[1,30,1],brightness:[0,2,.01],saturation:[0,2,.01],audioEnergyBrightness:[0,2,.01],smoothing:[0,.99,.01]} : {};
    if(ranges[key]){const [min,max,step]=ranges[key];return {value:kind==="set_video_ambient"?uiSettings.videoAmbient[key]:uiSettings[key],rangeMeta:{min,max,step}};}
    return null;
  }

  function numericSettingState(item, index){
    let source = item && typeof item === "object" ? item : {};
    const actionState = numericActionState(source.action);
    if(actionState) source = Object.assign({}, source, actionState);
    const active = activeRangeEditor();
    if(active && active.kind === "range_editor" && (index == null || Number(active.itemIndex) === Number(index))){
      source = Object.assign({}, source, {value:active.rangeValue, rangeMeta:active.rangeMeta,min:active.rangeMeta.min,max:active.rangeMeta.max});
    }
    if(!source.rangeMeta && !source.range && !source.numericRange && !(source.min != null && source.max != null)) return null;
    const meta = source.rangeMeta || source.range || source.numericRange || {};
    const min = Number.isFinite(Number(source.min)) ? Number(source.min) : (Number.isFinite(Number(meta.min)) ? Number(meta.min) : 0);
    const max = Number.isFinite(Number(source.max)) ? Number(source.max) : (Number.isFinite(Number(meta.max)) ? Number(meta.max) : 1);
    let value = Number(source.value);
    if(!Number.isFinite(value) && Number.isFinite(Number(source.current))) value = Number(source.current);
    if(!Number.isFinite(value) && Number.isFinite(Number(source.bar))) value = min + Math.max(0, Math.min(1, Number(source.bar))) * (max - min);
    if(!Number.isFinite(value)) return null;
    const primitive = window.DebriPod && DebriPod.uiPrimitives;
    const normalized = primitive ? primitive.normalizeSetting(value,{min,max,step:meta.step||source.step}) : {value:Math.max(min,Math.min(max,value)),min,max,progress:max===min?0:Math.max(0,Math.min(1,(value-min)/(max-min))),step:Number(meta.step || source.step || 0)};
    return Object.assign(normalized,{integer:!!(meta.integer || source.integer)});
  }

  function saveRangeFeedbackSnapshot(view){
    if(view.feedback || typeof document === "undefined") return;
    const pill = document.getElementById("infoPill");
    const wrap = document.getElementById("npProgressWrap");
    const fill = document.getElementById("npProgressFill");
    const cur = document.getElementById("npCur");
    const tech = document.getElementById("npTech");
    const dur = document.getElementById("npDur");
    view.feedback = {
      pillClass:pill ? pill.className : "",
      pillStyle:pill ? pill.getAttribute("style") : null,
      wrapStyle:wrap ? wrap.getAttribute("style") : null,
      fillStyle:fill ? fill.getAttribute("style") : null,
      cur:cur ? cur.textContent : "",
      tech:tech ? tech.textContent : "",
      progressText:tech ? tech.dataset.progressText : "",
      dur:dur ? dur.textContent : ""
    };
  }

  function syncRangeFeedback(view){
    if(!view || view.kind !== "range_editor" || typeof document === "undefined") return;
    const stateValue = numericSettingState({value:view.rangeValue, rangeMeta:view.rangeMeta}, view.itemIndex);
    if(!stateValue) return;
    const pill = document.getElementById("infoPill");
    const wrap = document.getElementById("npProgressWrap");
    const fill = document.getElementById("npProgressFill");
    const cur = document.getElementById("npCur");
    const tech = document.getElementById("npTech");
    const dur = document.getElementById("npDur");
    if(pill){ pill.classList.remove("infoPillHidden"); pill.classList.add("rangeEditorFeedback"); pill.style.pointerEvents = "none"; pill.setAttribute("data-sf-transition-exempt", ""); }
    if(wrap) wrap.style.display = "block";
    if(fill) fill.style.width = (stateValue.progress * 100).toFixed(2) + "%";
    if(cur) cur.textContent = rangeEditorValueLabel(stateValue.value, view.rangeMeta);
    if(tech){ tech.textContent = String(view.label || "Value"); tech.dataset.progressText = tech.textContent; }
    if(dur) dur.textContent = rangeEditorValueLabel(stateValue.max, view.rangeMeta);
    try{ if(typeof forceInfoPillGlassRender === "function") forceInfoPillGlassRender("numeric adjustment", false); }catch(e){}
  }

  function restoreRangeFeedback(view){
    const snapshot = view && view.feedback;
    if(!snapshot || typeof document === "undefined") return;
    const pill = document.getElementById("infoPill");
    const wrap = document.getElementById("npProgressWrap");
    const fill = document.getElementById("npProgressFill");
    const cur = document.getElementById("npCur");
    const tech = document.getElementById("npTech");
    const dur = document.getElementById("npDur");
    if(pill){ pill.removeAttribute("data-sf-transition-exempt"); pill.className = snapshot.pillClass; if(snapshot.pillStyle == null) pill.removeAttribute("style"); else pill.setAttribute("style", snapshot.pillStyle); }
    if(wrap){ if(snapshot.wrapStyle == null) wrap.removeAttribute("style"); else wrap.setAttribute("style", snapshot.wrapStyle); }
    if(fill){ if(snapshot.fillStyle == null) fill.removeAttribute("style"); else fill.setAttribute("style", snapshot.fillStyle); }
    if(cur) cur.textContent = snapshot.cur;
    if(tech){tech.textContent = snapshot.tech;tech.dataset.progressText = snapshot.progressText || "";}
    if(dur) dur.textContent = snapshot.dur;
  }

  async function viewRangeEditor(config, push){
    const meta = config.meta || settingRangeMeta("", 0, 1);
    const current = rangeEditorClamp(config.current, meta, Number(meta.min || 0));
    state.inlineRangeEditor = {
      kind:"range_editor",
      label:String(config.label || "Value"),
      rangeConfig:config,
      rangeMeta:meta,
      rangeValue:current,
      originalValue:current,
      rangeWheelArmed:true,
      rangeKeyboardOpen:false,
      itemIndex: state.sel,
      committing:false
    };
    saveRangeFeedbackSnapshot(state.inlineRangeEditor);
    renderRangeEditor();
  }

  function activeRangeEditor(){
    return state.inlineRangeEditor || ((state.current && state.current.kind === "range_editor") ? state.current : null);
  }

  function rangeEditorRows(){
    const view = activeRangeEditor() || {};
    const meta = view.rangeMeta || settingRangeMeta("", 0, 1);
    const value = rangeEditorClamp(view.rangeValue, meta, Number(meta.min || 0));
    const min = Number(meta.min);
    const max = Number(meta.max);
    const pct = max > min ? ((value - min) / (max - min)) : 0;
    const armed = !!view.rangeWheelArmed;
    return [{kind:"range_editor_input", label:view.label || "Value", value:value, rangeMeta:meta, min:min, max:max, normalizedValue:Math.max(0, Math.min(1, pct)), bar:Math.max(0, Math.min(1, pct)), pills:[armed ? "Wheel active" : "Click to adjust", rangeEditorValueLabel(value, meta), rangeEditorValueLabel(min, meta) + "-" + rangeEditorValueLabel(max, meta)]}];
  }

  function renderRangeEditor(){
    if(state.inlineRangeEditor && Array.isArray(state.items)){
      const idx = Math.max(0, Math.min(state.items.length - 1, Number(state.inlineRangeEditor.itemIndex || state.sel || 0)));
      state.inlineRangeEditor.itemIndex = idx;
      state.sel = idx;
      renderList();
      syncRangeFeedback(state.inlineRangeEditor);
      return;
    }
    resetList(rangeEditorRows());
  }

  function adjustRangeEditor(delta){
    try{
      const view = activeRangeEditor() || {};
      if(view.kind !== "range_editor") return false;
      if(!view.rangeWheelArmed) return false;
      const meta = view.rangeMeta || settingRangeMeta("", 0, 1);
      const step = rangeEditorWheelStep(meta);
      const next = rangeEditorClamp(Number(view.rangeValue || 0) + Number(delta || 0) * step, meta, Number(view.rangeValue || 0));
      view.rangeValue = next;
      const config = view.rangeConfig || {};
      if(typeof config.onPreview === "function") Promise.resolve(config.onPreview(next)).catch(()=>{});
      renderRangeEditor();
      return true;
    }catch(e){
      return false;
    }
  }

  function rangeEditorWheelStep(meta){
    if(meta && meta.integer) return Math.max(1, Math.abs(Number(meta.step || 1)) || 1);
    const rawText = String((meta && meta.step != null) ? meta.step : 0.1);
    const decimal = rawText.indexOf(".") >= 0 ? rawText.split(".")[1].replace(/0+$/, "").length : 0;
    if(decimal >= 3) return 0.001;
    if(decimal >= 2) return 0.01;
    return 0.1;
  }

  function armRangeEditorWheel(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return false;
    view.rangeWheelArmed = true;
    view.rangeKeyboardOpen = false;
    renderRangeEditor();
    return true;
  }

  function rangeEditorWheelActive(){
    const view = activeRangeEditor() || {};
    return !!(view && view.kind === "range_editor" && view.rangeWheelArmed);
  }

  function openRangeEditorKeyboard(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return false;
    view.rangeWheelArmed = false;
    view.rangeKeyboardOpen = true;
    renderRangeEditor();
    setTimeout(()=>{
      try{
        const input = libList ? libList.querySelector(".ipodItem.sel .libInlineInput") : null;
        if(input){
          input.focus({preventScroll:true});
          input.click();
          const n = String(input.value || "").length;
          input.setSelectionRange(n, n);
        }
      }catch(e){}
    }, 0);
    return true;
  }

  function rangeEditorDisplayForIndex(index){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return null;
    if(Number(view.itemIndex) !== Number(index)) return null;
    const meta = view.rangeMeta || settingRangeMeta("", 0, 1);
    const value = rangeEditorClamp(view.rangeValue, meta, Number(meta.min || 0));
    const min = Number(meta.min);
    const max = Number(meta.max);
    return {
      text: rangeEditorValueLabel(value, meta),
      value:value,
      bar: max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : null,
      armed: !!view.rangeWheelArmed,
      keyboardOpen: !!view.rangeKeyboardOpen
    };
  }

  function rangeEditorOwnsIndex(index){
    const view = activeRangeEditor() || {};
    return !!(view.kind === "range_editor" && Number(view.itemIndex) === Number(index));
  }

  function rangeEditorCenterPress(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return false;
    if(view.rangeKeyboardOpen) return false;
    if(view.rangeWheelArmed){
      Promise.resolve(applyRangeEditor()).catch(()=>{});
      return true;
    }
    return armRangeEditorWheel();
  }

  function rangeEditorCenterHold(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor" || view.rangeKeyboardOpen) return false;
    return openRangeEditorKeyboard();
  }

  function rangeEditorCancelActive(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return false;
    cancelRangeEditor();
    return true;
  }

  async function applyRangeEditor(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor") return false;
    if(view.committing) return false;
    view.committing = true;
    const config = view.rangeConfig || {};
    const meta = view.rangeMeta || settingRangeMeta("", 0, 1);
    const value = rangeEditorClamp(view.rangeValue, meta, Number(meta.min || 0));
    try{
      if(typeof config.onCommit === "function") await config.onCommit(value);
      restoreRangeFeedback(view);
      state.inlineRangeEditor = null;
      if(typeof config.onReturn === "function") await config.onReturn();
      else if(state.current && state.current.kind === "range_editor") goBack();
      else if(typeof renderList === "function") renderList();
    }finally{
      if(view && view.kind === "range_editor") view.committing = false;
    }
    return true;
  }

  async function cancelRangeEditor(){
    const view = activeRangeEditor() || {};
    if(view.kind !== "range_editor" || view.committing || view.cancelling) return false;
    view.cancelling = true;
    const config = view.rangeConfig || {};
    const original = rangeEditorClamp(view.originalValue, view.rangeMeta, Number((view.rangeMeta || {}).min || 0));
    view.rangeValue = original;
    try{
      if(typeof config.onPreview === "function") await config.onPreview(original);
    }catch(e){}
    try{
      state.inlineRangeEditor = null;
      restoreRangeFeedback(view);
      if(typeof config.onReturn === "function") await config.onReturn();
      else if(state.current && state.current.kind === "range_editor") goBack();
      else if(typeof renderList === "function") renderList();
    }finally{
      view.cancelling = false;
    }
    return true;
  }

  async function handleLibUiAction(action){
    if(String(action || "").indexOf("database_backup_restore:") === 0){
      const index = Number(String(action).split(":")[1]);
      const backup = Array.isArray(state.databaseBackups) ? state.databaseBackups[index] : null;
      const path = String((backup && backup.path) || "");
      if(!path) return false;
      try{
        const res = await apiPost("/api/system/backups/restore", {path:path});
        const js = res && res.json ? res.json : {};
        if(!res || !res.ok || !js.ok) throw new Error((js && js.error) || "Restore failed");
      }catch(e){}
      await viewLibDatabaseBackups(false);
      return true;
    }
    const setNumber = async (key, label, min, max)=>{
      const current = uiSettings[key];
      const returnCategory = (state.current && state.current.kind === "libadvancedcategory") ? (state.current.advancedCategory || "animations") : "";
      await viewRangeEditor({
        label:label,
        current:current,
        meta:settingRangeMeta(key, min, max),
        onCommit: async function(value){
          uiSettings[key] = clampNumber(Number(value), current, min, max);
          saveUiSettings();
          applyUiTuningCss();
          try{ if(typeof forcePathPillGlassRender === "function") forcePathPillGlassRender("ui tuning", true); }catch(e){}
          try{ if(typeof forceInfoPillGlassRender === "function") forceInfoPillGlassRender("ui tuning", true); }catch(e){}
        },
        onReturn: async function(){
          if(returnCategory) await viewLibAdvancedCategory(returnCategory, false);
          else await viewLibUiSettings(false);
        }
      }, true);
      return true;
    };
    const setGlassNumber = async (elementKey, field)=>{
      const settings = cloneGlassElementSettings(uiSettings.liquidGlassElements);
      const current = settings[elementKey] ? settings[elementKey][field] : 0;
      await viewRangeEditor({
        label:glassElementLabel(elementKey) + " " + field,
        current:current,
        meta:settingRangeMeta(field, 0, 1),
        onPreview: async function(value){
          if(typeof previewLiquidGlassElementMaterial === "function") previewLiquidGlassElementMaterial(elementKey, Number(value));
        },
        onCommit: async function(value){ setLiquidGlassElementSetting(elementKey, field, Number(value)); },
        onReturn: async function(){ await viewLibAdvancedCategory("glass", false); }
      }, true);
      return true;
    };
    const setDeviceQualityNumber = async (label, current, meta, onCommit, onReturn)=>{
      await viewRangeEditor({
        label:label,
        current:current,
        meta:meta,
        onCommit: async function(value){
          await onCommit(value);
          saveUiSettings();
          try{ if(typeof scheduleVisualizerFrame === "function") scheduleVisualizerFrame(0); }catch(e){}
          try{ if(typeof scheduleLiquidGlassRender === "function") scheduleLiquidGlassRender(); }catch(e){}
        },
        onReturn:onReturn
      }, true);
      return true;
    };
    const returnAdvancedCategory = async (category)=>{
      try{
        saveUiSettings();
        if(typeof applyUiTuningCss === "function") applyUiTuningCss();
        if(typeof scheduleLiquidGlassRender === "function") scheduleLiquidGlassRender();
        if(typeof updateGlassTextUnderColors === "function") updateGlassTextUnderColors();
        if(typeof updateVisualizerState === "function") updateVisualizerState();
        if(typeof scheduleVisualizerFrame === "function") scheduleVisualizerFrame(0);
      }catch(e){}
      await viewLibAdvancedCategory(category, false);
      return true;
    };
    switch(action){
      case "enable_glass_motion": {
        const lighting = window.DebriPod && DebriPod.glassLighting;
        if(lighting) await lighting.requestOrientationPermission(true);
        return await returnAdvancedCategory("glass");
      }
      default:
        if(String(action || "").indexOf("cycle_text_mode:") === 0){
          return false;
        }
        if(String(action || "").indexOf("cycle_animation_fps:") === 0){
          const key = String(action).split(":")[1] || "";
          const fps = cloneAnimationFps(uiSettings.animationFps);
          if(!Object.prototype.hasOwnProperty.call(fps, key)) return false;
          const current = normalizeAnimationFps(fps[key]);
          const idx = Math.max(0, ANIMATION_FPS_ORDER.indexOf(current));
          fps[key] = ANIMATION_FPS_ORDER[(idx + 1) % ANIMATION_FPS_ORDER.length];
          uiSettings.animationFps = cloneAnimationFps(fps);
          return await returnAdvancedCategory("animations");
        }
        if(String(action || "").indexOf("advanced_category:") === 0){
          await viewLibAdvancedCategory(String(action).split(":")[1] || "system", true);
          if(String(action).split(":")[1] === "system") refreshFullReindexStatus();
          return true;
        }
        if(String(action || "").indexOf("set_glass_value:") === 0){
          const parts = String(action).split(":");
          return await setGlassNumber(parts[1] || "", parts[2] || "");
        }
        if(String(action || "").indexOf("set_visualizer_response:") === 0){
          const parts = String(action).split(":");
          const responseKey = {frequency:"visualizerFrequencyResponse", energy:"visualizerEnergyResponse", beat:"visualizerBeatResponse"}[parts[1]];
          const channel = parts[2];
          if(!responseKey || !["brightness", "opacity", "saturation", "contrast"].includes(channel)) return false;
          const response = Object.assign({}, uiSettings[responseKey] || {});
          const min = channel === "saturation" || channel === "contrast" ? -1 : 0;
          const max = channel === "brightness" ? 2 : 1;
          return await setDeviceQualityNumber("Visualizer " + parts[1] + " " + channel, Number(response[channel] || 0), {min:min, max:max, step:0.01}, async function(value){ response[channel] = Number(value); uiSettings[responseKey] = cloneVisualizerResponse(response, uiSettings[responseKey]); }, async function(){ await viewLibUiSettings(false); });
        }
        if(String(action || "").indexOf("set_video_ambient:") === 0){
          const key = String(action).split(":")[1] || "";
          const spec = {sampleFps:[1,30,1,true], brightness:[0,2,0.01], saturation:[0,2,0.01], audioEnergyBrightness:[0,2,0.01], smoothing:[0,0.99,0.01]}[key];
          if(!spec) return false;
          const ambient = Object.assign({}, uiSettings.videoAmbient || {});
          return await setDeviceQualityNumber("Video ambient " + key, Number(ambient[key] || 0), {min:spec[0], max:spec[1], step:spec[2], integer:!!spec[3]}, async function(value){ ambient[key] = Number(value); uiSettings.videoAmbient = cloneVideoAmbientSettings(ambient); }, async function(){ await viewLibUiSettings(false); });
        }
        if(String(action || "").indexOf("set_glass_quality:") === 0){
          const key = String(action).split(":")[1] || "";
          const spec = {glassRenderScale:[0.5,2,0.01], glassFrostSamples:[0,16,1,true], glassIdleFps:[30,120,30,true], glassInteractionFps:[30,120,30,true], glassMotionEffectMultiplier:[0,2,0.01]}[key];
          if(!spec) return false;
          const glassBack = (state.current && state.current.kind === "libadvancedcategory" && state.current.advancedCategory) || "glass";
          const labels = {glassRenderScale:"Glass render scale", glassFrostSamples:"Frost samples", glassIdleFps:"Idle glass FPS", glassInteractionFps:"Glass interaction FPS", glassMotionEffectMultiplier:"Motion effect"};
          return await setDeviceQualityNumber(labels[key] || key, Number(uiSettings[key] || 0), {min:spec[0], max:spec[1], step:spec[2], integer:!!spec[3]}, async function(value){ uiSettings[key] = Number(value); }, async function(){ await viewLibAdvancedCategory(glassBack, false); });
        }
        return false;
      case "range_editor_apply":
        return await applyRangeEditor();
      case "range_editor_cancel":
        return await cancelRangeEditor();
      case "toggle_visualizer":
        setVisualizerEnabled(!visualizerEnabled);
        await viewLibUiSettings(false);
        return true;
      case "set_visualizer_max_brightness":
        await viewRangeEditor({
          label:"Max visualizer brightness",
          current:normalizeVisualizerMaxBrightnessPct(uiSettings.visualizerMaxBrightnessPct),
          meta:{min:0, max:200, step:1, integer:true},
          onCommit: async function(value){
            setVisualizerMaxBrightnessPct(value);
          },
          onReturn: async function(){
            await viewLibUiSettings(false);
          }
        }, true);
        return true;
      case "cycle_glass_quality": {
        const levels = DebriPod.uiSettings.GLASS_QUALITY_LEVELS;
        const index = levels.indexOf(uiSettings.glassQuality || "auto");
        uiSettings.glassQuality = levels[(index + 1) % levels.length];
        saveUiSettings();
        try{ if(window.DebriPod && DebriPod.glass && DebriPod.glass.instance) DebriPod.glass.instance.invalidate(true); }catch(e){}
        try{ if(typeof scheduleLiquidGlassRender === "function") scheduleLiquidGlassRender(); }catch(e){}
        await viewLibAdvancedCategory("glass", false);
        return true;
      }
      case "cycle_visualizer_fps_lock":
        cycleVisualizerFpsLock();
        await viewLibUiSettings(false);
        return true;
      case "upload_test_wallpaper":
        if(window.DebriPod && DebriPod.wallpaper) DebriPod.wallpaper.choose();
        return true;
      case "set_visualizer_rotations":
        await viewRangeEditor({
          label:"Rotations per song",
          current:normalizeVisualizerRotationsPerTrack(uiSettings.visualizerRotationsPerTrack),
          meta:{min:1, max:12, step:1, integer:true},
          onCommit: async function(value){
            setVisualizerRotationsPerTrack(value);
          },
          onReturn: async function(){ await viewLibUiSettings(false); }
        }, true);
        return true;
      case "full_reindex":
        return await startFullReindex();
      case "database_backups":
        await viewLibDatabaseBackups(true);
        return true;
      case "toggle_video_ambient":
        uiSettings.videoAmbient = cloneVideoAmbientSettings(Object.assign({}, uiSettings.videoAmbient || {}, {enabled:!(uiSettings.videoAmbient && uiSettings.videoAmbient.enabled)}));
        saveUiSettings();
        await viewLibUiSettings(false);
        return true;
      case "database_backup_create":
        try{ await apiPost("/api/system/backups/create", {}); }catch(e){}
        await viewLibDatabaseBackups(false);
        return true;
      case "set_text_opacity":
      case "set_text_transparency":
        await viewRangeEditor({
          label:"Text Opacity",
          current:normalizeTextOpacity(uiSettings.textOpacity == null ? uiSettings.textTransparency : uiSettings.textOpacity),
          meta:{min:0, max:1, step:0.01},
          onCommit: async function(value){
            uiSettings.textOpacity = normalizeTextOpacity(value);
            uiSettings.textTransparency = uiSettings.textOpacity;
            saveUiSettings();
            if(typeof applyUiTuningCss === "function") applyUiTuningCss();
            if(typeof scheduleLiquidGlassRender === "function") scheduleLiquidGlassRender();
            if(typeof updateGlassTextUnderColors === "function") updateGlassTextUnderColors();
          },
          onReturn: async function(){
            await viewLibAdvancedCategory("glass", false);
          }
        }, true);
        return true;
      case "set_center_bounce_amount":
        return await setNumber("centerBounceAmount", "Center bounce amount", 0, 0.3);
      case "set_center_bounce_duration":
        return await setNumber("centerBounceDuration", "Center bounce duration (ms)", 0, 1000);
      case "set_center_bounce_overshoot":
        return await setNumber("centerBounceOvershoot", "Center bounce overshoot", 0, 1.4);
      case "set_wheel_click_tilt_amount":
        return await setNumber("wheelClickTiltAmount", "Tilt on click", 0, 1);
      case "set_wheel_tilt_ramp_duration":
        return await setNumber("wheelTiltRampDuration", "Wheel tilt ramp duration (ms)", 0, 1000);
      case "set_wheel_tilt_release_duration":
        return await setNumber("wheelTiltReleaseDuration", "Wheel tilt release duration (ms)", 0, 1200);
    }
  }
