  function identifierText(value){
    return value === null || typeof value === "undefined" ? "" : String(value);
  }

  function firstIdentifierText(){
    for(let i = 0; i < arguments.length; i += 1){
      const value = arguments[i];
      if(value !== null && typeof value !== "undefined" && String(value) !== ""){
        return String(value);
      }
    }
    return "";
  }

  function libStandardizePreviewFilesForTorrent(preview){
    const out = [];
    const files = Array.isArray(preview && preview.files) ? preview.files : [];
    for(const ff of files){
      const name = String(ff.path || ff.name || "");
      const guess = libGuessFromName(name);
      const bitDepth = Number(guess.bitDepth || 0);
      const sampleRate = Number(guess.sampleRate || 0);
      const quality = [];
      if(bitDepth) quality.push(String(bitDepth) + " bit");
      if(sampleRate) quality.push(String(Math.round(Number(sampleRate)/100)/10) + " kHz");
      out.push({
        name: name,
        title: name,
        ext: guess.ext || "",
        quality: quality.join(" "),
        bitrate: "",
        size: Number(ff.bytes || 0),
        file_id: identifierText(ff.id),
        bit_depth: bitDepth,
        sample_rate: sampleRate,
        source: "torrent",
        provider: String((preview && preview.provider) || ""),
        debrid_task_id: String((preview && preview.debrid_task_id) || ""),
        selectable: true
      });
    }
    return out;
  }

  function libBuildGenericResultItems(result){
    const view = state.current;
    const src = String((result && result.source) || "").toLowerCase();
    const prev = view._searchResult || null;
    let selected = new Map();
    if(prev && prev.result_id === String(result.result_id || "") && prev.selected instanceof Map){
      selected = prev.selected;
    }
    view._searchResult = {
      result_id: String(result.result_id || ""),
      result: result || {},
      source: src,
      selected: selected,
      downloadQueued: !!(prev && prev.downloadQueued),
      filter: ((state.libSearch && state.libSearch.filter) ? state.libSearch.filter : ""),
      loadingBrowse: (prev && prev.loadingBrowse) ? true : false
    };

    const build = ()=>{
      const target = view._searchResult;
      const rr = target.result || {};
      const f = libParseFilter(target.filter || "");
      const items = [];
      const files = Array.isArray(rr.files) ? rr.files : [];
      const selCount = target.selected.size;
      const statusMsg = String(view._fileStatus || "");
      const statusTone = String(view._fileStatusTone || "");
      const streamPills = [];
      const downloadPills = [];
      if(selCount){
        const countPill = {text: String(selCount), tone: ""};
        streamPills.push(countPill);
        downloadPills.push({text: String(selCount), tone: ""});
      }
      if(target.downloadQueued){
        downloadPills.push({text: "Queued", tone: "warn"});
      }
      const streamMsg = statusMsg.toLowerCase();
      if(streamMsg && rr.stream_available && (streamMsg.includes("stream") || streamMsg.includes("prepare"))){
        streamPills.push({text: statusMsg, tone: statusTone || ""});
      }
      if(rr.browse_available){
        items.push({kind:"libsearch_file_action", label:(src === "youtube" ? "Browse channel" : "Browse share"), action:"result_browse", badge: target.loadingBrowse ? "Loading" : ""});
      }
      if(rr.stream_available){
        items.push({kind:"libsearch_file_action", label:"Stream selected", action:"result_stream", pills: streamPills});
      }
      if(rr.download_available !== false){
        items.push({kind:"libsearch_file_action", label:"Download selected", action:"result_download", pills: downloadPills});
      }
      items.push({kind:"libsearch_file_action", label:"Select all", action:"result_selectall"});
      items.push({kind:"libsearch_file_action", label:"Clear selection", action:"result_clear"});

      let visibleFileCount = 0;
      for(const ff of files){
        const name = String(ff.name || ff.title || ff.label || "");
        // Soulseek search files carry the share path as path/provider_data.remote_path;
        // without it the enqueue request has no files and the server answers 400.
        const remotePath = String(ff.remote_path || (ff.provider_data && ff.provider_data.remote_path) || (src === "soulseek" ? (ff.path || "") : "") || "");
        const ext = String(ff.ext || "").toLowerCase();
        const bd = Number(ff.bit_depth || 0);
        const sr = Number(ff.sample_rate || 0);
        const fileSource = String(ff.source || src || "").toLowerCase();
        const searchText = [fileSource, name, ext, String(ff.quality || ""), String(ff.bitrate || "")].join(" ").toLowerCase();
        if(f.source && fileSource && fileSource !== f.source) continue;
        if(f.rest.length && !libTextHasAllTokens(searchText, f.rest)) continue;
        if(f.exts.size && (!ext || !f.exts.has(ext))) continue;
        if(f.bitDepth && (!bd || bd !== f.bitDepth)) continue;
        if(f.sampleRate && (!sr || sr !== f.sampleRate)) continue;
        visibleFileCount += 1;
        const key = src === "torrent" ? ("file:" + firstIdentifierText(ff.file_id, name)) : (src === "youtube" ? ("quality:" + firstIdentifierText(ff.file_id, name)) : (src === "library" ? ("library:" + String(ff.root_id || rr.root_id || "") + ":" + String(ff.rel || "")) : (String(remotePath || name))));
        const dlState = normalizeSlskDownloadState(String(ff.download_state || ""));
        const pills = [];
        // yt-dlp keeps "youtube" as its internal source for format handling,
        // while source_label carries the actual site name (for example, TikTok).
        const fileSourceLabel = String(ff.source_label || rr.source_label || fileSource || src || "");
        if(fileSourceLabel) pills.push({text:fileSourceLabel});
        if(ext) pills.push(ext);
        if(ff.quality) pills.push(String(ff.quality));
        if(ff.bitrate) pills.push(String(ff.bitrate));
        if(Number(ff.size || 0) > 0) pills.push(humanBytes(Number(ff.size || 0)));
        if(dlState) pills.push({text: slskDownloadLabel(dlState), tone: slskDownloadTone(dlState)});
        items.push({
          kind:"libsearch_file",
          label:name,
          source:src,
          selectable: !dlState,
          selected: !dlState && target.selected.has(key),
          pills:pills,
          remote_path: remotePath,
          file_id: identifierText(ff.file_id),
          size: Number(ff.size || 0),
          root_id: String(ff.root_id || rr.root_id || ""),
          rel: String(ff.rel || ""),
          media: String(ff.media || rr.media || ""),
          ext: ext,
           quality: String(ff.quality || ""),
           quality_target: String(ff.quality_target || ""),
           audio_extract: !!ff.audio_extract,
           duration: Number(ff.duration || 0),
           bitrate: String(ff.bitrate || ""),
          source_url: String(ff.source_url || rr.source_url || rr.original_url || rr.canonical_url || rr.url || ""),
          source: fileSource || src,
          onToggle: ()=>{
            if(dlState) return;
            if(target.selected.has(key)) target.selected.delete(key);
            else target.selected.set(key, {key:key, remote_path:remotePath, file_id:identifierText(ff.file_id), size:Number(ff.size || 0), name:name, label:name, source:String(ff.source || src || ""), ext:String(ff.ext || ""), quality:String(ff.quality || ""), quality_target:String(ff.quality_target || ""), audio_extract:!!ff.audio_extract, duration:Number(ff.duration || 0), bitrate:String(ff.bitrate || ""), media:String(ff.media || rr.media || ""), root_id:String(ff.root_id || rr.root_id || ""), rel:String(ff.rel || ""), source_url:String(ff.source_url || rr.source_url || rr.original_url || rr.canonical_url || rr.url || ""), url:String((target.result && (target.result.url || target.result.original_url || target.result.canonical_url)) || "")});
          }
        });
      }
      if(files.length && !visibleFileCount){
        items.push({kind:"info", label:"No files match the current filter"});
      }else if(!files.length){
        items.push({kind:"info", label:"No files available"});
      }
      return items;
    };
    view._searchResult.buildItems = build;
    return build();
  }

  function libBuildStreamQueue(items){
    return (Array.isArray(items) ? items : []).map(it=>({
      kind:"file",
      media:String(it.media || ""),
      root:{id:String(it.root_id || "")},
      rel:String(it.rel || ""),
      label:String(it.label || it.title || ""),
      streamed:!!it.streamed,
      source:String(it.source || ""),
      ext:String(it.ext || ""),
      quality:String(it.quality || ""),
      quality_target:String(it.quality_target || ""),
      audio_extract:!!it.audio_extract,
      duration:Number(it.duration || 0)
    })).filter(it=>it.root.id && it.rel && (it.media === "audio" || it.media === "video"));
  }

  async function startSearchStreamQueue(queue, index){
    const pl = libBuildStreamQueue(queue);
    if(!pl.length) throw new Error("No streamable items");
    const idx = Math.max(0, Math.min(pl.length - 1, Number(index || 0)));
    const first = pl[idx];
    const canonical = window.DebriPod && DebriPod.playbackQueue;
    if(canonical) canonical.replaceFromPlayableList(pl, first);
    if(first.media === "video"){
      await startVideoFromItem(first, false, 0);
      openNowPlayingExplicit();
    }else{
      await startAudioFromItem(first, pl, idx, true, 0);
    }
  }

  function isSearchStreamActive(){
    try{
      return !!(state.now && state.now.rootId === "__search_stream__" && Array.isArray(state.streamQueue) && state.streamQueue.length);
    }catch(e){
      return false;
    }
  }

  async function playStreamQueueIndex(i, forceShow){
    const q = Array.isArray(state.streamQueue) ? state.streamQueue : [];
    if(i < 0 || i >= q.length) return;
    const item = q[i];
    const canonical = window.DebriPod && DebriPod.playbackQueue;
    if(canonical) canonical.setCurrent(canonical.state.items[i] && canonical.state.items[i].queue_id);
    if(item.media === "video"){
      await startVideoFromItem(item, (typeof forceShow === "boolean" ? forceShow : true), 0);
    }else{
      await startAudioFromItem(item, q, i, (typeof forceShow === "boolean" ? forceShow : true), 0);
    }
  }

  async function openSearchResultDetail(result, push){
    const item = result && result.raw ? result : {
      source:String((result && result.source) || ""),
      raw:result || {}
    };
    const canonical = Object.assign({}, item.raw || {});
    const providerData = Object.assign({}, canonical.provider_data || {});
    const source = String(canonical.source || item.source || "").toLowerCase();
    const kind = String(canonical.kind || "").toLowerCase();
    if(source === "library" && canonical.browse_available){
      const nav = providerData.navigation || {};
      const root = {id:String(providerData.root_id || nav.root_id || ""),name:"Library",mode:"metadata"};
      if(nav.view === "folder") return await viewFolder(root,String(nav.rel || providerData.rel || ""),canonical.title || "Folder",push !== false);
      if(nav.view === "artist") return await viewMetaList(root,"albums",String(nav.artist || providerData.entity_key || ""),canonical.title || "Artist",push !== false);
      if(nav.view === "album") return await viewMetaList(root,"tracks",JSON.stringify({artist:String(nav.artist || canonical.artist || ""),album:String(nav.album || canonical.album || canonical.title || "")}),canonical.title || "Album",push !== false);
      if(nav.view === "playlist") return await viewMetaList(root,"playlist_tracks",String(nav.playlist || providerData.rel || ""),canonical.title || "Playlist",push !== false);
      if(nav.view === "show") return await viewMetaList(root,"show_seasons",String(nav.show || providerData.entity_key || ""),canonical.title || "Show",push !== false);
      if(nav.view === "season") return await viewMetaList(root,"show_episodes",JSON.stringify({show_key:String(nav.show || ""),season:Number(nav.season || 0)}),canonical.title || "Season",push !== false);
    }
    if(source === "youtube" && ["album","music_playlist","podcast","playlist","artist","channel"].includes(kind)){
      return await viewYtdlpResultDirectory(canonical,push !== false);
    }
    showNowPlaying(false);
    await setView({
      kind:"libsearch_result_detail",
      label:"Files",
      source:String(item.source || ""),
      load: async function(){
        const raw = Object.assign({}, canonical);
        raw.source = source;
        raw.url = String(raw.url || raw.source_url || raw.original_url || raw.canonical_url || providerData.permalink_url || "");
        raw.user = String(providerData.user || raw.artist || "");
        raw.directory = String(providerData.directory || raw.subtitle || "");
        raw.root_id = String(providerData.root_id || "");
        raw.rel = String(providerData.rel || "");
        raw.magnet = String(providerData.magnet || "");
        raw.provider = String(providerData.provider || "");
        raw.debrid_task_id = String(providerData.debrid_task_id || "");
        raw.source_urls = Array.isArray(providerData.source_urls) ? providerData.source_urls.slice() : [];
        raw.files = Array.isArray(raw.files) ? raw.files.map(function(file){
          const fileData=file.provider_data||{};
          return Object.assign({},file,{root_id:String(fileData.root_id||providerData.root_id||""),rel:String(fileData.rel||file.rel||file.path||"")});
        }) : [];
        resetList([{kind:"loading", label:"Loading files", loading:true}]);
        libSetFileStatus("", "");
        try{
          if(source === "torrent" && !raw.files_loaded){
            if(!raw.magnet){
              const indexerIds = Array.isArray(providerData.indexer_ids) ? providerData.indexer_ids : [];
              let resolveError = "Torrent source did not provide a magnet";
              for(let index=0; index<indexerIds.length && !raw.magnet; index++){
                const resolved = await apiPost("/api/torrent-search/resolve", {
                  source_id:indexerIds[index],
                  source_record_id:String(providerData.source_record_id||""),
                  title:raw.title||"",
                  infohash:String(providerData.infohash||""),
                  magnet:String(providerData.magnet||""),
                  torrent_url:String(providerData.torrent_url||""),
                  extra:Object.assign({},providerData.extra||{})
                });
                const resolvedJson = (resolved && resolved.json) ? resolved.json : {};
                if(resolved && resolved.ok && resolvedJson.ok && resolvedJson.magnet) raw.magnet=String(resolvedJson.magnet);
                else if(resolvedJson.error) resolveError=String(resolvedJson.error);
              }
              if(!raw.magnet) throw new Error(resolveError);
            }
            const res = await apiPost("/api/debrid/preview_files", {magnet: raw.magnet || ""});
            const js = (res && res.json) ? res.json : {};
            if(!res || !res.ok || !js.ok){
              throw new Error((js && js.error) ? js.error : "Failed to load files");
            }
            raw.preview = js;
            raw.provider = js.provider || "";
            raw.provider_label = js.provider_label || "";
            raw.debrid_task_id = js.debrid_task_id || "";
            raw.files = libStandardizePreviewFilesForTorrent(js);
            raw.file_count = raw.files.length;
            raw.files_loaded = true;
          }else if(source === "youtube" && !raw.files_loaded){
            const js = await apiGet("/api/ytdlp/files?url=" + encodeURIComponent(raw.url || ""));
            if(!js || !js.ok){
              throw new Error((js && js.error) ? js.error : "Failed to load media formats");
            }
            raw.files = Array.isArray(js.files) ? js.files : [];
            raw.file_count = Number(js.file_count || raw.files.length || 0);
            raw.size = Number(js.size || 0);
            raw.files_loaded = true;
          }
          resetList(libBuildGenericResultItems(raw));
        }catch(e){
          libSetFileStatus("Error", "warn");
          resetList([{kind:"info", label:"Failed to load files"}]);
          reportUiStatus(String(e && e.message ? e.message : e), "warn");
        }
      }
    }, push !== false);
  }


  function ytdlpCollectionSelection(entry, quality){
    const url=String(entry.webpage_url||entry.canonical_url||entry.url||"");
    const name=String(entry.title||entry.name||"Item");
    const audioOnly=entry.media==="audio"||entry.vcodec==="none"||/^(mp3|m4a|aac|flac|wav|ogg|opus)$/i.test(entry.ext||"");
    if(audioOnly)quality="audio";
    return {file_id:"item:"+url,source:"youtube",source_url:url,url,name,label:name,title:name,
      quality_target:quality,quality:quality==="audio"?"Audio Only":quality,
      media:quality==="audio"?"audio":"video",ext:quality==="audio"?"m4a":"mp4",audio_extract:quality==="audio",duration:Number(entry.duration||0)};
  }

  async function viewYtdlpCollectionPage(target,page,push){
    await setView({kind:"libsearch_result_detail",label:page==="items"?"Select items":page==="quality"?"Selected quality":target.result.title||"Items",
      source:"youtube",_searchResult:target,_ytdlpPage:page,
      load:async function(){resetList(target.buildItems());}},push);
  }

  async function viewYtdlpResultDirectory(result,push){
    showNowPlaying(false);
    const target={source:"youtube",result:Object.assign({},result,{stream_available:true}),selected:new Map(),entries:[],quality:"best",downloadQueued:false};
    const action=(label,action,badge)=>({kind:"libsearch_file_action",label,action,badge:badge||""});
    target.buildItems=()=>{
      const page=state.current&&state.current._ytdlpPage;
      if(page==="quality")return ["best","2160p","1440p","1080p","720p","480p","360p","audio"].map(quality=>({
        kind:"libsearch_file",label:quality==="audio"?"Audio Only":quality==="best"?"Best available":quality,selectable:true,selected:target.quality===quality,
        onToggle:()=>{target.quality=quality;for(const [key,item] of target.selected)target.selected.set(key,ytdlpCollectionSelection(target.entries.find(entry=>String(entry.webpage_url||entry.canonical_url||entry.url||"")===key)||item,quality));target.downloadQueued=false;}
      }));
      if(page==="items")return [action("Select all","collection_all"),action("Clear selection","collection_clear"),...target.entries.map(entry=>{
        const item=ytdlpCollectionSelection(entry,target.quality),key=item.source_url;
        return Object.assign({},item,{kind:"libsearch_file",selectable:true,selected:target.selected.has(key),onToggle:()=>{if(target.selected.has(key))target.selected.delete(key);else target.selected.set(key,item);target.downloadQueued=false;}});
      })];
      return [action("Select items","collection_items",String(target.selected.size)+" / "+target.entries.length),
        action("Selected quality","collection_quality",target.quality==="audio"?"Audio Only":target.quality==="best"?"Best available":target.quality),
        action("Stream selected","result_stream",String(target.selected.size)),action("Download selected","result_download",target.downloadQueued?"Queued":String(target.selected.size))];
    };
    await setView({kind:"libsearch_result_detail",label:result.title||"Items",source:"youtube",_searchResult:target,_ytdlpPage:"menu",load:async function(){
      if(target.loaded){resetList(target.buildItems());return;}
      resetList([{kind:"loading",label:"Loading items",loading:true}]);
      try{
        const js=Array.isArray(result.entries)&&result.entries.length?{ok:true,entries:result.entries}:await apiGet("/api/ytdlp/directory?url="+encodeURIComponent(result.canonical_url||result.url||((result.provider_data||{}).permalink_url)||""));
        if(!js||!js.ok)throw new Error((js&&js.error)||"Failed to load directory");
        target.entries=(js.entries||[]).filter(entry=>entry.webpage_url||entry.url).map(entry=>Object.assign({},entry,{media:entry.media||(["album","music_playlist","podcast"].includes(result.kind)?"audio":"")}));target.loaded=true;
        resetList(target.entries.length?target.buildItems():[{kind:"info",label:"No items found"}]);
      }catch(error){resetList([{kind:"info",label:"Failed to load items"}]);reportUiStatus(String(error&&error.message?error.message:error),"warn");}
    }},push);
  }

  function normalizeSlskDownloadState(v){
    const s = String(v || "").trim().toLowerCase();
    if(!s) return "";
    if(s === "canceled") return "aborted";
    if(s === "requesting" || s === "connecting") return "initializing";
    return s;
  }

  function slskDownloadTone(v){
    const s = normalizeSlskDownloadState(v);
    if(s === "complete") return "ok";
    if(s === "failed" || s === "incomplete" || s === "aborted" || s === "paused") return "warn";
    return "";
  }

  function slskDownloadLabel(v){
    const s = normalizeSlskDownloadState(v);
    return s ? s.toUpperCase() : "";
  }

  function libBuildFileItemsFromSlsk(user, directory, files){
    const view = state.current;
    const prev = view._slsk || null;
    const prevSel = (prev && prev.selected instanceof Map) ? prev.selected : new Map();
    view._slsk = {user: user, directory: directory, files: files || [], selected: prevSel, downloadQueued: !!(prev && prev.downloadQueued), filter: ((state.libSearch && state.libSearch.filter) ? state.libSearch.filter : ""), loadingBrowse: (prev && prev.loadingBrowse) ? true : false};

    const build = ()=>{
      const f = libParseFilter(view._slsk.filter || "");
      const items = [];
      const selCount = view._slsk.selected.size;
      const statusMsg = String(view._fileStatus || "");
      const downloadPills = [];
      if(selCount) downloadPills.push({text: String(selCount)});
      if(view._slsk.downloadQueued) downloadPills.push({text:"Queued", tone:"warn"});

      if(statusMsg) items.push({kind:"info", label: statusMsg});
      items.push({kind:"libsearch_file_action", label:"Browse user share", action:"slsk_browse_user", badge: view._slsk.loadingBrowse ? "Loading user shares" : ""});
      items.push({kind:"libsearch_file_action", label:"Download selected", action:"slsk_download", pills: downloadPills});
      items.push({kind:"libsearch_file_action", label:"Select all", action:"slsk_selectall"});
      items.push({kind:"libsearch_file_action", label:"Clear selection", action:"slsk_clear"});

      for(const ff of (view._slsk.files || [])){
        const name = ff.name || ff.remote_path || "";
        const fileSource = String(ff.source || "soulseek").toLowerCase();
        const ft = (fileSource + " " + name + " " + (ff.codec||"") + " " + (ff.kind||"") ).toLowerCase();
        const ext = String(ff.ext || "").toLowerCase();
        const bd = Number(ff.bit_depth || 0);
        const sr = Number(ff.sample_rate || 0);
        if(f.source && fileSource !== f.source) continue;
        if(f.rest.length && !libTextHasAllTokens(ft, f.rest)) continue;
        if(f.exts.size && (!ext || !f.exts.has(ext))) continue;
        if(f.bitDepth && (!bd || bd !== f.bitDepth)) continue;
        if(f.sampleRate && (!sr || sr !== f.sampleRate)) continue;

        const remote = ff.remote_path || "";
        const size = Number(ff.size || 0);
        const selInfo = view._slsk.selected.get(remote);
        const dlState = normalizeSlskDownloadState((selInfo && selInfo.download_state) || ff.download_state || "");
        const pills = [];
        if(fileSource) pills.push({text:fileSource});
        if(ext) pills.push(ext);
        if(bd) pills.push(String(bd) + " bit");
        if(sr) pills.push(String(Math.round(sr/100)/10) + " kHz");
        if(ff.bitrate) pills.push(String(ff.bitrate) + " kbps");
        if(size) pills.push(humanBytes(size));
        if(ff.codec) pills.push(String(ff.codec));
        if(dlState) pills.push({text: slskDownloadLabel(dlState), tone: slskDownloadTone(dlState)});
        items.push({
          kind:"libsearch_file",
          label:name,
          source:"soulseek",
          remote_path:remote,
          size:size,
          selectable:!dlState,
          selected:!dlState && view._slsk.selected.has(remote),
          pills:pills,
          onToggle: ()=>{
            if(dlState) return;
            if(view._slsk.selected.has(remote)) view._slsk.selected.delete(remote);
            else view._slsk.selected.set(remote, {remote_path: remote, size: size});
          }
        });
      }
      return items;
    };
    view._slsk.buildItems = build;
    return build();
  }

  function slskBrowseParentPath(path){
    const parts = String(path || "").split("\\").filter(Boolean);
    if(parts.length <= 1) return "";
    return parts.slice(0, -1).join("\\");
  }

  function libBuildBrowseItemsFromSlsk(user, allDirs, currentDir, selectedPath){
    const view = state.current;
    const prev = view._slskbrowse || null;
    const prevSel = (prev && prev.selected instanceof Map) ? prev.selected : new Map();
    view._slskbrowse = {
      user: user || "",
      dirs: Array.isArray(allDirs) ? allDirs : [],
      current_dir: String(currentDir || ""),
      selected_path: String(selectedPath || ""),
      selected: prevSel,
      downloadQueued: !!(prev && prev.downloadQueued),
      filter: ((state.libSearch && state.libSearch.filter) ? state.libSearch.filter : "")
    };

    const build = ()=>{
      const f = libParseFilter(view._slskbrowse.filter || "");
      const items = [];
      const cur = String(view._slskbrowse.current_dir || "");
      const dirs = Array.isArray(view._slskbrowse.dirs) ? view._slskbrowse.dirs : [];
      const curPrefix = cur ? (cur + "\\") : "";
      let curEntry = null;
      const childMap = new Map();

      for(const d of dirs){
        const dp = String((d && d.directory) || "");
        if(dp === cur){
          curEntry = d;
        }
        if(cur){
          if(!dp || dp === cur) continue;
          if(!dp.startsWith(curPrefix)) continue;
        }else if(!dp){
          continue;
        }
        const rest = cur ? dp.slice(curPrefix.length) : dp;
        if(!rest) continue;
        const parts = rest.split("\\").filter(Boolean);
        if(!parts.length) continue;
        const childName = parts[0];
        const childPath = cur ? (cur + "\\" + childName) : childName;
        let agg = childMap.get(childPath);
        if(!agg){
          agg = {name: childName, path: childPath, fileCount: 0, totalSize: 0};
          childMap.set(childPath, agg);
        }
        agg.fileCount += Number((d && d.total_files) || ((d && d.files) ? d.files.length : 0) || 0);
        agg.totalSize += Number((d && d.total_size) || 0);
      }

      const files = (curEntry && Array.isArray(curEntry.files)) ? curEntry.files : [];
      const selCount = view._slskbrowse.selected.size;
      const statusMsg = String(view._fileStatus || "");
      const downloadPills = [];
      if(selCount) downloadPills.push({text: String(selCount)});
      if(view._slskbrowse.downloadQueued) downloadPills.push({text:"Queued", tone:"warn"});

      if(statusMsg) items.push({kind:"info", label: statusMsg});
      if(cur){
        items.push({kind:"libsearch_file_action", label:"..", action:"slsk_browse_up"});
      }
      if(files.length){
        items.push({kind:"libsearch_file_action", label:"Download selected", action:"slsk_download", pills: downloadPills});
        items.push({kind:"libsearch_file_action", label:"Select all", action:"slsk_selectall"});
        items.push({kind:"libsearch_file_action", label:"Clear selection", action:"slsk_clear"});
      }

      const childDirs = Array.from(childMap.values()).sort((a,b)=> String(a.name || "").localeCompare(String(b.name || "")));
      for(const d of childDirs){
        const ft = (String(d.name || "") + " " + String(d.path || "")).toLowerCase();
        if(f.rest.length && !libTextHasAllTokens(ft, f.rest)) continue;
        const pills = [];
        if(d.fileCount) pills.push(String(d.fileCount) + " files");
        if(d.totalSize) pills.push(humanBytes(d.totalSize));
        items.push({
          kind:"slsk_browse_dir",
          label:String(d.name || "") || "(dir)",
          browse_path:String(d.path || ""),
          pills:pills
        });
      }

      for(const ff of files){
        const name = ff.name || ff.remote_path || "";
        const fileSource = String(ff.source || "soulseek").toLowerCase();
        const ft = (fileSource + " " + name + " " + (ff.codec||"") + " " + (ff.kind||"") ).toLowerCase();
        const ext = String(ff.ext || "").toLowerCase();
        const bd = Number(ff.bit_depth || 0);
        const sr = Number(ff.sample_rate || 0);
        if(f.source && fileSource !== f.source) continue;
        if(f.rest.length && !libTextHasAllTokens(ft, f.rest)) continue;
        if(f.exts.size && (!ext || !f.exts.has(ext))) continue;
        if(f.bitDepth && (!bd || bd !== f.bitDepth)) continue;
        if(f.sampleRate && (!sr || sr !== f.sampleRate)) continue;

        const remote = ff.remote_path || "";
        const size = Number(ff.size || 0);
        const selInfo = view._slskbrowse.selected.get(remote);
        const dlState = normalizeSlskDownloadState((selInfo && selInfo.download_state) || ff.download_state || "");
        const pills = [];
        if(ext) pills.push(ext);
        if(bd) pills.push(String(bd) + " bit");
        if(sr) pills.push(String(Math.round(sr/100)/10) + " kHz");
        if(ff.bitrate) pills.push(String(ff.bitrate) + " kbps");
        if(size) pills.push(humanBytes(size));
        if(ff.codec) pills.push(String(ff.codec));
        if(dlState) pills.push({text: slskDownloadLabel(dlState), tone: slskDownloadTone(dlState)});
        items.push({
          kind:"libsearch_file",
          label:name,
          source:"soulseek",
          remote_path:remote,
          size:size,
          selectable:!dlState,
          selected:!dlState && view._slskbrowse.selected.has(remote),
          pills:pills,
          onToggle: ()=>{
            if(dlState) return;
            if(view._slskbrowse.selected.has(remote)) view._slskbrowse.selected.delete(remote);
            else view._slskbrowse.selected.set(remote, {remote_path: remote, size: size});
          }
        });
      }

      return items;
    };

    view._slskbrowse.buildItems = build;
    return build();
  }

  async function viewLibSearchSlskBrowse(push, user, selectedDir){
    showNowPlaying(false);
    await setView({
      kind:"libsearch_files",
      label:"Browse",
      source:"soulseek",
      load: async function(){
        const browseUser = user || "";
        const wantedDir = String(selectedDir || "");
        resetList([{kind:"loading", label:"Loading user shares", loading:true}]);
        libSetFileStatus("Loading shares", "");
        try{
          const js = await apiGet("/api/soulseek/browse_user?user=" + encodeURIComponent(browseUser) + "&selected_dir=" + encodeURIComponent(wantedDir));
          if(!js || !js.ok){
            throw new Error((js && js.error) ? js.error : "Failed to load user shares");
          }
          const selectedPath = String(js.selected_dir || wantedDir || "");
          const currentDir = selectedPath ? slskBrowseParentPath(selectedPath) : "";
          libSetFileStatus("", "");
          const built = libBuildBrowseItemsFromSlsk(browseUser, js.dirs || [], currentDir, selectedPath);
          resetList(built);
          if(selectedPath){
            const idx = (state.items || []).findIndex(x=>x && x.kind === "slsk_browse_dir" && String(x.browse_path || "") === selectedPath);
            if(idx >= 0){
              state.sel = idx;
              renderList();
            }
          }
        }catch(e){
          libSetFileStatus("Error", "warn");
          resetList([{kind:"info", label:"Failed to load user shares"}]);
          reportUiStatus(String(e && e.message ? e.message : e), "warn");
        }
      }
    }, push);
  }

  async function viewLibSearchYouTubeChannel(push, item){
    showNowPlaying(false);
    await setView({
      kind:"libsearch_result_list",
      label:"Channel",
      source:"youtube",
      load: async function(){
        resetList([{kind:"loading", label:"Loading channel", loading:true}]);
        try{
          const js = await apiGet("/api/youtube/channel?channel_id=" + encodeURIComponent(item.channel_id || ""));
          if(!js || !js.ok){
            throw new Error((js && js.error) ? js.error : "Failed to load channel videos");
          }
          const vids = Array.isArray(js.results) ? js.results : [];
          const items2 = [];
          for(const r of vids){
            const pills = [{text:"YouTube"}];
            if(Number(r.file_count || 0) > 0) pills.push({text:String(r.file_count) + " files"});
            if(Number(r.size || 0) > 0) pills.push({text:humanBytes(Number(r.size || 0))});
            if(r.published) pills.push({text:String(r.published)});
            items2.push({kind:"libsearch_result", label:r.user || r.title || "Video", label_html:'<span class="artistStrong">' + escapeHtml(String(r.user || r.title || "Video")) + '</span>', sub_label:String(r.title || ""), source:"youtube", result_id:r.result_id || "", raw:r, pills:pills});
          }
          if(!items2.length) items2.push({kind:"info", label:"No channel videos found"});
          resetList(items2);
        }catch(e){
          resetList([{kind:"info", label:"Failed to load channel videos"}]);
          reportUiStatus(String(e && e.message ? e.message : e), "warn");
        }
      }
    }, push);
  }

  // Per-source page for the search results: one header per source with its
  // count, an error row when the source failed, and its results.
  function viewLibSearchResultGroupItems(){
    const ls = state.libSearch || {};
    const groups = DebriPod.searchResultGroups(ls.providerStatus, ls.allResults, ls.running);
    const items = [];
    for(const g of groups){
      items.push({kind:"libsearch_group_header", label:g.label, loading:g.loading, sub_label:"",
        pills:[{text: g.error ? "Error" : (g.loading ? "…" : String(g.count)), tone: g.error ? "warn" : ""}]});
      if(g.error){
        items.push({kind:"libsearch_group_error", label:"Source failed", sub_label:g.error, pills:[{text:"Error", tone:"warn"}]});
      }else if(!g.loading && !g.count){
        items.push({kind:"info", label:"No results from " + g.label});
      }
      for(const r of g.results){
        items.push({kind:"libsearch_result", label:String(r.title || "Result"), sub_label:String(r.subtitle || r.artist || r.album || ""),
          source:String(r.source || ""), result_id:String(r.result_id || ""), raw:r, pills:[]});
      }
    }
    return items;
  }

  async function viewLibSearchResultGroups(push){
    showNowPlaying(false);
    await setView({
      kind:"libsearch_result_groups",
      label:"Search results",
      load: async function(){ resetList(viewLibSearchResultGroupItems()); }
    }, push);
  }

  async function viewLibSearchSlskFiles(push, item){
    showNowPlaying(false);
    await setView({
      kind:"libsearch_files",
      label:"Files",
      source:"soulseek",
      load: async function(){
        const user = item.user || "";
        const directory = item.directory || "";
        const files = item.files || [];
        libSetFileStatus("", "");
        resetList(libBuildFileItemsFromSlsk(user, directory, files));
      }
    }, push);
  }

