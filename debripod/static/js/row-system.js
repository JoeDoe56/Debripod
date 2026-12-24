(function(global){
  "use strict";

  const root = global.DebriPod = global.DebriPod || {};
  const SAFE_ZONE = "var(--dp-row-safe-zone, var(--dp-selected-pill-edge-room, 44px))";
  const stateFor = ()=>{
    try { return global.state || null; } catch(e) { return null; }
  };

  function clamp(value, min, max){
    const n = Number(value);
    if(!Number.isFinite(n)) return min;
    return Math.max(min, Math.min(max, n));
  }

  function normalizedValue(value, min, max){
    return root.uiPrimitives.normalize(value, min, max);
  }

  function setText(element, value){
    const text = String(value == null ? "" : value);
    element.classList.add("glassText");
    element.setAttribute("data-text", text);
    element.setAttribute("data-liquid-ignore", "");
    element.textContent = text;
    return element;
  }

  function createRing(value, options){
    const opts = options || {};
    const shared = root.uiPrimitives && typeof root.uiPrimitives.createRing === "function"
      ? root.uiPrimitives.createRing(clamp(value, 0, 1), 0, 1, {role:opts.label ? "img" : "presentation", label:opts.label})
      : null;
    if(!shared) return null;
    shared.classList.add("dpValueRing");
    if(opts.className) shared.classList.add(opts.className);
    return shared;
  }

  function createSelectedState(symbol, label){
    const selected = document.createElement("span");
    selected.className = "dpSelectedIconState uiSelectedState uiSelectedStateActive";
    selected.setAttribute("role", "img");
    if(label) selected.setAttribute("aria-label", String(label));
    selected.dataset.symbol = String(symbol || "checkmark");
    try{
      const shared = root.uiPrimitives;
      const icon = shared && typeof shared.createSymbol === "function" ? shared.createSymbol(symbol || "checkmark", {label:label}) : null;
      if(icon) selected.appendChild(icon);
      if(shared && typeof shared.setSelectedState === "function") shared.setSelectedState(selected, true, {symbolActive:true, label:label});
    }catch(e){}
    return selected;
  }

  function makeSymbol(symbol, label){
    let icon = null;
    try{
      if(root.uiPrimitives && typeof root.uiPrimitives.createSymbol === "function"){
        icon = root.uiPrimitives.createSymbol(symbol, {label:label});
      }
      const api = root.iconSystem || root.sfSymbols || root.symbols;
      if(!icon && api && typeof api.create === "function") icon = api.create(symbol, {label:label, className:"dpRowSymbol"});
    }catch(e){}
    if(!icon){
      icon = document.createElement("span");
      icon.className = "dpRowSymbol";
      icon.dataset.symbol = String(symbol || "circle");
      icon.setAttribute("aria-hidden", "true");
    }
    icon.classList.add("dpRowSymbol");
    if(label && !icon.getAttribute("aria-label")) icon.setAttribute("aria-label", label);
    return icon;
  }

  function itemNumber(item){
    if(!item) return "";
    const values = [item.track_number, item.trackNumber, item.track_no, item.track, item.episode_number, item.episodeNumber, item.episode, item.number];
    for(const value of values){
      if(value !== undefined && value !== null && String(value).trim() !== "") return String(value).split("/")[0];
    }
    return "";
  }

  function itemProgress(item){
    if(!item) return null;
    if(item.ended) return 1;
    if(item.completion_percent != null) return clamp(Number(item.completion_percent) / 100, 0, 1);
    if(Number(item.duration) > 0 && item.position != null) return normalizedValue(item.position, 0, item.duration);
    const candidates = [item.progress, item.watch_progress, item.watchProgress, item.playback_progress, item.playbackProgress, item.resume_progress];
    for(const value of candidates){
      if(value === undefined || value === null || value === "") continue;
      const number = Number(value);
      if(Number.isFinite(number)) return number > 1 ? clamp(number / 100, 0, 1) : clamp(number, 0, 1);
    }
    return null;
  }

  function itemQuality(item){
    if(!item) return null;
    const text = [item.codec, item.ext, item.quality, item.quality_label].filter(Boolean).join(" ").toLowerCase();
    // Lossy 32–320 kb/s maps to .1–.7; CD lossless .82; higher
    // bit depth and sample rate rise to 1. Unknown is not scored.
    if(/flac|alac|wav|aiff|pcm|lossless|hi.?res/.test(text)){
      return .82 + .09 * normalizedValue(Number(item.bit_depth) || 16, 16, 24)
        + .09 * normalizedValue(Number(item.sample_rate) || 44100, 44100, 192000);
    }
    let bitrate = Number(item.bitrate || item.bit_rate || item.bps);
    if(!(bitrate > 0)) bitrate = Number((text.match(/(\d+)\s*k(?:b|bps)/) || [])[1]) * 1000;
    if(bitrate > 0){
      if(bitrate <= 1536) bitrate *= 1000;
      return .1 + .6 * normalizedValue(bitrate, 32000, 320000);
    }
    const value = item.quality_score ?? item.qualityScore;
    if(value != null && Number.isFinite(Number(value))) return normalizedValue(value, 0, Number(value) > 1 ? 100 : 1);
    return null;
  }

  const CATEGORIES = {
    artists:["person.2", "Browse recordings by artist"], albums:["square.stack", "Browse complete albums"],
    songs:["music.note.list", "All indexed audio recordings"], genres:["guitars", "Browse music by genre"],
    playlists:["music.note.list", "Saved and smart playlists"], movies:["film", "Indexed feature films"],
    shows:["tv", "Shows, seasons, and episodes"], videos:["play.rectangle", "Other indexed videos"]
  };
  const ACTION_CONTEXT = {
    force_fullscreen:["arrow.up.left.and.arrow.down.right","Expand DebriPod to fill the display"],
    binds_menu:["keyboard","Keyboard and click-wheel control assignments"],
    account_settings:["person.2","Profile, sign-in, and passkeys"],
    settings_library:["books.vertical","Library folders and indexing"],
    settings_downloads:["arrow.down.circle","Download locations, formats, and task behavior"],
    settings_services:["network","Connected sources and service credentials"],
    settings_playback:["playpause","Playback, preloading, and compatibility"],
    settings_advanced:["gearshape","Display, motion, text, and advanced behavior"],
    ui_settings_menu:["waveform","Artwork visualization and ambient lighting"],
    lastfm_login:["network","Connect Last.fm to synchronize listening activity"],
    lastfm_disconnect:["network","Disconnect this Last.fm account"],
    enable_task_notifications:["bell","Notify you when downloads finish"],
    disable_task_notifications:["bell","Manage download notifications"]
  };
  function itemDescription(item){
    if(item.description || item.sub_label) return String(item.description || item.sub_label);
    if(CATEGORIES[item.cat]) return CATEGORIES[item.cat][1];
    if(ACTION_CONTEXT[item.action]) return ACTION_CONTEXT[item.action][1];
    if(String(item.action || "").startsWith("advanced_category:")){
      const category=String(item.action).split(":")[1];
      return {glass:"Glass surfaces, rendering quality, and motion",text:"Foreground opacity and text emphasis",animations:"Animation timing and frame limits",ui:"Visualizer appearance",system:"Server settings and database maintenance",search:"Search limits, caching, and sources",downloads:"Download processing and task limits",services:"Service connections and network settings",playback:"Playback compatibility and buffering"}[category] || "";
    }
    const descriptions = {libsearch_entry:"Search your library and connected sources",libtasks_entry:"Download progress and completed tasks",folder_sources:"Browse configured library folders",libinfo_entry:"Settings, account, and application information",nowplaying:"Return to the current recording",root:"Configured library folder"};
    return descriptions[item.kind] || "";
  }
  function itemSymbol(item){
    if(item.symbol || item.source_icon) return item.symbol || item.source_icon;
    if(CATEGORIES[item.cat]) return CATEGORIES[item.cat][0];
    const byKind = {info:"info.circle",np_playlist_entry:"music.note.list",np_playlist_close:"xmark",playlist_create:"plus",smart_playlist_create:"plus",libsearch_entry:"magnifyingglass",libtasks_entry:"arrow.down.circle",folder_sources:"folder",folder_source:"folder",dir:"folder",root:"books.vertical",album:"square.stack",artist:"person.2",playlist:"music.note.list",libinfo_entry:"info.circle",nowplaying:"play.fill",up:"backward.end.alt.fill"};
    if(byKind[item.kind]) return byKind[item.kind];
    const action = String(item.action || "");
    if(ACTION_CONTEXT[action]) return ACTION_CONTEXT[action][0];
    if(item.settingRow || /setting|libui|advanced/.test(item.kind || "")) return "gearshape";
    if(/^libinfo|^account|^libbinds|^libdatabase/.test(item.kind || "")) return "info.circle";
    return "";
  }

  // Short facts a row can show on its second line when it has no description.
  function rowTexts(item){
    const out = [];
    if(!item) return out;
    if(item.kind === "range_editor_input" && item.value != null) out.push(String(item.value));
    if(item.kind === "range_editor_slider") out.push(Math.round(clamp(Number(item.bar) || 0, 0, 1) * 100) + "%");
    const fixed = {playlist_create:"New", smart_playlist_create:"Smart", playlist_edit_name:"Name"}[item.kind];
    if(fixed) out.push(fixed);
    for(const value of (Array.isArray(item.pills) ? item.pills : [])){
      const text = String((value && typeof value === "object" ? value.text : value) || "").trim();
      if(text) out.push(text);
    }
    if(item.badge) out.push(String(item.badge));
    if(item.selectable) out.push(item.selected ? "Selected" : "Select");
    return out;
  }

  // The secondary line for an item, given its rowTexts.
  function secondaryText(item, pillTexts){
    const direct = item && (item.secondary || item.subtitle || [item.artist, item.album].filter(Boolean).join(" · ") || itemDescription(item));
    if(direct) return String(direct);
    let values = Array.isArray(pillTexts) ? pillTexts.slice() : [];
    // A numeric setting shows its number in the icon area, not here.
    if(item && numericFor(item)) values = values.filter(text=>!/^[-−+]?[\d.]/.test(String(text)));
    if(item && item.badge && values.indexOf(String(item.badge)) < 0) values.unshift(String(item.badge));
    return values.slice(0, 3).join("  ·  ");
  }

  // What the left icon depends on, so live updates redraw it only when needed.
  function iconKey(item, numeric){
    return JSON.stringify([item.downloadProgress || null, !!item.selected, !!item.active, item.symbol || "", !!(item.playing || item.is_playing), numeric ? numeric.value : null]);
  }

  // The number a setting row holds, or null. Without a row, an open range
  // editor is ignored (index -1), since it belongs to one row only.
  function numericFor(item, row){
    if(typeof global.numericSettingState !== "function") return null;
    return global.numericSettingState(item, row ? Number(row.dataset.index) : -1);
  }

  // Downloads: a circle that fills up around the percentage, then a check mark.
  function drawDownload(slot, item){
    const state = String(item.downloadProgress.state || "");
    const busy = state === "busy";
    const known = item.downloadProgress.percent != null;
    const percent = state === "done" ? 100 : busy ? 25 : clamp(Math.floor(Number(item.downloadProgress.percent) || 0), 0, 99);
    const symbol = state === "done" ? "checkmark" : (state === "failed" || state === "canceled" ? "xmark" : "");
    const text = busy ? "" : known ? percent + "%" : "…";
    const label = state === "done" ? "Done" : state === "failed" ? "Failed" : state === "canceled" ? "Canceled" : busy ? "In progress" : known ? text : "Waiting";
    let ring = slot.querySelector(":scope > .dpDownloadRing");
    if(ring){
      root.uiPrimitives.setRing(ring, percent / 100, 0, 1, {role:"img", label:label});
    }else{
      ring = createRing(percent / 100, {label:label, className:"dpDownloadRing"});
      if(!ring) return;
      slot.replaceChildren(ring);
    }
    ring.classList.toggle("dpDownloadSelected", !!item.selected);
    ring.classList.toggle("dpDownloadBusy", busy);
    if(ring.dataset.symbol !== symbol || !ring.querySelector(":scope > .dpRowSymbol, :scope > .dpRowNumber")){
      ring.querySelectorAll(":scope > .dpRowSymbol, :scope > .dpRowNumber").forEach(old=>old.remove());
      ring.dataset.symbol = symbol;
      if(symbol) ring.appendChild(makeSymbol(symbol, label));
      else{
        ring.appendChild(document.createElement("span"));
        ring.lastChild.className = "dpRowNumber";
      }
    }
    if(!symbol) ring.querySelector(":scope > .dpRowNumber").textContent = text;
  }

  // Bring the left icon of a row that is already on screen up to date.
  function updateIcon(row, item){
    const slot = row && row.querySelector(".dpRowIconArea");
    if(!slot || !item) return;
    item = Object.assign({}, item.raw || {}, item.queueItem || {}, item);
    const key = iconKey(item, numericFor(item, row));
    if(slot._dpIconKey === key) return;
    if(item.downloadProgress){
      slot._dpIconKey = key;
      drawDownload(slot, item);
    }else slot.replaceWith(rowIcon(row, item));
  }

  // Rings show audio quality or watch progress. In search results a ring means
  // a download, so only a video's real watch progress is kept there.
  function ringValueFor(item, video, quality, progress){
    if(/^libsearch_/.test(item.kind || "")) return video ? progress : null;
    return video ? (progress == null ? 0 : progress) : quality;
  }

  function rowIcon(row, item){
    const slot = document.createElement("span");
    slot.className = "dpRowIconArea";
    const numeric = numericFor(item, row);
    slot._dpIconKey = iconKey(item, numeric);
    if(item.downloadProgress){
      drawDownload(slot, item);
      return slot;
    }
    const number = itemNumber(item);
    const quality = itemQuality(item);
    const progress = itemProgress(item);
    const video = item.media === "video" || ["movie","show","show_season","show_episode","episode"].includes(item.kind);
    const ringValue = ringValueFor(item, video, quality, progress);
    if(numeric){
      const ring = createRing(numeric.progress, {label:String(item.label || "Setting value")});
      if(ring){
        slot.appendChild(ring);
        const text = typeof global.numericSettingText === "function" ? global.numericSettingText(item, numeric) : String(numeric.value);
        ring.appendChild(document.createElement("span"));
        ring.lastChild.className = "dpRowNumber dpSettingNumber" + (text.length > 4 ? " dpNumberLong" : "");
        ring.lastChild.textContent = text;
      }
    }else if(item.selected || item.active || (['bool','startup_bool'].includes(item.settingType) && item.value) || item.enabled === true){
      slot.appendChild(createSelectedState(itemSymbol(item) || "checkmark", "Selected"));
    }else if(ringValue != null){
      const ring = createRing(ringValue, {label:video ? "Watch progress" : "Audio quality"});
      if(ring){
        if(item.kind === "queue_item" && item.symbol === "waveform"){   // playing queue row, audio or video (m16684)
          ring.appendChild(makeSymbol("waveform", "Playing"));
        }else if(number){
          ring.appendChild(document.createElement("span"));
          ring.lastChild.className = "dpRowNumber";
          ring.lastChild.textContent = number;
        }else if(item.playing || item.is_playing) ring.appendChild(makeSymbol("play.fill", "Playing"));
        slot.appendChild(ring);
      }
    }else if(number){
      const count = document.createElement("span");
      count.className = "dpRowNumber";
      count.textContent = number;
      slot.appendChild(count);
    }else if(item && (item.playing || item.is_playing)){
      slot.appendChild(makeSymbol("play.fill", "Playing"));
    }else if(itemSymbol(item)){
      slot.appendChild(makeSymbol(itemSymbol(item), ""));
    }
    return slot;
  }

  let screenContent = null;
  let contextPanel = null;
  let panelProgressValue = 0;
  let panelFrame = 0;
  let geometryFrame = 0;
  let geometryUntil = 0;
  function followPanelGeometry(){
    geometryFrame = 0;
    if(typeof global.updateLibSelectionGlass === "function") global.updateLibSelectionGlass("panel reflow");
    if(global.performance.now() < geometryUntil) geometryFrame = global.requestAnimationFrame(followPanelGeometry);
  }

  function buildPanel(){
    const content = screenContent || document.querySelector(".ipodScreenContent");
    if(!content) return null;
    screenContent = content;
    let panel = contextPanel || content.querySelector(".dpContextPanel");
    if(panel) return panel;
    panel = document.createElement("aside");
    panel.className = "dpContextPanel";
    panel.setAttribute("aria-hidden", "true");
    panel.setAttribute("aria-label", "Selected item information");
    const inner = document.createElement("div");
    inner.className = "dpContextPanelInner";
    panel.appendChild(inner);
    content.appendChild(panel);
    contextPanel = panel;
    return panel;
  }

  // Groups only decide the order of the lines; no group heading is drawn.
  const PANEL_GROUP_ORDER = ["Setting","About","Track","Album","Status","File","Source","Details"];
  const PANEL_GROUP_OF = {
    Description:"About", Title:"Track", Published:"Album", Formats:"File",
    Show:"Track", Episode:"Track", Track:"Track", Disc:"Track", Duration:"Track",
    Seasons:"Track", Episodes:"Track", Albums:"Track", Songs:"Track", Items:"Track", "Smart playlists":"Track", Includes:"Track", Length:"Track",
    Artist:"Album", Album:"Album", "Album artist":"Album", Year:"Album", Genre:"Album",
    Quality:"File", Codec:"File", "Audio codec":"File", "Sample rate":"File", "Bit depth":"File", Bitrate:"File", Resolution:"File", Container:"File", Size:"File", Files:"File", Filename:"File", Playback:"File",
    Type:"Source", Folder:"Source", Location:"Source", Provider:"Source", Indexer:"Source", Source:"Source", Category:"Source", Availability:"Source", Folders:"Source",
    Watched:"Status", Progress:"Status", Task:"Status", Download:"Status", Status:"Status", State:"Status", Speed:"Status", Seeders:"Status", Leechers:"Status"
  };
  // Rows whose pills and second line only repeat facts the panel already lists.
  const PANEL_COMPLETE_KINDS = new Set(["show","show_season","show_episode","movie","playlist","album","artist","genre","track","metacat","libsearch_result"]);

  // "16h 12m", "42m" or "35s".
  function lengthText(value){
    const seconds = Math.round(Number(value));
    if(!Number.isFinite(seconds) || seconds <= 0) return null;
    if(seconds < 60) return seconds+"s";
    const minutes = Math.round(seconds/60);
    const hours = Math.floor(minutes/60);
    if(!hours) return minutes+"m";
    return hours+"h"+(minutes%60 ? " "+(minutes%60)+"m" : "");
  }
  // Numbers become KB, MB or GB; text that is already formatted stays as it is.
  function sizeText(value){
    if(value === undefined || value === null || value === "") return null;
    const bytes = Number(value);
    if(!Number.isFinite(bytes)) return String(value);
    return bytes > 0 && typeof global.humanBytes === "function" ? global.humanBytes(bytes) : null;
  }
  function wordText(value){
    if(typeof value !== "string") return value;
    const text = value.trim().replace(/_/g, " ");
    const names = {youtube:"YouTube", ytdlp:"yt-dlp", "yt-dlp":"yt-dlp"};
    return names[text.toLowerCase()] || text.charAt(0).toUpperCase()+text.slice(1);
  }
  function codecText(value){
    if(!value) return null;
    const names = {h264:"H.264", avc:"H.264", hevc:"HEVC", h265:"HEVC", opus:"Opus", vorbis:"Vorbis", eac3:"E-AC-3", ac3:"AC-3", truehd:"TrueHD"};
    return names[String(value).toLowerCase()] || String(value).toUpperCase();
  }

  const PANEL_MAX_LINES = 10;

  // Entries are [label, text, group, current]. Empty values, values that repeat the title or an earlier line are dropped.
  // An item.panel (settings contract) replaces the generic lines with a Setting group.
  function panelEntries(item, current){
    // panelInfo holds facts meant only for this panel, so they never change how the row is drawn.
    item = Object.assign({}, item && item.raw || {}, item && item.queueItem || {}, item || {}, item && item.panelInfo || {});
    const seen = new Set();
    const titleKey = String(item.label || item.title || "").trim().toLowerCase();
    if(titleKey) seen.add(titleKey);
    const pairs = [];
    const push = (label, value, group, isCurrent)=>{
      if(value === undefined || value === null || typeof value === "object") return;
      const text = String(value).trim();
      if(!text) return;
      const key = text.toLowerCase();
      // Two different facts may share a number, such as 2 seasons and disc 2.
      if(seen.has(key) && !/^\d+$/.test(key)) return;
      seen.add(key);
      pairs.push([label, text, group, !!isCurrent]);
    };
    const add = (label, value)=>push(label, value, PANEL_GROUP_OF[label] || "Details");
    let setting = item.panel && typeof item.panel === "object" ? item.panel : null;
    if(!setting && typeof global.settingPanelFor === "function" && (item.settingRow || /^(setting|libui|libinfo|settings_|libbinds|account)/.test(item.kind || ""))){
      try{ const found = global.settingPanelFor(item); if(found && typeof found === "object") setting = found; }catch(e){}
    }
    const settingFields = setting && (setting.description || setting.current || (Array.isArray(setting.options) && setting.options.length) || (setting.range && typeof setting.range === "object") || setting.accepts);
    if(settingFields){
      push("Description", setting.description, "Setting");
      // The option list already marks the current choice.
      const marked = (Array.isArray(setting.options) ? setting.options : []).some(option=>option && option.current && String(option.label == null ? "" : option.label).trim());
      if(!marked) push("Current", setting.current, "Setting");
      for(const option of Array.isArray(setting.options) ? setting.options : []){
        const label = option ? String(option.label == null ? "" : option.label).trim() : "";
        if(label) pairs.push(["", (option.current ? "✓ " : "") + label, "Setting", !!option.current]);
      }
      const range = setting.range;
      if(range && Number.isFinite(Number(range.min)) && Number.isFinite(Number(range.max))){
        push("Range", range.min+" – "+range.max+(range.step != null ? ", step "+range.step : "")+(range.unit ? " "+range.unit : ""), "Setting");
      }
      push("Accepts", setting.accepts, "Setting");
      push("Note", setting.note, "Setting");
      return pairs;
    }
    const kind = String(item.kind || "");
    const isVideo = item.media === "video" || /^(show|show_season|show_episode|movie)$/.test(kind);
    add("Description", itemDescription(Object.assign({}, item, {sub_label:""})));
    add("Show", item.show_title);
    if(item.episode != null && item.episode !== ""){
      const episode = item.episode+(item.episode_end ? "–"+item.episode_end : "");
      add("Episode", Number(item.season) > 0 ? "Season "+item.season+", episode "+episode : episode);
    }else add("Episode", item.episode_number);
    add("Artist", item.artist || item.artist_name);
    add("Album", item.album || item.album_name);
    add("Year", item.year || item.release_year);
    add("Seasons", item.season_count || null);
    add("Episodes", item.episode_count);
    add("Albums", item.album_count);
    add("Songs", item.track_count);
    add("Items", item.item_count ?? item.count ?? item.child_count);
    add("Smart playlists", item.smart_count || null);
    if(Array.isArray(item.playlist_names) && item.playlist_names.length){
      const more = Number(item.count || 0)-item.playlist_names.length;
      add("Includes", item.playlist_names.join(", ")+(more > 0 ? " and "+more+" more" : ""));
    }
    const missing = Number(item.unknown_duration_count || 0);
    const total = lengthText(item.total_duration ?? (kind === "album" ? item.duration : null));
    add("Length", total && missing ? total+" ("+missing+" of unknown length not counted)" : total);
    const clock = value => {const seconds=Number(value);if(!Number.isFinite(seconds)) return value;return seconds > 0 ? Math.floor(seconds/60)+":"+String(Math.floor(seconds%60)).padStart(2,"0") : null;};
    if(kind !== "album") add("Duration", item.duration_text || (item.duration == null ? null : isVideo ? lengthText(item.duration) : clock(item.duration)));
    add("Track", item.track_number ?? item.track_no ?? item.track);
    // Disc 1 of a single-disc album is the default, so only show a disc that says something.
    const disc = item.disc_number ?? item.disc;
    add("Disc", disc != null && String(disc).split("/")[0].trim() !== "1" ? disc : null);
    const progress = itemProgress(item);
    const progressText = item.watch_progress_text || (progress != null ? Math.round(progress*100)+"%" : null);
    if(isVideo) add("Watched", progressText === "0%" ? "Not started" : progressText);
    else{
      const download = item.downloadProgress;
      add("Progress", progressText || (download && download.state === "active" && download.percent != null ? Math.round(download.percent)+"%" : null));
    }
    add("Task", wordText(item.task_state || item.task_status));
    add("Download", wordText(item.download_state || item.download_status));
    add("Status", wordText(item.status));
    add("Speed", typeof item.speed === "number" ? (item.speed > 0 ? sizeText(item.speed)+"/s" : null) : item.speed);
    const isSearchResult = kind === "libsearch_result";
    const searchSource = isSearchResult ? String(item.source || "").toLowerCase() : "";
    if(isSearchResult){
      // The row is named after the user or artist when there is one.
      add(searchSource === "soulseek" ? "Folder" : "Title", item.title);
      if(item.duration == null && !item.duration_text) add("Duration", item.length);
      add("Published", item.published);
      if(isVideo && Number(item.completion) > 0) add("Watched", Math.round(Number(item.completion))+"%");
      const formats = new Set((Array.isArray(item.files) ? item.files : []).map(file=>String(file && (file.quality || file.ext) || "").trim()).filter(Boolean));
      if(!item.quality) add("Formats", Array.from(formats).slice(0, 3).join(", "));
    }
    if(!isSearchResult || searchSource === "torrent"){
      add("Seeders", item.seeders);
      add("Leechers", item.leechers);
    }
    add("Quality", item.quality_label || item.quality);
    add("Size", sizeText(item.total_size ?? item.file_size ?? item.filesize ?? item.size));
    add("Codec", codecText(item.video_codec || item.codec || item.codec_name));
    if(item.video_codec) add("Audio codec", codecText(item.audio_codec));
    const sampleRate = Number(item.sample_rate ?? item.sampleRate);
    add("Sample rate", sampleRate > 0 ? (sampleRate/1000).toLocaleString()+" kHz" : null);
    // Stored in kb/s or in b/s. High resolution audio passes 9,000 kb/s, so only larger numbers are b/s.
    const bitrate = Number(item.bitrate ?? item.bit_rate);
    add("Bitrate", bitrate > 0 ? Math.round(bitrate >= 32000 ? bitrate/1000 : bitrate).toLocaleString()+" kb/s" : null);
    const bitDepth = Number(item.bit_depth ?? item.bitDepth);
    add("Bit depth", bitDepth > 0 ? bitDepth+" bit" : null);
    add("Resolution", item.resolution || item.video_resolution);
    const container = String(item.container || item.container_format || item.format || "");
    if(!container.includes(",")) add("Container", codecText(container));
    // In search results and tasks, zero files means the count is not known yet.
    const fileCount = item.file_count ?? item.files_count;
    add("Files", isSearchResult || kind === "libtask_entry" ? fileCount || null : fileCount);
    if(item.browser_friendly === false) add("Playback", "May need converting");
    const location = item.path || item.rel;
    if(location && kind !== "album" && (item.media || kind === "track")) add("Filename", String(location).split(/[\\/]/).pop());
    add("Genre", item.genre);
    add("Album artist", item.album_artist);
    if(kind === "playlist"){
      add("Type", item.smart ? "Smart playlist" : null);
      add("Folder", item.sub_label);
    }
    // "Library" says nothing: it is where every one of these rows comes from.
    if(String(item.source || "").toLowerCase() !== "library") add("Source", wordText(item.source_label || item.source));
    if(item.root && item.root.id !== "__all__") add("Folder", item.root.name);
    if(item.root && /^(root|folder_source)$/.test(kind)) add("Location", item.root.path);
    add("Provider", item.provider || item.service);
    add("Indexer", item.indexer);
    add("Category", item.category);
    add("Availability", item.availability ?? (item.available === false ? "Unavailable" : null));
    if(kind === "folder_sources") add("Folders", (stateFor()?.roots || []).length);
    const numeric = typeof global.numericSettingState === "function" ? global.numericSettingState(item, stateFor()?.sel) : null;
    add("Value", numeric ? numeric.value : item.setting_state ?? item.settingValue);
    if(numeric) add("Range", numeric.min+" – "+numeric.max);
    if(item.disabled) add("State", "Unavailable");
    if(!PANEL_COMPLETE_KINDS.has(kind)){
      // Whatever the row itself says that no line above covers, such as an error.
      const texts = (item.pills || []).map(value=>value && typeof value === "object" ? value.text : value);
      const rest = [];
      for(const part of [item.sub_label, ...texts].flatMap(value=>String(value ?? "").split(/\s+·\s+/))){
        const text = part.trim();
        const key = text.toLowerCase();
        if(!text || text === "✓" || text === "×" || key === "library" || seen.has(key)) continue;
        seen.add(key);
        rest.push(text);
      }
      if(rest.length) pairs.push(["", rest.join(" · "), "Details", false]);
    }
    if(current && !pairs.length) add("Description", current.description || current.label);
    const rank = group => {const i = PANEL_GROUP_ORDER.indexOf(group); return i < 0 ? PANEL_GROUP_ORDER.length : i;};
    pairs.sort((a, b)=>rank(a[2]) - rank(b[2]));
    return pairs.slice(0, PANEL_MAX_LINES);
  }

  function updatePanel(){
    const panel = buildPanel();
    if(!panel) return;
    const state = stateFor();
    const item = state && Array.isArray(state.items) ? state.items[state.sel] : null;
    const title = item && (item.label || item.title) || (state && state.current && state.current.label) || "Information";
    const entries = panelEntries(item,state && state.current);
    const signature = JSON.stringify([state && state.sel,title,entries]);
    if(panel.dataset.contentSignature === signature) return;
    panel.dataset.contentSignature = signature;
    const inner = panel.querySelector(".dpContextPanelInner");
    inner.replaceChildren();
    const heading = document.createElement("div");
    heading.className = "dpContextPanelHeading";
    setText(heading, title);
    inner.appendChild(heading);
    for(const [label, value, , isCurrent] of entries){
      const entry = document.createElement("div");
      entry.className = "dpContextEntry" + (isCurrent ? " isCurrent" : "");
      // A description reads as a sentence and needs no label.
      if(label && label !== "Description"){
        const labelEl = document.createElement("span");
        labelEl.className = "dpContextLabel";
        setText(labelEl, label);
        entry.appendChild(labelEl);
      }
      const valueEl = document.createElement("span");
      valueEl.className = "dpContextValue dpTabularNums";
      setText(valueEl, value);
      entry.appendChild(valueEl);
      inner.appendChild(entry);
    }
  }

  // Scroll the contextual panel from wheel gestures without exposing its
  // inner DOM node to the interaction controller.  The browser's native
  // finger scrolling remains available; this is only the explicit wheel
  // handoff after a right-edge pull crosses the centre.
  function scrollPanel(delta){
    const panel = contextPanel || buildPanel();
    const inner = panel && panel.querySelector ? panel.querySelector(".dpContextPanelInner") : null;
    if(!inner) return 0;
    const amount = Number(delta);
    if(!Number.isFinite(amount) || !amount) return Number(inner.scrollTop || 0);
    inner.scrollTop = Math.max(0, Number(inner.scrollTop || 0) + amount);
    return Number(inner.scrollTop || 0);
  }

  function decorateRow(row, item){
    if(!row || row.classList.contains("dpStandardRow")) return;
    if(row.classList.contains("ipodVirtualSpacer") || row.classList.contains("ipodPageAnchorSpacer") || row.classList.contains("ipodListEndSpacer")) return;
    row.classList.add("dpStandardRow");
    row.style.setProperty("--dp-row-index", row.dataset.index || "0");
    const texts = row.classList.contains("editing") ? [] : rowTexts(item);
    item = Object.assign({}, item.raw || {}, item.queueItem || {}, item);
    const icon = rowIcon(row, item || {});
    row.insertBefore(icon, row.firstChild);
    let labelWrap = row.querySelector(":scope > .ipodLabelWrap");
    if(!labelWrap){
      const label = row.querySelector(":scope > .ipodLabel, :scope > .libInlineInput, :scope > .ipodExpandedMain > .ipodLabel");
      if(label){
        labelWrap = document.createElement("span");
        labelWrap.className = "ipodLabelWrap dpRowText";
        // Expanded rows may keep their label in a nested main wrapper. Move
        // the text into the shared column without calling insertBefore on a
        // parent that does not own the node.
        if(label.parentNode === row) row.insertBefore(labelWrap, label);
        else row.insertBefore(labelWrap, row.firstChild || null);
        labelWrap.appendChild(label);
      }
    }
    if(labelWrap){
      labelWrap.classList.add("dpRowText");
      const primary = labelWrap.querySelector(":scope > .ipodLabel, :scope > .libInlineInput");
      if(primary) primary.classList.add("dpRowPrimary");
      let secondary = labelWrap.querySelector(":scope > .ipodSubLabel");
      if(!secondary){
        secondary = document.createElement("span");
        secondary.className = "ipodSubLabel dpRowSecondary hScrollText";
        setText(secondary, secondaryText(item || {}, texts));
        labelWrap.appendChild(secondary);
      }else{
        secondary.classList.add("dpRowSecondary");
      }
      const numericInput = row.querySelector(".rangeValueInput");
      if(numericInput){
        numericInput.classList.add("dpRowSecondary");
        secondary.replaceWith(numericInput);
        labelWrap.classList.add("dpRowEditing");
      }
    }
    // Move the complete foreground with the selection spring. Keeping layout
    // on the row and motion on this wrapper avoids individual line clipping.
    const content = document.createElement("span");
    content.className = "dpRowContent";
    while(row.firstChild) content.appendChild(row.firstChild);
    row.appendChild(content);
    row.setAttribute("data-row-system", "standard");
  }

  let observer = null;
  const controlKinds = new Set(["smart_playlist_rules_text", "setup_text_input", "settings_text_input"]);
  function decorateList(list, state){
    if(!list) return;
    list.dataset.rowSystem = "standard";
    const items = state && Array.isArray(state.items) ? state.items : [];
    list.querySelectorAll(":scope > .ipodItem").forEach(row=>{
      const item = items[Number(row.dataset.index)] || {};
      // Text editors are dedicated controls rather than standard navigation
      // rows; retaining their natural height avoids clipping input surfaces.
      if(!controlKinds.has(String(item.kind || ""))) decorateRow(row, item);
    });
    buildPanel();
    updatePanel();
    if(!observer){
      observer = new MutationObserver((records)=>{
        let selectionChanged = false;
        for(const record of records){
          if(record.type === "attributes" && record.attributeName === "class") selectionChanged = true;
        }
        if(selectionChanged) updatePanel();
      });
      observer.observe(list, {subtree:true, attributes:true, attributeFilter:["class"]});
    }
  }

  function applyPanelProgress(){
    panelFrame = 0;
    const progress = panelProgressValue;
    const content = screenContent || document.querySelector(".ipodScreenContent");
    if(content){
      screenContent = content;
      content.style.setProperty("--dp-panel-progress", progress.toFixed(4));
    }
    const panel = contextPanel || buildPanel();
    if(panel){
      panel.setAttribute("aria-hidden", progress < 0.01 ? "true" : "false");
      panel.classList.toggle("isOpen", progress > 0.01);
    }
  }

  function setPanelProgress(value, options){
    panelProgressValue = clamp(value, 0, 1);
    const opts = options || {};
    const content = screenContent || document.querySelector(".ipodScreenContent");
    if(content){
      screenContent = content;
      content.classList.toggle("dpPanelInteractive", !!opts.immediate);
    }
    if(!panelFrame){
      panelFrame = (global.requestAnimationFrame || ((fn)=>global.setTimeout(fn, 16)))(applyPanelProgress);
    }
    geometryUntil = global.performance.now() + (opts.immediate ? 20 : 320);
    if(!geometryFrame) geometryFrame = global.requestAnimationFrame(followPanelGeometry);
    return panelProgressValue;
  }

  function setPanelOpen(open, options){
    const content = screenContent || document.querySelector(".ipodScreenContent");
    if(content) content.classList.remove("dpPanelInteractive");
    return setPanelProgress(open ? 1 : 0, Object.assign({}, options || {}, {immediate:false}));
  }

  function isPanelOpen(){
    return panelProgressValue > 0.5;
  }

  root.rowSystem = {
    SAFE_ZONE,
    rowTexts,
    createRing,
    createSelectedState,
    decorateList,
    updateIcon:updateIcon, secondaryText,
    updatePanel,
    setPanelProgress,
    setPanelOpen,
    scrollPanel,
    isPanelOpen,
    getPanelSafeZone: ()=>SAFE_ZONE
  };
  root.rowSystem.model = {itemNumber,itemProgress,itemQuality,itemDescription,itemSymbol,panelEntries};
  if(typeof module !== "undefined" && module.exports) module.exports = root.rowSystem;
  if(global.addEventListener) global.addEventListener("resize", ()=>{ if(isPanelOpen()) updatePanel(); }, {passive:true});
})(typeof window !== "undefined" ? window : globalThis);
