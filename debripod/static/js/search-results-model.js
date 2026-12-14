(function(global){
  "use strict";
  const DebriPod = global.DebriPod = global.DebriPod || {};

  function emptyFilters(){ return {sources:new Set(), types:new Set(), indexers:new Set(), media:new Set()}; }
  function createState(){
    return {q:"", searchId:"", allResults:[], resultById:new Map(), visibleIds:[], filters:emptyFilters(), availableFilters:{sources:[],types:[],indexers:[],media:[]}, providerStatus:[], running:false, filter:"", cached:false, editField:"", editValue:""};
  }
  function values(result, key){
    const raw = result && result.filter_values && result.filter_values[key];
    return Array.isArray(raw) ? raw.map(String) : [];
  }
  function compact(result){
    return {id:String(result.result_id || ""), search_blob:String(result.search_blob || "").toLowerCase(), sources:values(result,"sources"), types:values(result,"types"), indexers:values(result,"indexers"), media:values(result,"media"), rank_score:Number(result.rank_score || 0)};
  }
  function pill(text, filterKind){ return {text:String(text), filter_kind:filterKind || "", filter_value:String(text)}; }

  class SearchResultsModel {
    constructor(target, options){
      this.state = target || createState();
      const defaults = createState();
      Object.keys(defaults).forEach(key=>{ if(this.state[key] == null) this.state[key] = defaults[key]; });
      if(!(this.state.resultById instanceof Map)) this.state.resultById = new Map();
      Object.keys(this.state.filters || {}).forEach(key=>{ if(!(this.state.filters[key] instanceof Set)) this.state.filters[key] = new Set(this.state.filters[key] || []); });
      this.options = options || {};
      this.worker = null; this.timer = 0; this.requestId = 0; this.latestRequestId = ""; this._freeFilterText = "";
      this._startWorker();
    }
    _startWorker(){
      if(this.options.disableWorker || typeof global.Worker !== "function") return;
      try{
        const version = encodeURIComponent(String(global.DEBRIPOD_ASSET_VERSION || ""));
        this.worker = new Worker("/static/js/search-results-worker.js?v=" + version);
        this.worker.onmessage = event=>{
          if(event.data && event.data.type === "result") this._applyIds(event.data.ids || [], event.data.requestId || "");
        };
      }catch(_error){ this.worker = null; }
    }
    reset(query, searchId){
      clearTimeout(this.timer);
      this.state.q = String(query || ""); this.state.searchId = String(searchId || "");
      this.state.allResults = []; this.state.resultById = new Map(); this.state.visibleIds = [];
      this.state.availableFilters = {sources:[],types:[],indexers:[],media:[]}; this.state.providerStatus = []; this.state.running = true;
      this._syncWorker();
    }
    setSearchId(searchId){ this.state.searchId = String(searchId || ""); }
    _acceptEvent(event){
      const incoming = String(event && event.search_id || "");
      return incoming === String(this.state.searchId || "");
    }
    _installResults(results, authoritative){
      const installed = Array.from(results || []);
      this.state.allResults = authoritative ? installed : installed.sort((a,b)=>Number(b.rank_score||0)-Number(a.rank_score||0)||String(a.result_id).localeCompare(String(b.result_id)));
      this.state.results = this.state.allResults;
      this.state.last_count = this.state.allResults.length;
      this._collectFilters(); this._parseFilterText(this.state.filter || ""); this._syncWorker();
    }
    _ingest(results){
      for(const raw of (results || [])){
        if(!raw || !raw.result_id) continue;
        const id = String(raw.result_id), existing = this.state.resultById.get(id);
        this.state.resultById.set(id, existing ? Object.assign({}, existing, raw) : raw);
      }
      this._installResults(this.state.resultById.values(), false);
    }
    // Record a source's status without adding its results to the page. The
    // search page shows a spinner until the final, ranked result set arrives.
    ingestSourceStatus(event){
      if(!this._acceptEvent(event)) return false;
      const group = String(event.provider_group || "");
      const sourceId = String(event.source_id || event.source || group);
      const row = {provider_group:group, source_id:sourceId, source_status:event.source_status || {}, status:String(event.status || (event.source_status || {}).status || (event.error ? "error" : "ok")), error:String(event.error || ""), duration_ms:Number(event.duration_ms || 0), result_count:Number(event.result_count || (event.results || []).length), done:true};
      const index = this.state.providerStatus.findIndex(item=>item.provider_group === group && String(item.source_id || item.provider_group || "") === sourceId);
      if(index >= 0) this.state.providerStatus[index] = row; else this.state.providerStatus.push(row);
      return true;
    }
    ingestSource(event){
      if(!this._acceptEvent(event)) return false;
      const group = String(event.provider_group || "");
      const sourceId = String(event.source_id || event.source || group);
      const row = {provider_group:group, source_id:sourceId, source_status:event.source_status || {}, status:String(event.status || (event.source_status || {}).status || (event.error ? "error" : "ok")), error:String(event.error || ""), duration_ms:Number(event.duration_ms || 0), result_count:Number(event.result_count || (event.results || []).length), done:true};
      const index = this.state.providerStatus.findIndex(item=>item.provider_group === group && String(item.source_id || item.provider_group || "") === sourceId);
      if(index >= 0) this.state.providerStatus[index] = row; else this.state.providerStatus.push(row);
      this._ingest(event.results || []);
      return true;
    }
    ingestFinal(event){
      if(!this._acceptEvent(event)) return false;
      this.state.resultById = new Map();
      for(const raw of (event.results || [])){
        if(raw && raw.result_id) this.state.resultById.set(String(raw.result_id), raw);
      }
      this._installResults(this.state.resultById.values(), true);
      this.state.providerStatus = Array.isArray(event.provider_status) ? event.provider_status.slice() : this.state.providerStatus;
      this.state.running = false; this.state.cached = !!event.cached;
      this.state.searching = false;
      return true;
    }
    ingestEvent(event){ if(event && event.event === "source") return this.ingestSource(event); if(event && event.event === "done") return this.ingestFinal(event); return false; }
    _collectFilters(){
      const found = {sources:new Set(),types:new Set(),indexers:new Set(),media:new Set()};
      this.state.allResults.forEach(result=>Object.keys(found).forEach(key=>values(result,key).forEach(value=>found[key].add(value))));
      this.state.availableFilters = Object.fromEntries(Object.keys(found).map(key=>[key,Array.from(found[key]).sort()]));
    }
    _message(){ return {filters:Object.fromEntries(Object.keys(this.state.filters).map(key=>[key,Array.from(this.state.filters[key])])), text:String(this._freeFilterText || "")}; }
    _parseFilterText(text){
      this.state.filter=String(text||"");
      Object.values(this.state.filters).forEach(set=>set.clear());
      const aliases={source:"sources",src:"sources",type:"types",kind:"types",indexer:"indexers",tracker:"indexers",media:"media"};
      const free=[];
      const parts=this.state.filter.match(/(?:[^\s"]+|"[^"]*")+/g)||[];
      parts.forEach(token=>{
        const match=String(token).match(/^([a-z]+):(.*)$/i);
        const kind=match&&aliases[String(match[1]).toLowerCase()];
        if(!kind){ free.push(token.replace(/^"|"$/g,"")); return; }
        const requested=String(match[2]||"").replace(/^"|"$/g,"");
        const available=(this.state.availableFilters&&this.state.availableFilters[kind])||[];
        const actual=available.find(value=>String(value).toLowerCase()===requested.toLowerCase());
        if(actual!=null) this.state.filters[kind].add(String(actual)); else free.push(token);
      });
      this._freeFilterText=free.join(" ");
    }
    _serializeFilterText(){
      const names={sources:"source",types:"type",indexers:"indexer",media:"media"}, parts=[];
      Object.keys(names).forEach(kind=>Array.from(this.state.filters[kind]).forEach(value=>parts.push(names[kind]+":"+(/\s/.test(value)?'"'+value+'"':value))));
      if(this._freeFilterText) parts.push(this._freeFilterText);
      this.state.filter=parts.join(" ");
    }
    _syncWorker(){
      const requestId = String(++this.requestId);
      this.latestRequestId = requestId;
      const records = this.state.allResults.map(compact), message = Object.assign({type:"init",records:records,requestId:requestId}, this._message());
      if(this.worker){ this.worker.postMessage(message); return; }
      this._filterFallback(records, message);
    }
    _filterFallback(records, message){
      const helper = global.DebriPodSearchWorker && global.DebriPodSearchWorker.filterRecords;
      if(helper){ this._applyIds(helper(records, message), message.requestId); return; }
      const ids = []; let index = 0;
      const selected = message.filters, text = String(message.text || "").toLowerCase();
      const process = ()=>{
        const end = Math.min(records.length, index + 1000);
        for(;index<end;index++){
          const record=records[index];
          const ok=Object.keys(selected).every(key=>!selected[key].length || (record[key]||[]).some(value=>selected[key].includes(String(value)))) && (!text || record.search_blob.includes(text));
          if(ok) ids.push(record.id);
        }
        if(index<records.length) setTimeout(process,0); else this._applyIds(ids, message.requestId);
      };
      process();
    }
    applyFilters(text){
      if(text != null) this._parseFilterText(text);
      clearTimeout(this.timer); this.timer = setTimeout(()=>{
        const requestId = String(++this.requestId);
        this.latestRequestId = requestId;
        const message=Object.assign({type:"filter",requestId:requestId},this._message());
        if(this.worker) this.worker.postMessage(message); else this._filterFallback(this.state.allResults.map(compact),message);
      },120);
    }
    toggleFilter(kind, value){ const set=this.state.filters[kind]; if(!set)return; set.has(value)?set.delete(value):set.add(value); this._serializeFilterText(); this.applyFilters(); }
    clearFilters(){ Object.values(this.state.filters).forEach(set=>set.clear()); this._freeFilterText=""; this.state.filter=""; this.applyFilters(); }
    _applyIds(ids, requestId){
      if(String(requestId || "") !== String(this.latestRequestId || "")) return false;
      const known = this.state.resultById;
      const next = Array.from(new Set((ids || []).map(String))).filter(id=>known.has(id));
      const hasFilters = !!String(this._freeFilterText || "").trim() || Object.values(this.state.filters || {}).some(set=>set && set.size);
      if(!hasFilters && next.length !== this.state.allResults.length) return false;
      this.state.visibleIds = next;
      if(typeof this.options.onChange === "function") this.options.onChange(next);
      return true;
    }
    resultRows(){ return this.state.visibleIds.map(id=>this.resultById(id)).filter(Boolean).map(result=>this.toRow(result)); }
    resultById(id){ return this.state.resultById.get(String(id)); }
    toRow(result){
      const pills=[]; const data=result.provider_data||{};
      pills.push(pill(result.source_label || result.source,"sources"));
      if(result.source === "torrent") (data.indexer_labels || []).forEach(label=>pills.push(pill(label,"indexers")));
      pills.push(pill(result.kind_label || result.kind,"types"));
      if(result.source === "torrent" && data.category) pills.push(pill(data.category,"media"));
      return {kind:"libsearch_result",row_layout_key:"search-result-fixed",label:String(result.title||"Result"),sub_label:String(result.subtitle||result.artist||result.album||""),source:String(result.source||""),result_id:String(result.result_id||""),raw:result,pills:pills};
    }
  }
  // Per-source groups shown on the search results page. Aliases cover the
  // provider_group names the backend sends and the result.source values.
  // Sources shown first, in this order, even before they report. Any other
  // provider key the backend sends gets its own group after these.
  const SOURCE_ORDER = ["library", "torrents", "soulseek", "ytdlp"];
  const SOURCE_LABELS = {library:"Library", torrents:"Torrents", soulseek:"Soulseek", ytdlp:"YouTube"};
  function groupOf(value){
    const v = String(value || "").toLowerCase();
    return v === "torrent" ? "torrents" : v === "youtube" ? "ytdlp" : v;
  }
  function groupLabel(id){
    return SOURCE_LABELS[id] || id.charAt(0).toUpperCase() + id.slice(1);
  }
  // Live total: while searching, the sum of each source's reported count;
  // once finished, the length of the final ranked list.
  function searchTotalCount(providerStatus, results, running){
    if(!running) return (Array.isArray(results) ? results : []).length;
    return (Array.isArray(providerStatus) ? providerStatus : []).reduce((n,row)=>n + Number((row && row.result_count) || 0), 0);
  }
  // One entry per source: its status (reported, error, count), its loading
  // state, and its results. A source that has not reported yet while the
  // search runs is loading.
  function searchResultGroups(providerStatus, results, running){
    const status = Array.isArray(providerStatus) ? providerStatus : [];
    const list = Array.isArray(results) ? results : [];
    const ids = SOURCE_ORDER.slice();
    status.concat(list).forEach(x=>{
      const id = groupOf(x && (x.provider_group || x.source_id || x.source));
      if(id && !ids.includes(id)) ids.push(id);
    });
    return ids.map(id=>{
      const row = status.find(item=>groupOf(item && (item.provider_group || item.source_id)) === id);
      const items = list.filter(result=>groupOf(result && (result.provider_group || result.source)) === id);
      return {
        id: id,
        label: groupLabel(id),
        reported: !!row,
        loading: !row && !!running,
        error: row ? String(row.error || "") : "",
        count: running && row ? Number(row.result_count || 0) : items.length,
        results: items
      };
    });
  }
  DebriPod.SearchResultsModel = SearchResultsModel;
  DebriPod.createSearchResultsState = createState;
  DebriPod.searchTotalCount = searchTotalCount;
  DebriPod.searchProviderRows = searchProviderRows;
  DebriPod.searchResultGroups = searchResultGroups;
  // Rows of the provider submenu opened from "Search results: N": one row per
  // source with its count, or its error text when the source failed.
  function searchProviderRows(providerStatus, results, running){
    return searchResultGroups(providerStatus, results, running).map(g=>{
      const pill = g.error ? {text:"Error", tone:"warn"} : (g.loading ? {text:"…", tone:""} : {text:String(g.count), tone:""});
      const sub = g.error ? String(g.error) : (g.loading ? "Searching" : (g.count ? "" : "No results"));
      return {kind:"libsearch_group_header", label:g.label, sub_label:sub, forceTwoLine:!!sub, pills:[pill], source_group:g.id};
    });
  }
  if(typeof module !== "undefined" && module.exports) module.exports={SearchResultsModel:SearchResultsModel,createState:createState,searchTotalCount:searchTotalCount,searchResultGroups:searchResultGroups,searchProviderRows:searchProviderRows};
})(typeof window !== "undefined" ? window : globalThis);