async function viewHistory(push, options){
    const opts = options || {};
    const controller = window.DebriPod && DebriPod.navigationController;
    if(!opts.navigationControlled && controller && typeof controller.openHistory === "function"){
      return controller.openHistory();
    }
    showNowPlaying(false);
    await syncPlaybackFromServer();
    await setView({
      kind: "history",
      label: "History",
      root: null,
      load: async function(){
        let rec = [];
        try{
          const js = await apiGet("/api/playback/recent");
          rec = (js && Array.isArray(js.recent)) ? js.recent : [];
        }catch(e){
          rec = (state.playbackSession && Array.isArray(state.playbackSession.history)) ? state.playbackSession.history : [];
        }
        const items = [];
        for(const r of rec){
          if(!r || !r.root_id || !r.rel) continue;
          const media = (r.media || "").toLowerCase();
          let label = "";
          if(media === "audio"){
            const a = (r.artist || "").trim();
            const t = (r.title || "").trim();
            if(a && t) label = a + " - " + t;
            else if(t) label = t;
            else label = (r.label || r.rel || "").split("/").slice(-1)[0];
          }else{
            label = (r.title || r.label || r.rel || "").split("/").slice(-1)[0];
          }
          const pills = [];
          const extText = (()=>{
            const ex = String(r.ext || "").trim().toLowerCase();
            if(ex) return ex;
            const rel = String(r.rel || "");
            const base = rel.split("/").slice(-1)[0] || "";
            const dot = base.lastIndexOf(".");
            return (dot > 0 && dot < (base.length - 1)) ? base.slice(dot + 1).toLowerCase() : "";
          })();
          if(r.streamed) pills.push("Streamed");
          if(extText) pills.push(extText);
          if(r.quality) pills.push(String(r.quality));
          items.push({
            kind: "history_item",
            queueSessionId: r.queueSessionId || "",
            label: label || "item",
            pills: pills,
            media: media,
            rootId: r.root_id,
            rel: r.rel,
            position: (r.position || 0),
            playing: !!r.playing,
            nav: r.nav || {},
            title: r.title || "",
            artist: r.artist || "",
            album: r.album || "",
            art: r.art || "",
            source: r.source || "",
            ext: r.ext || "",
            quality: r.quality || "",
            streamed: !!r.streamed,
            playlist: (r.playlist || null)
          });
        }
        if(items.length === 0){
          items.push({kind:"info", label:"No history yet"});
        }
        resetList(items);
      }
    }, !!push);
  }

  function queueItemLabel(item, index){
    try{
      const metaTitle = item.title || item.name || item.label || "";
      const base = String(metaTitle || item.rel || "").split("/").slice(-1)[0] || ("Item " + String(index + 1));
      return base;
    }catch(e){
      return "Item " + String(index + 1);
    }
  }

  function buildPlaybackQueueItems(){
    const items = [];
    try{
      const queue = window.DebriPod && DebriPod.playbackQueue;
      if(!queue) return items;
      const entries = typeof queue.orderedEntries === "function"
        ? queue.orderedEntries()
        : queue.state.items.map((item, canonicalIndex)=>({item:item, canonicalIndex:canonicalIndex, orderIndex:canonicalIndex}));
      entries.forEach((entry)=>{
        const item = entry.item;
        const pills = [item.media];
        const isNow = entry.canonicalIndex === queue.state.index;
        if(isNow) pills.unshift("Now");
        if(item.quality) pills.push(String(item.quality));
        items.push({
          kind:"queue_item",
          label:queueItemLabel(item, entry.orderIndex),
          pills:pills,
          symbol:isNow ? "waveform" : "",
          queueKind:"canonical",
          queueIndex:entry.canonicalIndex,
          queueOrderPos:entry.orderIndex,
          media:item.media,
          queueItem:item
        });
      });
    }catch(e){}
    return items;
  }

  async function viewPlaybackQueue(push, options){
    const opts = options || {};
    const controller = window.DebriPod && DebriPod.navigationController;
    if(!opts.navigationControlled && controller && typeof controller.openQueue === "function"){
      return controller.openQueue();
    }
    showNowPlaying(false);
    await setView({
      kind:"playback_queue",
      label:"Queue",
      root:null,
      load: async function(){
        const rows = [];
        rows.push.apply(rows, buildPlaybackQueueItems());
        if(rows.length === 0){
          rows.push({kind:"info", label:"Queue is empty"});
        }
        resetList(rows);
        // Start the cursor on the playing row (waveform marker), not on the top of the list.
        const queue = window.DebriPod && DebriPod.playbackQueue;
        const nowRow = queue ? rows.findIndex((row)=>row.kind === "queue_item" && Number(row.queueIndex) === Number(queue.state.index)) : -1;
        if(nowRow > 0 && typeof window.replaceListItems === "function"){
          window.replaceListItems(rows, {preserveSelection:false, preserveScroll:false, selectionIndex:nowRow, reason:"queue open"});
        }
      }
    }, !!push);
  }
