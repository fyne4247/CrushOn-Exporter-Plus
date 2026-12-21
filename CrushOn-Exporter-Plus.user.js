// ==UserScript==
// @name         CrushOn Exporter Plus v3
// @namespace    co-export-plus
// @version      3.2.0
// @description  Export selected CrushOn chats, introductions and character cards, preview SillyTavern updates, and link diverging storylines as branches.
// @match        https://crushon.ai/*
// @match        https://www.crushon.ai/*
// @run-at       document-idle
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_download
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @connect      *
// ==/UserScript==


(function () {
  'use strict';

  // ---------- cross-manager settings ----------
  // Older script managers expose synchronous GM_getValue/GM_setValue.
  // Safari Userscripts may provide only asynchronous GM.* methods, so use
  // origin-local storage when those synchronous APIs are absent.
  // Keep the existing fallback settings when upgrading from v2.
  const CO_STORE_PREFIX = 'co-exporter-v2:';

  function coGetValue(key, fallback){
    try {
      if(typeof GM_getValue === 'function') return GM_getValue(key, fallback);
    }catch(_){}
    try {
      const stored = localStorage.getItem(CO_STORE_PREFIX + key);
      return stored === null ? fallback : JSON.parse(stored);
    }catch(_) { return fallback; }
  }

  function coSetValue(key, value){
    try {
      if(typeof GM_setValue === 'function') return GM_setValue(key, value);
    }catch(_){}
    try {
      localStorage.setItem(CO_STORE_PREFIX + key, JSON.stringify(value));
    }catch(_){}
  }


  // ====================================================================
  // D2ST: send exports straight into a running SillyTavern.
  // Uses SillyTavern's own HTTP API (/csrf-token, /api/characters/import,
  // /api/chats/save), so it needs no file paths, only the ST address.
  // ====================================================================
  let stSending=false;
  let lastPreviewExcerpts=null; // An empty array means preview ran without text mismatches.
  // The files the last preview checked, so they can be sent without reading CrushOn again.
  // {items, generation}. Cleared by the next send or preview, and by a reload.
  let stPending=null;
  const ST = {
    url: String(coGetValue('co_st_url', 'http://127.0.0.1:8000') || '').replace(/\/+$/, ''),
    enabled: coGetValue('co_st_enabled', false) === true,
    connected: false,
    generation: 0,
    token: null
  };
  const sendFormat = key => ST.enabled && ST.connected && EXPORT_FORMATS[key];
  const introModes=['off','html','md','both'];
  let introMode=coGetValue('co_intro_mode','off');
  if(!introModes.includes(introMode)) introMode='off';
  const introTypes=()=>introMode==='both'?['html','md']:introMode==='off'?[]:[introMode];
  const hasDownloads = () => introMode!=='off' || EXPORT_FORMATS.png || EXPORT_FORMATS.jsonl || EXPORT_FORMATS.txt;
  const onlyPngDownload = () => introMode==="off" && EXPORT_FORMATS.png && !EXPORT_FORMATS.jsonl && !EXPORT_FORMATS.txt;
  function routeEntry(entry, format, local, remote){
    if(EXPORT_FORMATS[format]) local.push(entry);
    if(sendFormat(format === 'png' ? 'char' : 'chat')) remote.push(entry);
  }

  function stRefreshMenu(){
    $('#coStEnable').textContent = 'SillyTavern connection: ' + (ST.enabled ? (ST.connected ? 'connected' : 'enabled, disconnected') : 'off');
    $('#coStUrl').textContent = 'SillyTavern address: ' + ST.url;
    $('#coStTest').disabled = !ST.enabled;
    for(const key of ['char', 'chat']) $('#coBtn_'+key).hidden = !(ST.enabled && ST.connected);
    updateScopeLabels();
  }
  function stReset(){
    ST.generation++;
    ST.token = null;
    ST.connected = false;
    stRefreshMenu();
  }
  function stToggle(){
    ST.enabled = !ST.enabled;
    coSetValue('co_st_enabled', ST.enabled);
    stReset();
    if(ST.enabled) stTest();
  }
  function stAskUrl(){
    const v = window.prompt('SillyTavern address (e.g. http://127.0.0.1:8000):', ST.url);
    if(v === null) return;
    const u = String(v).trim().replace(/\/+$/, '');
    if(!/^https?:\/\/[^\s/]+$/i.test(u)){ showPrompt('That is not an address like http://127.0.0.1:8000', {okText:'ok', cancel:false, onOK:hidePrompt}); return; }
    ST.url = u; ST.token = null;
    coSetValue('co_st_url', u);
    stReset();
    if(ST.enabled) stTest();
  }

  function stReq(method, path, {json, form, headers} = {}){
    return new Promise((resolve, reject) => {
      if(!ST.enabled) return reject(new Error('SillyTavern connection disabled'));
      const generation = ST.generation;
      const fail = message => {
        if(ST.connected && generation === ST.generation) stReset();
        reject(new Error(message));
      };
      const request = typeof GM_xmlhttpRequest === 'function' ? GM_xmlhttpRequest
        : typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function' ? GM.xmlHttpRequest.bind(GM)
        : null;
      if(!request) return reject(new Error('The exporter needs cross-site request permission. Update the installed userscript, allow its requested permissions, then reload CrushOn.'));
      const h = Object.assign({}, headers || {});
      let data;
      if(json !== undefined){ h['Content-Type'] = 'application/json'; data = JSON.stringify(json); }
      else if(form) data = form;
      const options = {
        method, url: ST.url + path, headers: h, data, timeout: 60000,
        onload: r => generation === ST.generation ? resolve(r) : reject(new Error('Connection settings changed')),
        onerror: () => fail('Could not reach SillyTavern at ' + ST.url),
        ontimeout: () => fail('SillyTavern did not answer in time')
      };
      const result = request(options);
      if(typeof result?.then === 'function'){
        result.then(response => { if(response) options.onload(response); }, options.onerror);
      }
    });
  }
  async function stToken(force){
    if(ST.token && !force) return ST.token;
    const generation=ST.generation;
    const r = await stReq('GET', '/csrf-token');
    if(generation!==ST.generation) throw new Error('Connection settings changed');
    if(r.status !== 200) throw new Error('SillyTavern answered ' + r.status + ' to /csrf-token');
    try{ ST.token = JSON.parse(r.responseText).token; }catch(_){ throw new Error('unexpected reply from /csrf-token'); }
    if(!ST.token) throw new Error('SillyTavern sent no CSRF token');
    return ST.token;
  }
  // One authenticated call; refreshes the token once on 403.
  async function stCall(path, {json, form} = {}){
    const generation=ST.generation;
    for(let attempt = 0; attempt < 2; attempt++){
      const token = await stToken(attempt > 0);
      if(generation!==ST.generation) throw new Error('Connection settings changed');
      const r = await stReq('POST', path, {json, form, headers: {'X-CSRF-Token': token}});
      if(r.status === 403 && attempt === 0) continue;
      if(ST.connected && (r.status === 401 || r.status === 403)) stReset();
      if(r.status === 403) throw new Error('SillyTavern refused the request (403). If it asks for a login or restricts hosts, see README.');
      if(r.status === 401) throw new Error('SillyTavern wants a login (401). Basic-auth and user-account setups are not supported yet.');
      if(r.status < 200 || r.status >= 300) throw new Error('SillyTavern answered ' + r.status + ' to ' + path);
      let body = null;
      try{ body = JSON.parse(r.responseText); }catch(_){}
      return body;
    }
  }

  async function stTest(quiet=false){
    if(!ST.enabled) return;
    stReset();
    const generation = ST.generation;
    if(!quiet) closeMenus();
    if(!quiet) showPrompt('Checking SillyTavern at ' + ST.url + '…', {ok:false, cancel:false});
    try{
      ST.token = null;
      const list = await stCall('/api/characters/all', {json: {}});
      if(generation !== ST.generation) return;
      if(!Array.isArray(list)) throw new Error('Unexpected character list response');
      ST.connected = true;
      stRefreshMenu();
      if(!quiet) showPrompt('Connected to SillyTavern at ' + ST.url + '.\n' + (Array.isArray(list) ? list.length : '?') + ' characters found.', {okText:'ok', cancel:false, onOK:hidePrompt});
    }catch(e){
      if(generation !== ST.generation) return;
      stReset();
      if(!quiet) showPrompt('Could not use SillyTavern:\n' + (e?.message || e), {okText:'ok', cancel:false, onOK:hidePrompt});
    }
  }

  // ST's own chat-file timestamp: YYYY-MM-DD@HHhMMmSSsMMMms
  function stStamp(iso){
    const d = new Date(iso);
    const t = isNaN(d) ? new Date() : d;
    const p = (n, w = 2) => String(n).padStart(w, '0');
    return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}@${p(t.getHours())}h${p(t.getMinutes())}m${p(t.getSeconds())}s${p(t.getMilliseconds(), 3)}ms`;
  }
  const stSafeName = s => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim() || 'Character';

  async function stPersonaName(){
    try{
      const r = await stCall('/api/settings/get', {json: {}});
      const s = typeof r?.settings === 'string' ? JSON.parse(r.settings) : r?.settings;
      const personas = s?.power_user?.personas || {};
      const avatar = s?.user_avatar || s?.power_user?.user_avatar;
      if(avatar && personas[avatar]) return personas[avatar];
      const names = Object.values(personas);
      if(names.length === 1) return String(names[0]);
    }catch(_){}
    return 'User';
  }

  function stExpandMacros(text, user, char){
    return String(text ?? '').replace(/\{\{\s*(user|char)\s*\}\}/gi, (_,key)=>key.toLowerCase()==='user' ? user : char);
  }

  async function stLoadCharacters(){
    const list = await stCall('/api/characters/all', {json: {}});
    if(!Array.isArray(list)) throw new Error('Unexpected SillyTavern character list');
    const byId = new Map();
    for(const c of list){
      // merged_ids: other CrushOn characters whose chats belong on this card.
      const merged = (c?.data?.extensions?.crushon || c?.extensions?.crushon)?.merged_ids;
      const ids = new Set([cardCrushonId(c), ...(Array.isArray(merged) ? merged.map(x=>String(x).toLowerCase()) : [])]);
      for(const id of ids) if(id) byId.set(id, byId.has(id) ? null : {avatar: c.avatar, name: c.name});
    }
    return byId;
  }

  // Standalone comparison. No browser, network or extension dependencies.
  const stSource = data => data[0]?.chat_metadata?.crushon;
  const stId = row => row?.extra?.crushon?.message_id;
  // The optional card greeting is display text, not part of the conversation tree.
  const stStart = data => !stId(data[1]) && data[1]?.extra?.crushon?.source==='character_greeting' ? 2 : 1;
  function stMatchesPersona(text,raw,previousUser,character){
    const parts=raw.split(/\{\{\s*user\s*\}\}/gi);
    if(parts.length===1) return false;
    // ST can replace user_name with "unused" on save. Infer the old name
    // from the fixed text and slot count, then verify the entire expansion.
    const fixed=stExpandMacros(raw,'',character);
    const width=(text.length-fixed.length)/(parts.length-1);
    if(!Number.isInteger(width) || width<1) return false;
    const offset=stExpandMacros(parts[0],'',character).length;
    const name=text.slice(offset,offset+width);
    if(name!=='User' && !(previousUser && previousUser!=='unused' && name===previousUser)){
      if(!fixed.trim() || width>100 || /[\r\n]/.test(name) || name!==name.trim()) return false;
      // At an open edge there is no delimiter separating a multi-word name
      // from an edit. Don't swallow surrounding prose as part of the name.
      if(parts.length===2 && (!parts[0] || !parts[1]) && /\s/.test(name)) return false;
    }
    return stExpandMacros(raw,name,character)===text;
  }

  // Blank lines or spaces around a message, and CRLF vs LF, are not edits.
  const stLoose = s => String(s ?? '').replace(/\r\n?/g, '\n').trim();

  function stMismatch(a,b,raw,previousUser,character){
    if(!a || !b) return 'history ended';
    const x=a.extra?.crushon, y=b.extra?.crushon;
    if(!stId(a) || !stId(b)) return 'missing message ID';
    if(stId(a)!==stId(b)) return 'different message IDs';
    if(x.parent_message_id!==y.parent_message_id) return 'different parent IDs';
    if(a.is_user!==b.is_user) return `different speakers (ST is_user=${a.is_user}, incoming is_user=${b.is_user})`;
    // ST uses is_system for /hide and /unhide too. Only disregard a visibility
    // difference when the original CrushOn roles independently agree.
    const savedRole=String(x.role ?? ''), sourceRole=String(y.role ?? '');
    if(savedRole && sourceRole && savedRole!==sourceRole) return 'different CrushOn roles';
    if(!!a.is_system!==!!b.is_system && (!savedRole || !sourceRole))
      return 'different is_system flags; cannot verify original role';
    if(a.mes===b.mes || stLoose(a.mes)===stLoose(b.mes)) return '';
    // ST shows another swipe, and CrushOn's text is one of its swipes.
    if(Array.isArray(a.swipes) && a.swipes.some(t=>stLoose(t)===stLoose(b.mes))) return '';
    if(typeof raw==='string' && stMatchesPersona(stLoose(a.mes),stLoose(raw),previousUser,character)) return '';
    return 'different message text';
  }

  function stTextDifference(saved,incoming,raw,label,excerpts){
    const a=saved.mes, b=incoming.mes;
    let pos=0;
    while(pos<a.length && pos<b.length && a[pos]===b[pos]) pos++;
    let suffix=0;
    while(suffix<Math.min(a.length,b.length)-pos && a.at(-1-suffix)===b.at(-1-suffix)) suffix++;
    const notes=[];
    if(a.replace(/\r\n?/g,'\n')===b.replace(/\r\n?/g,'\n')) notes.push('line endings only');
    else if(a.replace(/\s/g,'')===b.replace(/\s/g,'')) notes.push('whitespace only');
    else if(a.normalize()===b.normalize()) notes.push('Unicode normalization only');
    if(/\{\{\s*user\s*\}\}/i.test(raw)) notes.push('source contains {{user}}');
    if(/\{\{\s*char\s*\}\}/i.test(raw)) notes.push('source contains {{char}}');
    if(saved.swipes?.includes(b)) notes.push('incoming text matches an ST swipe');
    if(incoming.swipes?.includes(a)) notes.push('ST text matches an incoming swipe');
    if(!!saved.is_system!==!!incoming.is_system) notes.push('visibility differs');
    const info=`ST ${a.length} vs incoming ${b.length} characters; first difference at ${pos+1}; `+
      `changed span ${a.length-pos-suffix} vs ${b.length-pos-suffix}`+
      (notes.length?'; '+notes.join('; '):'');
    // Keep bounded context only, outside the send report and download archives.
    if(excerpts.length<20){
      const sample=s=>JSON.stringify(s.slice(Math.max(0,pos-35),pos+65));
      excerpts.push(`${label}\n${info}\nST: ${sample(a)}\nIncoming: ${sample(b)}`);
    }
    return info;
  }

  // path_complete: this branch's own root-to-leaf path is whole, even if
  // CrushOn left out messages elsewhere in the tree.
  const stComplete = cm => cm?.complete===true || cm?.path_complete===true;
  // A path that reaches CrushOn's own first message is whole, even when
  // CrushOn left out messages elsewhere. Exports before v3.1.0 have no
  // path_complete but record that per branch. history_from_st: the start
  // came from an ST copy (see stJoinStart).
  const stWhole = cm => cm?.capture==='message_tree' && !cm.truncated_tail && (
    !!cm.history_from_st || (stComplete(cm) && !cm.stopped_early && !cm.incomplete_ancestry) ||
    (cm.incomplete_ancestry===false && !cm.stopped_early));
  // CrushOn can return only the newest messages of a long chat (the plan's
  // history limit). When an ST copy of this chat holds the message the capture
  // starts after, take the older part from that copy. Uses nothing that was
  // not already exported. Returns null when no ST copy holds it.
  function stJoinStart(rows, sourceRows, candidates){
    const first=rows.findIndex(r=>stId(r));
    const parent=rows[first]?.extra?.crushon?.parent_message_id;
    if(first<0 || !parent) return null;
    for(const target of candidates){
      const old=target.data, prev=stSource(old);
      if(!stWhole(prev)) continue;
      const at=old.findIndex((r,i)=>i>0 && stId(r)===parent);
      if(at<0) continue;
      const start=stStart(old), prefix=old.slice(start,at+1);
      if(prefix.some(r=>!stId(r) || r.extra?.crushon?.memory)) continue;
      // Keep the capture's own leading rows (card greeting, memories) first.
      const lead=rows.slice(0,first), rest=rows.slice(first);
      if(lead.some(r=>stId(r) && prefix.some(p=>stId(p)===stId(r)))) continue;
      const copy=r=>{ const {branches,...extra}=r.extra||{}; return {...r,extra}; };
      return {file:target.file, count:prefix.length, parent,
        rows:[...lead,...prefix.map(copy),...rest],
        source:[...sourceRows.slice(0,first),...prefix.map(copy),...sourceRows.slice(first)]};
    }
    return null;
  }
  const stHasContinue = data => data.slice(1).some(r=>r.is_user && stId(r) && isContinueText(r.mes));

  function stPlan(data, candidates, sourceRows,run){
    const cm=stSource(data);
    const start=stStart(data), startId=stId(data[start]);
    // Two copies that start at the same message can be compared even when
    // CrushOn did not return what came before it.
    const sameStart=c=>!!startId && !!cm?.incomplete_ancestry && !!stSource(c.data)?.incomplete_ancestry &&
      stId(c.data[stStart(c.data)])===startId && !stSource(c.data).truncated_tail;
    const detachedOk=cm?.incomplete_ancestry && !cm.truncated_tail && candidates.some(sameStart);
    if(!cm?.chat_id || !cm.character_id || cm.capture!=='message_tree' || (!stWhole(cm) && !detachedOk))
      throw new Error(cm?.incomplete_ancestry && !cm.truncated_tail
        ? 'CrushOn did not return the start of this chat (a history limit or a deleted message), and no ST copy holds the message it continues from.'
        : 'Need a complete CrushOn message tree. Save a local JSONL for partial captures.');
    const ids=new Set();
    for(let i=1;i<data.length;i++){
      const row=data[i], id=stId(row);
      if(typeof row?.mes!=='string' || typeof row.is_user!=='boolean' || row.extra?.crushon?.unknown_role)
        throw new Error('Unrecognized message format');
      if(i===1 && !id && row.extra?.crushon?.source==='character_greeting') continue;
      if(!id || ids.has(id)) throw new Error('Missing or duplicate message ID');
      ids.add(id);
    }
    if(!ids.size) throw new Error('No identified messages');
    if(!candidates.length) return {action:'create'};
    for(const c of candidates){
      const prev=stSource(c.data);
      if(prev?.chat_id!==cm.chat_id || prev.character_id!==cm.character_id)
        throw new Error('Different capture settings or incomplete history in '+c.file);
    }
    // An incomplete older copy (one that starts partway through the chat) can't
    // be lined up with this one. Leave it alone when a whole copy is there to
    // match against; with none, stop rather than make a duplicate.
    const usable=candidates.filter(c=>stWhole(cm) && stWhole(stSource(c.data)) || sameStart(c));
    const skipped=candidates.filter(c=>!usable.includes(c));
    if(!usable.length) throw new Error('Different capture settings or incomplete history in '+skipped[0].file);
    run.noted ??= new Set();
    for(const c of skipped) if(!stWhole(stSource(c.data)) && !run.noted.has(c.file)){
      run.noted.add(c.file);
      run.warnings.push(`Left ${c.file} alone: an incomplete older copy of a chat in this export (it starts partway through), so it can't be compared or updated.`);
    }
    candidates=usable;
    const ranked=candidates.map(target=>{
      const old=target.data, prev=stSource(old);
      // Mixed Skip "continue" settings only matter when the side that kept
      // "continue" messages actually has some.
      if(prev.skip_continue!=null && !!prev.skip_continue!==!!cm.skip_continue && stHasContinue(prev.skip_continue ? data : old))
        throw new Error(`${target.file} was saved with Skip "continue" messages ${prev.skip_continue?'ON':'OFF'}; this export has it ${cm.skip_continue?'ON':'OFF'}, and "continue" messages make them differ. Set ⚙ → Skip "continue" messages to ${prev.skip_continue?'ON':'OFF'} and retry.`);
      const oldStart=stStart(old);
      let personaMatches=0;
      for(let shared=0;;shared++){
        const index=oldStart+shared-1, incoming=start+shared-1;
        const reason=stMismatch(old[index+1],data[incoming+1],sourceRows[incoming]?.mes,
          old[0].user_name,data[0].character_name);
        if(reason) return {target,shared,reason,index,incoming,personaMatches};
        if(stLoose(old[index+1].mes)!==stLoose(data[incoming+1].mes)) personaMatches++;
      }
    }).sort((a,b)=>b.shared-a.shared);
    if(run.preview){
      const branch=cm.branch_id || 'incoming chat';
      const lines=ranked.map(m=>{
        const name=m.target.file;
        const why=m.incoming===data.length-1 && m.index===m.target.data.length-1 ? 'exact match'
          : m.incoming===data.length-1 ? 'CrushOn ended; ST continued'
          : m.index===m.target.data.length-1 ? 'ST ended' : m.reason;
        let detail=`  ${name}: ${m.shared} shared, ${why}`;
        if(m.personaMatches) detail+=`; ${m.personaMatches} matched via {{user}}`;
        if(why==='different message text'){
          const label=`${branch} vs ${name} · ST row ${m.index+1}, incoming row ${m.incoming+1}`;
          detail+=`\n    ST row ${m.index+1}, incoming row ${m.incoming+1} (IDs, parent and speaker match): `+
            stTextDifference(m.target.data[m.index+1],data[m.incoming+1],sourceRows[m.incoming].mes,label,run.excerpts);
        }
        return detail;
      });
      run.comparisons.push({branch,lines,files:ranked.map(m=>m.target.file)});
    }
    const exact=ranked.find(m=>m.incoming===data.length-1 && m.index===m.target.data.length-1);
    if(exact) return {...exact,action:'unchanged'};
    const best=ranked.filter(m=>m.shared===ranked[0].shared);
    // A child saved at the split can now have its own continuation. Prefer
    // that endpoint over a tied parent, unless already matched in this batch.
    const preferred=best.filter(m=>m.target.batchBranch && m.target.batchBranch===cm.parent_branch_id);
    const endpoints=best.filter(m=>!m.target.batchBranch && m.target.data.length===m.index+1 && stSource(m.target.data).sync_parent);
    const choices=endpoints.length ? endpoints : preferred.length===1 ? preferred : best;
    const match=choices[0], {target,shared,index,incoming,reason}=match;
    if(!shared || data[incoming].extra.crushon.memory)
      throw new Error(`No verified common message: ${reason} at conversation row ${shared+1}${shared?' after memory rows':''}`);
    // Several ST chats that each hold all of CrushOn's chat and then continue
    // in ST only: the new branch is the same whichever one it links from.
    const allCovered=choices.every(m=>m.incoming===data.length-1 && !m.target.data.slice(m.index+1).some(stId));
    if(choices.length!==1 && !allCovered){
      // A copy that matches all the way except for a message changed in ST is
      // usually the real match.
      const edited=ranked.find(m=>m.reason==='different message text' && m.shared>=ranked[0].shared-1);
      throw new Error('Multiple equally close chats. No changes made.'+(edited
        ? ` ${edited.target.file} matches up to row ${edited.shared+1}, where its text differs from CrushOn (edited in ST?). Debug → Inspect text differences shows it.`
        : ''));
    }
    const old=target.data, prev=stSource(old);
    if(index===old.length-1){
      const last=prev.sync_last_id || prev.leaf_message_id;
      if(!last || last!==stId(old.at(-1)) || (prev.sync_count && prev.sync_count!==index))
        throw new Error('Cannot verify the previous endpoint. Check for deleted messages in '+target.file);
      return {...match,action:'append'};
    }
    if(incoming===data.length-1 && old.slice(index+1).some(stId))
      throw new Error('CrushOn history may have been shortened. Check '+target.file);
    return {...match,action:'branch'};
  }

  // Read raw JSONL. ST's normal chat reader silently skips damaged lines.
  async function stRead(call,card,file){
    if(!file || stSafeName(file)!==file || new TextEncoder().encode(file+'.jsonl').length>255)
      throw new Error('ST filename cannot be addressed safely');
    const r=await call('/api/chats/export',{avatar_url:card.avatar,file:file+'.jsonl',format:'jsonl',is_group:false});
    if(typeof r?.result!=='string') throw new Error('Cannot read '+file);
    let data;
    try{ data=r.result.trim().split(/\r?\n/).map(line=>JSON.parse(line)); }
    catch{ throw new Error('Damaged JSONL in '+file+'. Check it in ST.'); }
    if(!data[0]?.chat_metadata || data.slice(1).some(row=>typeof row?.mes!=='string' || typeof row.is_user!=='boolean'))
      throw new Error('Invalid chat data in '+file);
    return data;
  }

  // ST answers {error:true} both when a character has no chats folder and when listing fails.
  // newCard: the card was imported in this send and nothing has been saved for it yet, so a
  // missing folder is expected (/api/characters/import never creates one). Otherwise it is an error.
  async function stNames(call,card,newCard){
    const list=await call('/api/characters/chats',{avatar_url:card.avatar,simple:true});
    if(newCard && list?.error===true && Object.keys(list).length===1) return new Set();
    if(!Array.isArray(list) || list.some(x=>!x?.file_name?.endsWith('.jsonl'))) throw new Error('Cannot list ST chat files');
    return new Set(list.map(x=>x.file_name.slice(0,-6)));
  }

  async function stInventory(call,card,newCard){
    const names=await stNames(call,card,newCard);
    // An empty chats folder, or none yet for a card imported in this send.
    if(!names.size) return {names,entries:[]};
    const list=await call('/api/characters/chats',{avatar_url:card.avatar,metadata:true});
    if(!Array.isArray(list) || list.length!==names.size || new Set(list.map(x=>x.file_name)).size!==names.size)
      throw new Error('Incomplete ST chat listing. Retry when the library is idle.');
    const entries=[];
    for(const item of list){
      const file=item.file_name.slice(0,-6);
      if(!names.has(file)) throw new Error('ST library changed during lookup');
      const meta=item.chat_metadata ?? (await stRead(call,card,file))[0].chat_metadata;
      if(meta.crushon?.kind!=='memory' && meta.crushon?.capture!=='memory' && (meta.crushon || meta.imported_from==='crushon.ai')) entries.push({file,cm:meta.crushon,url:meta.source_url});
    }
    return {names,entries};
  }

  async function stWrite(call,card,file,data,before,newCard){
    if(before){
      const fresh=await stRead(call,card,file);
      if(JSON.stringify(fresh)!==JSON.stringify(before)) throw new Error(file+' changed during sync. Retry.');
    }else{
      const names=await stNames(call,card,newCard);
      if([...names].some(n=>n.toLowerCase()===file.toLowerCase())) throw new Error('Name already in use. Retry.');
    }
    const res=await call('/api/chats/save',{ch_name:card.name,file_name:file,avatar_url:card.avatar,chat:data});
    if(res?.ok!==true) throw new Error('ST refused to save '+file);
    if(JSON.stringify(await stRead(call,card,file))!==JSON.stringify(data))
      throw new Error('Could not verify saved chat '+file+'. Check it in ST.');
  }

  // CrushOn gives the history a chat was started from (its "memory" rows) only a
  // placeholder time, so those rows are exported without a date. When an ST chat of
  // this character holds the same messages in the same order, take their dates
  // from it. Returns that chat's branch parent for linking, or null.
  async function stBorrowHistory(call,card,rows,library){
    const first=rows.findIndex(r=>r.extra?.crushon?.memory);
    if(first<0) return null;
    let end=first;
    while(end<rows.length && rows[end].extra?.crushon?.memory) end++;
    const memory=rows.slice(first,end);
    if(!memory.some(r=>!r.send_date) || memory.some(r=>!stId(r))) return null;
    for(const item of library.entries){
      if(!item.data){
        item.data=await stRead(call,card,item.file);
        item.cm=stSource(item.data);
      }
      const old=item.data, at=old.findIndex((r,i)=>i>0 && stId(r)===stId(memory[0]));
      if(at<0 || at+memory.length>old.length) continue;
      const same=(a,b)=>a.mes===b.mes && !!a.is_user===!!b.is_user;
      if(!memory.every((r,j)=>stId(old[at+j])===stId(r) && same(old[at+j],r))) continue;
      const dated=(r,src)=>!r.send_date && src.send_date
        ? {...r,send_date:src.send_date,extra:{...r.extra,crushon:{...r.extra?.crushon,time_source:'st_copy',st_time_file:item.file}}}
        : r;
      memory.forEach((r,j)=>{ rows[first+j]=dated(r,old[at+j]); });
      // The card greeting just before the history is the same message too.
      const greeting=rows[first-1];
      if(greeting?.extra?.crushon?.source==='character_greeting' && at>1 && same(old[at-1],greeting))
        rows[first-1]=dated(greeting,old[at-1]);
      return {file:item.file,main:old[0].chat_metadata?.main_chat || item.file};
    }
    return null;
  }

  async function stSyncChat(call,card,ch,persona,library,run){
    let {cm}=ch;
    const candidates=[], legacy=[];
    for(const item of library.entries){
      if(!item.cm?.chat_id){
        // Older exports carry no message IDs. The chat ID in their source URL,
        // when there is one, rules them out for other chats.
        const id=String(item.url||'').match(/\/chat\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/i)?.[1]?.toLowerCase();
        if(!id || id===String(cm.chat_id).toLowerCase()) legacy.push(item.file);
        continue;
      }
      if(item.cm.chat_id!==cm.chat_id) continue;
      if(!item.data){
        item.data=await stRead(call,card,item.file);
        item.cm=stSource(item.data);
      }
      candidates.push(item);
    }
    if(!candidates.length && legacy.length){
      const files=legacy.join(', ');
      if(run.preview) run.warnings.push(`${ch.name.replace(/^.*\//,'')} may already be in ST as an older export without message IDs (${files}). The real send asks before creating a new copy.`);
      else{
        if(run.legacyOk===undefined) run.legacyOk=await stAsk(
          `Some chats may already be in ST as older exports without message IDs, which cannot be matched or updated. First one: ${files}.\n\nCreate new copies of those chats anyway, or skip them? The answer applies to this whole send.`,
          {okText:'Create copies',cancelText:'Skip them'})==='ok';
        if(!run.legacyOk) throw new Error(`Not created: ST may already have this chat as an older export without message IDs (${files}). Move that file out of ST's chats folder, or choose Create copies next time.`);
      }
    }
    const header={...ch.header,user_name:persona,character_name:card.name};
    let rows=ch.rows.map(r=>{
      const expand=s=>stExpandMacros(s,persona,card.name);
      const row={...r,name:r.is_user?persona:card.name,mes:expand(r.mes)};
      if(Array.isArray(r.swipes)) row.swipes=r.swipes.map(expand);
      return row;
    });
    let sourceRows=ch.rows;
    if(cm.incomplete_ancestry && !cm.truncated_tail && !cm.history_from_st){
      const joined=stJoinStart(rows,ch.rows,candidates);
      if(joined){
        rows=joined.rows; sourceRows=joined.source;
        cm={...cm,history_from_st:{file:joined.file,messages:joined.count,parent_message_id:joined.parent}};
        header.chat_metadata={...header.chat_metadata,crushon:cm};
        run.warnings.push(`${ch.name.replace(/^.*\//,'')}: CrushOn returned only the newer part of this chat, so its first ${joined.count} messages come from ST's ${joined.file}.`);
      }
    }
    const borrowed=await stBorrowHistory(call,card,rows,library);
    const data=[header,...rows];
    const {target,index,incoming,action}=stPlan(data,candidates,sourceRows,run);
    if(run.preview && target){
      const comparison=run.comparisons.at(-1);
      comparison.lines[comparison.files.indexOf(target.file)]+=' (selected)';
    }
    const sync={sync_count:rows.length,sync_last_id:stId(rows.at(-1))};
    function approve(item){
      if(run.preview || item.createdHere) return;
      if(run.approved===undefined) run.approved=window.confirm(
        'Update matching ST chats in this export? Close those chats in every ST tab first and keep a backup. This can append messages and add branch links. Cancel skips changes to existing chats.');
      if(!run.approved) throw new Error('Existing chat updates declined');
    }
    async function replace(item,next){
      approve(item);
      if(!run.preview) await stWrite(call,card,item.file,next,item.data);
      item.data=next;
      item.cm=stSource(next);
    }
    async function link(parent,index,child){
      const row=parent.data[index], branches=row.extra?.branches ?? [];
      if(!Array.isArray(branches)) throw new Error('Invalid branch list in '+parent.file);
      if(branches.includes(child)) return false;
      const next=parent.data.slice();
      next[index]={...row,extra:{...row.extra,branches:[...branches,child]}};
      await replace(parent,next);
      return true;
    }
    // Copy of a child's rows with its parent link recorded as finished.
    function markLinked(item){
      const [first]=item.data, meta=first.chat_metadata;
      const crushon={...meta.crushon,sync_parent:{...meta.crushon.sync_parent,linked:true}};
      return [{...first,chat_metadata:{...meta,crushon}},...item.data.slice(1)];
    }
    // A branch keeps sync_parent pending from its first save until the parent links to it, then
    // records linked:true and never consults the parent again, so renaming the original chat or
    // editing it before the fork point later cannot block the branch.
    // Returns null when nothing is pending. Otherwise {linked, added} or {warning}.
    async function repairParent(){
      const marker=target.cm.sync_parent;
      if(!marker?.child || marker.linked || marker.child!==target.data[0].chat_metadata.integrity) return null;
      const parent=candidates.find(c=>c.file===marker.file && c!==target);
      // Without a verified fork row, a link could land in the wrong chat or message, so write none.
      if(!parent || !marker.id || stId(parent.data[marker.index])!==marker.id ||
         stId(target.data[marker.child_index ?? marker.index])!==marker.id)
        return {warning:'Could not link '+target.file+' from its original chat '+marker.file+
          '. The original was renamed or deleted in ST, or a message before the fork point changed. Add the link in ST if you want it.'};
      return {linked:true,added:await link(parent,marker.index,target.file)};
    }
    if(action==='unchanged' || action==='append') target.batchBranch=cm.branch_id;
    if(action==='unchanged'){
      const repair=await repairParent();
      if(repair?.warning) run.warnings.push(repair.warning);
      // Record the finished link even when the parent already had it, e.g. after a failed marker save.
      if(!repair?.linked) return '';
      await replace(target,markLinked(target));
      return repair.added ? 'Repaired branch link to '+target.file : 'Recorded finished branch link in '+target.file+' (metadata only)';
    }
    if(action==='append'){
      // Appending to the branch does not need its parent, so a stale parent only warns.
      const repair=await repairParent();
      const [original]=repair?.linked ? markLinked(target) : target.data, meta=original.chat_metadata;
      const added=rows.slice(incoming);
      sync.sync_count=index+added.length;
      const updated={...original,chat_metadata:{...meta,crushon:{...meta.crushon,...sync,leaf_message_id:cm.leaf_message_id}}};
      await replace(target,[updated,...target.data.slice(1),...added]);
      if(repair?.warning) run.warnings.push(repair.warning+' New messages were still appended to '+target.file+'.');
      return (repair?.added ? 'Repaired branch link to '+target.file+'. ' : '')+'Appended '+added.length+' messages to '+target.file;
    }
    const base=Array.from(stSafeName(card.name)).slice(0,42).join('')+' - '+stStamp(ch.header.create_date || ch.header.chat_metadata.exported_at);
    let num=target ? Math.max(2,cm.branch_number||2) : 1;
    let file=num===1?base:base+' - Branch #'+num;
    while(library.names.has(file)) file=base+(target ? ' - Branch #'+(++num) : ' ('+(++num)+')');
    const meta={...header.chat_metadata,integrity:crypto.randomUUID(),crushon:{...cm,...sync}};
    if(target){
      approve(target);
      if(!Array.isArray(target.data[index].extra?.branches ?? [])) throw new Error('Invalid branch list in '+target.file);
      meta.main_chat=target.data[0].chat_metadata.main_chat || target.file;
      meta.crushon.sync_parent={file:target.file,index,child_index:incoming,id:stId(data[incoming]),child:meta.integrity};
    }else if(borrowed && !meta.main_chat){
      // A chat started from another chat's history is a branch of it.
      meta.main_chat=borrowed.main;
    }
    header.chat_metadata=meta;
    if(!run.preview){
      await stWrite(call,card,file,data,undefined,run.newCards.has(card.avatar));
      // The chats folder exists now, so a later listing error is a real error.
      run.newCards.delete(card.avatar);
    }
    library.names.add(file);
    const entry={file,data,cm:meta.crushon,createdHere:true,batchBranch:cm.branch_id};
    library.entries.push(entry);
    if(!target) return 'Created '+file;
    try{ await link(target,index,file); }
    catch(e){ throw new Error('Created '+file+' but could not link from '+target.file+'. Retry this export. '+e.message); }
    try{ await replace(entry,markLinked(entry)); }
    catch(e){ throw new Error('Branched '+target.file+' → '+file+' and linked it, but could not record the finished link in '+file+'. '+e.message); }
    return 'Branched '+target.file+' after message '+index+' → '+file;
  }

  // items: [{name, data}] from any export path. Returns a short text report.
  async function stSendEntries(items,preview=false){
    // newCards: avatars of cards imported in this send whose chats folder ST has not created yet.
    const generation=ST.generation, run={preview,newCards:new Set(),warnings:[],comparisons:[],excerpts:[]};
    const call=async(path,json)=>{
      if(ST.generation!==generation || !ST.connected) throw new Error('ST connection changed. Retry.');
      const result=await stCall(path,{json});
      if(ST.generation!==generation) throw new Error('ST connection changed. Retry.');
      return result;
    };
    const out = {preview:run.preview, changes:[], cards: 0, cardsHad: 0, chatsHad: 0, failed: [], skipped: [], warnings: run.warnings};
    if(stSending){ out.failed.push('Another send is running'); return stSendReport(out); }
    stSending=true;
    const previous=stPending;
    stPending=null;
    let readAll=false;
    try{
      if(!ST.enabled || !ST.connected) throw new Error('SillyTavern disconnected before export');
      const cards = [], chats = [];
      for(const it of items){
        const n = String(it.name || '').toLowerCase();
        if(n.endsWith('.png') && it.data instanceof Uint8Array) cards.push(it);
        else if(n.endsWith('.jsonl')){
          const text = typeof it.data === 'string' ? it.data : new TextDecoder().decode(it.data);
          const lines = text.split('\n').filter(Boolean);
          let header;
          try{ header = JSON.parse(lines[0]); }catch(_){ out.failed.push(it.name + ': unreadable header'); continue; }
          const cm = header?.chat_metadata?.crushon || {};
          if(cm.kind === 'memory' || cm.capture === 'memory'){ out.skipped.push(it.name + ' (memories are not sent to SillyTavern)'); continue; }
          chats.push({name: it.name, header, rows: lines.slice(1).map(l => JSON.parse(l)), cm});
        }
      }
      if(!cards.length && !chats.length) return stSendReport(out);

      updatePrompt('Connecting to SillyTavern…', {ok:false, cancel:false});
      let known = await stLoadCharacters();
      const persona = chats.length ? await stPersonaName() : '';

      // Partial cards: the creator hid the definition, so the card has no
      // personality, scenario or example dialogue. Ask before importing them.
      const label = c => c.name.replace(/^.*\//, '').replace(/\.png$/i, '');
      const partial = new Set(cards.filter(c => {
        const id = pngCardCrushonId(c.data);
        return !(id && known.has(id)) && pngCardPartial(c.data);
      }));
      if(partial.size){
        const names = [...partial].map(label);
        const what = `${names.length} partial card${names.length === 1 ? '' : 's'} (the creator hid the definition, so no personality, scenario or example dialogue; only the description and greeting)`;
        if(run.preview){
          run.warnings.push(`${what} would be added: ${names.join(', ')}. The real send asks before adding them.`);
        }else{
          const choice = await stAsk(
            `${what}:\n${names.map(n => '• ' + n).join('\n')}\n\nSend them anyway, skip them, or cancel the whole send? Chats for a skipped character only go through if ST already has its card.`,
            {okText:'Send anyway', extraText:'Skip these', cancelText:'Cancel send'});
          if(choice === 'cancel'){
            out.cancelled = true;
            if(previous && previous.items === items) stPending = previous;
            return stSendReport(out);
          }
          if(choice === 'ok') partial.clear();
          else names.forEach(n => out.skipped.push(n + '.png (partial card, skipped)'));
        }
      }

      // 1) cards first, so chats have something to attach to
      let done = 0;
      for(const c of cards){
        done++;
        updatePrompt(`${run.preview?'Previewing':'Sending to'} SillyTavern… card ${done}/${cards.length}`, {ok:false, cancel:false});
        const id = pngCardCrushonId(c.data);
        if(id && known.has(id)){ out.cardsHad++; continue; }
        if(!run.preview && partial.has(c)) continue;
        try{
          if(run.preview){
            out.cards++;
            // Let this card's chats preview as new chats instead of failing.
            if(id) known.set(id, {avatar:'\0preview:'+id, name:label(c), previewNew:true});
            continue;
          }
          if(ST.generation!==generation || !ST.connected) throw new Error('ST connection changed');
          const form = new FormData();
          form.append('avatar', new Blob([c.data], {type: 'image/png'}), stSafeName(c.name.replace(/^.*\//, '')));
          form.append('file_type', 'png');
          const res = await stCall('/api/characters/import', {form});
          if(!res || res.error || !res.file_name) throw new Error('SillyTavern could not read the card');
          out.cards++;
          known = await stLoadCharacters();
          const added = id && known.get(id);
          if(added && (added.avatar === res.file_name || added.avatar === res.file_name + '.png')) run.newCards.add(added.avatar);
        }catch(e){ out.failed.push(c.name + ': ' + (e?.message || e)); }
      }

      // 2) chats, trunk branches before the branches that hang off them
      chats.sort((a, b) => String(a.cm.chat_id || '').localeCompare(String(b.cm.chat_id || '')) || (a.cm.branch_number || 1) - (b.cm.branch_number || 1));
      const libraries=new Map();
      done = 0;
      for(const ch of chats){
        done++;
        updatePrompt(`${run.preview?'Previewing':'Sending to'} SillyTavern… chat ${done}/${chats.length}`, {ok:false, cancel:false});
        try{
          const card = known.get(String(ch.cm.character_id || '').toLowerCase());
          if(card===null) throw new Error('Multiple ST cards have this CrushOn ID');
          if(!card) throw new Error(run.preview ? 'Preview requires an existing ST card' : 'No matching ST card. Enable CHAR to send it too.');
          if(!libraries.has(card.avatar)) libraries.set(card.avatar,card.previewNew ? {names:new Set(),entries:[]} : await stInventory(call,card,run.newCards.has(card.avatar)));
          const result=await stSyncChat(call,card,ch,persona,libraries.get(card.avatar),run);
          if(result) out.changes.push(result);
          else out.chatsHad++;
        }catch(e){ libraries.clear(); out.failed.push(ch.name + ': ' + (e?.message || e)); }
      }
      readAll=true;
    }catch(e){
      out.failed.push(String(e?.message || e));
    }finally{ stSending=false; }
    if(preview){
      lastPreviewExcerpts=run.excerpts;
      out.comparisons=run.comparisons.map(c=>[`Comparison for ${c.branch}:`,...c.lines].join('\n'));
      out.hasExcerpts=!!run.excerpts.length;
      // Per-file problems still allow a send: a card that preview could not
      // add, for example, gets added for real. A broken connection does not.
      if(readAll && ST.connected && ST.generation===generation){
        stPending={items, generation};
        out.pending=true;
      }
    }
    return stSendReport(out);
  }

  function stSendReport(out){
    const lines = [];
    if(out.cards || out.cardsHad) lines.push(`SillyTavern: ${out.cards} card${out.cards === 1 ? '' : 's'} added${out.cardsHad ? `, ${out.cardsHad} already there` : ''}.`);
    if(out.changes.length || out.chatsHad){
      lines.push(`ST chats: ${out.changes.length} changes, ${out.chatsHad} unchanged.`);
      for(const change of out.changes) lines.push(change);
    }
    if(out.preview) lines.unshift('PREVIEW ONLY — proposed results. No changes made in ST.');
    if(out.cancelled) lines.unshift('Send cancelled. Nothing was changed in ST.');
    if(out.skipped.length) lines.push(`${out.skipped.length} file(s) skipped:`, ...out.skipped);
    if(out.warnings?.length){
      lines.push(`${out.warnings.length} warning(s):`);
      out.warnings.forEach(w => lines.push('– ' + w));
    }
    if(out.failed.length){
      lines.push(`${out.failed.length} problem(s) sending to SillyTavern:`);
      out.failed.forEach(f => lines.push('– ' + f));
    }
    if(out.comparisons?.length) lines.push('',...out.comparisons);
    if(out.hasExcerpts) lines.push('Debug → Inspect text differences for private excerpts (first 20).');
    if(out.pending) lines.push('', 'Happy with this? Send these to ST now applies it from the copy already read, without reading CrushOn again. ST is checked again before anything is written.');
    return {text: lines.join('\n'), out};
  }

  // ---------- CSS ----------
  const CSS = `

  #coBox{position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;gap:4px;padding:4px;background:rgba(15,15,16,.82);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border:1px solid #2a2a2a;border-radius:10px;transform-origin:bottom right;opacity:.65;transition:opacity .15s ease;touch-action:none}
  #coBox:hover{opacity:1}
  #coBox button{width:32px;height:32px;padding:0;display:flex;align-items:center;justify-content:center;border-radius:6px;border:1px solid #333;background:#1a1a1b;color:#aaa;font:9px/1 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.4px;font-weight:600;cursor:pointer;touch-action:manipulation;transition:background .12s,border-color .12s,color .12s,transform .06s;user-select:none;-webkit-user-select:none}
  #coBox button:hover{border-color:#555;color:#eee;background:#222}
  #coBox button:active{transform:scale(.92)}
  #coBox button[hidden]{display:none}
  #coBox button.st{color:#ffc48c;border-color:#9d6433}
  #coBox button.st.on{color:#291300;background:#ffa449;border-color:#ffd2a4}
  #coBox button.on{border-color:#2e7;background:rgba(20,80,40,.55);color:#9f9}
  #coBox button.coGo{border-color:#2e7;background:linear-gradient(#1e5,#0a3);color:#fff;font-size:16px;font-weight:400;letter-spacing:0}
  #coBox button.coGo:hover{background:linear-gradient(#2f6,#1b4)}
  #coBox button.coGo.busy{background:linear-gradient(#a83,#640);border-color:#c95;color:#ffd}
  #coBox button.coScope{font-size:10px}
  #coBox button.coScope.one{border-color:#a6f;background:rgba(95,45,160,.65);color:#eadcff}
  #coBox button.coScope.one:hover{background:rgba(115,60,190,.8)}
  #coBox button.coScope.all{border-color:#f55;background:rgba(160,30,30,.65);color:#ffdede}
  #coBox button.coScope.all:hover{background:rgba(190,40,40,.8)}
  #coBox button#coCfg{font:22px/1 system-ui,-apple-system,"Segoe UI Symbol",sans-serif;color:#ddd}
  #coBox button#coMin{font:18px/1 system-ui,-apple-system,sans-serif;color:#ccc}
  #coBox[data-collapsed="1"] button:not(#coMin){display:none}


  .coMenu{max-height:calc(100vh - 90px);overflow-y:auto;position:fixed;background:#151515;color:#fff;border:1px solid #3a3a3a;border-radius:10px;box-shadow:0 10px 32px #000b;display:none;min-width:240px;padding:6px;z-index:2147483647}
  .coMenu button{display:block;width:100%;text-align:left;margin:2px 0;padding:8px 10px;background:#1b1b1c;color:#fff;border:1px solid #333;border-radius:8px;cursor:pointer}
  .coMenu .coHead{padding:8px 10px 3px;font:600 10px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.8px;color:#888}
  .coMenu .coSub{display:none;margin-left:12px}
  .coMenu .coSub.open{display:block}

  .coFloating{position:fixed;z-index:2147483647;background:#0f0f10;color:#e6e6e6;border:1px solid #333;border-radius:10px;transform-origin:top left}

  #coPrompt.coFloating{display:none;max-width:460px;width:min(92vw,460px);border-radius:12px;padding:12px 14px;font:13px/1.45 system-ui,-apple-system,Segoe UI,Roboto,Arial;box-shadow:0 18px 48px #000a}
  #coPrompt .title{font-weight:700;margin:-12px -14px 6px;padding:12px 14px 4px;user-select:none;-webkit-user-select:none}
  #coPrompt .msg{white-space:pre-wrap;word-break:break-word;max-height:55vh;overflow-y:auto}
  #coNativeSelection{position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;flex-wrap:wrap;align-items:center;gap:8px;width:max-content;box-sizing:border-box;max-width:95vw;padding:8px 12px;border-radius:10px;background:#222;color:white;font:14px system-ui;box-shadow:0 2px 12px #0008}
  #coNativeSelection button{background:#47404c;color:white;border-radius:5px;padding:5px 9px}
  #coNativeSelection button:disabled{opacity:.5}
  a.coNativeStatic{position:relative}
  button.coNativeCheck{position:absolute;top:4px;left:4px;z-index:5;width:30px;height:30px;background:#252525;color:white;border:2px solid white;border-radius:5px;box-shadow:0 1px 4px #000}
  button.coNativeCheck[aria-checked="true"]{background:#883575}
  button.coNativeCheck[aria-checked="true"]::after{content:'✓'}
  button.coNativeCheck{display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;font:bold 16px/1 system-ui}
  button.coNativeCheck.coNativeCover{background:#0004;border:3px solid white;box-shadow:inset 0 0 0 1px #000a,0 1px 4px #000;font-size:28px}
  button.coNativeCheck.coNativeCover:hover{background:#0003}
  button.coNativeCheck.coNativeCover[aria-checked="true"]{background:#883575b3;border-color:#ffb3ec}
  #coPrompt .row{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
  #coPrompt button{padding:10px 12px;border-radius:8px;border:1px solid #3a3a3a;background:#1b1b1c;color:#fff;cursor:pointer}
  #coPrompt .accent{border-color:#2e7;background-image:linear-gradient(#1e5,#0a3)}
  #coPrompt .danger{border-color:#b44;background-image:linear-gradient(#d44,#700)}
  #coPrompt .neutral{border-color:#777;background-image:linear-gradient(#555,#333)}
  input#coScaleSlider{width:100%}

  #coHelp.coFloating{display:none;min-width:300px;max-width:min(92vw,680px)}
  #coHelp header{user-select:none;-webkit-user-select:none;display:flex;gap:8px;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #333;background:#111;border-radius:10px 10px 0 0}
  #coHelpClose{padding:6px 8px;font-size:12px;border:1px solid #333;color:#fff;background:#222;cursor:pointer}
  #coHelp .coHelpBody{padding:4px 16px 14px;font:13px/1.55 system-ui,-apple-system,Segoe UI,Roboto,Arial;max-height:min(70vh,640px);overflow:auto}
  #coHelp h3{margin:16px 0 6px;padding-bottom:4px;border-bottom:1px solid #2c2c2c;font-size:12px;letter-spacing:.8px;text-transform:uppercase;color:#9a9a9a}
  #coHelp p{margin:0 0 9px}

  `;
  (typeof GM_addStyle === 'function'
    ? GM_addStyle
    : (css => { const s=document.createElement('style'); s.textContent=css; (document.head||document.documentElement).appendChild(s); }))(CSS);

  // ---------- utils ----------
  const $  = (s,r)=> (r||document).querySelector(s);
  const qsa= (s,r)=> Array.from((r||document).querySelectorAll(s));
  const el = (t,a)=>{const e=document.createElement(t); if(a) for(const k in a){k==='textContent'?e.textContent=a[k]:e.setAttribute(k,a[k])} return e};
  const ts = ()=> new Date().toISOString().replace(/[:.]/g,'-');
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const escapeHtml = s => String(s).replace(/[&<>"']/g, c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
  const stripHTML = s => { const d=document.createElement('div'); d.innerHTML=s; return (d.textContent||'').replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim(); };

  // ---------- CrushOn CDN image proxy bypass ----------
  // CrushOn sometimes asks img.cocdn.co to resize an image that still exists
  // at cdn.crushon.ai. Rewrite ONLY these known proxy URLs to the original.
  // Runs locally; does not replace or re-upload the character's stored image.
  const IMAGE_ATTRS = [
    'srcset', 'src', 'data-srcset', 'data-src', 'data-original',
    'data-lazy-srcset', 'data-lazy-src', 'poster', 'style'
  ];
  const IMAGE_PROXY_RE = /(?:https?:)?\/\/img\.cocdn\.co\/_image\/(?:cover|optimize)\/((?:https?:)?\/\/cdn\.crushon\.ai\/[^\s"'()<>,]+)/gi;
  const IMAGE_SELECTOR = IMAGE_ATTRS.map(
    a => '[' + a + '*="img.cocdn.co"]'
  ).join(',');

  // q and w belong to the image transformer rather than the stored picture.
  function directImageUrl(url){
    if(typeof url !== 'string' || !url.includes('img.cocdn.co')) return url;
    return url.replace(IMAGE_PROXY_RE, (proxy, embedded) => {
      try {
        const unescaped = decodeURIComponent(embedded);
        const direct = new URL(unescaped.startsWith('//') ? 'https:' + unescaped : unescaped);
        if(direct.protocol !== 'https:' || direct.hostname !== 'cdn.crushon.ai') return proxy;
        direct.searchParams.delete('q');
        direct.searchParams.delete('w');
        return direct.href;
      }catch(_){ return proxy; }
    });
  }

  let IMAGE_FIX_ENABLED = coGetValue('co_image_proxy_fix', true) !== false;

  function fixImageElement(element){
    if(!IMAGE_FIX_ENABLED || !element || element.nodeType !== 1) return;
    for(const attr of IMAGE_ATTRS){
      const current = element.getAttribute(attr);
      if(!current || !current.includes('img.cocdn.co')) continue;
      const fixed = directImageUrl(current);
      if(fixed !== current) element.setAttribute(attr, fixed);
    }
  }

  function fixImageTree(root){
    if(!IMAGE_FIX_ENABLED || !root) return;
    if(root.nodeType === 1) fixImageElement(root);
    if(typeof root.querySelectorAll === 'function'){
      for(const child of root.querySelectorAll(IMAGE_SELECTOR)) fixImageElement(child);
    }
  }

  function setImageFixEnabled(on){
    IMAGE_FIX_ENABLED = !!on;
    coSetValue('co_image_proxy_fix', IMAGE_FIX_ENABLED);
    updateToolsMenuLabels();
    if(IMAGE_FIX_ENABLED) fixImageTree(document.documentElement);
    // Disabling leaves successfully restored images intact; subsequent proxy
    // URLs from navigation/lazy loading are no longer rewritten.
  }

  function startImageFix(){
    const root = document.documentElement;
    if(!root) return;
    // The browser may already have loaded the page (document-idle). Catch both
    // existing pictures and React/Next.js's later DOM and lazy-load updates.
    const observer = new MutationObserver(changes => {
      if(!IMAGE_FIX_ENABLED) return;
      for(const change of changes){
        if(change.type === 'attributes') fixImageElement(change.target);
        else for(const added of change.addedNodes) fixImageTree(added);
      }
    });
    observer.observe(root, {
      attributes: true,
      attributeFilter: IMAGE_ATTRS,
      childList: true,
      subtree: true
    });
    fixImageTree(root);
  }

  if(document.documentElement) startImageFix();
  else document.addEventListener('DOMContentLoaded', startImageFix, {once:true});

  // ---------- scale ----------
  let UI_SCALE = (function(){ try{ const v=coGetValue('co_ui_scale', 1); return (typeof v==='number' && v>0)? v : 1; }catch(_){ return 1; } })();
  function applyScale(k){
    UI_SCALE = k;
    ['#coBox','#coPrompt','#coHelp','#coMenuExport','#coMenuTools'].forEach(sel=>{
      const n=$(sel); if(n) n.style.transform=`scale(${k})`;
    });
  }

  let PNG_FOLDER = null;

  // ---------- settings menu labels ----------
  function updateToolsMenuLabels(){
    const introBtn=$('#coIntroMode');
    if(introBtn) introBtn.textContent='Character intro: '+({off:'OFF',html:'HTML',md:'Markdown',both:'HTML + Markdown'})[introMode];
    const folderBtn=$('#coPngFolder');
    if(folderBtn) folderBtn.textContent = PNG_FOLDER ? `Use browser downloads (leave ${PNG_FOLDER.name})` : 'Choose PNG save folder…';
    const imgBtn=$('#coToggleImages');
    if(imgBtn) imgBtn.textContent = 'Restore missing pictures: ' + (IMAGE_FIX_ENABLED ? 'ON' : 'OFF');
    const branchBtn=$('#coToggleBranches');
    if(branchBtn) branchBtn.textContent = 'Include branches: ' + (INCLUDE_BRANCHES ? 'ON' : 'OFF');
    const regBtn=$('#coToggleRegens');
    if(regBtn) regBtn.textContent = 'Keep regenerations: ' + (KEEP_REGENS ? 'ON' : 'OFF');
    const memBtn=$('#coToggleMemories');
    if(memBtn) memBtn.textContent = 'Include memories in Master export: ' + (MASTER_MEMORIES ? 'ON' : 'OFF');
    const contBtn=$('#coToggleContinue');
    if(contBtn) contBtn.textContent = 'Skip "continue" messages: ' + (SKIP_CONTINUE ? 'ON' : 'OFF');
  }

  // ---------- export options ----------
  let INCLUDE_BRANCHES = coGetValue('co_include_branches', false) === true;
  function setIncludeBranches(on){
    INCLUDE_BRANCHES=on;
    coSetValue('co_include_branches', on);
    updateToolsMenuLabels();
    updateScopeLabels();
  }
  // CrushOn only ever shows the newest version of a reply. Off: exports keep
  // just the reply the chat continued from (the newest, at a dead end). On:
  // the other versions are kept as SillyTavern swipes in the .jsonl.
  let KEEP_REGENS = (function(){ try{ return coGetValue('co_keep_regens', false) === true; }catch(_){ return false; } })();
  // On: user messages that only say "continue" are left out of every export.
  let SKIP_CONTINUE = (function(){ try{ return coGetValue('co_skip_continue', true) !== false; }catch(_){ return true; } })();
  // On: Master export also saves your memories (Memories/ folder in the .zip).
  let MASTER_MEMORIES = (function(){ try{ return coGetValue('co_master_memories', true) !== false; }catch(_){ return true; } })();
  function setMasterMemories(on){
    MASTER_MEMORIES=!!on;
    try{ coSetValue('co_master_memories', MASTER_MEMORIES); }catch(_){}
    updateToolsMenuLabels();
  }
  function setKeepRegens(on){
    KEEP_REGENS=!!on;
    try{ coSetValue('co_keep_regens', KEEP_REGENS); }catch(_){}
    updateToolsMenuLabels();
  }
  function setSkipContinue(on){
    SKIP_CONTINUE=!!on;
    try{ coSetValue('co_skip_continue', SKIP_CONTINUE); }catch(_){}
    updateToolsMenuLabels();
  }
  // "continue", any case, optionally wrapped in */_/quotes/brackets and
  // followed by . ! ? or … — and nothing else.
  function isContinueText(s){
    const t=String(s||'').replace(/[*_~`"'“”‘’()[\]]/g,'').replace(/[\s.!?…]+$/,'').trim().toLowerCase();
    return t==='continue';
  }

  // ---------- drag + persistence ----------
  function clamp(v,min,max){ return Math.max(min, Math.min(max, v)); }
  function viewportWH(){ return { w:(window.visualViewport?.width||window.innerWidth), h:(window.visualViewport?.height||window.innerHeight) }; }
  function centerInViewport(el){
    const {w,h}=viewportWH();
    const prev = el.style.display;
    if(prev==='none') el.style.display='block';
    const r=el.getBoundingClientRect();
    const L = Math.max(8, (w - r.width)/2);
    const T = Math.max(8, (h - r.height)/2);
    el.style.left=L+'px'; el.style.top=T+'px'; el.style.right='auto'; el.style.bottom='auto';
    if(prev==='none') el.style.display='none';
  }
  function isWayOffscreen(el){
    const {w,h}=viewportWH();
    const r=el.getBoundingClientRect();
    return (r.right < 32) || (r.bottom < 32) || (r.left > w-32) || (r.top > h-32);
  }
  function ensureInViewport(el){
    const pad=8, {w,h}=viewportWH();
    const r=el.getBoundingClientRect();
    if(isWayOffscreen(el)){ centerInViewport(el); return; }
    const left = clamp(r.left, pad, Math.max(pad, w - r.width - pad));
    const top  = clamp(r.top , pad, Math.max(pad, h - r.height - pad));
    el.style.left = left + 'px';
    el.style.top  = top  + 'px';
    el.style.right='auto'; el.style.bottom='auto';
  }
  // A hidden element measures 0×0 at (0,0); saving that would park the window
  // in the top-left corner next time (e.g. a silent capture closing a prompt
  // that was never shown).
  function savePos(key, el){ try{ const r = el.getBoundingClientRect(); if(!r.width && !r.height) return; coSetValue(key, {left: r.left, top: r.top}); }catch{} }
  function restorePos(key, el){
    try{ const v = coGetValue(key, null);
      // (0,0) is what a hidden window used to save; treat it as no position.
      if(v && typeof v.left==='number' && typeof v.top==='number' && (v.left || v.top)){
        el.style.left = v.left + 'px'; el.style.top  = v.top  + 'px'; el.style.right='auto'; el.style.bottom='auto'; return true;
      }
    }catch{}
    return false;
  }

  function makeDraggable(el, posKey, handle){
    if(!el || !handle) return;
    let startX=0, startY=0, offX=0, offY=0, down=false;
    const start = (cx, cy)=>{ const r=el.getBoundingClientRect(); startX=cx; startY=cy; offX=r.left; offY=r.top; down=true; };
    const move = (cx, cy)=>{ if(!down) return; el.style.left=(offX + (cx-startX))+'px'; el.style.top =(offY + (cy-startY))+'px'; el.style.right='auto'; el.style.bottom='auto'; };
    const end = ()=>{ if(!down) return; down=false; ensureInViewport(el); if(posKey) savePos(posKey, el); };
    handle.style.cursor='move';
    // Buttons inside the drag area (e.g. Close) still just click.
    handle.addEventListener('mousedown', e=>{ if(e.target.closest('button')) return; e.preventDefault(); start(e.clientX, e.clientY); });
    document.addEventListener('mousemove', e=>move(e.clientX, e.clientY));
    document.addEventListener('mouseup', end);
    handle.addEventListener('touchstart', e=>{ if(e.target.closest('button')) return; const t=e.touches[0]; e.preventDefault(); start(t.clientX, t.clientY); }, {passive:false});
    document.addEventListener('touchmove', e=>{ const t=e.touches?.[0]; if(!t) return; move(t.clientX, t.clientY); }, {passive:false});
    document.addEventListener('touchend', end);
  }

  // Whole-bar drag (background only; buttons still click normally)
  function makeBarDraggable(el, posKey){
    if(!el) return;
    let sx=0, sy=0, ox=0, oy=0, down=false, moved=false;

    const start = (cx,cy)=>{
      const r = el.getBoundingClientRect();
      sx=cx; sy=cy;
      ox = r.left;
      oy = r.top;
      down = true; moved = false;
    };
    const move = (cx,cy,ev)=>{
      if(!down) return;
      const dx = cx - sx, dy = cy - sy;
      if(!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      moved = true;
      el.style.left   = (ox + dx) + 'px';
      el.style.top    = (oy + dy) + 'px';
      el.style.right  = 'auto';
      el.style.bottom = 'auto';
      if(ev && ev.cancelable) ev.preventDefault();
    };
    const end = ()=>{
      if(!down) return;
      down = false;
      if(moved){
        ensureInViewport(el);
        if(posKey) savePos(posKey, el);
      }
    };

    el.addEventListener('mousedown', e=>{
      if(e.target.closest('button')) return;
      e.preventDefault();
      start(e.clientX, e.clientY);
    });
    el.addEventListener('touchstart', e=>{
      if(e.target.closest('button')) return;
      const t = e.touches?.[0]; if(!t) return;
      start(t.clientX, t.clientY);
    }, {passive:true});

    document.addEventListener('mousemove', e=>move(e.clientX, e.clientY, e));
    document.addEventListener('touchmove', e=>{
      const t = e.touches?.[0]; if(!t) return;
      move(t.clientX, t.clientY, e);
    }, {passive:false});

    document.addEventListener('mouseup', end);
    document.addEventListener('touchend', end);
  }

  function clampVisiblePopups(){
    ['#coPrompt','#coHelp'].forEach(sel=>{
      const n=$(sel);
      if(n && n.style.display!=='none'){ ensureInViewport(n); }
    });
  }
  window.addEventListener('resize', clampVisiblePopups);
  window.addEventListener('orientationchange', clampVisiblePopups);
  try{ window.visualViewport?.addEventListener('resize', clampVisiblePopups); }catch(_){}

  // ---------- robust UI boot ----------
  function ensureUI(){
    if(!$('#coBox')){
      try{ buildMainUI(); }catch(e){}
      if($('#coBox') && coGetValue(NATIVE_SELECTION_OPEN_KEY,false)) try{ startNativeSelection(); }catch(e){}
      return;
    }
    const box=$('#coBox');
    if(getComputedStyle(box).display==='none') box.style.display='';
    applyScale(UI_SCALE);
  }
  if(document.readyState==='complete' || document.readyState==='interactive') ensureUI();
  else document.addEventListener('DOMContentLoaded', ensureUI, {once:true});
  // UI reboots only when CrushOn replaces/removes our toolbar or page body.
  // Don't scan the full chat DOM on every token, image, or message mutation.
  let uiRebootPending = false;
  function scheduleUIReboot(){
    if(uiRebootPending) return;
    uiRebootPending = true;
    requestAnimationFrame(()=>{ uiRebootPending=false; ensureUI(); });
  }
  const uiRootObserver = new MutationObserver(changes=>{
    if(changes.some(m => [...m.removedNodes].some(n =>
      n.nodeType===1 && (n.id==='coBox' || n.contains?.($('#coBox')) || n.tagName==='BODY')
    ))) scheduleUIReboot();
  });
  try{ uiRootObserver.observe(document.documentElement,{childList:true}); }catch(_){}
  function observeUIBody(){
    if(!document.body) return;
    const toolbar = $('#coBox');
    const watch = new MutationObserver(changes=>{
      if(changes.some(m=>[...m.removedNodes].some(n=>n===toolbar || n.contains?.(toolbar)))) scheduleUIReboot();
    });
    watch.observe(document.body,{childList:true});
  }
  if(document.body) observeUIBody();
  else document.addEventListener('DOMContentLoaded', observeUIBody, {once:true});
  setTimeout(scheduleUIReboot,1200);

  // ---------- state ----------
  let CHAT_CONTAINER = null;
  const records=[]; const seen=new Set();
  // character profile captured alongside the chat log: {c, id, source, gate, q}
  let CHAR = null;
  let CAPTURE_SOURCE = 'none';
  let CAPTURE_NOTE = '';
  let LAST_TREE_NOTE = '';
  // ERP/SillyTavern capture facts for chat_metadata.crushon (see exportSillyTavernJSONL).
  let CAPTURE_META = {capture:'none', complete:false, pages_fetched:0, stopped_early:false};
  let SPEAKER_SIG = (function(){ try{ return coGetValue('co_speaker_sig', null);}catch(_){ return null; } })();
  let AI_NAME_SNAPSHOT = (function(){ try{ return coGetValue('co_ai_name_snapshot', null);}catch(_){ return null; } })();

  // Format toggles for the top bar
  const EXPORT_FORMATS = {
    char: coGetValue('co_fmt_char', false),
    chat: coGetValue('co_fmt_chat', false),
    png:   (()=>{ try{ return coGetValue('co_fmt_png',   true); }catch(_){ return true; } })(),
    jsonl: (()=>{ try{ return coGetValue('co_fmt_jsonl', true); }catch(_){ return true; } })(),
    txt:   (()=>{ try{ return coGetValue('co_fmt_txt',   true); }catch(_){ return true; } })(),
  };
  // Collapsed: the bar shrinks to its + button. Remembered across reloads.
  let BAR_COLLAPSED = (()=>{ try{ return coGetValue('co_bar_collapsed', false) === true; }catch(_){ return false; } })();

  // ONE exports the open storyline; ALL exports every storyline for this character.
  let EXPORT_SCOPE = (()=>{ try{ return coGetValue('co_scope', 'one')==='all' ? 'all' : 'one'; }catch(_){ return 'one'; } })();
  function setScope(scope){
    EXPORT_SCOPE = scope==='all' ? 'all' : 'one';
    try{ coSetValue('co_scope', EXPORT_SCOPE); }catch(_){}
    updateScopeLabels();
  }
  function isCharacterOnlyExport(){
    return (introMode!=='off' || EXPORT_FORMATS.png || sendFormat('char')) && !sendFormat('chat') && !EXPORT_FORMATS.jsonl && !EXPORT_FORMATS.txt && !!pageCharacterId();
  }
  function updateScopeLabels(){
    const b = $('#coScope');
    if(b){
      b.textContent = EXPORT_SCOPE==='all' ? 'ALL' : 'ONE';
      b.className = 'coScope '+EXPORT_SCOPE;
      b.title = EXPORT_SCOPE==='all'
        ? 'ALL: export every storyline for this character. Click for ONE.'
        : 'ONE: export the open storyline. Click for ALL.';
    }
    const go = $('#coGo');
    if(go) go.title = (isCharacterOnlyExport() ? 'Export selected character files'
      : EXPORT_SCOPE==='all' ? 'Export all storylines for this character (.zip)'
      : INCLUDE_BRANCHES ? 'Export all branches of the open storyline (.zip)' : 'Export the visible chat');
    const master = $('#coMaster');
    if(master) master.textContent = 'Master export: every chat (.zip)';
  }

  function setFormat(key, on){
    EXPORT_FORMATS[key] = !!on;
    try{ coSetValue('co_fmt_'+key, EXPORT_FORMATS[key]); }catch(_){}
    const b = $('#coBtn_'+key);
    if(b){
      b.classList.toggle('on', EXPORT_FORMATS[key]);
      b.setAttribute('aria-pressed', String(EXPORT_FORMATS[key]));
    }
    updateScopeLabels();
  }

  // ---------- selectors ----------
  const SEL_CONTAINER = '#chat-container';
  // Updated: descendant matching so AI rows nested under div.w-full are found
  const SEL_GROUPS = '#chat-container :is(div.relative.flex.w-full.items-start, div.group.relative.flex.w-full.items-start)';
  // Updated: include .prose fallback
  const SEL_MARKDOWN_BLOCK = "[class*='MarkdownText_'], .prose";

  // ---------- UI ----------
  buildMainUI();

  function buildMainUI(){
    if($('#coBox')) return;

    // ---- the bar ----
    const bar = el('div',{id:'coBox'});
    bar.setAttribute('role','toolbar');
    bar.setAttribute('aria-label','CrushOn Exporter');

    const mkTog = (key,label,title)=>{
      const b = el('button',{type:'button',title});
      b.id = 'coBtn_'+key;
      b.textContent = label;
      b.setAttribute('aria-pressed', String(EXPORT_FORMATS[key]));
      if(EXPORT_FORMATS[key]) b.classList.add('on');
      b.onclick = ()=>setFormat(key, !EXPORT_FORMATS[key]);
      return b;
    };

    const bPng   = mkTog('png',   'PNG',   'Export character card as PNG');
    const bJsonl = mkTog('jsonl', 'JSONL', 'Export chat as SillyTavern .jsonl');
    const bTxt   = mkTog('txt',   'TXT',   'Export chat as plain .txt');

    const bGo = el('button',{id:'coGo',type:'button',title:'Capture and export selected formats'});
    bGo.className = 'coGo';
    bGo.textContent = '↓';
    bGo.onclick = ()=>exportByScope();

    const bScope = el('button',{id:'coScope',type:'button'});
    bScope.onclick = ()=>setScope(EXPORT_SCOPE==='all' ? 'one' : 'all');

    const bCfg = el('button',{id:'coCfg',type:'button',title:'Settings'});
    bCfg.textContent = '⚙';
    bCfg.onclick = ()=>toggleMenu('export', bCfg);

    const bMin = el('button',{id:'coMin',type:'button'});
    bMin.onclick = ()=>setCollapsed(bar.dataset.collapsed!=='1');

    const bChar = mkTog('char', 'CHAR', 'Send character card to SillyTavern');
    const bChat = mkTog('chat', 'CHAT', 'Send chat to SillyTavern');
    bChar.classList.add('st');
    bChat.classList.add('st');
    bar.append(bPng, bJsonl, bTxt, bChar, bChat, bGo, bScope, bCfg, bMin);
    document.body.appendChild(bar);
    setScope(EXPORT_SCOPE);
    setCollapsed(BAR_COLLAPSED);

    // ---- settings menu ----
    const mExp = el('div',{id:'coMenuExport', class:'coMenu'});
    const head = t=>{ const d=el('div',{class:'coHead'}); d.textContent=t; return d; };
    const toggle = (id,title,fn)=>{ const b=mk('',fn); b.id=id; b.title=title; return b; };

    const debug = el('div',{class:'coSub'});
    debug.append(
      Object.assign(mk('Preview ST changes',()=>previewST()),{id:'coStPreview',title:'Run once for ONE, ALL or selected chats. Local downloads still run.'}),
      mk('Preview ST master export',()=>previewST(true)),
      Object.assign(mk('Send last preview to ST',()=>sendPendingPreview()),{title:'Applies the last preview without reading CrushOn again.'}),
      mk('Inspect text differences (private)…',()=>{
        closeMenus();
        if(!lastPreviewExcerpts) return showPrompt('Run Preview ST changes first.',{cancel:false});
        if(!lastPreviewExcerpts.length) return showPrompt(
          'The last preview found no text mismatches to inspect. Matches via {{user}}, new messages and different branch IDs do not produce excerpts.',
          {cancel:false});
        showPrompt('Private chat excerpts from the last preview (up to 20). Do not share without reviewing.\n\n'+lastPreviewExcerpts.join('\n\n'),
          {cancel:false,extra:true,extraText:'Clear excerpts',onExtra:()=>{
            lastPreviewExcerpts=null;
            $('#coPromptMsg').textContent='';
            hidePrompt();
          }});
      }),
      mk('Dump character data', probeCharacterData),
      mk('Dump history response', dumpHistoryResponse),
      mk('Calibrate speakers', manualCalibrate)
    );
    const bDebug = mk('Debug ▸', ()=>{
      const open=debug.classList.toggle('open');
      bDebug.textContent = open ? 'Debug ▾' : 'Debug ▸';
      placeMenu(mExp, bCfg);
    });
    bDebug.title = 'Troubleshooting tools for when CrushOn changes something';

    mExp.append(
      (()=>{ const b=mk('Master export: every chat (.zip)', ()=>exportAllChats()); b.id='coMaster'; return b; })(),
      mk('Export selected chats…', startNativeSelection),
      mk('Memories only (.zip)', ()=>exportAllMemories()),
      mk('HTML export (this chat)', exportHTML),

      divider(true),
      head('SILLYTAVERN'),
      Object.assign(mk('', stToggle), {id:'coStEnable'}),
      Object.assign(mk('', stAskUrl), {id:'coStUrl'}),
      Object.assign(mk('Test SillyTavern connection', ()=>stTest()), {id:'coStTest'}),
      divider(true),
      head('OPTIONS'),
      toggle('coIntroMode','Click to cycle OFF / HTML / Markdown / both. Saved locally with ↓ or in chat ZIPs.',()=>{
        introMode=introModes[(introModes.indexOf(introMode)+1)%introModes.length];
        coSetValue('co_intro_mode',introMode);
        updateToolsMenuLabels();
        updateScopeLabels();
      }),
      toggle('coToggleMemories', 'On: Master export also saves your memories, in a Memories/ folder beside Chats/', ()=>setMasterMemories(!MASTER_MEMORIES)),
      toggle('coToggleContinue', 'Leave out your messages that only say "continue"', ()=>setSkipContinue(!SKIP_CONTINUE)),
      toggle('coToggleBranches', 'Include every branch of each exported storyline', ()=>setIncludeBranches(!INCLUDE_BRANCHES)),
      toggle('coToggleRegens', 'Off: only the reply the chat continued from. On: the other versions too, as SillyTavern swipes in the .jsonl', ()=>setKeepRegens(!KEEP_REGENS)),
      toggle('coToggleImages', 'Show pictures CrushOn fails to load (display only)', ()=>setImageFixEnabled(!IMAGE_FIX_ENABLED)),
      divider(),
      mk('Resize UI…', showResizeUI),
      mk('Read me', ()=>{
        const h = $('#coHelp');
        h.style.display='block';
        closeMenus();
        centerInViewport(h);
      }),
      bDebug,
      debug
    );
    if(typeof window.showDirectoryPicker === 'function'){
      mExp.querySelector('#coToggleImages').after(
        toggle('coPngFolder', 'Check the selected folder for existing character cards before saving', togglePngFolder)
      );
    }
    document.body.appendChild(mExp);
    setScope(EXPORT_SCOPE); // refresh labels that live in the menu

    document.body.appendChild(buildHelp());
    document.body.appendChild(buildPrompt());

    document.addEventListener('click', e=>{
      if(!(e.target.closest && (
        e.target.closest('#coBox') ||
        e.target.closest('.coMenu') ||
        e.target.closest('#coPrompt') ||
        e.target.closest('#coHelp')
      ))) closeMenus();
    }, true);

    CHAT_CONTAINER = $(SEL_CONTAINER) || CHAT_CONTAINER;
    applyScale(UI_SCALE);

    makeBarDraggable(bar, 'co_pos_box');
    restorePos('co_pos_box', bar);

    updateToolsMenuLabels();
    stRefreshMenu();
    if(ST.enabled) stTest(true);
  }

  // Collapsed: the bar shrinks to its + button (BAR_COLLAPSED, above).
  function setCollapsed(on){
    BAR_COLLAPSED = !!on;
    try{ coSetValue('co_bar_collapsed', BAR_COLLAPSED); }catch(_){}
    const b = $('#coBox'), m = $('#coMin');
    if(b) b.dataset.collapsed = BAR_COLLAPSED ? '1' : '0';
    if(m){
      m.textContent = BAR_COLLAPSED ? '+' : '−';
      m.title = BAR_COLLAPSED ? 'Show the exporter' : 'Collapse the exporter';
    }
    if(BAR_COLLAPSED) closeMenus();
  }

  function divider(strong){
    const d = document.createElement('div');
    d.style.cssText = strong ? 'height:2px;background:#4a4a4a;margin:9px 4px' : 'height:1px;background:#3a3a3a;margin:7px 4px';
    return d;
  }

  function mk(t,fn){const b=document.createElement('button'); b.textContent=t; b.onclick=fn; return b;}

  function toggleMenu(which,btn){
    const id = which==='export' ? '#coMenuExport' : '#coMenuTools';
    const menu=$(id); if(!menu) return;
    const other= which==='export' ? '#coMenuTools' : '#coMenuExport';
    const om=$(other); if(om) om.style.display='none';
    if(menu.style.display==='block'){menu.style.display='none'; return;}
    menu.style.display='block';
    placeMenu(menu, btn);
  }

  // Open above the button; re-run when the menu changes height (Debug ▸).
  function placeMenu(menu, btn){
    const r=btn.getBoundingClientRect();
    const mw = menu.offsetWidth || 260;
    menu.style.left = Math.max(8, Math.min((window.visualViewport?.width||window.innerWidth) - mw - 8, r.left))+'px';
    menu.style.top  = Math.max(8, r.top - menu.offsetHeight - 8)+'px';
  }

  function closeMenus(){ ['#coMenuExport','#coMenuTools'].forEach(s=>{const n=$(s); if(n) n.style.display='none';}); }

  function setStatus(t,c){ const s=$('#coStatus'); if(s){ s.className=c||'muted'; s.textContent=t; } }
  let LAST_SPLIT = '0U/0A';
  function setCounts(split){
    if(split!=null) LAST_SPLIT = split;
    const gg=getGroups(), groups=$('#coGroups'), msgs=$('#coMsgs'), role=$('#coSplit');
    if(groups) groups.textContent=String(gg.length);
    if(msgs) msgs.textContent=String(records.length);
    if(split!=null && role) role.textContent=split;
  }

  // Reflect what's actually in hand: a chat log, a character profile, or both.
  function setCardBadge(){
    const log=$('#coHasLog');
    if(log){
      const n=records.length;
      log.textContent = n ? `${n} msgs` : 'none';
      log.className = n ? 'ok' : 'muted';
    }
    const el=$('#coHasCard'); if(!el) return;
    if(!CHAR){ el.textContent='none'; el.className='muted'; return; }
    if(!CHAR.gate.allowed){ el.textContent='blocked'; el.className='warn'; return; }
    if(!CHAR.q.ok){ el.textContent='unusable'; el.className='warn'; return; }
    const name = (cleanAiNameExact(pick(CHAR.c, CARD_KEYS.name))||'?').slice(0,18);
    el.textContent = CHAR.q.defHidden ? `${name} (partial)` : `${name} (full)`;
    el.className = CHAR.q.defHidden ? 'warn' : 'ok';
  }

  // Fetch the character profile for the current page. Never throws.
  async function captureCharacter(onStep){
    try{
      const found = await findCharacter(onStep);
      if(!found) { CHAR=null; setCardBadge(); return null; }
      const gate = await accessCheck(found.c);
      const q = cardQuality(found.c, found.source);
      CHAR = { c:found.c, id:found.id, source:found.source, gate, q };
    }catch(_){ CHAR=null; }
    setCardBadge();
    return CHAR;
  }

  // One-line human summary of the character half of a capture.
  function charSummary(){
    if(!CHAR) return 'Character profile: not found on this page.';
    if(!CHAR.gate.allowed) return `Character profile: blocked — ${CHAR.gate.why}.`;
    if(!CHAR.q.ok) return `Character profile: unusable — ${CHAR.q.why}.`;
    const name = cleanAiNameExact(pick(CHAR.c, CARD_KEYS.name)) || '?';
    const got = CHAR.q.filled.join(', ');
    return CHAR.q.defHidden
      ? `Character profile: “${name}” — partial (${got}).\nThe creator hid the definition, so personality/scenario/examples aren't available.`
      : `Character profile: “${name}” — full (${got}).`;
  }

  // ---------- help ----------
  function buildHelp(){
    const p=el('div',{id:'coHelp', class:'coFloating'});
    p.innerHTML=`<header><b>CrushOn Exporter • Read me</b><button id=coHelpClose>Close</button></header>
      <div class="coHelpBody">
        <h3>The bar</h3>
        <p><b>PNG · JSONL · TXT</b> pick what gets saved: the character card, a SillyTavern chat file, a plain-text transcript. Green = on. Enable the SillyTavern connection in settings to show orange CHAR and CHAT switches for sending cards and chats. They apply to every export and are remembered.</p>
        <p><b>CHAT</b> checks complete histories against ST, appends missing replies and creates linked branches for different continuations. Close affected chats in ST before syncing. Use <b>Debug → Preview ST changes</b> to check once without writing to ST. Local downloads still run. If the preview looks right, <b>Send these to ST now</b> (or <b>Debug → Send last preview to ST</b>) applies it without reading CrushOn again. Partial cards, whose creator hid the definition, are listed in the preview and asked about before they are sent. The ↓ button always runs a normal export.</p>
        <p>With only <b>PNG</b> selected on a character page, <b>↓</b> exports one character card with its JSON embedded. Chat and branch settings apply when you select <b>TXT</b> or <b>JSONL</b>.</p>
        <p><b>ONE</b> saves the open storyline. <b>ALL</b> saves every storyline for this character in a .zip. With <b>Include branches</b> off, ONE saves the visible branch and ALL saves the newest branch of each storyline. Turn it on to save every branch of each selected storyline.</p>
        <p>Exports start where the page does: the character's greeting (when CrushOn adds it from the character), then the chat's older messages that CrushOn keeps outside the message tree, then the rest. Works with or without the chat id in the address.</p>
        <p><b>⚙</b> opens the settings. <b>−</b> collapses the bar to a single <b>+</b> (remembered after reload).</p>
        <p>Drag the bar by its background to move it.</p>

        <h3>Export</h3>
        <p><b>Memories:</b> on a memory's page (crushon.ai/memory/…), <b>↓</b> saves that memory. On your account page, <b>↓</b> saves all your memories (private, public and unlisted) as one .zip, a folder per character. CrushOn keeps at most 100 messages per memory; when it lists more for one (say 544), the rest isn't stored, so the file is marked incomplete and keeps CrushOn's summary of it.</p>
        <p><b>Export selected chats…</b> adds checkboxes to CrushOn chat links. Select a character for all its storylines, uncheck any exceptions, or select individual chats across characters. The checkbox covers each portrait, so clicking the picture selects instead of opening the chat. <b>Select all</b> checks everything shown; <b>Clear all</b> unchecks everything. The selection is remembered between visits, and selection mode reopens after a reload until you press <b>Close</b>. Choose Preview ST or Export selected. Account memories are excluded.</p>
        <p><b>Master export</b> saves every chat in your Recent list into one .zip, a folder per character: every branch of each chat with <b>Include branches</b> on, or each chat's newest branch with it off. Your memories are added in a Memories/ folder beside Chats/ (turn that off with ⚙ → Include memories in Master export, or save only memories with ⚙ → Memories only), and WARNINGS-AND-ERRORS.txt is included when there are export problems. It asks CrushOn for one thing every ~2 s, so a big account takes several minutes. Keep the tab open. You can stop at any time and keep what was collected. Use a computer; phones can run out of memory.</p>
        <p><b>HTML export (this chat)</b> saves the chat on screen as a styled page for offline reading.</p>

        <h3>Options</h3>
        <p><b>Skip "continue" messages</b> (on): your messages that only say "continue" are left out.</p>
        <p><b>Keep regenerations</b> (off): CrushOn only shows the newest version of a regenerated reply, and so does the export. Turn this on to also keep the older versions, as swipes you can flip through in SillyTavern (.jsonl only).</p>
        <p><b>Restore missing pictures</b> (on): shows character pictures CrushOn fails to load. Display only; nothing on your account changes.</p>

        <h3>Debug</h3>
        <p>For when CrushOn changes something and exports break. <b>Dump character data</b> and <b>Dump history response</b> save what CrushOn sent (it contains your chat text). <b>Calibrate speakers</b> redoes the you-or-the-bot check used when the exporter has to read the chat off the screen; it asks on its own when it needs to.</p>

        <h3>Good to know</h3>
        <p>Chats come from CrushOn's own message history. If that's unavailable, ↓ falls back to what's on screen and says so. Long chats may then be cut short.</p>
        <p>Every export says whether CrushOn returned the complete history. Missing messages are reported, never made up. Unknown times are left blank.</p>
        <p>PNG works for public and unlisted characters and your own. Private characters belonging to someone else are blocked. If a creator hid the definition, the card has only the description and greeting, and says so.</p>
      </div>`;
    p.querySelector('#coHelpClose').onclick=()=>{ p.style.display='none'; };
    makeDraggable(p, null, p.querySelector('header'));
    return p;
  }

  // ---------- centered prompt ----------
  function buildPrompt(){
    const p=el('div',{id:'coPrompt', class:'coFloating'});
    p.innerHTML=`<div class="title">CrushOn Exporter</div>
      <div class="msg" id="coPromptMsg">…</div>
      <div class="row">
        <button id="coPromptExtra" class="neutral" style="display:none">Start over</button>
        <button id="coPromptCancel" class="danger">Cancel</button>
        <button id="coPromptOK" class="accent">ok</button>
      </div>`;
    p.querySelector('#coPromptCancel').onclick=()=>hidePrompt();
    p.querySelector('#coPromptOK').onclick=()=>hidePrompt();
    p.querySelector('#coPromptExtra').onclick=()=>{};
    makeDraggable(p, null, p.querySelector('.title'));
    return p;
  }

  // Opens centered. While it stays open (a multi-step export), it stays
  // wherever you dragged it.
  function showPrompt(msg,opts={}){
    updatePrompt(msg,opts);
    const n=$('#coPrompt');
    const wasOpen=n.style.display==='block';
    n.style.display='block';
    if(wasOpen) ensureInViewport(n); else centerInViewport(n);
  }

  function updatePrompt(message,opts={}){
    $('#coPromptMsg').textContent=message;
    const ok=$('#coPromptOK'), cancel=$('#coPromptCancel'), extra=$('#coPromptExtra');
    const setBtn=(b,on,txt,cls,show=true)=>{ b.onclick=on||(()=>hidePrompt()); b.textContent=txt??b.textContent; b.className=cls||b.className; b.style.display=show?'':'none'; };
    setBtn(ok,opts.onOK,opts.okText??'ok','accent',opts.ok!==false);
    setBtn(cancel,opts.onCancel,opts.cancelText??'Cancel','danger',opts.cancel!==false);
    setBtn(extra,opts.onExtra,opts.extraText??'Start over','neutral',opts.extra===true);
  }

  function hidePrompt(){
    const n=$('#coPrompt');
    n.style.display='none';
  }

  // Three-way question in the open prompt. Resolves 'ok', 'extra' or 'cancel'.
  function stAsk(message,{okText,extraText,cancelText}){
    return new Promise(resolve=>showPrompt(message,{
      okText, extraText, cancelText, extra:!!extraText,
      onOK:()=>resolve('ok'), onExtra:()=>resolve('extra'), onCancel:()=>resolve('cancel')
    }));
  }

  // Buttons for an export's result window: a preview that can be sent offers it.
  function stResultButtons(sent){
    return sent?.out.pending && stPending
      ? {okText:'Send these to ST now', cancelText:'Close', onOK:sendPendingPreview, onCancel:hidePrompt}
      : {okText:'ok', cancel:false, onOK:hidePrompt};
  }

  // Sends what the last preview checked. CrushOn is not read again; the
  // sender reads ST again, so changes made in ST since the preview count.
  async function sendPendingPreview(){
    closeMenus();
    const pending=stPending, go=$('#coGo');
    if(!pending) return showPrompt('No preview is waiting to be sent. Run Debug → Preview ST changes first.',{cancel:false});
    if(stSending || go?.disabled) return showPrompt('Another export is running. Try again when it finishes.',{cancel:false});
    if(!ST.enabled || !ST.connected || ST.generation!==pending.generation){
      stPending=null;
      return showPrompt('The SillyTavern connection changed since the preview. Run the preview again.',{cancel:false});
    }
    // Follow the CHAR and CHAT switches as they are now.
    const items=pending.items.filter(it=>sendFormat(/\.png$/i.test(it.name) ? 'char' : 'chat'));
    if(!items.length) return showPrompt('CHAR and CHAT are both off now, so there is nothing to send.',{cancel:false});
    if(go) go.disabled=true;
    showPrompt('Sending the previewed export to SillyTavern…',{ok:false,cancel:false});
    try{
      const sent=await stSendEntries(items,false);
      updatePrompt('Sent from the preview. CrushOn was not read again.\n\n'+sent.text,{okText:'ok',cancel:false,onOK:hidePrompt});
      setStatus(sent.out.cancelled ? 'ST send cancelled' : 'See SillyTavern export results', sent.out.failed.length || sent.out.cancelled ? 'warn' : 'ok');
    }finally{ if(go) go.disabled=false; }
  }

  // ---------- Resize UI ----------
  function showResizeUI(){
    const prev=UI_SCALE;
    showPrompt('',{
      okText:'accept',
      cancelText:'cancel',
      extraText:'default',
      extra:true,
      onOK:()=>{ try{ coSetValue('co_ui_scale', UI_SCALE); }catch{} hidePrompt(); },
      onCancel:()=>{ applyScale(prev); hidePrompt(); },
      onExtra:()=>{
        const s=$('#coScaleSlider');
        if(s){ s.value='100'; }
        setPct(100);
        applyScale(1);
        try{ coSetValue('co_ui_scale', 1); }catch{}
      }
    });

    const msg=$('#coPromptMsg');
    msg.innerHTML = `<div style="display:flex;align-items:center;gap:10px;min-width:260px">
        <div style="min-width:88px">Scale: <b id="coScalePct"></b></div>
        <input id="coScaleSlider" type="range" min="70" max="160" step="5" />
      </div>`;

    const slider=$('#coScaleSlider');
    const pct=$('#coScalePct');

    function setPct(v){ pct.textContent=v+'%'; }

    const start=Math.round(prev*100);
    slider.value=String(start);
    setPct(start);

    slider.oninput=()=>{
      const v=Number(slider.value);
      setPct(v);
      applyScale(v/100);
      clampVisiblePopups();
    };
  }

  // ---------- DOM helpers ----------
  function resolveContainer(){
    // CrushOn navigates chats as an SPA. Refresh a cached container if the old
    // node was detached, otherwise a later export can read the previous route.
    const live = $(SEL_CONTAINER);
    if(live && live !== CHAT_CONTAINER) CHAT_CONTAINER = live;
    if(CHAT_CONTAINER && CHAT_CONTAINER.isConnected) return CHAT_CONTAINER;
    CHAT_CONTAINER = live || null;
    return CHAT_CONTAINER || document.body;
  }
  function getGroups(){ return qsa(SEL_GROUPS, resolveContainer()); }
  function getBlock(g){ return g.querySelector(SEL_MARKDOWN_BLOCK) || g; }
  function alignRight(el){ const root=resolveContainer().getBoundingClientRect(); const b=(getBlock(el)).getBoundingClientRect(); return (b.left + b.width/2) > (root.left + root.width/2); }
  function hasCharacterLink(el){ return !!el.querySelector('a[href*="/character/"], [data-character-id]'); }
  function hasNameChip(el){ return !!el.querySelector('.ml-2 span, [class*="name"], [class*="Name"]'); }
  function featureFromRow(row){ return { right: alignRight(row), charLink: hasCharacterLink(row), nameChip: hasNameChip(row) }; }
  function similarity(f,sig){ let s=0; if(f.right===sig.right) s+=3; if(f.charLink===sig.charLink) s+=3; if(f.nameChip===sig.nameChip) s+=1; return s; }

  // ---------- AI name ----------
  function cleanAiNameExact(x){
    if(!x) return 'AI';
    let t=String(x).trim();
    t=t.replace(/^\s*(chat\s*with|with)\s+/i,'');
    t=t.replace(/\s*\|.*$/,'');
    t=t.replace(/\s*[-–—·•]\s*.+$/,'');
    t=t.replace(/\s*\((?:.*?)\)\s*$/,'');
    t=t.replace(/^[#:\s]+|[\s#•|]+$/g,'');
    t=t.replace(/\s{2,}/g,' ').trim();
    if(t.length>64) t=t.slice(0,64).trim();
    return t || 'AI';
  }

  function extractAiNameFromRow(row){
    const cands=[
      row.querySelector('a[href*="/character/"]')?.textContent,
      row.querySelector('[data-character-name]')?.getAttribute('data-character-name'),
      row.querySelector('.ml-2 span, [class*="name"], [class*="Name"]')?.textContent,
      document.querySelector('meta[property="og:title"]')?.content,
      document.title
    ].filter(Boolean);

    for(const raw of cands){
      const t=cleanAiNameExact(raw);
      if(t && t!=='AI') return t;
    }

    return 'AI';
  }

  const currentAIName = ()=> (SPEAKER_SIG && SPEAKER_SIG.aiName) || AI_NAME_SNAPSHOT || 'AI';

  function setAIName(name){
    const n = cleanAiNameExact(name||'AI');
    SPEAKER_SIG = Object.assign({}, SPEAKER_SIG||{}, { aiName: n });
    try{ coSetValue('co_speaker_sig', SPEAKER_SIG); }catch{}
    AI_NAME_SNAPSHOT = n;
    try{ coSetValue('co_ai_name_snapshot', AI_NAME_SNAPSHOT); }catch{}
  }

  // ---------- calibration ----------
  function clearCalibration(src){
    SPEAKER_SIG = null;
    AI_NAME_SNAPSHOT = null;
    try{
      coSetValue('co_speaker_sig', null);
      coSetValue('co_ai_name_snapshot', null);
    }catch{}
    if(src) setStatus(`calibration reset (${src})`,'warn');
  }

  const labelFor = who => who==='USER' ? 'user' : 'ai';

  function autoCalibrateTry(){
    const rows=getGroups();
    if(!rows.length) return null;

    const candUser = rows.find(r=>alignRight(r) && !hasCharacterLink(r)) || rows.find(r=>alignRight(r));
    const candAI   = rows.find(r=>hasCharacterLink(r)) || rows.find(r=>!alignRight(r));

    if(!candUser || !candAI || candUser===candAI) return null;

    const u=featureFromRow(candUser);
    const a=featureFromRow(candAI);
    const aiName = extractAiNameFromRow(candAI);

    return { sig:{ user:u, ai:a, aiName: cleanAiNameExact(aiName), scope:location.pathname } };
  }

  async function manualCalibrate(){
    clearCaptured(true);

    try{
      await promptOKCancel('Calibrate: Select YOUR bubble.\nPress ok to start.','ok','Cancel');
      const userNode = await pickOneRow();

      await promptOKCancel('Calibrate: Select AI bubble.\nPress ok to start.','ok','Cancel');
      const aiNode = await pickOneRow();

      const u=featureFromRow(userNode);
      const a=featureFromRow(aiNode);
      const aiName=cleanAiNameExact(extractAiNameFromRow(aiNode));

      showPrompt(`Confirm calibration:\nUser = USER\nAI = ${aiName}`,{
        okText:'ok',
        extra:true,
        extraText:'Start over',

        onOK: async ()=>{
          SPEAKER_SIG={user:u, ai:a, aiName, manual:true, scope:location.pathname};
          try{ coSetValue('co_speaker_sig', SPEAKER_SIG); }catch{}
          setAIName(aiName);

          updatePrompt('Capturing…',{cancel:false, ok:false});
          await doCaptureAfterCalibrated();
          await finishCapture();
        },

        onExtra: ()=>{ hidePrompt(); manualCalibrate(); },
        onCancel: ()=>{ cancelAndClear(); }
      });
    }catch{
      cancelAndClear();
    }
  }

  function pickOneRow(){
    return new Promise((resolve,reject)=>{
      hidePrompt();

      const selector=SEL_GROUPS;

      const onClick=e=>{
        const row=e.target.closest?.(selector);
        if(!row) return;
        cleanup();
        resolve(row);
      };

      const onKey=e=>{
        if(e.key==='Escape'){
          cleanup();
          reject(new Error('cancel'));
        }
      };

      function cleanup(){
        document.removeEventListener('click',onClick,true);
        document.removeEventListener('keydown',onKey,true);
      }

      document.addEventListener('click',onClick,true);
      document.addEventListener('keydown',onKey,true);
    });
  }

  // Shared tail for every capture path. Character lookup can be skipped for
  // chat-only exports so PNG is the only format that pays that cost.
  async function finishCapture(afterCapture, opts={}){
    const captureCharacterProfile = opts.captureCharacterProfile !== false;
    const silentSummary = !!opts.silentSummary;

    if(captureCharacterProfile){
      updatePrompt(
        'Captured chat. Now reading the character profile…',
        {cancel:false, ok:false}
      );

      await captureCharacter(
        s => updatePrompt(
          'Reading character profile… ('+s+')',
          {cancel:false, ok:false}
        )
      );
    }else{
      // captureNow() clears CHAR at the start. Keep it cleared rather than
      // accidentally reusing a character from a previous SPA route.
      CHAR=null;
    }

    setCardBadge();

    const nLog = records.length;
    const cardOK = !!(CHAR && CHAR.gate.allowed && CHAR.q.ok);
    const both = nLog>0 && cardOK;

    const head = both
      ? 'Captured: chat log + character profile.'
      : nLog>0
        ? 'Captured: chat log only.'
        : cardOK
          ? 'Captured: character profile only.'
          : 'Captured: nothing usable.';

    const msg = [
      head,
      '',
      `Chat log: ${nLog} messages (split ${LAST_SPLIT}; source: ${CAPTURE_SOURCE}).`,
      CAPTURE_NOTE,
      captureCharacterProfile ? charSummary() : 'Character profile: not requested.',
      '',
      cardOK
        ? 'You can export .txt / .html / SillyTavern .jsonl and the character .png.'
        : 'You can export .txt / .html / SillyTavern .jsonl. The character .png is unavailable.'
    ].join('\n');

    setStatus(
      both
        ? 'captured log + character'
        : nLog>0
          ? 'captured log'
          : cardOK
            ? 'captured character'
            : 'nothing captured',
      (nLog>0||cardOK) ? 'ok' : 'warn'
    );

    if(typeof afterCapture==='function'){
      await afterCapture();
      return;
    }

    if(silentSummary){
      hidePrompt();
      return;
    }

    updatePrompt(msg, {
      okText:'ok',
      onOK:hidePrompt,
      cancel:false
    });
  }

  // ---------- authenticated conversation-history capture ----------
  // Prefer the site's own history responses over a virtualized chat DOM.
  // CrushOn does not publish a stable history API contract: only REPLAY a
  // matching request already made by the current page, using its exact URL
  // and the user's existing session. No endpoint or conversation ID guesses.
  function conversationScopeIds(){
    const ids=new Set();
    const path=location.pathname.split('/').filter(Boolean);
    for(let i=0;i+1<path.length;i++){
      if(/^(chat|chats|conversation|conversations|session|sessions)$/i.test(path[i])){
        ids.add(decodeURIComponent(path[i+1]));
      }
    }
    const params=new URLSearchParams(location.search);
    for(const k of ['chatId','conversationId','sessionId','chat_id','conversation_id','session_id']){
      const v=params.get(k);
      if(v) ids.add(v);
    }
    return [...ids].filter(x=>x.length>=4);
  }

  function parseObservedInput(url){
    try{
      const raw=new URL(url).searchParams.get('input');
      return raw ? JSON.parse(raw) : null;
    }catch(_){return null;}
  }

  function historyRequestCandidates(){
    const ids=conversationScopeIds();
    if(!ids.length || !performance.getEntriesByType) return [];
    const urls=performance.getEntriesByType('resource')
      .map(x=>x.name)
      .filter(Boolean).reverse();
    const seen=new Set(), found=[];
    for(const link of urls){
      if(seen.has(link)) continue;
      seen.add(link);
      try{
        const url=new URL(link);
        if(url.origin!==location.origin || !url.pathname.startsWith('/api/trpc/')) continue;
        const procedure=decodeURIComponent(url.pathname.split('/api/trpc/')[1]||'');
        if(!/^(?:chat|chatroom|message|messages|conversation|conversations|history|room|session)[A-Za-z]*\./i.test(procedure)) continue;
        if(!/(?:get|list|query|history|messages|fetch)/i.test(procedure)) continue;
        const input=parseObservedInput(url.href);
        if(!input) continue;
        const serialized=JSON.stringify(input);
        // Accept only requests explicitly scoped to the current page. Do not
        // accidentally export a different chat included in another tab's UI.
        if(!ids.some(id=>serialized.includes(JSON.stringify(id)))) continue;
        found.push({url:url.href,input});
        if(found.length>=8) break;
      }catch(_){}
    }
    return found;
  }

  function apiMessageRole(m){
    if(typeof m?.is_user==='boolean') return m.is_user?'USER':'AI';
    if(typeof m?.isUser==='boolean') return m.isUser?'USER':'AI';
    if(typeof m?.is_user_message==='boolean') return m.is_user_message?'USER':'AI';
    if(typeof m?.isAI==='boolean') return m.isAI?'AI':'USER';
    const who=m?.role ?? m?.senderType ?? m?.senderRole ?? m?.authorRole ??
      m?.messageRole ?? m?.sender?.role ?? m?.sender?.type ?? m?.author?.role;
    const role=String(who??'').trim().toLowerCase();
    if(/^(user|human|player|me)$/i.test(role)) return 'USER';
    if(/^(ai|assistant|character|bot|model)$/i.test(role)) return 'AI';
    return null;
  }

  function apiMessageBody(m){
    let v=m?.content ?? m?.message ?? m?.text ?? m?.body ?? m?.messageText;
    if(v && typeof v==='object'){
      v=v.text ?? v.content ?? v.body ?? v.message;
    }
    if(Array.isArray(v)){
      v=v.map(x=>typeof x==='string'?x:(x?.text??'')).filter(Boolean).join('\n');
    }
    return typeof v==='string' ? v : '';
  }

  function normalizeHistoryMessages(messages){
    if(!Array.isArray(messages) || !messages.length) return [];
    const rows=[];
    for(const m of messages){
      if(!m || typeof m!=='object') continue;
      const who=apiMessageRole(m), content=apiMessageBody(m);
      if(!who || !content.trim()) continue;
      // API strings are text unless explicitly marked as HTML; never treat
      // arbitrary user/model text containing '<' as trusted markup.
      const html= m?.contentType==='text/html' || m?.format==='html'
        ? safeExportHtml(content)
        : escapeHtml(content).replace(/\r?\n/g,'<br>');
      const isHtml=m?.contentType==='text/html' || m?.format==='html';
      const parentId=m.parent ?? m.parentId ?? m.parent_id ?? null;
      rows.push({
        id:String(m.id ?? m.messageId ?? m._id ?? ''),
        seq:rows.length,
        who, html,
        ...(isHtml ? {} : {raw:content}),
        crushon:{
          message_id:String(m.id ?? m.messageId ?? m._id ?? '') || null,
          parent_message_id:parentId!=null && parentId!=='' ? String(parentId) : null,
          edited:m.isEdited===true || m.is_edited===true
        },
        t:parseMessageTime(m.createdAt ?? m.created_at ?? m.sentAt ??
          m.sendTime ?? m.timestamp ?? m.time ?? m.created ?? m.date)
      });
    }
    // Never mistake an unrelated array for chat history.
    if(rows.length<2 || rows.length<Math.ceil(messages.length*0.75)) return [];
    return rows;
  }

  function extractHistoryPage(response){
    let best=null;
    const seen=new Set();
    function visit(value,depth=0){
      if(!value || typeof value!=='object' || depth>12 || seen.has(value)) return;
      seen.add(value);
      if(Array.isArray(value)){
        const rows=normalizeHistoryMessages(value);
        if(rows.length && (!best || rows.length>best.rows.length)){
          best={rows,meta:null};
        }
        if(value.length<100) value.forEach(v=>visit(v,depth+1));
        return;
      }
      for(const [k,v] of Object.entries(value)){
        if(['messages','history','items','records','edges','nodes','data'].includes(k) && Array.isArray(v)){
          const arr=k==='edges'?v.map(e=>e?.node??e):v;
          const rows=normalizeHistoryMessages(arr);
          if(rows.length && (!best || rows.length>best.rows.length)){
            best={rows,meta:value};
          }
        }
      }
      for(const v of Object.values(value)) visit(v,depth+1);
    }
    visit(response);
    return best;
  }

  function nextHistoryUrl(url,responseMeta){
    const page=responseMeta?.pageInfo ?? responseMeta?.pagination ?? responseMeta;
    if(!page || typeof page!=='object') return null;
    const next=page.nextCursor ?? page.next_cursor ?? page.nextPageCursor;
    const more=page.hasNextPage ?? page.hasMore ?? page.has_more;
    let u;
    try{u=new URL(url);}catch(_){return null;}
    const value=parseObservedInput(u.href);
    if(!value || typeof value!=='object') return null;
    // Existing tRPC batch inputs are in {0:{json:{...}}}; single inputs
    // can be {json:{...}} or plain input. Keep the original shape.
    const payload=value?.['0']?.json ?? value?.json ?? value;
    if(!payload || typeof payload!=='object') return null;
    if(next!==undefined && next!==null && next!==''){
      const key=['cursor','before','nextCursor','lastMessageId'].find(k=>Object.hasOwn(payload,k));
      if(!key) return null;
      payload[key]=next;
    }else if(more===true && Number.isInteger(payload.page) && payload.page>=0){
      payload.page+=1;
    }else{
      return null;
    }
    u.searchParams.set('input',JSON.stringify(value));
    return u.href;
  }

  async function requestHistoryPage(url){
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    try{
      const response=await fetch(url,{
        credentials:'include', cache:'no-store', signal:controller.signal,
        headers:{accept:'application/json','trpc-accept':'application/json'}
      });
      if(!response.ok) return null;
      return await response.json();
    }finally{clearTimeout(timeout);}
  }

  async function captureHistoryFromObservedRequest(){
    for(const candidate of historyRequestCandidates()){
      const combined=[], ids=new Set(), visited=new Set();
      let url=candidate.url, page=0;
      for(; page<12 && url && !visited.has(url);page++){
        visited.add(url);
        let response;
        try{response=await requestHistoryPage(url);}catch(_){break;}
        if(!response) break;
        const found=extractHistoryPage(response);
        if(!found?.rows?.length) break;
        for(const row of found.rows){
          // Dedup by stable server ID when provided; retain repeated text.
          const key=row.id || `page:${page}:row:${row.seq}`;
          if(ids.has(key)) continue;
          ids.add(key);
          combined.push({...row,seq:combined.length});
        }
        url=nextHistoryUrl(url,found.meta);
      }
      if(combined.length){
        if(combined.every(r=>r.t!==null)) combined.sort((a,b)=>a.t-b.t || a.seq-b.seq);
        // Completeness is unknowable for this generic path: never claim it.
        combined.meta={capture:'observed_request', complete:false, pages_fetched:page, stopped_early:page>=12 && !!url};
        return combined;
      }
    }
    return null;
  }

  // ---------- full conversation tree, branch + bulk export ----------
  // Verified against crushon.ai (Oct 2026). The chat page loads its history
  // with a POST tRPC call, chat.getMessageHistory, input
  //   {conversationId, voiceAudioOption:{voiceId, withAudio, withNarration}, pager?}
  // The result holds the WHOLE message tree, including branches the UI is not
  // showing, as `mapping`:
  //   {<id>: {id, parent, children:[ids], role, content, createdAt, isEdited,
  //           messageType, …}}
  // role 1 = user, 2 = character, 3 = empty system anchor at the root;
  // messageType 5 = the greeting. Later pages are requested by echoing the
  // returned `pager`; an empty page ends the history. Branch switching in the
  // UI is client-side only. The chat list comes from the same calls CrushOn's
  // inbox uses: character.queryRecentCharacters + chat.listConversations.
  // Everything here only READS. Requests go one at a time through a pacing
  // gate with back-off on 429/5xx so bulk runs don't hammer the site.
  // This section reads only. It never sends, edits, deletes or switches anything.
  const TREE_PROC = 'chat.getMessageHistory';
  const TREE_MAX_PAGES = 25;
  const SCRIPT_VERSION = (()=>{ try{ return GM_info.script.version; }catch(_){ return '3.2.0'; } })();

  // ---- request pacing ----
  const PACE = { last:0, minGap:400, jitter:0, cancelled:false };
  function setPace(minGap, jitter){ PACE.minGap=minGap; PACE.jitter=jitter||0; }
  async function paceWait(){
    const gap=PACE.minGap + Math.random()*PACE.jitter;
    const wait=PACE.last + gap - Date.now();
    if(wait>0) await sleep(wait);
    PACE.last=Date.now();
  }
  function isRetryable(res){ return res.status===0 || res.status===429 || res.status===502 || res.status===503 || res.status===504; }

  // One paced tRPC request with retries. method 'GET' (query) or 'POST'.
  async function trpcCall(proc, input, method){
    let attempt=0;
    for(;;){
      if(PACE.cancelled) return {ok:false, status:0, error:'cancelled', cancelled:true};
      await paceWait();
      if(PACE.cancelled) return {ok:false, status:0, error:'cancelled', cancelled:true};
      const res=await trpcOnce(proc, input, method);
      if(res.ok || !isRetryable(res) || attempt>=3) return res;
      const backoff=(res.retryAfter ? res.retryAfter*1000 : 8000*Math.pow(2,attempt));
      attempt++;
      console.warn(`[CrushOn Exporter] ${proc} → ${res.status||res.error}; retry ${attempt} in ${Math.round(backoff/1000)}s`);
      await sleep(Math.min(backoff, 90000));
    }
  }

  async function trpcOnce(proc, input, method){
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(), 25000);
    try{
      const batch=JSON.stringify({0:{json:input}});
      const url=`${location.origin}/api/trpc/${proc}?batch=1` + (method==='GET' ? '&input='+encodeURIComponent(batch) : '');
      const r=await fetch(url,{
        method:method==='GET' ? 'GET' : 'POST', credentials:'include', cache:'no-store', signal:controller.signal,
        headers:{'content-type':'application/json','trpc-accept':'application/json',accept:'application/json'},
        body:method==='GET' ? undefined : batch
      });
      let j=null;
      try{ j=await r.json(); }catch(_){}
      const slot=Array.isArray(j) ? j[0] : j;
      if(!r.ok || !slot || slot.error){
        const msg=slot?.error?.json?.message || slot?.error?.message || ('HTTP '+r.status);
        const ra=Number(r.headers.get('retry-after'));
        return {ok:false, status:r.status, error:String(msg), retryAfter:Number.isFinite(ra)&&ra>0 ? ra : null};
      }
      return {ok:true, status:r.status, data:slot?.result?.data?.json ?? slot?.result?.data ?? null};
    }catch(e){
      return {ok:false, status:0, error:e?.name==='AbortError' ? 'request timed out' : String(e?.message||e)};
    }finally{ clearTimeout(timer); }
  }

  function chatRouteIds(){
    const m=location.pathname.match(/\/character\/([^/?#]+)\/chat\/([^/?#]+)/i);
    if(!m) return null;
    try{
      return {characterId:decodeURIComponent(m[1]), conversationId:decodeURIComponent(m[2])};
    }catch(_){ return null; }
  }

  function pageCharacterId(){
    const m=location.pathname.match(/\/character\/([^/?#]+)/i);
    try{ return m ? decodeURIComponent(m[1]) : null; }catch(_){ return null; }
  }

  // The route of the last tree-based capture (also used by the ↓ JSONL header).
  let LAST_ROUTE=null;

  // Which conversation is open? The address usually says
  // (/character/<id>/chat/<chat id>), but CrushOn also opens a chat at
  // /character/<id>/chat with no chat id. Then: one conversation → that one;
  // several → the one whose messages match what the page shows. Never a guess.
  // Returns {ok, route, source, fetched?} or {ok:false, error}.
  async function resolveChatRoute(onStep){
    const direct=chatRouteIds();
    if(direct) return {ok:true, route:direct, source:'address'};
    const characterId=pageCharacterId();
    if(!characterId || !/\/chat\/?$/i.test(location.pathname)){
      return {ok:false, error:'Open a CrushOn conversation first (a /character/…/chat page).'};
    }
    onStep && onStep('finding which chat is open…');
    const lc=await trpcCall('chat.listConversations', {characterId}, 'GET');
    const infos=lc.ok && Array.isArray(lc.data?.conversationInfos) ? lc.data.conversationInfos : [];
    const ids=infos.map(i=>i?.conversation?.id).filter(Boolean).map(String);
    if(!lc.ok) return {ok:false, error:`Could not list this character's chats (${lc.error}).`};
    if(!ids.length) return {ok:false, error:'CrushOn lists no conversations for this character.'};
    if(ids.length===1) return {ok:true, route:{characterId, conversationId:ids[0]}, source:'only chat with this character'};
    const key=x=>String(x||'').replace(/\{\{(?:user|char)\}\}/gi,'').replace(/\(edited\)\s*$/i,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'').slice(0,80);
    let dom=[];
    try{ dom=getGroups().map(g=>key(getBlock(g).textContent)).filter(Boolean); }catch(_){}
    if(!dom.length) return {ok:false, error:`This character has ${ids.length} chats and none is rendered yet to tell them apart. Open the chat from the chat list so the address includes its id, or wait for it to load.`};
    const scored=[];
    for(const id of ids){
      onStep && onStep(`finding which chat is open… (${scored.length+1} of ${ids.length})`);
      const f=await fetchConversationTree(id);
      if(!f.ok) continue;
      // Only the chat's own tree: memory messages are shared by every chat
      // with the character, so they can't tell chats apart.
      const keys=new Set([...f.nodes.values()].map(m=>key(nodeText(m))).filter(Boolean));
      scored.push({id, f, hits:dom.filter(k=>keys.has(k)).length});
    }
    scored.sort((a,b)=>b.hits-a.hits);
    const top=scored[0], second=scored[1];
    if(!top || top.hits<Math.min(3, top.f.nodes.size-1) || top.hits<1 || (second && top.hits<2*second.hits+1)){
      return {ok:false, error:`This character has ${ids.length} chats and the open one could not be identified from the page. Open it from the chat list so the address includes its id.`};
    }
    return {ok:true, route:{characterId, conversationId:top.id}, source:'matched to the messages on the page', fetched:top.f};
  }

  // The character's own record (name, greeting), looked up once per character.
  const CHAR_INFO=new Map();
  async function characterInfo(characterId){
    if(!characterId) return null;
    if(CHAR_INFO.has(characterId)) return CHAR_INFO.get(characterId);
    let info=null;
    try{
      const c=await trpcCharacterLookup(characterId);
      if(c){
        const name=cleanAiNameExact(pick(c, CARD_KEYS.name)||'');
        const greeting=pick(c, CARD_KEYS.first_mes);
        info={name:name && name!=='AI' ? name : null, greeting:typeof greeting==='string' && greeting.trim() ? greeting : null};
      }
    }catch(_){}
    CHAR_INFO.set(characterId, info);
    return info;
  }

  // CrushOn's page shows the character's greeting first when the history has
  // no greeting message of its own and no older pages (its client adds it from
  // the character record). Mirror that so exports start where the page does.
  async function attachGreeting(fetched, characterId){
    fetched.greeting=null;
    if(!fetched.ok) return;
    const hasOwn=[...fetched.nodes.values()].some(m=>m.messageType===5 || m.messageType==='5');
    if(hasOwn || fetched.server?.hasHistory===true) return;
    const info=await characterInfo(characterId);
    if(info?.greeting) fetched.greeting=info.greeting;
    else fetched.notes.push('The page shows the character\'s greeting first, but CrushOn did not return its text, so the export starts without it.');
  }

  // Fetch every page of a conversation's message tree. Returns
  // {ok, nodes:Map, memory:[], complete, stoppedEarly, pages, notes:[], server, raw:[]}
  // or {ok:false, error}.
  async function fetchConversationTree(conversationId, onStep, keepRaw){
    const nodes=new Map(), notes=[], raw=[];
    const memory=[], seenMemory=new Map();
    let pager=null, complete=false, pages=0, server=null;

    while(pages<TREE_MAX_PAGES){
      onStep && onStep(`reading message tree, page ${pages+1}…`);
      const input={conversationId, voiceAudioOption:{voiceId:'', withAudio:false, withNarration:false}};
      if(pager) input.pager=pager;
      const res=await trpcCall(TREE_PROC, input, 'POST');
      pages++;
      if(keepRaw) raw.push({request:input, response:res.ok ? res.data : {error:res.error, status:res.status}});

      if(!res.ok){
        if(pages===1) return {ok:false, error:`${TREE_PROC} unavailable (${res.error})`, cancelled:!!res.cancelled, raw};
        notes.push(`Page ${pages} of the history failed (${res.error}); older messages may be missing.`);
        break;
      }

      const d=res.data;
      const map=d && d.mapping;
      if(!map || typeof map!=='object' || Array.isArray(map)){
        if(pages===1) return {ok:false, error:`${TREE_PROC} returned no message tree ("mapping"). CrushOn may have changed its API`, raw};
        notes.push(`Page ${pages} had no message tree; older messages may be missing.`);
        break;
      }

      let added=0;
      for(const [k,v] of Object.entries(map)){
        if(!v || typeof v!=='object') continue;
        const id=String(v.id ?? k);
        if(!nodes.has(id)){ nodes.set(id, v); added++; }
      }
      if(Array.isArray(d.memoryMessages)){
        for(const message of d.memoryMessages){
          // The same attached history can recur on subsequent pages.
          const id=String(message?.id ?? '');
          if(id && seenMemory.get(id)===JSON.stringify(message)) continue;
          if(id) seenMemory.set(id,JSON.stringify(message));
          memory.push(message);
        }
      }
      server={
        hasHistory:d.hasHistory ?? null,
        historyMessageLimit:d.historyMessageLimit ?? null,
        pager:d.pager && typeof d.pager==='object'
          ? {offset:d.pager.offset ?? null, count:d.pager.count ?? null, total:d.pager.total ?? null}
          : null
      };

      const more=d.hasHistory===true || (d.nextCursor!==null && d.nextCursor!==undefined && d.nextCursor!=='');
      if(!more){ complete=true; break; }
      if(!added){
        notes.push('CrushOn reported more history but returned no new messages. The capture is incomplete.');
        break;
      }
      if(!d.pager || typeof d.pager!=='object'){
        notes.push('CrushOn reported older history but exposed no pager to request it; older messages may be missing.');
        break;
      }
      if(pager && JSON.stringify(d.pager)===JSON.stringify(pager)){
        notes.push('History pager stopped advancing; older messages may be missing.');
        break;
      }
      pager=d.pager;
    }

    if(!complete && pages>=TREE_MAX_PAGES){
      notes.push(`Stopped after ${TREE_MAX_PAGES} history pages; older messages may be missing.`);
    }
    if(memory.length){
      notes.push(`CrushOn returned ${memory.length} "memory" message(s): history it attaches to every chat with this character and shows at the top of each. They open every branch file, flagged memory:true.`);
    }
    return {ok:true, nodes, memory, complete, stoppedEarly:!complete, pages, notes, server, raw};
  }

  function treeRole(m){
    const r=m?.role;
    if(r===1 || r==='1') return 'USER';
    if(r===2 || r==='2') return 'AI';
    if(r===3 || r==='3') return 'SYSTEM';
    return apiMessageRole(m);
  }

  function nodeText(m){
    return typeof m?.content==='string' ? m.content : apiMessageBody(m);
  }

  // A user message that only says "continue" (when that option is on).
  function isSkippedNode(m){
    return SKIP_CONTINUE && treeRole(m)==='USER' && isContinueText(nodeText(m));
  }

  // Empty system anchors (CrushOn's tree root) are structural, not messages.
  function isEmittedNode(m){
    return !(treeRole(m)==='SYSTEM' && !String(nodeText(m)).trim()) && !isSkippedNode(m);
  }

  function nodeTime(m){
    return parseMessageTime(m?.createdAt ?? m?.created_at ?? m?.timestamp ?? null);
  }

  // AI alternatives are regenerations; anything else is a branch. CrushOn's
  // isEdited only means the text was changed later (it occurs on original and
  // alternative replies alike), so it says nothing about how a fork was made.
  function altKind(m){
    return treeRole(m)==='AI' ? 'regen' : 'branch';
  }

  // Turn the raw node map into ordered branches. Child order follows the
  // server's `children` arrays (CrushOn's own order); a node's `parent` field is
  // treated as authoritative. Nothing is invented: gaps are reported as flags.
  function analyzeTree(nodes, opts={}){
    const warnings=[];
    const parentOf=id=>{
      const p=nodes.get(id)?.parent;
      return (p===null || p===undefined || p==='') ? null : String(p);
    };
    const byTime=(a,b)=>((nodeTime(nodes.get(a))??0)-(nodeTime(nodes.get(b))??0)) || (a<b?-1:a>b?1:0);

    const children=new Map();
    const missingChildren=new Map();
    for(const id of nodes.keys()){ children.set(id, []); }
    for(const [id,m] of nodes){
      const listed=Array.isArray(m.children) ? m.children.map(String) : [];
      for(const c of listed){
        if(!nodes.has(c)){
          if(!missingChildren.has(id)) missingChildren.set(id, []);
          missingChildren.get(id).push(c);
        }else if(parentOf(c)===id){
          if(!children.get(id).includes(c)) children.get(id).push(c);
        }else{
          warnings.push(`Message ${c} is listed under ${id} but names ${parentOf(c)||'no parent'} as its parent; kept under its own parent.`);
        }
      }
    }
    const unlisted=[];
    for(const id of nodes.keys()){
      const p=parentOf(id);
      if(p && nodes.has(p) && !children.get(p).includes(id)) unlisted.push(id);
    }
    unlisted.sort(byTime).forEach(id=>children.get(parentOf(id)).push(id));
    if(unlisted.length) warnings.push(`${unlisted.length} message(s) were not listed by their parent; appended in time order.`);

    // Which children get their own branches. An AI reply with siblings and no
    // children of its own is a dead-end regeneration: it stays in `children`
    // (Keep regenerations writes it as a swipe) but gets no branch. If every
    // sibling is such a dead end, the newest one (what CrushOn shows) is kept.
    // includeRegens:true walks every version; only used to match the page.
    const includeRegens=opts.includeRegens===true;
    const walk=new Map(), folded=new Set();
    let foldedRegens=0;
    for(const [id,kids] of children){
      if(includeRegens || kids.length<2){ walk.set(id, kids); continue; }
      const dead=kids.filter(c=>treeRole(nodes.get(c))==='AI' && !children.get(c).length && !missingChildren.has(c));
      if(!dead.length){ walk.set(id, kids); continue; }
      let keep=kids.filter(c=>!dead.includes(c));
      if(!keep.length) keep=[dead.slice().sort(byTime).pop()];
      foldedRegens+=kids.length-keep.length;
      kids.forEach(c=>{ if(!keep.includes(c)) folded.add(c); });
      walk.set(id, keep);
    }

    const roots=[...nodes.keys()].filter(id=>parentOf(id)===null).sort(byTime);
    const detached=[...nodes.keys()].filter(id=>{ const p=parentOf(id); return p && !nodes.has(p); }).sort(byTime);
    if(detached.length) warnings.push(`${detached.length} message chain(s) reference a parent that CrushOn did not return; exported as detached branches flagged "incomplete_ancestry".`);
    if(roots.length>1) warnings.push(`The tree has ${roots.length} separate roots.`);

    // Iterative DFS → one branch per leaf.
    const depth=new Map(), branches=[], visited=new Set();
    for(const start of [...roots, ...detached]){
      const stack=[[start, [start]]];
      while(stack.length){
        const [id, path]=stack.pop();
        if(visited.has(id)){ warnings.push(`Cycle or duplicate reference at message ${id}; skipped.`); continue; }
        visited.add(id);
        depth.set(id, path.length-1);
        const kids=walk.get(id).filter(c=>!visited.has(c));
        if(!kids.length){
          branches.push({
            leaf:id, path,
            detachedRoot:detached.includes(start),
            truncatedTail:missingChildren.has(id) || (walk.get(id).length>0)
          });
          continue;
        }
        for(let i=kids.length-1;i>=0;i--) stack.push([kids[i], path.concat(kids[i])]);
      }
    }
    const unreached=[...nodes.keys()].filter(id=>!visited.has(id) && !folded.has(id));
    if(unreached.length) warnings.push(`${unreached.length} message(s) could not be placed in the tree (cyclic references) and were left out.`);
    for(const [id,list] of missingChildren){
      warnings.push(`Message ${id} lists ${list.length} child message(s) that CrushOn did not return.`);
    }

    const forks=[...nodes.keys()].filter(id=>visited.has(id) && walk.get(id).length>1);
    const pad=Math.max(2, String(branches.length).length);
    branches.forEach((b,i)=>{
      b.number=i+1;
      b.id='branch-'+String(i+1).padStart(pad,'0');
      b.forkPoints=[];
      for(let k=0;k<b.path.length-1;k++){
        const kids=walk.get(b.path[k]);
        if(kids.length>1){
          b.forkPoints.push({message_id:b.path[k], depth:k, choice:kids.indexOf(b.path[k+1])+1, of:kids.length, chosen_message_id:b.path[k+1], kind:altKind(nodes.get(b.path[k+1]))});
        }
      }
    });
    // Shared ancestry: longest common prefix with any earlier branch = parent branch.
    branches.forEach((b,i)=>{
      let best=null;
      for(let j=0;j<i;j++){
        const o=branches[j].path; let n=0;
        while(n<o.length && n<b.path.length && o[n]===b.path[n]) n++;
        if(n && (!best || n>best.nodes)) best={
          branch_id:branches[j].id,
          nodes:n,
          jsonl_messages:b.path.slice(0,n).filter(id=>isEmittedNode(nodes.get(id))).length,
          diverges_after_message_id:b.path[n-1],
          first_unique_message_id:b.path[n] ?? null
        };
      }
      b.sharedPrefix=best;
      b.forkKind=best && best.first_unique_message_id ? altKind(nodes.get(best.first_unique_message_id)) : null;
    });
    const nodeBranches=new Map();
    branches.forEach(b=>b.path.forEach(id=>{
      if(!nodeBranches.has(id)) nodeBranches.set(id, []);
      nodeBranches.get(id).push(b.id);
    }));

    let newest=null;
    for(const b of branches){
      const t=nodeTime(nodes.get(b.leaf));
      if(t!==null && (!newest || t>newest.t)) newest={b, t};
    }

    return {nodes, branches, forks, roots, detached, children, walk, folded, foldedRegens, includeRegens, depth, nodeBranches, missingChildren, warnings, newestLeaf:newest?.b.leaf ?? null};
  }

  // Which branch is the page showing? Compares rendered message text with each
  // branch. Returns a leaf id only for a clear winner, otherwise null.
  // `fetched` (optional): rows the page shows before the tree (greeting,
  // memory messages) are left out, or a chat with many memory messages could
  // never reach the match threshold.
  function renderedLeaf(nodes, branches, fetched){
    const key=s=>String(s||'').replace(/\{\{(?:user|char)\}\}/gi,'').replace(/\(edited\)\s*$/i,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'').slice(0,80);
    let dom;
    try{ dom=getGroups().map(g=>key(getBlock(g).textContent)).filter(Boolean); }catch(_){ return null; }
    if(fetched){
      const memKeys=new Set((fetched.memory||[]).map(m=>key(nodeText(m))).filter(Boolean));
      const treeKeys=new Set([...nodes.values()].map(m=>key(nodeText(m))).filter(Boolean));
      if(fetched.greeting && dom.length && !treeKeys.has(dom[0])) dom=dom.slice(1);
      dom=dom.filter(k=>!memKeys.has(k) || treeKeys.has(k));
    }
    if(!dom.length || !branches.length) return null;
    const scored=branches.map(b=>{
      const keys=b.path.map(id=>nodes.get(id)).filter(m=>m && String(nodeText(m)).trim()).map(m=>key(nodeText(m)));
      const set=new Set(keys);
      let hits=0; dom.forEach(x=>{ if(set.has(x)) hits++; });
      let tail=0;
      for(let i=1;i<=Math.min(keys.length, dom.length);i++){
        if(keys[keys.length-i]===dom[dom.length-i]) tail++; else break;
      }
      return {leaf:b.leaf, hits, tail, score:tail*100000+hits};
    }).sort((a,b)=>b.score-a.score);
    const top=scored[0], second=scored[1];
    if(top.tail<1 || top.hits/dom.length<0.6) return null;
    if(second && second.score===top.score) return null;
    return top.leaf;
  }

  // With regens off, the page may be showing a regeneration that has no branch
  // of its own. Match against the full tree, then return the branch that
  // carries it as a swipe: the one sharing the longest history with it.
  function renderedLeafFor(nodes, tree, fetched){
    const direct=renderedLeaf(nodes, tree.branches, fetched);
    if(direct || !tree.foldedRegens) return direct;
    const full=analyzeTree(nodes, {includeRegens:true});
    const leaf=renderedLeaf(nodes, full.branches, fetched);
    return leaf ? closestBranch(tree, full.branches.find(b=>b.leaf===leaf).path)?.leaf ?? null : null;
  }

  function closestBranch(tree, path){
    let best=null, bestN=-1;
    for(const b of tree.branches){
      let n=0;
      while(n<b.path.length && n<path.length && b.path[n]===path[n]) n++;
      if(n>bestN){ best=b; bestN=n; }
    }
    return best;
  }

  // Character name for files and speaker labels, most reliable first:
  // CrushOn's character record for the character in the address, then the page
  // title ("Chat with <name> | …"), then a speaker calibration made on THIS
  // page. A calibration name from another chat is never used (it caused
  // exports named after the wrong character).
  function exportAIName(){
    const id=pageCharacterId();
    const rec=id ? CHAR_INFO.get(id) : null;
    if(rec?.name) return rec.name;
    const t=document.querySelector('meta[property="og:title"]')?.content || document.title || '';
    if(id && /^\s*chat\s+with\s+/i.test(t)){
      const n=cleanAiNameExact(t);
      if(n && n!=='AI') return n;
    }
    if(SPEAKER_SIG?.aiName && SPEAKER_SIG.scope===location.pathname) return SPEAKER_SIG.aiName;
    const n=cleanAiNameExact(t || 'AI');
    return n || 'AI';
  }

  function safeFilePart(s, fallback){
    // Readable, filesystem-safe, deterministic.
    return String(s||'').replace(/[\\/:*?"<>|\u0000-\u001f]+/g,'_').replace(/\s+/g,' ').trim().replace(/^\.+/,'').slice(0,48) || fallback;
  }

  function isoOrBlank(t){ return t!==null && t!==undefined && Number.isFinite(t) ? new Date(t).toISOString() : ''; }

  // CrushOn's "memory" messages (memoryMessages): history CrushOn attaches to
  // EVERY chat with a character (verified 2026-10-20: two chats with the same
  // character returned the same 100, and each chat's page shows them at the
  // top, after the greeting and before its own messages). They are part of what
  // the page shows as the chat, so every branch file opens with them, flagged
  // memory:true; message_id dedupes them across chats. They have no parent
  // links, and CrushOn stamps them all with one identical time, so that stamp
  // is not a send time.
  function memoryRows(fetched){
    return (fetched.memory||[]).filter(m=>m && typeof m==='object' && !isSkippedNode(m)).map(m=>({id:String(m.id ?? ''), m}));
  }
  function memoryStampIsPlaceholder(fetched){
    const mem=(fetched.memory||[]).filter(m=>m && typeof m==='object');
    if(mem.length<2) return false;
    const t0=nodeTime(mem[0]);
    return mem.every(m=>nodeTime(m)===t0);
  }
  // Time for a memory message: blank when CrushOn only gave the placeholder stamp.
  function memoryTime(m, fetched){ return memoryStampIsPlaceholder(fetched) ? null : nodeTime(m); }
  // Lines written before the tree path: greeting (when the page adds one) + older history.
  function leadCount(fetched){ return (fetched.greeting ? 1 : 0) + memoryRows(fetched).length; }
  function forkIndexOf(b, fetched){
    return b.sharedPrefix ? leadCount(fetched) + b.sharedPrefix.jsonl_messages : null;
  }
  function greetingRow(fetched, aiName){
    return {
      name:aiName, is_user:false, is_system:false, send_date:'',
      mes:String(fetched.greeting),
      extra:{crushon:{message_id:null, parent_message_id:null, created_at:'', time_source:'none', edited:false,
        greeting:true, source:'character_greeting'}}
    };
  }

  // Nearest ancestor that is actually written out, stepping over skipped
  // "continue" messages so parent_message_id never points at a missing line.
  function emittedParent(m, tree){
    const up=x=>(x?.parent!=null && x.parent!=='') ? String(x.parent) : null;
    let p=up(m);
    const skipped=[];
    while(p && tree?.nodes?.has(p) && isSkippedNode(tree.nodes.get(p))){
      skipped.push(p);
      p=up(tree.nodes.get(p));
    }
    return {id:p, skipped};
  }

  // Per-message ERP/SillyTavern fields shared by every API-based export.
  function crushonMessageExtra(m, id, tree){
    const t=nodeTime(m);
    const ep=emittedParent(m, tree);
    const sibs=m.parent!=null && tree ? tree.children.get(String(m.parent)) : null;
    const who=treeRole(m);
    const isGreeting=m.messageType===5 || m.messageType==='5';
    return {
      message_id:id,
      parent_message_id:ep.id,
      ...(ep.skipped.length ? {skipped_continue_ids:ep.skipped} : {}),
      created_at:isoOrBlank(t),
      time_source:t!==null ? 'server' : 'none',
      edited:m.isEdited===true,
      ...(isGreeting ? {greeting:true} : {}),
      role:m.role ?? null,
      message_type:m.messageType ?? null,
      ...(sibs && sibs.length>1 ? {alternative:{index:sibs.indexOf(id)+1, of:sibs.length, kind:altKind(m)}} : {}),
      ...(tree && (tree.children.get(id)||[]).length>1 ? {branch_point:true} : {}),
      ...(who ? {} : {unknown_role:true}),
      ...(Array.isArray(m.extendedContents) && m.extendedContents.length ? {extended_contents:m.extendedContents.length} : {})
    };
  }

  // Keep regenerations: other versions of a character reply → standard
  // SillyTavern swipes. Off: no swipes, just the reply in the conversation.
  function swipeFields(m, id, tree){
    if(!KEEP_REGENS) return {};
    const nodes=tree.nodes;
    const sibs=m.parent!=null ? (tree.children.get(String(m.parent))||[]) : [];
    const aiSibs=sibs.filter(s=>treeRole(nodes.get(s))==='AI');
    if(treeRole(m)!=='AI' || aiSibs.length<2 || aiSibs.length!==sibs.length) return {};
    return {
      swipes:aiSibs.map(s=>String(nodeText(nodes.get(s))||'')),
      swipe_id:aiSibs.indexOf(id),
      swipe_info:aiSibs.map(s=>({send_date:isoOrBlank(nodeTime(nodes.get(s))), extra:{crushon:{message_id:s}}}))
    };
  }

  // One SillyTavern JSONL chat for one root→leaf path.
  function branchJsonl(b, ctx){
    const {nodes, tree, aiName, route, exportedAt, fetched, renderedLeafId, sourceUrl}=ctx;
    const treeComplete=fetched.complete && !tree.detached.length && !tree.missingChildren.size;
    const branchComplete=treeComplete && !b.detachedRoot && !b.truncatedTail;
    const pathComplete=fetched.complete && !fetched.stoppedEarly && !b.detachedRoot && !b.truncatedTail;
    const firstTime=b.path.map(id=>nodeTime(nodes.get(id))).find(t=>t!==null);
    const header={
      user_name:'unused',
      character_name:'unused',
      create_date:isoOrBlank(firstTime ?? null),
      chat_metadata:{
        source:'CrushOn Exporter PLUS',
        capture_source:'CrushOn history API (chat.getMessageHistory, full message tree)',
        capture_note:branchComplete
          ? `Branch ${b.number} of ${tree.branches.length}. Complete: CrushOn returned the whole tree for this chat.`
          : `Branch ${b.number} of ${tree.branches.length}. INCOMPLETE: CrushOn's history had gaps; see crushon.warnings.`,
        source_url:sourceUrl,
        imported_from:'crushon.ai',
        exported_at:exportedAt,
        crushon:{
          exporter_version:SCRIPT_VERSION,
          character_id:route.characterId,
          chat_id:route.conversationId,
          ...(ctx.chatName ? {chat_name:ctx.chatName} : {}),
          capture:'message_tree',
          complete:branchComplete,
          path_complete:pathComplete,
          pages_fetched:fetched.pages,
          stopped_early:!!fetched.stoppedEarly,
          branch_id:b.id,
          branch_number:b.number,
          branch_count:tree.branches.length,
          parent_branch_id:b.sharedPrefix?.branch_id ?? null,
          fork_index:forkIndexOf(b, fetched),
          fork_kind:b.forkKind,
          fork_kind_basis:b.forkKind ? 'inferred: AI alternative = regen; otherwise branch' : null,
          divergence_message_id:b.sharedPrefix?.first_unique_message_id ?? null,
          leaf_message_id:b.leaf,
          memory_messages:memoryRows(fetched).length,
          greeting_from_character:!!fetched.greeting,
          rendered_in_page:renderedLeafId===null || renderedLeafId===undefined ? null : renderedLeafId===b.leaf,
          newest_leaf:tree.newestLeaf===b.leaf,
          fork_points:b.forkPoints,
          incomplete_ancestry:b.detachedRoot,
          truncated_tail:b.truncatedTail,
          keep_regenerations:KEEP_REGENS,
          skip_continue:SKIP_CONTINUE,
          ...(branchComplete ? {} : {warnings:tree.warnings.concat(fetched.notes)})
        }
      }
    };
    const rows=[header];
    let unknownRoles=0;
    if(fetched.greeting) rows.push(greetingRow(fetched, aiName));
    for(const {id, m} of memoryRows(fetched)){
      const who=treeRole(m);
      if(!who) unknownRoles++;
      const t=memoryTime(m, fetched);
      rows.push({
        name:who==='USER' ? 'User' : (who==='AI' ? aiName : 'System'),
        is_user:who==='USER',
        is_system:who==='SYSTEM' || !who,
        send_date:isoOrBlank(t),
        mes:String(nodeText(m)||''),
        extra:{crushon:{
          message_id:id || null, parent_message_id:null,
          created_at:isoOrBlank(t), time_source:t!==null ? 'server' : 'none',
          edited:m.isEdited===true, memory:true,
          ...(t===null && nodeTime(m)!==null ? {server_stamp:isoOrBlank(nodeTime(m))} : {}),
          role:m.role ?? null, context_type:m.contextType ?? null,
          ...(who ? {} : {unknown_role:true})
        }}
      });
    }
    for(const id of b.path){
      const m=nodes.get(id);
      if(!isEmittedNode(m)) continue;
      const who=treeRole(m);
      if(!who) unknownRoles++;
      const isUser=who==='USER';
      const row={
        name:isUser ? 'User' : (who==='AI' ? aiName : 'System'),
        is_user:isUser,
        is_system:who==='SYSTEM' || !who,
        send_date:isoOrBlank(nodeTime(m)),
        mes:String(nodeText(m)||''),       // verbatim server text
        extra:{crushon:crushonMessageExtra(m, id, tree)}
      };
      Object.assign(row, swipeFields(m, id, tree));
      rows.push(row);
    }
    return {text:rows.map(r=>JSON.stringify(r)).join('\n'), rows, messages:rows.length-1, unknownRoles, complete:branchComplete};
  }

  // The same branch as a readable [user]/[ai] transcript (the ↓ .txt format).
  function branchTxt(b, ctx, rows){
    const meta=rows[0].chat_metadata, cr=meta.crushon;
    const split=cr.parent_branch_id
      ? `, splits from ${cr.parent_branch_id} at message ${cr.fork_index+1} (${cr.fork_kind})`
      : '';
    const lines=[
      `# ${ctx.aiName} — ${ctx.chatName || ctx.route.conversationId} — ${b.id}`,
      'URL: '+meta.source_url,
      'AI: '+ctx.aiName,
      'Exported: '+meta.exported_at,
      'Source: '+meta.capture_source,
      'Coverage: '+meta.capture_note,
      `Branch: ${b.id} of ${cr.branch_count}${split}`,
      ''
    ];
    for(const r of rows.slice(1)){
      if(r.is_system) continue;
      lines.push(`[${r.is_user ? 'user' : 'ai'}] `+r.mes);
      lines.push('');
    }
    return lines.join('\n');
  }

  function exportOptions(tree){
    return {
      keep_regenerations:KEEP_REGENS,
      other_regenerations:tree ? tree.foldedRegens : null,
      skip_continue:SKIP_CONTINUE,
      formats:['jsonl','txt','png'].filter(k=>EXPORT_FORMATS[k])
    };
  }

  // Manifest path of a branch: the .jsonl when JSONL is on, else the .txt
  // (null when neither was written).
  function branchFileRefs(f, folder){
    if(!EXPORT_FORMATS.jsonl) return {file:EXPORT_FORMATS.txt ? folder+f.txtName : null};
    return {file:folder+f.name, ...(EXPORT_FORMATS.txt ? {txt_file:folder+f.txtName} : {})};
  }

  function branchFileName(charName, chatId, branchId, ext='jsonl'){
    return `${safeFilePart(charName,'character')} - ${safeFilePart(chatId,'chat')} - ${branchId}.${ext}`;
  }

  // Build every branch file for one chat from an already-fetched tree.
  function buildChatBranchFiles(fetched, ctxBase, includeBranches=true){
    const tree=analyzeTree(fetched.nodes);
    const ctx={...ctxBase, nodes:fetched.nodes, tree, fetched};
    // A single path needs no timestamp to disambiguate it.
    const branches=includeBranches || tree.branches.length===1
      ? tree.branches : tree.branches.filter(b=>b.leaf===tree.newestLeaf);
    if(!branches.length && tree.branches.length)
      tree.warnings.push('Cannot identify the newest branch without timestamps. Enable Include branches to export every path.');
    const files=branches.map(b=>{
      const j=branchJsonl(b, ctx);
      return {
        name:branchFileName(ctx.aiName, ctx.route.conversationId, b.id),
        data:j.text,
        txtName:branchFileName(ctx.aiName, ctx.route.conversationId, b.id, 'txt'),
        txt:EXPORT_FORMATS.txt ? branchTxt(b, ctx, j.rows) : null,
        messages:j.messages, unknownRoles:j.unknownRoles, complete:j.complete, branch:b
      };
    });
    return {tree, files, ctx};
  }

  function chatManifestEntries(files, ctx, folder){
    return files.map(f=>({
      ...branchFileRefs(f, folder),
      character_id:ctx.route.characterId,
      character_name:ctx.aiName,
      chat_id:ctx.route.conversationId,
      ...(ctx.chatName ? {chat_name:ctx.chatName} : {}),
      branch_id:f.branch.id,
      parent_branch_id:f.branch.sharedPrefix?.branch_id ?? null,
      fork_index:forkIndexOf(f.branch, ctx.fetched),
      fork_kind:f.branch.forkKind,
      leaf_message_id:f.branch.leaf,
      messages:f.messages,
      complete:f.complete,
      newest_leaf:ctx.tree.newestLeaf===f.branch.leaf,
      rendered_in_page:ctx.renderedLeafId===null || ctx.renderedLeafId===undefined ? null : ctx.renderedLeafId===f.branch.leaf
    }));
  }

  // Detailed tree description for a single chat (Export all branches).
  function buildBranchManifest(ctx, files){
    const {nodes, tree, fetched, route, aiName, exportedAt, renderedLeafId}=ctx;
    const roleCount={USER:0, AI:0, SYSTEM:0, unknown:0};
    for(const m of nodes.values()) roleCount[treeRole(m)||'unknown']++;
    const nodeList=[], listed=new Set();
    for(const b of tree.branches) for(const id of b.path){
      if(listed.has(id)) continue;
      listed.add(id);
      const m=nodes.get(id);
      nodeList.push({
        id,
        parent:m.parent!=null ? String(m.parent) : null,
        children:tree.children.get(id)||[],
        role:treeRole(m) || 'unknown',
        message_type:m.messageType ?? null,
        created_at:isoOrBlank(nodeTime(m)),
        edited:m.isEdited===true,
        depth:tree.depth.get(id) ?? null,
        content_chars:String(nodeText(m)||'').length,
        branches:tree.nodeBranches.get(id)||[]
      });
    }
    return {
      format:'crushon-exporter-plus/branch-tree',
      format_version:2,
      exporter_version:SCRIPT_VERSION,
      exported_at:exportedAt,
      source_url:ctx.sourceUrl,
      character_id:route.characterId,
      chat_id:route.conversationId,
      character_name:aiName,
      options:exportOptions(tree),
      capture:{
        procedure:TREE_PROC,
        pages_fetched:fetched.pages,
        stopped_early:!!fetched.stoppedEarly,
        complete:fetched.complete && !tree.detached.length && !tree.missingChildren.size,
        server:fetched.server,
        memory_messages:fetched.memory.length,
        notes:fetched.notes
      },
      counts:{
        nodes:nodes.size,
        user_messages:roleCount.USER,
        character_messages:roleCount.AI,
        system_nodes:roleCount.SYSTEM,
        unknown_role:roleCount.unknown,
        roots:tree.roots.length,
        detached_chains:tree.detached.length,
        fork_points:tree.forks.length,
        branches:tree.branches.length
      },
      rendered_branch:renderedLeafId ? (tree.branches.find(b=>b.leaf===renderedLeafId)?.id ?? null) : null,
      rendered_branch_note:renderedLeafId
        ? 'Matched by comparing the messages rendered in the page with each branch.'
        : 'Could not confidently tell which branch the page is showing; no branch is marked as rendered.',
      files:chatManifestEntries(files, ctx, ''),
      branches:tree.branches.map((b,i)=>({
        id:b.id,
        number:b.number,
        ...branchFileRefs(files[i], ''),
        messages:files[i].messages,
        complete:files[i].complete,
        leaf_message_id:b.leaf,
        leaf_created_at:isoOrBlank(nodeTime(nodes.get(b.leaf))),
        newest_leaf:tree.newestLeaf===b.leaf,
        rendered_in_page:renderedLeafId===null ? null : renderedLeafId===b.leaf,
        parent_branch_id:b.sharedPrefix?.branch_id ?? null,
        fork_index:forkIndexOf(b, fetched),
        fork_kind:b.forkKind,
        shared_prefix:b.sharedPrefix,
        fork_points:b.forkPoints,
        incomplete_ancestry:b.detachedRoot,
        truncated_tail:b.truncatedTail
      })),
      forks:tree.forks.slice()
        .sort((a,b)=>(tree.depth.get(a)??0)-(tree.depth.get(b)??0))
        .map(id=>({
          message_id:id,
          role:treeRole(nodes.get(id)) || 'unknown',
          depth:tree.depth.get(id) ?? null,
          created_at:isoOrBlank(nodeTime(nodes.get(id))),
          alternatives:(tree.children.get(id)||[]).map((c,k)=>({
            choice:k+1,
            message_id:c,
            role:treeRole(nodes.get(c)) || 'unknown',
            kind:altKind(nodes.get(c)),
            created_at:isoOrBlank(nodeTime(nodes.get(c))),
            branches:tree.nodeBranches.get(c)||[]
          }))
        })),
      nodes:nodeList,
      warnings:tree.warnings.concat(fetched.notes)
    };
  }

  // Minimal store-only ZIP writer (no compression; UTF-8 names).
  function makeZip(entries){
    const enc=new TextEncoder();
    const now=new Date();
    const dosTime=((now.getHours()<<11)|(now.getMinutes()<<5)|(now.getSeconds()>>1))&0xFFFF;
    const dosDate=(((now.getFullYear()-1980)<<9)|((now.getMonth()+1)<<5)|now.getDate())&0xFFFF;
    const chunks=[], central=[], paths=new Set();
    let offset=0;
    const u16=n=>[n&255,(n>>>8)&255];
    const u32=n=>[n&255,(n>>>8)&255,(n>>>16)&255,(n>>>24)&255];
    for(const e of entries){
      if(paths.has(e.name)) throw new Error('Duplicate ZIP entry '+e.name+'. Export smaller groups separately.');
      paths.add(e.name);
      const name=enc.encode(e.name);
      if(name.length>65535) throw new Error('ZIP entry name too long.');
      const data=typeof e.data==='string' ? enc.encode(e.data) : e.data;
      const crc=crc32(data);
      const local=new Uint8Array([
        ...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)
      ]);
      chunks.push(local, name, data);
      central.push(new Uint8Array([
        ...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(dosTime), ...u16(dosDate),
        ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...u16(0),
        ...u16(0), ...u16(0), ...u32(0), ...u32(offset)
      ]), name);
      offset+=local.length+name.length+data.length;
    }
    if(entries.length>65535 || offset>0xFFFFFFFF) throw new Error('Export too large for a single ZIP file.');
    const cdSize=central.reduce((n,c)=>n+c.length,0);
    if(offset+cdSize+22>0xFFFFFFFF) throw new Error('ZIP too large. Export smaller groups separately.');
    const end=new Uint8Array([
      ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length),
      ...u32(cdSize), ...u32(offset), ...u16(0)
    ]);
    // A Blob avoids copying everything into one giant array (helps mobile).
    return new Blob(chunks.concat(central,[end]), {type:'application/zip'});
  }

  // ---------- Export all branches (current chat) ----------
  async function buildBranchExport(onStep){
    setPace(400, 200);
    PACE.cancelled=false;
    const res=await resolveChatRoute(onStep);
    if(!res.ok) return {ok:false, error:res.error};
    const route=res.route;
    const fetched=res.fetched || await fetchConversationTree(route.conversationId, onStep);
    if(!fetched.ok) return {ok:false, error:fetched.error};
    LAST_ROUTE=route;
    onStep && onStep('reading the character…');
    await characterInfo(route.characterId);
    await attachGreeting(fetched, route.characterId);
    if(!fetched.nodes.size) return {ok:false, error:'CrushOn returned an empty message tree for this conversation.'};

    onStep && onStep('analysing branches…');
    const pre=analyzeTree(fetched.nodes);
    if(!pre.branches.length) return {ok:false, error:'No branch could be built from the returned messages.'};
    const ctxBase={
      route,
      aiName:exportAIName(),
      exportedAt:new Date().toISOString(),
      sourceUrl:`${location.origin}/character/${encodeURIComponent(route.characterId)}/chat/${encodeURIComponent(route.conversationId)}`,
      renderedLeafId:renderedLeafFor(fetched.nodes, pre, fetched)
    };
    const {tree, files, ctx}=buildChatBranchFiles(fetched, ctxBase);
    const manifest=buildBranchManifest(ctx, files);
    return {ok:true, ctx, tree, fetched, files, manifest, base:safeFilePart(ctx.aiName,'character')};
  }

  function noFormatPicked(localOnly=false){
    if(!localOnly && (introMode!=='off' || sendFormat('char') || sendFormat('chat'))) return false;
    if(['jsonl','txt','png'].some(k=>EXPORT_FORMATS[k])) return false;
    showPrompt(localOnly ? 'Select PNG, JSONL, or TXT for memory downloads.' : 'Select at least one toolbar output, then try again.', {okText:'ok', cancel:false, onOK:hidePrompt});
    setStatus('no format selected','warn');
    return true;
  }

  async function exportAllBranches(preview=false){
    closeMenus();
    if(noFormatPicked()) return false;
    showPrompt('Reading the full conversation tree…', {ok:false, cancel:false});
    setStatus('reading conversation tree…','muted');
    let result;
    try{
      result=await buildBranchExport(s=>{ updatePrompt(s,{ok:false,cancel:false}); setStatus(s,'muted'); });
    }catch(e){
      result={ok:false, error:String(e?.message||e)};
    }
    if(!result.ok){
      setStatus('branch export unavailable','warn');
      updatePrompt('Export all branches is unavailable:\n'+result.error+'\n\nNothing was downloaded. Turn off Include branches in ⚙ to export the visible chat.',
        {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }

    const {files, manifest, base, tree, ctx}=result;

    // Character card for this chat, when PNG is on.
    let card=null, cardNote='';
    if(EXPORT_FORMATS.png || sendFormat('char')){
      updatePrompt('Reading the character profile…', {ok:false, cancel:false});
      CHAR=null;
      await captureCharacter(s=>updatePrompt('Reading the character profile… ('+s+')', {ok:false, cancel:false}));
      if(CHAR && CHAR.gate.allowed && CHAR.q.ok){
        try{
          const built=await characterPngBytes({c:CHAR.c, id:CHAR.id, source:CHAR.source}, ctx.aiName, true);
          card={name:`${base}.png`, data:built.bytes};
          if(EXPORT_FORMATS.png) manifest.card={file:card.name, ok:true, included:CHAR.q.filled};
        }catch(e){ cardNote='PNG failed: '+(e?.message||e); }
      }else{
        cardNote='PNG skipped — '+(CHAR ? (CHAR.gate.allowed ? CHAR.q.why : CHAR.gate.why) : 'no character data on this page');
      }
      if(!card) manifest.card={file:null, ok:false, why:cardNote};
    }

    const outputs=[], remote=[];
    for(const f of files){
      routeEntry({name:f.name, data:f.data}, 'jsonl', outputs, remote);
      if(EXPORT_FORMATS.txt) outputs.push({name:f.txtName, data:f.txt});
    }
    if(card) routeEntry(card, 'png', outputs, remote);
    if(introMode!=='off') manifest.introduction=await addIntroFiles(ctx.route.characterId,outputs);

    const sent=remote.length ? await stSendEntries(remote,preview) : null;
    const stText=sent?.text || '';
    const standalone = onlyPngDownload();
    if(standalone && card){
      cardNote = await saveExportedPng(ctx.aiName, ctx.route.characterId, card.data);
    }else if(!standalone && hasDownloads()){
      const folder=`${base} - ${safeFilePart(ctx.route.conversationId,'chat')}/`;
      const zip=makeZip([{name:folder+'manifest.json', data:JSON.stringify(manifest, null, 2)}]
        .concat(outputs.map(o=>({name:folder+o.name, data:o.data}))));
      download(`${base} - ${safeFilePart(ctx.route.conversationId,'chat')} - branches - ${ts()}.zip`, zip, 'application/zip');
    }

    const kinds=[EXPORT_FORMATS.jsonl && '.jsonl', EXPORT_FORMATS.txt && '.txt'].filter(Boolean).join(' + ');
    const saved=(kinds ? `a ${kinds} per branch` : 'no chat files')+(card && EXPORT_FORMATS.png ? ', the character .png' : '')+' + manifest.json';
    const lines=[
      `Exported ${tree.branches.length} branch${tree.branches.length===1?'':'es'} (${manifest.counts.nodes} messages in the tree, ${tree.forks.length} fork point${tree.forks.length===1?'':'s'}).`,
      standalone ? '' : hasDownloads() ? `Saved one .zip: ${saved}.` : 'Nothing saved to disk (destination: SillyTavern only).',
      stText,
      tree.foldedRegens ? `${tree.foldedRegens} older regenerated repl${tree.foldedRegens===1?'y':'ies'} ${KEEP_REGENS ? 'kept as swipes' : 'left out (⚙ → Keep regenerations)'}.` : '',
      cardNote,
      manifest.capture.complete ? 'Coverage: CrushOn returned the complete tree.' : 'Coverage: INCOMPLETE. See the warnings below.',
      manifest.rendered_branch ? `The branch shown on this page is ${manifest.rendered_branch}.` : 'Could not tell which branch this page is showing.',
      ''
    ].filter((x,i,a)=>x!=='' || i===a.length-1);
    tree.branches.forEach((b,i)=>{
      const sp=b.sharedPrefix ? `, splits from ${b.sharedPrefix.branch_id} at message ${b.sharedPrefix.jsonl_messages+1} (${b.forkKind})` : '';
      lines.push(`• ${b.id}: ${files[i].messages} msgs${sp}${tree.newestLeaf===b.leaf?' (newest)':''}`);
    });
    if(manifest.warnings.length){
      lines.push('', 'Warnings:');
      manifest.warnings.forEach(w=>lines.push('– '+w));
    }
    updatePrompt(lines.join('\n'), stResultButtons(sent));
    setStatus(`exported ${tree.branches.length} branches`,sent?.out.failed.length || !manifest.capture.complete ? 'warn' : 'ok');
    return true;
  }

  // ---------- Dump history response (diagnostics) ----------
  async function dumpHistoryResponse(){
    closeMenus();
    showPrompt('Reading raw history response…', {ok:false, cancel:false});
    setPace(400, 200);
    PACE.cancelled=false;
    const res=await resolveChatRoute(s=>updatePrompt(s,{ok:false,cancel:false}));
    if(!res.ok){
      updatePrompt(res.error, {okText:'ok', cancel:false, onOK:hidePrompt});
      return;
    }
    const route=res.route;
    const fetched=await fetchConversationTree(route.conversationId, s=>updatePrompt(s,{ok:false,cancel:false}), true);
    const out={
      tool:'CrushOn Exporter PLUS: history dump',
      exporter_version:SCRIPT_VERSION,
      exported_at:new Date().toISOString(),
      source_url:location.href,
      procedure:TREE_PROC,
      ok:fetched.ok,
      error:fetched.error ?? null,
      complete:fetched.complete ?? false,
      notes:fetched.notes ?? [],
      pages:fetched.raw
    };
    download(`crushon-history-dump - ${safeFilePart(route.conversationId,'chat')} - ${ts()}.json`, JSON.stringify(out,null,2), 'application/json;charset=utf-8');
    updatePrompt(
      (fetched.ok ? `Saved the raw response (${fetched.pages} page${fetched.pages===1?'':'s'}, ${fetched.nodes.size} messages).` : 'The history request failed; the dump records the error.') +
      '\nIt contains your full message text. Handle it like the chat itself.',
      {okText:'ok', cancel:false, onOK:hidePrompt});
  }

  // ---------- Export ALL chats (every character, every chat, every branch) ----------
  async function listCharacterChats(characterId, characterName){
    const result=await trpcCall('chat.listConversations', {characterId}, 'GET');
    if(!result.ok) return result;
    const infos=result.data?.conversationInfos;
    if(!Array.isArray(infos)) return {ok:false, error:'CrushOn returned no storyline list.'};
    const chats=new Map();
    for(const info of infos){
      const conv=info?.conversation;
      if(!conv?.id) continue;
      const conversationId=String(conv.id);
      chats.set(conversationId, {characterId, characterName, conversationId, chatName:conv.name||''});
    }
    return {ok:true, chats:[...chats.values()], count:infos.length};
  }

  async function listAllChats(onStep){
    const rc=await trpcCall('character.queryRecentCharacters', {nsfw:true, locale:(document.documentElement.lang||'en').slice(0,2)||'en'}, 'GET');
    if(!rc.ok) return {ok:false, error:`character.queryRecentCharacters unavailable (${rc.error})`};
    const chars=Array.isArray(rc.data?.characters) ? rc.data.characters.filter(c=>c?.id) : null;
    if(!chars) return {ok:false, error:'character.queryRecentCharacters returned no character list.'};
    const chats=[], problems=[];
    for(let i=0;i<chars.length;i++){
      if(PACE.cancelled) return {ok:false, error:'cancelled', cancelled:true};
      const c=chars[i];
      const cid=String(c?.id||'');
      if(!cid) continue;
      onStep && onStep(`listing chats: character ${i+1} of ${chars.length}…`);
      const lc=await listCharacterChats(cid, cleanAiNameExact(c.name||''));
      if(!lc.ok){ problems.push({character_id:cid, character_name:c.name||'', error:lc.error}); if(lc.cancelled) return {ok:false, cancelled:true}; continue; }
      chats.push(...lc.chats);
      if(typeof c.conversationCount==='number' && c.conversationCount!==lc.count){
        problems.push({character_id:cid, character_name:c.name||'', note:`character says ${c.conversationCount} chats; list returned ${lc.count}`});
      }
    }
    return {ok:true, characters:chars.length, chats, problems};
  }

  function buildIssuesReport({exportedAt, stopped, list, chatResults, cards, memoryPart, introductions=[]}){
    const L=[], who=r=>`${r.character_name||'(unknown character)'}${r.chat_name ? ` — "${r.chat_name}"` : ''} [chat ${r.chat_id}]`;
    const isMemNote=w=>/^CrushOn returned \d+ "memory" message/.test(w);
    const failed=chatResults.filter(r=>!r.ok), incomplete=chatResults.filter(r=>r.ok && r.complete===false);
    const cardFails=cards.filter(c=>!c.ok);
    const memFailed=(memoryPart?.memories||[]).filter(r=>!r.ok), memIncomplete=(memoryPart?.memories||[]).filter(r=>r.ok && !r.complete);
    if(stopped) L.push('STOPPED EARLY: the export was stopped before everything was attempted.', '');
    if(failed.length) L.push(`FAILED CHATS (${failed.length})`);
    failed.forEach(r=>L.push(`- ${who(r)}`, `    ${r.error||'unknown error'}`));
    if(incomplete.length) L.push('', `INCOMPLETE CHATS (${incomplete.length})`);
    incomplete.forEach(r=>{
      L.push(`- ${who(r)}`);
      const why=(r.warnings||[]).filter(w=>!isMemNote(w));
      if(r.stopped_early) why.unshift('Stopped before every page of the chat was fetched.');
      if(!why.length) why.push('CrushOn returned a chat tree with gaps; no further detail.');
      why.forEach(w=>L.push(`    ${w}`));
    });
    for(const chat of chatResults){
      if(!chat.ok || chat.complete===false) continue;
      const warnings=(chat.warnings||[]).filter(w=>!isMemNote(w));
      if(warnings.length) L.push('', `CHAT WARNINGS — ${who(chat)}`, ...warnings.map(w=>'    '+w));
    }
    if(cardFails.length){
      L.push('', `CHARACTER CARDS NOT SAVED (${cardFails.length})`);
      cardFails.forEach(c=>L.push(`- ${c.character_name} [${c.character_id}]: ${c.why||'unknown reason'}`));
    }
    const introFails=introductions.filter(intro=>intro.error);
    if(introFails.length){
      L.push('', `CHARACTER INTRODUCTIONS NOT SAVED (${introFails.length})`);
      introFails.forEach(intro=>L.push(`- ${intro.character_id}: ${intro.error}`));
    }
    if(memoryPart){
      if(memoryPart.error){
        L.push('', 'MEMORIES: could not be listed, so none were exported.', `    ${memoryPart.error}`);
      }else{
        if(memFailed.length) L.push('', `FAILED MEMORIES (${memFailed.length})`);
        memFailed.forEach(r=>L.push(`- ${r.character_name||'(unknown character)'} [memory ${r.memory_id}]`, `    ${r.error||'unknown error'}`));
        if(memIncomplete.length) L.push('', `INCOMPLETE MEMORIES (${memIncomplete.length})`);
        memIncomplete.forEach(r=>L.push(`- ${r.character_name||'(unknown character)'} [memory ${r.memory_id}]`,
          `    ${r.total_messages_reported!=null ? `CrushOn lists ${r.total_messages_reported} messages but only stores ${r.messages} (its limit is 100 per memory).` : `CrushOn returned ${r.messages} messages, fewer than it said the memory has.`}`));
        (memoryPart.listing?.problems||[]).forEach(p=>L.push(`- listing (${p.visibility}): ${p.error||p.note}`));
      }
    }
    if(list.problems?.length){
      L.push('', `CHAT LISTING NOTES (${list.problems.length})`);
      list.problems.forEach(p=>L.push(`- ${p.character_name||p.character_id||''}: ${p.note||p.error||JSON.stringify(p)}`));
    }
    if(!L.length) return null;
    return `CrushOn Exporter — warnings and errors\nExported ${exportedAt} (v${SCRIPT_VERSION})\n\n`+L.join('\n').trim()+'\n';
  }

  const NATIVE_SELECTION_KEY='nativeSelection', NATIVE_SELECTION_OPEN_KEY='nativeSelectionOpen';
  function startNativeSelection(){
    closeMenus();
    if($('#coNativeSelection') || $('#coGo')?.disabled || noFormatPicked()) return;
    // The last selection is kept between visits, and selection mode
    // reopens after a reload until Close is pressed.
    const saved=coGetValue(NATIVE_SELECTION_KEY,null)||{};
    const list=v=>Array.isArray(v)?v:[];
    const whole=new Set(list(saved.whole)), excluded=new Set(list(saved.excluded));
    const individual=new Map(list(saved.individual).filter(e=>Array.isArray(e) && e[1]?.characterId));
    const names=new Map(list(saved.names).filter(Array.isArray));
    coSetValue(NATIVE_SELECTION_OPEN_KEY,true);
    function save(){
      coSetValue(NATIVE_SELECTION_KEY,{whole:[...whole],individual:[...individual],excluded:[...excluded],names:[...names]});
    }
    const bar=el('div',{id:'coNativeSelection',role:'region','aria-label':'Export selection'});
    const status=el('span',{'aria-live':'polite'});
    const all=el('button',{id:'coSelectAll',type:'button',textContent:'Select all',title:'Check every character and storyline shown in CrushOn’s chat list'});
    const none=el('button',{id:'coClearAll',type:'button',textContent:'Clear all',title:'Uncheck everything, including selections not shown now'});
    const start=el('button',{id:'coExportSelected',type:'button',textContent:'Export selected'});
    const inspect=el('button',{id:'coPreviewSelected',type:'button',textContent:'Preview ST'});
    const cancel=el('button',{type:'button',textContent:'Close',title:'Leave selection mode. The selection is kept for next time.'});
    bar.append(status,all,none,start,inspect,cancel);
    document.body.append(bar);

    // The drawer may mount in a portal or replace its contents when a
    // character opens. Identify its native chat links on every redraw.
    function inChatPanel(a){
      if(a.closest('aside,nav,dialog,[role=dialog],[role=listbox],[data-vaul-drawer],[class*="drawer" i],[class*="sidebar" i]')) return true;
      // Also handle panels built entirely out of unlabelled divs.
      for(let panel=a.parentElement;panel && panel!==document.body;panel=panel.parentElement){
        if(panel.matches('main,article,#chat-container')) break;
        const style=getComputedStyle(panel);
        if(style.position==='fixed' || ['scroll','auto'].includes(style.overflowY)) return true;
      }
      return false;
    }
    function route(a){
      if(a.origin!==location.origin || a.closest('.prose,[contenteditable=true],[hidden],[aria-hidden=true]')) return null;
      if(!inChatPanel(a)) return null;
      const match=/^\/character\/([^/]+)\/chat(?:\/([^/]+))?\/?$/.exec(a.pathname);
      if(!match) return null;
      try{
        const cid=decodeURIComponent(match[1]), id=decodeURIComponent(match[2]||'');
        if(cid.includes('/') || id.includes('/')) return null;
        return {cid,id};
      }catch{ return null; }
    }
    function removeCheck(button){
      button.parentElement?.classList.remove('coNativeStatic');
      button.remove();
    }
    // Cover the link's portrait, so a click meant for the checkbox does not
    // open the chat. Links without a visible picture keep a corner box.
    function fitCheck(button,a){
      const img=[...a.querySelectorAll('img')].find(i=>i.offsetWidth>=24 && i.offsetHeight>=24);
      const pic=img && (img.parentElement!==a && img.parentElement.offsetWidth<=img.offsetWidth+8 ? img.parentElement : img);
      if(img && !img.complete) img.addEventListener('load',schedule,{once:true});
      if(!pic){
        if(button.classList.contains('coNativeCover')){ button.classList.remove('coNativeCover'); button.removeAttribute('style'); }
        return;
      }
      const ar=a.getBoundingClientRect(), pr=pic.getBoundingClientRect();
      const style={left:Math.round(pr.left-ar.left-a.clientLeft)+'px',top:Math.round(pr.top-ar.top-a.clientTop)+'px',
        width:Math.round(pr.width)+'px',height:Math.round(pr.height)+'px',borderRadius:getComputedStyle(pic).borderRadius||'6px'};
      button.classList.add('coNativeCover');
      for(const [k,v] of Object.entries(style)) if(button.style[k]!==v) button.style[k]=v;
    }
    function toggle(cid,id,title){
      const key=cid+'/'+id;
      if(!id){
        if(whole.has(cid)) whole.delete(cid);
        else whole.add(cid);
        for(const [key,chat] of individual) if(chat.characterId===cid) individual.delete(key);
        for(const key of excluded) if(key.startsWith(cid+'/')) excluded.delete(key);
      }else if(whole.has(cid)){
        if(excluded.has(key)) excluded.delete(key); else excluded.add(key);
      }else if(individual.has(key)) individual.delete(key);
      else individual.set(key,{characterId:cid,conversationId:id,chatName:title});
      save(); schedule();
    }
    all.onclick=()=>{
      const shown=[...document.querySelectorAll('a[href*="/character/"][href*="/chat"]')].map(a=>({a,match:route(a)})).filter(x=>x.match);
      for(const {match:{cid,id}} of shown) if(!id) whole.add(cid);
      for(const {a,match:{cid,id}} of shown){
        if(!id) continue;
        const key=cid+'/'+id;
        if(whole.has(cid)) excluded.delete(key);
        else individual.set(key,{characterId:cid,conversationId:id,chatName:a.innerText.split('\n').map(t=>t.trim()).find(Boolean)||''});
      }
      for(const cid of whole) for(const [key,chat] of individual) if(chat.characterId===cid) individual.delete(key);
      save(); schedule();
    };
    none.onclick=()=>{ whole.clear(); individual.clear(); excluded.clear(); save(); schedule(); };
    function draw(){
      frame=0;
      const links=document.querySelectorAll('a[href*="/character/"][href*="/chat"]');
      const stale=new Set(document.querySelectorAll('button.coNativeCheck'));
      let found=false;
      for(const a of links){
        const match=route(a);
        if(!match) continue;
        found=true;
        const {cid,id}=match, key=cid+'/'+id;
        let button=a.querySelector(':scope > .coNativeCheck');
        const title=a.innerText.split('\n').map(t=>t.trim()).find(Boolean)||'';
        if(!id && title && names.get(cid)!==title){ names.set(cid,title); save(); }
        if(!button){
          button=el('button',{type:'button',class:'coNativeCheck',role:'checkbox'});
          if(getComputedStyle(a).position==='static') a.classList.add('coNativeStatic');
          a.append(button);
        }
        stale.delete(button);
        fitCheck(button,a);
        const selected=id ? (whole.has(cid) ? !excluded.has(key) : individual.has(key)) : whole.has(cid);
        button.setAttribute('aria-checked',String(selected));
        const label=id ? 'Select storyline: '+title : 'Select all storylines for '+(names.get(cid)||cid);
        button.setAttribute('aria-label',label);
        button.title=label;
        button.onclick=e=>{
          e.preventDefault(); e.stopPropagation();
          const current=route(a);
          if(!current || current.cid!==cid || current.id!==id){ schedule(); return; }
          toggle(cid,id,title);
        };
        // Some lists open the chat on pointerdown; keep that from firing too.
        button.onpointerdown=button.onmousedown=e=>e.stopPropagation();
      }
      stale.forEach(removeCheck);
      const msg=whole.size || individual.size
        ? [whole.size && (whole.size+' whole character(s)'),individual.size && (individual.size+' individual chat(s)'),excluded.size && (excluded.size+' excluded')].filter(Boolean).join(' · ')
        : found ? 'Check characters or storylines to export.' : 'Open CrushOn’s chat selector to choose chats.';
      if(status.textContent!==msg) status.textContent=msg;
      inspect.disabled=start.disabled=none.disabled=!whole.size && !individual.size;
      all.disabled=!found;
    }
    let frame=0;
    function schedule(){ if(!frame) frame=requestAnimationFrame(draw); }
    const observer=new MutationObserver(schedule);
    observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href','hidden','aria-hidden']});
    window.addEventListener('resize',schedule);
    function close(){
      observer.disconnect(); cancelAnimationFrame(frame);
      window.removeEventListener('resize',schedule);
      coSetValue(NATIVE_SELECTION_OPEN_KEY,false);
      document.querySelectorAll('button.coNativeCheck').forEach(removeCheck);
      bar.remove();
    }
    cancel.onclick=close;
    start.onclick=()=>submit(false);
    inspect.onclick=()=>{ if(preparePreview()) submit(true); };
    async function submit(preview){
      if(noFormatPicked()) return;
      close();
      const go=$('#coGo');
      go.disabled=true;
      try{ await exportAllChats(null,{whole,individual,excluded,names},preview); }
      catch(e){ showPrompt('Selected export stopped. '+e.message,{cancel:false}); }
      finally{ go.disabled=false; }
    };
    draw();
  }

  async function listNativeSelection(selection,onStep){
    const chats=[], problems=[], groups=new Map();
    for(const chat of selection.individual.values()){
      if(!groups.has(chat.characterId)) groups.set(chat.characterId,[]);
      groups.get(chat.characterId).push(chat);
    }
    const ids=new Set([...selection.whole,...groups.keys()]);
    if(PACE.cancelled) return {ok:false,cancelled:true};
    // One paced lookup covers a whole drawer. A character missing from
    // Recent can still be named by a card seen later or its own profile.
    const names=new Map(selection.names);
    if([...ids].some(id=>!names.get(id) || names.get(id)===id)){
      onStep('Checking character names…');
      const recent=await trpcCall('character.queryRecentCharacters', {nsfw:true,locale:(document.documentElement.lang||'en').slice(0,2)}, 'GET');
      if(recent.cancelled || PACE.cancelled) return {ok:false,cancelled:true};
      if(recent.ok && Array.isArray(recent.data?.characters)){
        for(const c of recent.data.characters){
          if(c?.id && ids.has(String(c.id)) && typeof c.name==='string' && c.name.trim())
            names.set(String(c.id),c.name.trim());
        }
      }
    }
    let count=0;
    for(const cid of ids){
      if(PACE.cancelled) return {ok:false,cancelled:true};
      onStep('Checking selected character '+(++count)+' of '+ids.size+'…');
      // An open storyline panel need not have rendered its character card.
      // Resolve once per character at export, never freeze a click-time ID.
      let name=names.get(cid)?.trim();
      if(!name || name===cid) name=(await characterInfo(cid))?.name;
      if(PACE.cancelled) return {ok:false,cancelled:true};
      if(!name || name===cid){
        problems.push({character_id:cid,error:'Could not verify the character name. Open its character card and retry.'});
        continue;
      }
      if(!selection.whole.has(cid)){
        for(const chat of groups.get(cid)) chats.push({...chat,characterName:name});
        continue;
      }
      onStep('Listing selected character: '+name);
      const result=await listCharacterChats(cid,name);
      if(result.cancelled || PACE.cancelled) return {ok:false,cancelled:true};
      if(result.ok) chats.push(...result.chats.filter(c=>!selection.excluded.has(cid+'/'+c.conversationId)));
      else problems.push({character_id:cid,character_name:name,error:result.error});
    }
    return {ok:true,chats,characters:new Set(chats.map(c=>c.characterId)).size,problems};
  }

  async function exportSelectedIntros(list,types,cancelBtn){
    const characters=new Map(list.chats.map(c=>[c.characterId,c.characterName]));
    const summary='Export introductions for '+characters.size+' selected characters ('+types.join(' + ')+')? No chat messages will be downloaded.';
    const skipped=list.problems.map(p=>(p.character_name||p.character_id)+' — '+p.error);
    const go=await new Promise(resolve=>showPrompt(summary+(skipped.length?'\nSkipped selections:\n'+skipped.join('\n'):''),
      {okText:'Start',cancelText:'Cancel',onOK:()=>resolve(true),onCancel:()=>resolve(false)}));
    if(!go){ hidePrompt(); setStatus('Export cancelled','muted'); return false; }
    const entries=[], introductions=[];
    const root='crushon-selected-intros-'+ts();
    for(const [id,name] of characters){
      if(PACE.cancelled) break;
      const msg='Reading introduction '+(introductions.length+1)+' of '+characters.size+' ('+name+')';
      updatePrompt(msg,cancelBtn);
      setStatus(msg,'muted');
      const folder='Chats/'+safeFilePart(name,'character')+' ('+safeFilePart(id,'id')+')/';
      const result=await addIntroFiles(id,entries,root+'/'+folder,types,pacedIntroRequest);
      introductions.push({...result,folder});
    }
    const saved=introductions.filter(r=>r.files?.length).length;
    const stopped=PACE.cancelled;
    PACE.cancelled=false;
    const lines=[(stopped?'Stopped. ':'')+saved+' of '+characters.size+' characters exported ('+entries.length+' files).'];
    if(entries.length){
      const manifest={introductions,stopped,problems:list.problems};
      entries.push({name:root+'/manifest.json',data:JSON.stringify(manifest,null,2)});
      download(root+'.zip',makeZip(entries),'application/zip');
    }
    for(const r of introductions) if(r.error) lines.push(r.character_id+' — '+r.error);
    updatePrompt(lines.join('\n'),{okText:'OK',cancel:false,onOK:hidePrompt});
    setStatus(lines[0],saved===characters.size?'ok':'warn');
    return !!saved;
  }

  async function exportAllChats(characterId=null, pickChats=false,preview=false){
    const includeBranches=INCLUDE_BRANCHES;
    const standalone = !!characterId && onlyPngDownload();
    const includeMemories=!characterId && !pickChats && MASTER_MEMORIES && hasDownloads();
    closeMenus();
    if(noFormatPicked()) return false;
    PACE.cancelled=false;
    if(pickChats) setPace(400, 200);
    else setPace(1500, 1000);
    const cancelBtn={cancel:true, cancelText:'Stop', ok:false, onCancel:()=>{ PACE.cancelled=true; updatePrompt('Stopping after the current request…',{ok:false,cancel:false}); }};
    showPrompt(pickChats ? 'Preparing selected chats…' : 'Listing your chats…', cancelBtn);
    setStatus('bulk: listing chats…','muted');

    const onStep=s=>{ updatePrompt(s, cancelBtn); setStatus('bulk: '+s,'muted'); };
    const list=characterId
      ? {...await listCharacterChats(characterId, exportAIName()), characters:1, problems:[]}
      : pickChats ? await listNativeSelection(pickChats,onStep) : await listAllChats(onStep);
    if(list.ok && !list.chats.length){
      setStatus('no chats to export','warn');
      const reasons = list.problems.map(p => (p.character_name || p.character_id) + ': ' + (p.error || p.note));
      updatePrompt(['CrushOn returned no chats to export.', ...reasons].join('\n'), {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    if(!list.ok){
      setStatus('bulk export stopped','warn');
      updatePrompt(list.cancelled ? 'Stopped. Nothing was downloaded.' : 'Could not list your chats:\n'+list.error+'\n\nNothing was downloaded.', {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    const types=introTypes();
    if(pickChats && types.length && !EXPORT_FORMATS.png && !EXPORT_FORMATS.txt && !EXPORT_FORMATS.jsonl &&
       !sendFormat('chat') && !sendFormat('char')){
      return exportSelectedIntros(list,types,cancelBtn);
    }
    const introductions=[];
    const mins=Math.max(1, Math.round(list.chats.length*2.2/60));
    const count=list.chats.length;
    const item=characterId ? 'storyline' : 'chat';
    const summary=characterId
      ? `Found ${count} ${item}${count===1?'':'s'} for this character.`
      : `Found ${count} ${item}${count===1?'':'s'} across ${list.characters} character${list.characters===1?'':'s'}.`;
    const go=await new Promise(resolve=>showPrompt(
      summary+'\n\n'+
      (pickChats && list.problems.length ? 'Skipped selections:\n'+list.problems.map(p=>(p.character_name||p.character_id)+' — '+p.error).join('\n')+'\n\n' : '')+
      (includeBranches ? `Every branch of each ${item} will be saved. ` : `The newest branch of each ${item} will be saved. `)+
      `Allow about ${mins} minute${mins===1?'':'s'} for the export. `+
      (EXPORT_FORMATS.png ? (characterId
        ? (standalone ? 'The character card downloads as one PNG, if available. ' : 'The ZIP includes one PNG character card for all storylines, if available. ')
        : 'The ZIP includes one PNG card per character, if available. ') : '')+
      (characterId || pickChats ? '' : includeMemories ? 'Your memories are added too (a Memories/ folder), which takes a few more minutes. ' : 'Memories are off (⚙ → Include memories in Master export). ')+
      (sendFormat('chat') || sendFormat('char') ? (preview ? 'ST preview only. You can send the result to ST afterwards without reading CrushOn again. ' : 'SillyTavern sending is on. ') : '')+
      'Keep this tab open. You can stop at any time and keep what has been collected.\n\nStart?',
      {okText:'Start', cancelText:'Cancel', onOK:()=>resolve(true), onCancel:()=>resolve(false)}));
    if(!go){ hidePrompt(); setStatus('bulk export cancelled','warn'); return false; }

    setPace(1500, 1000);
    const exportedAt=new Date().toISOString();
    const root=`${characterId ? safeFilePart(list.chats[0].characterName,'character')+' - storylines' : pickChats ? 'crushon-selected-chats' : 'crushon-all-chats'} - ${ts()}/`;
    const entries=[], remote=[], manifestFiles=[], chatResults=[], cards=[];
    const charFolder=new Map(), chatCharacters=new Set();
    let done=0, foldedRegens=0;
    for(const chat of list.chats){
      if(PACE.cancelled) break;
      done++;
      const label=`chat ${done} of ${list.chats.length} (${chat.characterName})`;
      updatePrompt(`Exporting ${label}…\n${manifestFiles.length} branch files so far.`, cancelBtn);
      setStatus('bulk: '+label,'muted');
      if(!charFolder.has(chat.characterId)){
        charFolder.set(chat.characterId, `Chats/${safeFilePart(chat.characterName,'character')} (${safeFilePart(chat.characterId.slice(0,8),'id')})/`);
        if(types.length){
          introductions.push(await addIntroFiles(chat.characterId,entries,root+charFolder.get(chat.characterId),types,pacedIntroRequest));
          if(PACE.cancelled) break;
        }
      }
      const fetched=await fetchConversationTree(chat.conversationId);
      if(!fetched.ok){
        chatResults.push({character_id:chat.characterId, character_name:chat.characterName, chat_id:chat.conversationId, ok:false, error:fetched.error});
        if(fetched.cancelled) break;
        continue;
      }
      if(!fetched.nodes.size){
        chatResults.push({character_id:chat.characterId, character_name:chat.characterName, chat_id:chat.conversationId, ok:true, branches:0, note:'empty conversation'});
        continue;
      }
      if(!chatCharacters.has(chat.characterId)){
        chatCharacters.add(chat.characterId);
        if((EXPORT_FORMATS.png || sendFormat('char')) && !PACE.cancelled){
          updatePrompt(`Exporting ${label}…\nReading ${chat.characterName}'s character card…`, cancelBtn);
          const cardName=`${safeFilePart(chat.characterName,'character')}.png`;
          let r;
          try{ r=await characterPngById(chat.characterId, chat.characterName); }
          catch(e){ r={ok:false, why:String(e?.message||e)}; }
          if(r.ok) routeEntry({name:root+charFolder.get(chat.characterId)+cardName, data:r.bytes}, 'png', entries, remote);
          cards.push({character_id:chat.characterId, character_name:chat.characterName,
            file:r.ok ? charFolder.get(chat.characterId)+cardName : null, ok:r.ok,
            ...(r.ok ? {included:r.filled} : {why:r.why})});
        }
      }
      const folder=root+charFolder.get(chat.characterId);
      const route={characterId:chat.characterId, conversationId:chat.conversationId};
      await attachGreeting(fetched, chat.characterId);
      const built=buildChatBranchFiles(fetched, {
        route, aiName:chat.characterName || 'AI', chatName:chat.chatName, exportedAt,
        sourceUrl:`${location.origin}/character/${encodeURIComponent(chat.characterId)}/chat/${encodeURIComponent(chat.conversationId)}`,
        renderedLeafId:null
      }, includeBranches);
      const {tree, ctx, files}=built;
      if(!files.length){
        chatResults.push({character_id:chat.characterId,character_name:chat.characterName,chat_id:chat.conversationId,
          ok:false,error:tree.warnings.join(' ') || 'No exportable message path.'});
        continue;
      }
      for(const f of files){
        routeEntry({name:folder+f.name, data:f.data}, 'jsonl', entries, remote);
        if(EXPORT_FORMATS.txt) entries.push({name:folder+f.txtName, data:f.txt});
      }
      foldedRegens+=tree.foldedRegens;
      manifestFiles.push(...chatManifestEntries(files, ctx, charFolder.get(chat.characterId)));
      chatResults.push({
        character_id:chat.characterId, character_name:chat.characterName, chat_id:chat.conversationId,
        ...(chat.chatName ? {chat_name:chat.chatName} : {}),
        ok:true, messages:fetched.nodes.size, memory_messages:fetched.memory.length, greeting_from_character:!!fetched.greeting,
        branches:tree.branches.length, branches_exported:files.length, fork_points:tree.forks.length,
        other_regenerations:tree.foldedRegens,
        pages_fetched:fetched.pages, stopped_early:!!fetched.stoppedEarly,
        complete:fetched.complete && !tree.detached.length && !tree.missingChildren.size,
        warnings:tree.warnings.concat(fetched.notes)
      });
      fetched.nodes.clear(); // free memory as we go
    }

    // Your memories go in the same archive, under Memories/ (chats are under Chats/).
    let memoryPart=null;
    if(!PACE.cancelled && includeMemories){
      updatePrompt('Listing your memories…', cancelBtn);
      const ml=await listOwnMemories(s=>updatePrompt(s, cancelBtn));
      if(ml.ok && (ml.memories.length || ml.problems?.length)){
        const got=await collectMemories(ml.memories, root+'Memories/', entries, exportedAt, s=>updatePrompt(`Exporting ${s}…`, cancelBtn));
        memoryPart=memoriesManifest(ml, got, exportedAt, PACE.cancelled);
        entries.push({name:root+'Memories/manifest.json', data:JSON.stringify(memoryPart,null,2)});
      }else if(!ml.ok && !ml.cancelled){
        memoryPart={error:ml.error};
      }
    }
    const stopped=PACE.cancelled;
    PACE.cancelled=false;
    const failed=chatResults.filter(r=>!r.ok);
    const incomplete=chatResults.filter(r=>r.ok && r.complete===false);
    const manifest={
      format:'crushon-exporter-plus/bulk-export',
      format_version:1,
      exporter_version:SCRIPT_VERSION,
      exported_at:exportedAt,
      finished:!stopped,
      note:stopped ? 'Stopped by the user before every chat was exported; chats not listed under "chats" were not attempted.' : 'Every listed chat was attempted.',
      listing:{...(pickChats ? {selection:'user_selected'} : {}), source:pickChats ? 'native selector links and selected character storylines' : characterId ? 'chat.listConversations' : 'character.queryRecentCharacters + chat.listConversations', characters:list.characters, chats_listed:list.chats.length, problems:list.problems},
      options:{...exportOptions(null), scope:includeBranches ? 'all_branches' : 'newest_branch_per_chat', other_regenerations:foldedRegens},
      totals:{chats_attempted:chatResults.length, chats_failed:failed.length, chats_incomplete:incomplete.length, files:manifestFiles.length,
        ...(EXPORT_FORMATS.png ? {cards:cards.filter(c=>c.ok).length} : {})},
      files:manifestFiles,
      ...(introductions.length?{introductions}:{}),
      ...(memoryPart ? {memories:memoryPart.error ? {error:memoryPart.error} : {manifest:'Memories/manifest.json', totals:memoryPart.totals, listing:memoryPart.listing.totals}} : {}),
      ...(EXPORT_FORMATS.png ? {cards} : {}),
      chats:chatResults
    };
    const savedIntros=introductions.filter(row=>row.files?.length).length;
    const report=buildIssuesReport({exportedAt, stopped, list, chatResults, cards, memoryPart, introductions});
    if(!manifestFiles.length && !savedIntros){
      setStatus('bulk export: nothing collected','warn');
      updatePrompt(['No chat branches were collected.', report].filter(Boolean).join('\n\n'), {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    let stText='', stProblems=[], sent=null;
    if(remote.length && manifestFiles.length){
      sent=await stSendEntries(remote,preview);
      stText=sent.text;
      // Keep private ST filenames and server details out of shareable archives.
      stProblems=sent.out.failed.length ? [sent.out.failed.length+' ST operations need review. See the on-screen report.'] : [];
    }
    let zip=null, pngNote='';
    if(standalone){
      const card = entries.find(entry => entry.name.endsWith('.png'));
      pngNote = card ? await saveExportedPng(list.chats[0].characterName, characterId, card.data)
        : 'PNG skipped — ' + (cards[0]?.why || 'no card available');
    }else if(hasDownloads()){
      updatePrompt('Packing the .zip…', {ok:false, cancel:false});
      await sleep(50);
      try{
        const reports=[{name:root+'manifest.json', data:JSON.stringify(manifest,null,2)}];
        const extra=stProblems.length ? '\n\nSENDING TO SILLYTAVERN\n'+stProblems.map(x=>'- '+x).join('\n')+'\n' : '';
        if(report || extra) reports.push({name:root+'WARNINGS-AND-ERRORS.txt', data:(report||'')+extra});
        zip=makeZip(reports.concat(entries));
      }catch(e){
        updatePrompt('Could not build the .zip: '+(e?.message||e), {okText:'ok', cancel:false, onOK:hidePrompt});
        return false;
      }
      download(root.slice(0,-1)+'.zip', zip, 'application/zip');
    }
    const lines=[
      stopped ? `Stopped early. Saved what was collected (${chatResults.length} of ${list.chats.length} chats attempted).` : `Attempted all ${list.chats.length} chats.`,
      foldedRegens ? `${foldedRegens} older regenerated repl${foldedRegens===1?'y':'ies'} ${KEEP_REGENS ? 'kept as swipes' : 'left out'}.` : '',
      standalone ? pngNote : EXPORT_FORMATS.png ? `${cards.filter(c=>c.ok).length} of ${cards.length} character cards saved${cards.some(c=>!c.ok) ? '; see manifest.json → cards for the rest' : ''}.` : '',
      `${manifestFiles.length} branches across ${chatCharacters.size} characters${zip ? ', '+(zip.size>=1048576 ? (Math.round(zip.size/1048576*10)/10)+' MB' : Math.max(1,Math.round(zip.size/1024))+' KB') : ''}.`,
      savedIntros ? `Saved introductions for ${savedIntros} character${savedIntros===1?'':'s'}.` : '',
      stText,
      manifestFiles.length && !incomplete.length && !failed.length ? 'Every exported chat came back complete.' : '',
      memoryPart && !memoryPart.error ? `${memoryPart.totals.files} of ${memoryPart.totals.attempted} memories saved.` : '',
      zip && (report || stProblems.length) ? 'Details are in WARNINGS-AND-ERRORS.txt inside the ZIP.' : report
    ].filter(Boolean);
    updatePrompt(lines.join('\n'), stResultButtons(sent));
    setStatus(`bulk export: ${manifestFiles.length} branches`,report || stProblems.length ? 'warn' : 'ok');
    return true;
  }

  // ---------- regular ↓ export: the rendered branch from the tree ----------
  // Returns {rows, note, meta} or {rows:null, note}. Used only when the visible
  // branch can be identified with confidence.
  async function captureRenderedBranchFromTree(){
    setPace(400, 200);
    PACE.cancelled=false;
    const res=await resolveChatRoute();
    if(!res.ok) return {rows:null, note:chatRouteIds() || !pageCharacterId() ? '' : res.error};
    const route=res.route;
    const fetched=res.fetched || await fetchConversationTree(route.conversationId);
    if(!fetched.ok || !fetched.nodes.size) return {rows:null, note:''};
    LAST_ROUTE=route;
    await attachGreeting(fetched, route.characterId);
    await characterInfo(route.characterId);
    // Find what the page shows in the full tree (a regeneration may be on
    // screen), but name branches as the branch exports do.
    const full=analyzeTree(fetched.nodes, {includeRegens:true});
    const tree=analyzeTree(fetched.nodes);
    let leaf=null, why='';
    if(full.branches.length===1){ leaf=full.branches[0].leaf; why='single-branch conversation'; }
    else{
      leaf=renderedLeaf(fetched.nodes, full.branches, fetched);
      why='branch matched to the messages rendered in the page';
    }
    if(!leaf){
      return {rows:null, note:`This conversation has ${tree.branches.length} branches and the visible one could not be identified; turn on Include branches in ⚙ and press ↓ for the full tree.`};
    }
    const shown=full.branches.find(x=>x.leaf===leaf);
    const b=tree.branches.find(x=>x.leaf===leaf) || closestBranch(tree, shown.path);
    const shownRegen=b.leaf!==leaf;
    const rows=[];
    if(fetched.greeting){
      const g=String(fetched.greeting);
      rows.push({id:'', seq:0, who:'AI', raw:g, html:escapeHtml(g).replace(/\r?\n/g,'<br>'), t:null,
        crushon:{message_id:null, parent_message_id:null, created_at:'', time_source:'none', edited:false, greeting:true, source:'character_greeting'}});
    }
    for(const {id, m} of memoryRows(fetched)){
      const who=treeRole(m);
      if(who!=='USER' && who!=='AI') continue;
      const text=String(nodeText(m)||'');
      const t=memoryTime(m, fetched);
      rows.push({id, seq:rows.length, who, raw:text, html:escapeHtml(text).replace(/\r?\n/g,'<br>'), t,
        crushon:{message_id:id||null, parent_message_id:null, created_at:isoOrBlank(t), time_source:t!==null?'server':'none', edited:m.isEdited===true, memory:true,
          ...(t===null && nodeTime(m)!==null ? {server_stamp:isoOrBlank(nodeTime(m))} : {})}});
    }
    for(const id of shown.path){
      const m=fetched.nodes.get(id);
      const who=treeRole(m);
      if(who!=='USER' && who!=='AI') continue;
      if(isSkippedNode(m)) continue;
      const text=String(nodeText(m)||'');
      rows.push({
        id, seq:rows.length, who, raw:text,
        html:escapeHtml(text).replace(/\r?\n/g,'<br>'),
        t:nodeTime(m),
        crushon:crushonMessageExtra(m, id, tree),
        swipe:swipeFields(m, id, tree)
      });
    }
    const complete=fetched.complete && !b.detachedRoot && !b.truncatedTail && !tree.missingChildren.size;
    const branchNote=(tree.branches.length>1
      ? ` This is ${b.id} of ${tree.branches.length} (${why}); turn on Include branches in ⚙ and press ↓ to save the others.`
      : '')+(shownRegen ? ` The page shows a regenerated reply; in branch exports it is a swipe on ${b.id}.` : '');
    return {
      rows,
      meta:{
        capture:'message_tree', complete, pages_fetched:fetched.pages, stopped_early:!!fetched.stoppedEarly,
        branch_id:b.id, branch_count:tree.branches.length,
        parent_branch_id:b.sharedPrefix?.branch_id ?? null,
        fork_index:forkIndexOf(b, fetched),
        fork_kind:b.forkKind, leaf_message_id:leaf, memory_messages:memoryRows(fetched).length,
        greeting_from_character:!!fetched.greeting, chat_found_by:res.source,
        keep_regenerations:KEEP_REGENS, skip_continue:SKIP_CONTINUE,
        ...(shownRegen ? {shown_regeneration:true} : {})
      },
      note:(complete ? 'Complete history for this branch from CrushOn\'s message tree.' : 'CrushOn\'s message tree was incomplete; older messages may be missing.')+branchNote
    };
  }

  // ---------- CrushOn Memories ----------
  // Verified 2026-10-20. A Memory is a saved run of chat messages, shown at
  // /memory/<id>. A chat started from a memory carries the same messages
  // (same ids, same order) as its memoryMessages.
  // memory.getUserMemories({count, tag, isOwn, userId, nsfw, locale, cursor?})
  // lists your own memories: tag 1 = private, 2 = public, 3 = unlisted; paged
  // by the returned nextCursor; items only carry a 4-message preview.
  // memory.getMemoryById({memoryId}) returns every message in
  // contents[].message ({id, role, content, isEdited, …}), the character, and
  // `memories` (the message count). Messages carry no times; only the memory
  // itself has createdAt. CrushOn saves at most 100 messages per memory
  // (memory.queryMaxMessagesCount → 100); the list's totalMemories can be far
  // higher (up to 1,508 seen), and the rest is not stored anywhere we can reach:
  // no paging on getMemoryById, and the source chat may be gone. Then the
  // export says so, records the reported total, and keeps CrushOn's summary
  // (memory.getMemorySummary → {content}). Read-only, paced like the chats.
  const MEMORY_TAGS = {1:'private', 2:'public', 3:'unlisted'};
  const MEMORY_VIS = {1:'private', 2:'public', 3:'unlisted'};

  function memoryRouteId(){
    const m=location.pathname.match(/\/memory\/([^/?#]+)/i);
    try{ return m ? decodeURIComponent(m[1]) : null; }catch(_){ return null; }
  }
  function isAccountPage(){ return /^\/account\/?$/i.test(location.pathname); }

  async function fetchMemory(memoryId, opts={}){
    const r=await trpcCall('memory.getMemoryById', {memoryId}, 'GET');
    if(!r.ok) return {ok:false, error:`memory.getMemoryById unavailable (${r.error})`, cancelled:!!r.cancelled};
    const d=r.data;
    if(!d || !Array.isArray(d.contents)) return {ok:false, error:'CrushOn returned no messages for this memory.'};
    let summary=null;
    if(opts.summary){
      const sr=await trpcCall('memory.getMemorySummary', {memoryId}, 'GET');
      if(sr.ok && typeof sr.data?.content==='string' && sr.data.content.trim()) summary=sr.data.content;
    }
    return {ok:true, memory:d, summary};
  }

  // Every memory on your account, all three visibilities. Never throws.
  async function listOwnMemories(onStep){
    const userId=await currentUserId();
    if(!userId) return {ok:false, error:'Could not read your account id. Are you signed in?'};
    const locale=(document.documentElement.lang||'en').slice(0,2)||'en';
    const out=[], problems=[], totals={};
    for(const tag of [1,2,3]){
      let cursor=null, pages=0, seen=0;
      for(;;){
        if(PACE.cancelled) return {ok:false, error:'cancelled', cancelled:true};
        onStep && onStep(`listing ${MEMORY_TAGS[tag]} memories… (${out.length} found)`);
        const input={count:8, tag, isOwn:true, userId, nsfw:true, locale};
        if(cursor!==null) input.cursor=cursor;
        const r=await trpcCall('memory.getUserMemories', input, 'GET');
        if(!r.ok){ problems.push({visibility:MEMORY_TAGS[tag], error:r.error}); break; }
        if(typeof r.data?.total==='number') totals[MEMORY_TAGS[tag]]=r.data.total;
        const list=Array.isArray(r.data?.memories) ? r.data.memories : [];
        for(const m of list){
          if(!m?.id || out.some(x=>x.id===String(m.id))) continue;
          seen++;
          out.push({
            id:String(m.id), visibility:MEMORY_TAGS[tag], title:m.title||'',
            characterId:m.character?.id ? String(m.character.id) : null,
            characterName:cleanAiNameExact(m.character?.name||'') || 'character',
            saved:typeof m.memories==='number' ? m.memories : null,
            totalReported:typeof m.totalMemories==='number' ? m.totalMemories : null
          });
        }
        pages++;
        const next=r.data?.nextCursor;
        if(!list.length || next===null || next===undefined || next===cursor || pages>500) break;
        cursor=next;
      }
      if(typeof totals[MEMORY_TAGS[tag]]==='number' && totals[MEMORY_TAGS[tag]]!==seen){
        problems.push({visibility:MEMORY_TAGS[tag], note:`CrushOn reports ${totals[MEMORY_TAGS[tag]]}; the list returned ${seen}`});
      }
    }
    return {ok:true, memories:out, totals, problems};
  }

  function memoryMessagesOf(mem){
    return (mem.contents||[]).map(c=>c && c.message && typeof c.message==='object' ? c.message : null).filter(Boolean);
  }

  // One SillyTavern JSONL (and optional TXT) for one memory.
  function buildMemoryFiles(mem, exportedAt, extra={}){
    const id=String(mem.id);
    const charName=cleanAiNameExact(mem.character?.name||'') || 'AI';
    const all=memoryMessagesOf(mem);
    const expected=typeof mem.memories==='number' ? mem.memories : null;
    const savedComplete=expected!==null && all.length===expected && all.length===(mem.contents||[]).length;
    const totalReported=typeof extra.totalReported==='number' ? extra.totalReported : null;
    const cutShort=totalReported!==null && expected!==null && totalReported>expected;
    const complete=savedComplete && !cutShort;
    const kept=all.filter(m=>!isSkippedNode(m));
    const skipped=all.length-kept.length;
    const vis=MEMORY_VIS[mem.visibility] || (mem.visibility ?? null);
    const created=isoOrBlank(parseMessageTime(mem.createdAt));
    const sourceUrl=`${location.origin}/memory/${encodeURIComponent(id)}`;
    const header={
      user_name:'unused',
      character_name:'unused',
      create_date:created,
      chat_metadata:{
        source:'CrushOn Exporter PLUS',
        capture_source:'CrushOn memory (memory.getMemoryById)',
        capture_note:!savedComplete
          ? `Memory: CrushOn says ${expected ?? 'an unknown number of'} messages but returned ${all.length}. INCOMPLETE.`
          : cutShort
            ? `Memory: CrushOn lists ${totalReported} messages for it but saves at most 100; it kept these ${all.length}. INCOMPLETE: the rest is not stored in the memory (see crushon.memory_summary).`
            : `Memory with ${all.length} message${all.length===1?'':'s'}; CrushOn returned all of them. Memories have no per-message times.`,
        source_url:sourceUrl,
        imported_from:'crushon.ai',
        exported_at:exportedAt,
        crushon:{
          exporter_version:SCRIPT_VERSION,
          kind:'memory',
          memory_id:id,
          memory_title:mem.title||'',
          memory_visibility:vis,
          memory_created_at:created,
          character_id:mem.character?.id ? String(mem.character.id) : null,
          chat_id:null,
          capture:'memory',
          complete,
          saved_messages_complete:savedComplete,
          messages_expected:expected,
          ...(totalReported!==null ? {total_messages_reported:totalReported} : {}),
          ...(cutShort ? {save_limit:100} : {}),
          ...(extra.summary ? {memory_summary:extra.summary} : {}),
          skip_continue:SKIP_CONTINUE,
          ...(skipped ? {skipped_continue:skipped} : {})
        }
      }
    };
    const rows=[header];
    for(const m of kept){
      const who=treeRole(m);
      rows.push({
        name:who==='USER' ? 'User' : (who==='AI' ? charName : 'System'),
        is_user:who==='USER',
        is_system:who==='SYSTEM' || !who,
        send_date:'',
        mes:String(nodeText(m)||''),
        extra:{crushon:{
          message_id:m.id!=null ? String(m.id) : null, parent_message_id:null,
          created_at:'', time_source:'none', edited:m.isEdited===true, memory:true,
          memory_id:id, role:m.role ?? null,
          ...(who ? {} : {unknown_role:true})
        }}
      });
    }
    const base=`${safeFilePart(charName,'character')} - memory - ${safeFilePart(id,'memory')}`;
    const txt=EXPORT_FORMATS.txt ? [
      `# ${charName} — memory${mem.title ? ' “'+mem.title+'”' : ''} — ${id}`,
      'URL: '+sourceUrl, 'AI: '+charName, 'Exported: '+exportedAt,
      'Source: '+header.chat_metadata.capture_source, 'Coverage: '+header.chat_metadata.capture_note, ''
    ].concat(rows.slice(1).filter(r=>!r.is_system).flatMap(r=>[`[${r.is_user?'user':'ai'}] `+r.mes, ''])).join('\n') : null;
    return {
      id, charName, characterId:header.chat_metadata.crushon.character_id,
      name:base+'.jsonl', data:rows.map(r=>JSON.stringify(r)).join('\n'),
      txtName:base+'.txt', txt,
      messages:rows.length-1, complete, visibility:vis, title:mem.title||'', expected, totalReported, cutShort, summary:!!extra.summary
    };
  }

  function memoryManifestEntry(f, folder){
    return {
      ...(EXPORT_FORMATS.jsonl ? {file:folder+f.name} : {}),
      ...(EXPORT_FORMATS.txt ? {txt_file:folder+f.txtName} : {}),
      kind:'memory', memory_id:f.id, title:f.title, visibility:f.visibility,
      character_id:f.characterId, character_name:f.charName,
      messages:f.messages, complete:f.complete,
      ...(f.totalReported!==null ? {total_messages_reported:f.totalReported} : {}),
      ...(f.cutShort ? {summary_included:f.summary} : {})
    };
  }

  // Fetch and pack a list of memories into `entries` under `root`. Shared by
  // the account-page export and Master export. Returns {files, results, cards}.
  async function collectMemories(list, root, entries, exportedAt, progress){
    const files=[], results=[], cards=[], folders=new Map();
    let done=0;
    for(const item of list){
      if(PACE.cancelled) break;
      done++;
      progress && progress(`memory ${done} of ${list.length} (${item.characterName})`);
      const cut=item.totalReported!==null && item.saved!==null && item.totalReported>item.saved;
      const r=await fetchMemory(item.id, {summary:cut});
      if(!r.ok){
        results.push({memory_id:item.id, character_name:item.characterName, ok:false, error:r.error});
        if(r.cancelled) break;
        continue;
      }
      const f=buildMemoryFiles(r.memory, exportedAt, {totalReported:item.totalReported, summary:r.summary});
      const cid=f.characterId || item.characterId || 'unknown';
      if(!folders.has(cid)){
        folders.set(cid, `${safeFilePart(f.charName,'character')} (${safeFilePart(String(cid).slice(0,8),'id')})/`);
        if(EXPORT_FORMATS.png && f.characterId && !PACE.cancelled){
          let c;
          try{ c=await characterPngById(f.characterId, f.charName); }catch(e){ c={ok:false, why:String(e?.message||e)}; }
          const cardName=`${safeFilePart(f.charName,'character')}.png`;
          if(c.ok) entries.push({name:root+folders.get(cid)+cardName, data:c.bytes});
          cards.push({character_id:f.characterId, character_name:f.charName, file:c.ok ? folders.get(cid)+cardName : null, ok:c.ok, ...(c.ok ? {} : {why:c.why})});
        }
      }
      const folder=folders.get(cid);
      if(EXPORT_FORMATS.jsonl) entries.push({name:root+folder+f.name, data:f.data});
      if(EXPORT_FORMATS.txt) entries.push({name:root+folder+f.txtName, data:f.txt});
      files.push(memoryManifestEntry(f, folder));
      results.push({memory_id:f.id, character_id:f.characterId, character_name:f.charName, ok:true, messages:f.messages, complete:f.complete, visibility:f.visibility,
        ...(f.totalReported!==null ? {total_messages_reported:f.totalReported} : {})});
    }
    return {files, results, cards};
  }

  // ↓ on /memory/<id>: this memory.
  async function exportMemoryHere(){
    closeMenus();
    if(noFormatPicked(true)) return false;
    const id=memoryRouteId();
    setPace(400, 200);
    PACE.cancelled=false;
    showPrompt('Reading this memory…', {ok:false, cancel:false});
    const r=await fetchMemory(id, {summary:true});
    if(!r.ok){
      updatePrompt('Could not export this memory:\n'+r.error+'\n\nNothing was downloaded.', {okText:'ok', cancel:false, onOK:hidePrompt});
      setStatus('memory export unavailable','warn');
      return false;
    }
    const f=buildMemoryFiles(r.memory, new Date().toISOString(), {summary:r.summary, totalReported:typeof r.memory.totalMemories==='number' ? r.memory.totalMemories : null});
    const outputs=[];
    if(EXPORT_FORMATS.jsonl) outputs.push({name:f.name, data:f.data, mime:'application/x-ndjson;charset=utf-8'});
    if(EXPORT_FORMATS.txt) outputs.push({name:f.txtName, data:f.txt, mime:'text/plain;charset=utf-8'});
    let cardNote='';
    if(EXPORT_FORMATS.png && f.characterId){
      updatePrompt('Reading the character profile…', {ok:false, cancel:false});
      let c;
      try{ c=await characterPngById(f.characterId, f.charName); }catch(e){ c={ok:false, why:String(e?.message||e)}; }
      if(c.ok) outputs.push({name:c.name, data:c.bytes, mime:'image/png'});
      else cardNote='PNG skipped — '+c.why;
    }
    const wasMulti=MULTI_DOWNLOAD;
    MULTI_DOWNLOAD=outputs.length>1;
    try{
      for(const o of outputs){
        if(o.mime === 'image/png'){
          try{ cardNote = await saveCharacterCard(o.name, f.characterId, o.data); }
          catch(e){ cardNote = 'PNG failed — ' + (e?.message || e); }
        }else{
          download(o.name, o.data, o.mime);
        }
        if(outputs.length>1) await sleep(350);
      }
    }finally{ setTimeout(()=>{ MULTI_DOWNLOAD=wasMulti; }, 0); }
    updatePrompt([
      `Exported the memory${f.title ? ' “'+f.title+'”' : ''} with ${f.charName}: ${f.messages} message${f.messages===1?'':'s'}.`,
      f.complete ? 'Coverage: CrushOn returned every saved message.' : `Coverage: INCOMPLETE (CrushOn says ${f.expected ?? '?'} messages).`,
      f.expected===100 ? 'CrushOn saves at most 100 messages per memory. If the memory was made from a longer chat, the earlier messages are not in it (the summary is kept in the file).' : '',
      'Memories have no per-message times, so send dates are blank.',
      cardNote
    ].filter(Boolean).join('\n'), {okText:'ok', cancel:false, onOK:hidePrompt});
    setStatus('exported memory','ok');
    return true;
  }

  // ↓ on /account: every memory on your account.
  async function exportAllMemories(){
    closeMenus();
    if(noFormatPicked(true)) return false;
    PACE.cancelled=false;
    setPace(1500, 1000);
    const cancelBtn={cancel:true, cancelText:'Stop', ok:false, onCancel:()=>{ PACE.cancelled=true; updatePrompt('Stopping after the current request…',{ok:false,cancel:false}); }};
    showPrompt('Listing your memories…', cancelBtn);
    const list=await listOwnMemories(s=>updatePrompt(s, cancelBtn));
    if(!list.ok){
      updatePrompt(list.cancelled ? 'Stopped. Nothing was downloaded.' : 'Could not list your memories:\n'+list.error+'\n\nNothing was downloaded.', {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    if(!list.memories.length){
      updatePrompt('CrushOn lists no memories on your account.', {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    const mins=Math.max(1, Math.round(list.memories.length*2.2/60));
    const go=await new Promise(resolve=>showPrompt(
      `Found ${list.memories.length} memories (${Object.entries(list.totals).map(([k,v])=>`${v} ${k}`).join(', ')}).\n\n`+
      `Saving all of them takes about ${mins} minute${mins===1?'':'s'} (one request every ~2 s). Keep this tab open; you can stop at any time and keep what was collected.\n\nStart?`,
      {okText:'Start', cancelText:'Cancel', onOK:()=>resolve(true), onCancel:()=>resolve(false)}));
    if(!go){ hidePrompt(); return false; }
    const exportedAt=new Date().toISOString();
    const root=`crushon-memories - ${ts()}/`;
    const entries=[];
    const got=await collectMemories(list.memories, root, entries, exportedAt, s=>updatePrompt(`Exporting ${s}…`, cancelBtn));
    const stopped=PACE.cancelled;
    PACE.cancelled=false;
    const manifest=memoriesManifest(list, got, exportedAt, stopped);
    if(!got.files.length){
      updatePrompt('Nothing was collected, so nothing was downloaded.', {okText:'ok', cancel:false, onOK:hidePrompt});
      return false;
    }
    updatePrompt('Packing the .zip…', {ok:false, cancel:false});
    await sleep(50);
    const zip=makeZip([{name:root+'manifest.json', data:JSON.stringify(manifest,null,2)}].concat(entries));
    download(root.slice(0,-1)+'.zip', zip, 'application/zip');
    const failed=got.results.filter(r=>!r.ok).length, incomplete=got.results.filter(r=>r.ok && !r.complete).length;
    updatePrompt([
      stopped ? `Stopped early: saved ${got.files.length} of ${list.memories.length} memories.` : `Exported ${got.files.length} of ${list.memories.length} memories.`,
      incomplete ? `${incomplete} are incomplete: CrushOn saved only the last 100 of a longer chat (or returned fewer than it listed). Their summaries are kept; see manifest.json.` : 'Every exported memory came back complete.',
      failed ? `${failed} failed; see manifest.json.` : '',
      list.problems.length ? `${list.problems.length} listing note(s) in manifest.json.` : ''
    ].filter(Boolean).join('\n'), {okText:'ok', cancel:false, onOK:hidePrompt});
    setStatus(`exported ${got.files.length} memories`,'ok');
    return true;
  }

  function memoriesManifest(list, got, exportedAt, stopped){
    return {
      format:'crushon-exporter-plus/memories-export',
      format_version:1,
      exporter_version:SCRIPT_VERSION,
      exported_at:exportedAt,
      finished:!stopped,
      listing:{source:'memory.getUserMemories (private, public, unlisted)', totals:list.totals, listed:list.memories.length, problems:list.problems},
      options:{skip_continue:SKIP_CONTINUE, formats:['jsonl','txt','png'].filter(k=>EXPORT_FORMATS[k])},
      totals:{attempted:got.results.length, failed:got.results.filter(r=>!r.ok).length, incomplete:got.results.filter(r=>r.ok && !r.complete).length, files:got.files.length},
      files:got.files,
      ...(EXPORT_FORMATS.png ? {cards:got.cards} : {}),
      memories:got.results
    };
  }

  // ---------- capture ----------
  // Returns true when chat capture completed, false when capture completed but
  // found no messages, and null when the user canceled manual calibration.
  async function captureNow(afterCapture, opts={}){
    // Keep an explicitly calibrated role signature for this chat. Clearing
    // exported records must not silently invalidate manual calibration.
    clearCaptured(true, false);
    if(SPEAKER_SIG?.scope && SPEAKER_SIG.scope!==location.pathname){
      clearCalibration('different chat route');
    }

    // Replays only an existing, same-conversation authenticated history
    // request seen in this tab. Never fabricate an API endpoint or ID.
    setStatus('checking accessible conversation history…','muted');
    // 1) CrushOn's own message tree (chat.getMessageHistory), when the visible
    //    branch can be identified with confidence.
    let treeNote='';
    LAST_TREE_NOTE='';
    CAPTURE_META={capture:'none', complete:false, pages_fetched:0, stopped_early:false};
    try{
      const fromTree=await captureRenderedBranchFromTree();
      treeNote=fromTree.note||'';
      LAST_TREE_NOTE=treeNote;
      if(fromTree.rows?.length){
        for(const it of fromTree.rows) records.push(it);
        CAPTURE_SOURCE='CrushOn history API (message tree)';
        CAPTURE_NOTE=treeNote;
        CAPTURE_META=fromTree.meta;
        const u=fromTree.rows.filter(x=>x.who==='USER').length;
        setCounts(`${u}U/${fromTree.rows.length-u}A`);
        await finishCapture(afterCapture, opts);
        return true;
      }
    }catch(e){ console.warn('[CrushOn Exporter] message tree unavailable:',e); }

    // 2) A matching history request already observed in this tab.
    try{
      const history=await captureHistoryFromObservedRequest();
      if(history?.length){
        for(const it of history) records.push(it);
        CAPTURE_SOURCE='CrushOn history API';
        CAPTURE_NOTE='History API response captured. Older pages are included only when the observed endpoint exposes supported pagination; full-history coverage cannot otherwise be guaranteed.';
        CAPTURE_META=history.meta || {capture:'observed_request', complete:false, pages_fetched:0, stopped_early:false};
        if(treeNote) CAPTURE_NOTE+=' '+treeNote;
        const u=history.filter(x=>x.who==='USER').length;
        setCounts(`${u}U/${history.length-u}A`);
        await finishCapture(afterCapture, opts);
        return true;
      }
    }catch(e){ console.warn('[CrushOn Exporter] history request unavailable:',e); }

    if(!getGroups().length){
      CAPTURE_SOURCE='none';
      CAPTURE_NOTE='No rendered chat messages or matching history request were found.';
      return false;
    }
    showPrompt('Attempting auto-calibration…',{cancel:false, ok:false});
    await sleep(100);

    const auto=(SPEAKER_SIG?.manual && SPEAKER_SIG.scope===location.pathname)
      ? {sig:SPEAKER_SIG} : autoCalibrateTry();

    if(auto){
      SPEAKER_SIG=auto.sig;
      try{ coSetValue('co_speaker_sig', SPEAKER_SIG); }catch{}

      setAIName(auto.sig.aiName||'AI');

      updatePrompt(
        `Auto-calibration succeeded as [${currentAIName()}]. Capturing…`,
        {cancel:false, ok:false}
      );

      await sleep(60);
      await doCaptureAfterCalibrated();
      await finishCapture(afterCapture, opts);
      return records.length>0;
    }

    try{
      await promptOKCancel(
        'Auto failed.\nCalibrate: Select YOUR bubble.\nPress ok to start.',
        'ok',
        'Cancel'
      );

      const userNode=await pickOneRow();

      await promptOKCancel(
        'Calibrate: Select AI bubble.\nPress ok to start.',
        'ok',
        'Cancel'
      );

      const aiNode=await pickOneRow();

      const u=featureFromRow(userNode);
      const a=featureFromRow(aiNode);
      const aiName=cleanAiNameExact(extractAiNameFromRow(aiNode));

      // IMPORTANT: wait for the confirmation callback itself. The previous
      // v2.1.0 implementation returned from captureNow() as soon as this prompt
      // was displayed, so the unified ↓ flow believed capture had been canceled
      // before the user could finish calibration.
      return await new Promise(resolve=>{
        showPrompt(`Confirm calibration:\nUser = USER\nAI = ${aiName}`,{
          okText:'ok',
          extra:true,
          extraText:'Start over',

          onOK: async ()=>{
            try{
              SPEAKER_SIG={user:u, ai:a, aiName, manual:true, scope:location.pathname};
              try{ coSetValue('co_speaker_sig', SPEAKER_SIG); }catch{}

              setAIName(aiName);

              updatePrompt('Capturing…',{cancel:false, ok:false});
              await doCaptureAfterCalibrated();
              await finishCapture(afterCapture, opts);
              resolve(records.length>0);
            }catch(err){
              setStatus('capture failed','warn');
              showPrompt('Capture failed: ' + (err?.message || err),
                {okText:'ok', cancel:false, onOK:hidePrompt});
              resolve(false);
            }
          },

          onExtra: async ()=>{
            hidePrompt();
            resolve(await captureNow(afterCapture, opts));
          },

          onCancel: ()=>{
            cancelAndClear();
            resolve(null);
          }
        });
      });
    }catch{
      cancelAndClear();
      return null;
    }
  }

  function fixSkew(items){
    // Re-evaluate all rows, not only chats that looked nearly all USER.
    // A manual or auto-calibration signature must actually determine roles.
    for(const it of items){
      it.who = decideFromFeatures(it);
    }
  }

  function decideFromFeatures(f){
    if(SPEAKER_SIG?.user && SPEAKER_SIG?.ai){
      const u=SPEAKER_SIG.user, a=SPEAKER_SIG.ai;
      // The side is the strongest discriminator when calibration found
      // distinctly opposed chat bubbles (including bubbles without links).
      if(typeof u.right==='boolean' && typeof a.right==='boolean' && u.right!==a.right){
        return f.right===u.right ? 'USER' : 'AI';
      }
      const us=similarity(f,u), as=similarity(f,a);
      if(us!==as) return us>as ? 'USER' : 'AI';
    }
    return f.charLink ? 'AI' : (f.right ? 'USER' : 'AI');
  }

  async function doCaptureAfterCalibrated(){
    const items=collectFromDOM();
    CAPTURE_SOURCE='visible DOM';
    CAPTURE_META={capture:'visible_dom', complete:false, pages_fetched:0, stopped_early:false};
    CAPTURE_NOTE='Only currently rendered messages are available; older messages may be missing.'+(LAST_TREE_NOTE?' '+LAST_TREE_NOTE:'');
    fixSkew(items);

    let u=0,a=0;

    for(const it of items){
      if(it.who==='USER') u++;
      else a++;
    }

    for(const it of items){
      // Repeated identical messages are valid separate messages.
      const key=it.id ? 'id:'+it.id : 'seq:'+it.seq;
      if(seen.has(key)) continue;

      seen.add(key);
      records.push(it);
    }

    setCounts(`${u}U/${a}A`);

    setStatus(
      `calibrated as [${currentAIName()}] and captured ${items.length} items`,
      'ok'
    );
  }

  // ---------- speaker roles + authentic DOM timestamps ----------
  function decideWho(g){ return decideFromFeatures(featureFromRow(g)); }

  function parseMessageTime(value){
    if(value===null || value===undefined || value==='') return null;
    if(typeof value==='object' && typeof value.toDate==='function') return parseMessageTime(value.toDate());
    if(value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
    if(typeof value==='number' || /^\d{10,13}$/.test(String(value))){
      const n=Number(value), ms=n<1e11 ? n*1000 : n;
      return Number.isFinite(ms) && ms>=946684800000 && ms<=4102444800000 ? ms : null;
    }
    const ms=Date.parse(String(value));
    return Number.isFinite(ms) ? ms : null;
  }

  function domMessageTime(row){
    const nodes=[row,...row.querySelectorAll('time[datetime], [data-timestamp], [data-created-at], [data-sent-at]')];
    for(const node of nodes){
      for(const attr of ['datetime','data-timestamp','data-created-at','data-sent-at']){
        const time=parseMessageTime(node.getAttribute(attr));
        if(time!==null) return time;
      }
    }
    return null; // Never invent a send time from the moment of export.
  }

  function orderedRecords(){
    // Applies to the observed-request and on-screen captures too.
    const items=SKIP_CONTINUE
      ? records.filter(it=>!(it.who==='USER' && isContinueText(messageText(it))))
      : records.slice();
    // Message-tree captures are already in parent→child order; keep it.
    if(CAPTURE_META.capture==='message_tree') return items;
    // Only timestamp-sort when *all* entries have authentic timestamps.
    // Otherwise preserve server order / message order in the DOM.
    if(items.length && items.every(it=>it.t!==null && Number.isFinite(it.t))){
      items.sort((a,b)=>a.t-b.t || (a.seq||0)-(b.seq||0));
    }
    return items;
  }

  // CrushOn renders an "(edited)" tag inside the message block. It is UI, not
  // message text: remove it and report edited:true instead.
  const EDITED_LABEL_RE=/^\s*\(?\s*edited\s*\)?\s*$/i;
  function stripEditedLabel(root){
    let edited=false;
    for(const n of [...root.querySelectorAll('span,small,div,i,em')]){
      if(n.children.length===0 && EDITED_LABEL_RE.test(n.textContent||'')){ n.remove(); edited=true; }
    }
    return edited;
  }

  // Flatten rendered markdown back to text, restoring *em* / **strong** so a
  // DOM capture reads like CrushOn's raw text instead of losing asterisks.
  function domToText(root){
    const BLOCK=/^(p|div|li|blockquote|pre|h[1-6]|tr|ul|ol|table|section|article)$/;
    let out='';
    const walk=n=>{
      if(n.nodeType===3){ out+=n.nodeValue; return; }
      if(n.nodeType!==1) return;
      const tag=n.localName;
      if(tag==='script' || tag==='style' || tag==='button' || tag==='svg') return;
      if(tag==='br'){ out+='\n'; return; }
      const block=BLOCK.test(tag);
      if(block && out && !out.endsWith('\n')) out+='\n';
      const mark=(tag==='strong'||tag==='b') ? '**' : (tag==='em'||tag==='i') ? '*' : (tag==='del'||tag==='s') ? '~~' : '';
      if(tag==='li') out+='- ';
      if(mark) out+=mark;
      n.childNodes.forEach(walk);
      if(mark) out+=mark;
      if(block && !out.endsWith('\n')) out+='\n';
    };
    walk(root);
    // Paragraphs in CrushOn are separated by a blank line in the raw text.
    return out.replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  }

  function collectFromDOM(){
    const groups=getGroups();
    const out=[];

    for(const g of groups){
      const body=getBlock(g);
      const clone=body.cloneNode(true);
      const edited=stripEditedLabel(clone);
      const html=(clone.innerHTML||'').trim();
      if(!html) continue;
      const f=featureFromRow(g);
      out.push({
        t:domMessageTime(g),
        seq:out.length,
        who:decideWho(g),
        html,
        text:domToText(clone),
        crushon:{edited},
        right:f.right,
        charLink:f.charLink,
        nameChip:f.nameChip
      });
    }
    return out;
  }

  // ---------- clear ----------
  function clearCaptured(silent=false, resetCalibration=true){
    records.length=0;
    seen.clear();
    CHAR=null;
    CAPTURE_SOURCE='none';
    CAPTURE_NOTE='';
    setCardBadge();

    const msgs=$('#coMsgs');
    if(msgs) msgs.textContent='0';

    const groups=$('#coGroups');
    if(groups) groups.textContent='0';

    const split=$('#coSplit');
    if(split) split.textContent='0U/0A';

    if(resetCalibration) clearCalibration('clearCaptured');

    if(!silent){
      showPrompt(
        'Captured set and calibration cleared.',
        {cancel:false, okText:'ok', onOK:hidePrompt}
      );
    }
  }

  // ---------- download/export ----------
  // Batch mode suppresses per-export prompts so ↓ can show one summary.
  // MULTI_DOWNLOAD separately suppresses the mobile share sheet only when more
  // than one file will be emitted. A one-format ↓ export can still use Share.
  let LITE_BATCH=false;
  let MULTI_DOWNLOAD=false;

  const download=(name,data,mime)=>{
    const type = mime || 'text/plain;charset=utf-8';
    const blob = new Blob([data], {type: type});

    const tryShare = async ()=>{
      if(MULTI_DOWNLOAD) return false;

      try{
        if(navigator.canShare && typeof File!=='undefined'){
          const f=new File([blob], name, {type});

          if(navigator.canShare({files:[f]})){
            await navigator.share({files:[f], title:name});
            return true;
          }
        }
      }catch(_){ }

      return false;
    };

    const tryAnchor = ()=>{
      try{
        const url=URL.createObjectURL(blob);
        const a=document.createElement('a');

        a.href=url;
        a.download=name;
        a.rel='noopener';
        a.target='_self';

        document.body.appendChild(a);
        a.click();

        setTimeout(()=>{
          URL.revokeObjectURL(url);
          a.remove();
        }, 1500);

        return true;
      }catch(_){
        return false;
      }
    };

    const tryGM = ()=>{
      if(typeof GM_download==='function'){
        try{
          const url = (typeof data==='string')
            ? ('data:'+type+','+encodeURIComponent(data))
            : URL.createObjectURL(blob);

          const release=()=>{ if(url.startsWith('blob:')) URL.revokeObjectURL(url); };
          GM_download({
            url,
            name,
            onload:release,
            onerror:()=>{ release(); tryAnchor(); },
            saveAs:true
          });

          return true;
        }catch(_){
          return false;
        }
      }

      return false;
    };

    const tryMs = ()=>{
      try{
        if('msSaveOrOpenBlob' in navigator){
          navigator.msSaveOrOpenBlob(blob, name);
          return true;
        }
      }catch(_){}

      return false;
    };

    (async()=>{
      if(await tryShare()) return;
      if(MULTI_DOWNLOAD && tryGM()) return;
      if(tryAnchor()) return;
      if(tryGM()) return;
      if(tryMs()) return;

      const url=URL.createObjectURL(blob);
      window.open(url,'_blank');

      setTimeout(
        ()=>URL.revokeObjectURL(url),
        2000
      );
    })();
  };

  async function togglePngFolder(){
    closeMenus();
    if(PNG_FOLDER){
      PNG_FOLDER = null;
      updateToolsMenuLabels();
      return;
    }
    try{
      PNG_FOLDER = await window.showDirectoryPicker({id:'crushon-cards', mode:'readwrite'});
      updateToolsMenuLabels();
      showPrompt(`Standalone PNGs will be checked and saved in “${PNG_FOLDER.name}” until you reload this tab.`,
        {okText:'ok', cancel:false, onOK:hidePrompt});
    }catch(e){
      if(e?.name !== 'AbortError') showPrompt('Could not open a PNG save folder: ' + (e?.message || e),
        {okText:'ok', cancel:false, onOK:hidePrompt});
    }
  }

  async function saveExportedPng(name, id, bytes){
    try{ return await saveCharacterCard(name, id, bytes); }
    catch(e){ return 'PNG save failed: ' + (e?.message || e); }
  }

  async function saveCharacterCard(name, id, bytes){
    const characterId = String(id || '').toLowerCase();
    if(!/^[a-z0-9_-]+$/.test(characterId)) throw new Error('Could not identify this CrushOn character.');
    const filename = `${safeFilePart(name, 'character')} - ${characterId}.png`;
    const folder = PNG_FOLDER;
    if(!folder){
      download(filename, bytes, 'image/png');
      return `Download requested for ${filename}`;
    }

    // Check file contents so cards saved by earlier versions or renamed by
    // the user also count, and a shared character name doesn't block a save.
    return navigator.locks.request(`co-png:${characterId}`, async ()=>{
      for await(const entry of folder.values()){
        if(entry.kind !== 'file' || !/\.png$/i.test(entry.name)) continue;
        let existingBytes;
        try{
          const file = await entry.getFile();
          existingBytes = new Uint8Array(await file.arrayBuffer());
        }catch(e){
          if(e?.name === 'NotFoundError') continue;
          throw e;
        }
        if(pngCardCrushonId(existingBytes) === characterId){
          return `Already saved in “${folder.name}” as ${entry.name}`;
        }
      }

      const handle = await folder.getFileHandle(filename, {create:true});
      if((await handle.getFile()).size) throw new Error(`${filename} is already in “${folder.name}” with different contents.`);
      const writer = await handle.createWritable({mode:'exclusive'});
      try{
        await writer.write(bytes);
        await writer.close();
      }catch(e){
        await writer.abort().catch(()=>{});
        throw e;
      }
      return `Saved in “${folder.name}” as ${filename}`;
    });
  }

  // Unified capture + export triggered by the ↓ button.
  // ↓ depends on the page: a memory page exports that memory, your account
  // page exports all your memories, a chat exports ONE / ALL storylines.
  function preparePreview(){
    closeMenus();
    if($('#coGo')?.disabled || stSending) return false;
    if(!sendFormat('chat') && !sendFormat('char')){
      showPrompt('Connect to SillyTavern and enable CHAT or CHAR before previewing.',{cancel:false});
      return false;
    }
    lastPreviewExcerpts=null;
    return true;
  }

  async function previewST(master=false){
    if(!master && $('#coNativeSelection')){
      closeMenus();
      $('#coPreviewSelected')?.click();
      return;
    }
    if(!preparePreview()) return;
    if(!master && (memoryRouteId() || isAccountPage())){
      showPrompt('Memories are not sent to ST. Open a character chat or preview the master export.',{cancel:false});
      return;
    }
    if(!master) return exportByScope(true);
    const go=$('#coGo');
    go.disabled=true;
    try{ await exportAllChats(null,false,true); }
    finally{ go.disabled=false; }
  }

  async function exportByScope(preview=false){
    if($('#coNativeSelection')){
      $('#coExportSelected')?.click();
      return;
    }
    const memoryHere=memoryRouteId(), accountHere=isAccountPage();
    if(!memoryHere && !accountHere){
      // The card belongs to the character, so it needs no conversation lookup.
      if(isCharacterOnlyExport() || (EXPORT_SCOPE==='one' && !INCLUDE_BRANCHES)) return captureAndExport(preview);
    }
    const go = $('#coGo');
    if(go){ if(go.disabled) return; go.disabled = true; go.classList.add('busy'); }
    try{
      if(memoryHere) await exportMemoryHere();
      else if(accountHere) await exportAllMemories();
      else if(EXPORT_SCOPE==='one') await exportAllBranches(preview);
      else{
        const characterId=pageCharacterId();
        if(characterId) await exportAllChats(characterId,false,preview);
        else showPrompt('Open a CrushOn character chat first.', {okText:'ok', cancel:false, onOK:hidePrompt});
      }
    }
    finally{ if(go){ go.disabled = false; go.classList.remove('busy'); } }
  }

  async function captureAndExport(preview=false){
    closeMenus();

    const types=introTypes();
    const requested = ['txt','jsonl','png'].filter(k=>EXPORT_FORMATS[k]);
    if(sendFormat('char') && !requested.includes('png')) requested.push('png');
    if(sendFormat('chat') && !requested.includes('jsonl')) requested.push('jsonl');
    if(types.length) requested.push("intro");
    if(!requested.length){
      showPrompt(
        'Select at least one toolbar output, then press ↓ again.',
        {okText:'ok', cancel:false, onOK:hidePrompt}
      );
      setStatus('no format selected','warn');
      return;
    }

    const go = $('#coGo');
    if(go){ go.disabled = true; go.classList.add('busy'); }
    const remote = [];

    const wasLite = LITE_BATCH;
    const wasMulti = MULTI_DOWNLOAD;
    LITE_BATCH = true;
    MULTI_DOWNLOAD = false;

    try{
      const picks = requested.slice();
      const skipped = [];
      const completed = [];
      const wantsChat = picks.includes('txt') || picks.includes('jsonl');

      // Always recapture chat-dependent formats. Reusing records here can export
      // stale messages after new replies arrive or after CrushOn changes SPA routes.
      if(wantsChat){
        {
          setStatus('capturing current chat…','muted');
          const captured = await captureNow(null, {
            captureCharacterProfile:false,
            silentSummary:true
          });

          if(captured===null){
            // Explicit Cancel means cancel the whole ↓ operation.
            return;
          }

          if(!records.length){
            for(const fmt of ['txt','jsonl']){
              const i=picks.indexOf(fmt);
              if(i>=0){
                picks.splice(i,1);
                skipped.push(`${fmt.toUpperCase()} skipped — chat capture returned no messages.`);
              }
            }
          }
        }
      }else{
        // PNG-only exports must not inherit stale chat/character state from a
        // previous route.
        records.length=0;
        seen.clear();
        CHAR=null;
        setCardBadge();
        const msgs=$('#coMsgs'); if(msgs) msgs.textContent='0';
        const split=$('#coSplit'); if(split) split.textContent='0U/0A';
      }

      // Character lookup is performed only when PNG is actually requested, and
      // it is refreshed every time so SPA navigation cannot reuse a stale CHAR.
      let pngReady = false;
      if(picks.includes('png')){
        CHAR=null;
        setCardBadge();
        setStatus('reading current character…','muted');
        await captureCharacter(s=>setStatus('character: '+s,'muted'));

        if(CHAR && CHAR.gate.allowed && CHAR.q.ok){
          pngReady = true;
        }else{
          const i = picks.indexOf('png');
          if(i >= 0) picks.splice(i, 1);
          skipped.push(
            'PNG skipped — ' +
            (CHAR ? (CHAR.gate.allowed ? CHAR.q.why : CHAR.gate.why) : 'no character data on this page')
          );
        }
      }

      if(!picks.length){
        setStatus('nothing to export','warn');
        showPrompt(
          skipped.length ? skipped.join('\n') : 'Nothing exportable was found on this page.',
          {okText:'ok', cancel:false, onOK:hidePrompt}
        );
        return;
      }

      const intros=[];
      if(types.length){
        try{
          const id=pageCharacterId();
          intros.push(...await introductionFiles(id,types,CHAR?.id===id?CHAR:null,true));
        }catch(e){ skipped.push('Introduction skipped — '+e.message); }
      }
      MULTI_DOWNLOAD = picks.filter(key => EXPORT_FORMATS[key]).length + intros.length > 1;
      for(const file of intros){
        download(file.name,file.data,file.mime);
        completed.push('• '+file.name);
      }

      if(picks.includes('txt')){
        setStatus('exporting .txt…','muted');
        exportTxt();
        completed.push('• chat .txt');
      }

      if(picks.includes('jsonl')){
        setStatus('exporting .jsonl…','muted');
        const entry = currentChatJsonl();
        if(sendFormat('chat')) remote.push(entry);
        if(EXPORT_FORMATS.jsonl){
          download(entry.name, entry.data, 'application/x-ndjson;charset=utf-8');
          completed.push('• chat .jsonl');
        }
      }

      if(picks.includes('png') && pngReady){
        setStatus('exporting character .png…','muted');
        try{
          const result = await exportCharacterPNG(remote);
          if(result) completed.push(`• ${result}`);
        }catch(e){
          skipped.push('PNG failed — ' + (e?.message || e));
        }
      }

      const sent = remote.length ? await stSendEntries(remote,preview) : null;
      const stText = sent?.text || '';
      const lines=[];
      if(completed.length || remote.length){
        const exportedChat = picks.includes('txt') || picks.includes('jsonl');
        if(exportedChat){
          lines.push(`Exported current chat (${records.length} message${records.length===1?'':'s'}).`);
        }else if(hasDownloads()){
          lines.push('Export complete.');
        }
        if(exportedChat && CAPTURE_SOURCE==='visible DOM'){
          lines.push('⚠ Couldn\'t reach CrushOn\'s chat history, so this export only has the messages currently on screen.');
        }
        if(exportedChat){
          lines.push(`Source: ${CAPTURE_SOURCE}`);
          lines.push(CAPTURE_NOTE);
        }
        lines.push(...completed);
      }else{
        lines.push('Nothing was exported.');
      }

      if(stText){ lines.push('', stText); }
      if(!hasDownloads()){ lines.push('Local downloads are off (SillyTavern only).'); }
      if(skipped.length){
        lines.push('');
        lines.push(...skipped);
      }

      showPrompt(lines.join('\n'), stResultButtons(sent));
      setStatus(
        remote.length ? 'See SillyTavern export results' : completed.length ? 'exported: ' + completed.map(x=>x.replace(/^•\s*/, '')).join(' + ') : 'export failed',
        !sent?.out.failed.length && (completed.length || remote.length) ? 'ok' : 'warn'
      );
    }catch(e){
      setStatus('export failed','warn');
      showPrompt('Export failed: ' + (e?.message || e),
        {okText:'ok', cancel:false, onOK:hidePrompt});
    }finally{
      if(go){ go.disabled = false; go.classList.remove('busy'); }
      // Keep the batch flags through currently queued download attempts.
      setTimeout(()=>{
        LITE_BATCH = wasLite;
        MULTI_DOWNLOAD = wasMulti;
      }, 0);
    }
  }

  // API captures keep the server's text verbatim; DOM captures use the
  // markdown-preserving flattening; older records fall back to stripHTML.
  function messageText(it){
    if(typeof it.raw==='string') return it.raw;
    if(typeof it.text==='string') return it.text;
    return stripHTML(it.html);
  }

  function exportTxt(){
    if(!records.length){
      showPrompt(
        'No captured chat is available to export.',
        {cancel:false, okText:'ok', onOK:hidePrompt}
      );
      return;
    }

    const items=orderedRecords();

    const lines=[
      '# '+(document.title||'CrushOn Chat'),
      'URL: '+location.href,
      'AI: '+exportAIName(),
      'Exported: '+new Date().toISOString(),
      'Source: '+CAPTURE_SOURCE,
      'Coverage: '+CAPTURE_NOTE,
      ''
    ];

    for(const it of items){
      lines.push(`[${labelFor(it.who)}] `+messageText(it));
      lines.push('');
    }

    download(
      'crushon-chat-'+ts()+'.txt',
      lines.join('\n')
    );

    setStatus('exported .txt','ok');
  }

  function currentChatJsonl(){
    const items=orderedRecords();
    const aiName=exportAIName() || 'AI';
    const userName='User';
    const exportedAt=new Date().toISOString();

    // SillyTavern's native chat format is JSON Lines:
    // one header object followed by one JSON object per message.
    const rows=[{
      chat_metadata:{
        source:'CrushOn Exporter PLUS',
        capture_source:CAPTURE_SOURCE,
        capture_note:CAPTURE_NOTE,
        source_url:(CAPTURE_META.capture==='message_tree' && LAST_ROUTE)
          ? `${location.origin}/character/${encodeURIComponent(LAST_ROUTE.characterId)}/chat/${encodeURIComponent(LAST_ROUTE.conversationId)}`
          : location.href,
        imported_from:'crushon.ai',
        exported_at:exportedAt,
        crushon:(()=>{
          const r=(CAPTURE_META.capture==='message_tree' && LAST_ROUTE) || chatRouteIds();
          return {
            exporter_version:SCRIPT_VERSION,
            character_id:r?.characterId ?? null,
            chat_id:r?.conversationId ?? null,
            ...CAPTURE_META
          };
        })()
      },
      user_name:'unused',
      character_name:'unused'
    }];

    for(const it of items){
      const isUser=it.who==='USER';
      const text=messageText(it);
      const hasTime=it.t!==null && it.t!==undefined && Number.isFinite(it.t);
      const fromServer=CAPTURE_META.capture==='message_tree' || CAPTURE_META.capture==='observed_request';

      rows.push({
        ...(it.swipe||{}),
        name:isUser ? userName : aiName,
        is_user:isUser,
        is_system:false,
        // Empty rather than inventing a timestamp at export time.
        send_date:hasTime ? new Date(it.t).toISOString() : '',
        mes:text,
        extra:{
          crushon:{
            created_at:hasTime ? new Date(it.t).toISOString() : '',
            time_source:hasTime ? (fromServer ? 'server' : 'page') : 'none',
            edited:false,
            ...(it.id ? {message_id:it.id} : {}),
            ...(it.crushon||{})
          }
        }
      });
    }

    const jsonl=rows
      .map(row=>JSON.stringify(row))
      .join('\n');

    const safe=aiName
      .replace(/[^\w\-]+/g,'_')
      .slice(0,48) || 'character';

    return {name:`${safe}-crushon-chat-${ts()}.jsonl`, data:jsonl};
  }

  function safeExportHtml(markup){
    // Build an inert tree, then copy only explicitly approved elements and
    // attributes. Imported chat content is NEVER inserted into the export raw.
    const parsed=new DOMParser().parseFromString('<div id="co-clean">'+String(markup||'')+'</div>','text/html');
    const root=parsed.getElementById('co-clean');
    if(!root) return escapeHtml(stripHTML(markup));
    const allowed=new Set('p br div span strong b em i u s del strike blockquote pre code ul ol li h1 h2 h3 h4 h5 h6 hr table thead tbody tr th td a img sup sub'.split(' '));
    const blocked=new Set('script style iframe object embed svg math link meta base form input button textarea select video audio source canvas template noscript'.split(' '));
    const doc=parsed.createElement('div');
    function appendSafe(src,dest){
      for(const child of [...src.childNodes]){
        if(child.nodeType===Node.TEXT_NODE){
          dest.appendChild(parsed.createTextNode(child.textContent||''));
          continue;
        }
        if(child.nodeType!==Node.ELEMENT_NODE) continue;
        const tag=child.localName.toLowerCase();
        if(blocked.has(tag)) continue;
        if(!allowed.has(tag)){ appendSafe(child,dest); continue; }
        const node=parsed.createElement(tag);
        if(tag==='a'){
          const raw=child.getAttribute('href')||'';
          try{
            const url=new URL(raw,location.origin);
            if(['http:','https:','mailto:'].includes(url.protocol)){
              node.setAttribute('href',url.href);
              node.setAttribute('rel','noopener noreferrer');
              node.setAttribute('target','_blank');
            }
          }catch(_){}
        }
        if(tag==='img'){
          const raw=directImageUrl(child.getAttribute('src')||'');
          try{
            const url=new URL(raw,location.origin);
            if(['https:','http:'].includes(url.protocol)) node.setAttribute('src',url.href);
          }catch(_){}
          node.setAttribute('alt',(child.getAttribute('alt')||'').slice(0,200));
        }
        if(tag==='th' || tag==='td'){
          const colspan=Number(child.getAttribute('colspan'));
          if(Number.isInteger(colspan) && colspan>=1 && colspan<=16) node.setAttribute('colspan',String(colspan));
        }
        appendSafe(child,node);
        dest.appendChild(node);
      }
    }
    appendSafe(root,doc);
    return doc.innerHTML;
  }

  async function introductionFiles(id,types,cached=null,current=false,request=trpc){
      if(!id) throw Error('Open a character or chat first.');
      const found=cached || (current ? await findCharacter() : {c:await trpcCharacterLookup(id,null,request)});
      const c=found?.c;
      if(!c || found.source==='dom') throw Error('Character data unavailable.');
      const keys=['htmlIntroduction','introductionHtml','introHtml','htmlIntro','introduction','intro','descriptionHtml','description','bio','about','profile','summary','shortDescription'];
      function readIntro(record){
        for(const key of keys){
          const value=record?.[key];
          const raw=typeof value==='string'?value:value?.html;
          if(typeof raw==='string' && raw.trim()) return {key,raw};
        }
      }
      let item=readIntro(c);
      // Chat records sometimes contain only a short description.
      if(!item || keys.indexOf(item.key)>=6){
        try{
          const profile=unwrapChar(await request('character.getCharacter',{characterId:id,displayPosition:2}));
          const other=readIntro(profile);
          if(other && (!item || keys.indexOf(other.key)<keys.indexOf(item.key) ||
            (other.key===item.key && other.raw.length>item.raw.length))) item=other;
        }catch(_){}
      }
      if(current && id!==pageCharacterId()) throw Error('Character changed. Try again.');
      if(!item) throw Error('No introduction or description returned.');
      const {key,raw}=item;
      const name=String(pick(c,CARD_KEYS.name)||id);
      const label=keys.indexOf(key)<6?'introduction':'description';
      return types.map(ext=>{
        const filename=safeFilePart(name,'character')+' - '+label+'.'+ext;
        if(ext==='md'){
          // Outgrow any backtick runs in the source so it stays in one code block.
          let width=3;
          for(const run of raw.match(/`+/g)||[]) width=Math.max(width,run.length+1);
          const fence='`'.repeat(width);
          const data=fence+'html\n'+raw+(/[\r\n]$/.test(raw)?'':'\n')+fence+'\n';
          return {name:filename,data,mime:'text/markdown;charset=utf-8'};
        }
        // Preserve the API string verbatim after the safety header. Never parse
        // it into the live page or apply the chat renderer's styles to it.
        const header=`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src https: http: data:; style-src 'unsafe-inline' https: http:; font-src https: http: data:; media-src https: http: data:; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width,initial-scale=1">
`;
        return {name:filename,data:header+raw,mime:'text/html;charset=utf-8'};
      });
  }

  async function pacedIntroRequest(proc,input){
    const result=await trpcCall(proc,input,'GET');
    if(!result.ok) throw Error(result.error);
    return result.data;
  }

  async function addIntroFiles(id,entries,prefix='',types=introTypes(),request=trpc){
    try{
      const files=await introductionFiles(id,types,null,false,request);
      for(const file of files) entries.push({name:prefix+file.name,data:file.data});
      return {character_id:id,files:files.map(f=>f.name)};
    }catch(e){ return {character_id:id,error:e.message}; }
  }

  async function exportHTML(){
    closeMenus();

    setStatus('capturing current chat for HTML…','muted');
    const captured = await captureNow(null, {
      captureCharacterProfile:false,
      silentSummary:true
    });

    if(captured===null) return false;

    if(!records.length){
      showPrompt(
        'Chat capture returned no messages, so no HTML file was written.',
        {cancel:false, okText:'ok', onOK:hidePrompt}
      );
      setStatus('HTML export unavailable','warn');
      return false;
    }

    const items=orderedRecords();

    const head=`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{color-scheme:dark light}
body{margin:24px;font-family:ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:#0b0b0b;color:#e6e6e6}
a{color:#7bb7ff}.chat{max-width:920px;margin:0 auto}.meta{font:12px/1.4 monospace;opacity:.8;margin-bottom:12px}.title{font:16px/1.4 monospace;margin:0 0 6px 0}
article.msg{position:relative;background:#121212;border:1px solid #333;border-radius:12px;padding:18px 16px 14px;margin:12px 0}
article.msg .cap{position:absolute;top:-10px;left:12px;font:11px/1 monospace;letter-spacing:.3px;background:#1c1c1c;border:1px solid #3a3a3a;border-radius:8px;padding:3px 6px}
article.msg .cap.user{background:#291a2d;border-color:#5a3a66}article.msg .cap.ai{background:#182028;border-color:#334655}
article.msg .body img{max-width:100%;height:auto}pre,code{background:#0e0e0e;border:1px solid #2a2a2a;border-radius:6px;padding:2px 4px}
</style></head><body><div class="chat"><div class="title"># ${escapeHtml(document.title||'CrushOn Chat')}</div><div class="meta">URL: ${escapeHtml(location.href)}<br>AI: ${escapeHtml(exportAIName())}<br>Exported: ${new Date().toISOString()}<br>Source: ${escapeHtml(CAPTURE_SOURCE)}<br>Coverage: ${escapeHtml(CAPTURE_NOTE)}</div>`;

    const body=items.map(it=>{
      const capCls=(it.who==='USER')?'user':'ai';
      const capTxt='['+escapeHtml(labelFor(it.who))+']';

      return `<article class="msg"><div class="cap ${capCls}">${capTxt}</div><div class="body">${safeExportHtml(it.html)}</div></article>`;
    }).join('');

    const html=head+body+'</div></body></html>';

    download(
      'crushon-chat-'+ts()+'.html',
      html,
      'text/html;charset=utf-8'
    );

    setStatus('exported .html','ok');

    return true;
  }

  // ---------- SillyTavern character card export ----------
  // Builds a chara_card_v2 PNG
  // (tEXt "chara" = base64 JSON)
  // using the character's avatar.

  const CARD_KEYS = {
    name: [
      'name',
      'characterName',
      'charName',
      'title',
      'displayName'
    ],

    description: [
      'description',
      'intro',
      'bio',
      'summary',
      'about',
      'shortDescription',
      'profile'
    ],

    personality: [
      'personality',
      'persona',
      'definition',
      'characterDefinition',
      'prompt',
      'systemPrompt',
      'instructions',
      'longDescription'
    ],

    scenario: [
      'scenario',
      'worldScenario',
      'world',
      'setting',
      'context'
    ],

    first_mes: [
      'greeting',
      'firstMessage',
      'first_mes',
      'firstMes',
      'initialMessage',
      'openingMessage',
      'welcomeMessage'
    ],

    mes_example: [
      'example_conversation',
      'exampleDialogs',
      'exampleDialogue',
      'exampleConversation',
      'example_dialogs',
      'mes_example',
      'examples',
      'sampleDialog'
    ],

    creator: [
      'creator',
      'author',
      'userName',
      'username',
      'creatorName',
      'ownerName',
      'nickName'
    ],

    avatar: [
      'avatar',
      'avatarUrl',
      'avatar_url',
      'image',
      'imageUrl',
      'image_url',
      'picture',
      'photo',
      'cover',
      'coverUrl',
      'thumbnail',
      'profileImage'
    ]
  };

  const pick = (obj, keys) => {
    for(const k of keys){
      const v = obj?.[k];

      if(typeof v === 'string' && v.trim()){
        return v.trim();
      }

      if(v && typeof v === 'object'){
        const inner = v.url || v.src || v.text || v.value;

        if(typeof inner === 'string' && inner.trim()){
          return inner.trim();
        }
      }
    }

    return '';
  };

  function characterIdFromPage(){
    const m = location.pathname.match(
      /\/character\/([^/?#]+)/i
    );

    if(m){
      return decodeURIComponent(m[1]);
    }

    const a = document.querySelector(
      'a[href*="/character/"]'
    );

    const m2 = a && a.getAttribute('href').match(
      /\/character\/([^/?#]+)/i
    );

    return m2
      ? decodeURIComponent(m2[1])
      : '';
  }

  // ---------- deep search ----------
  function scoreCandidate(o){
    if(!o || typeof o!=='object' || Array.isArray(o)){
      return 0;
    }

    if(!pick(o, CARD_KEYS.name)){
      return 0;
    }

    let s = 1;

    if(pick(o, CARD_KEYS.personality)) s += 4;
    if(pick(o, CARD_KEYS.first_mes))   s += 3;
    if(pick(o, CARD_KEYS.description)) s += 2;
    if(pick(o, CARD_KEYS.scenario))    s += 1;
    if(pick(o, CARD_KEYS.avatar))      s += 1;

    return s;
  }

  function deepBest(
    root,
    best={score:0, obj:null},
    depth=0,
    seen=new Set()
  ){
    if(
      !root ||
      typeof root!=='object' ||
      depth>12 ||
      seen.has(root)
    ){
      return best;
    }

    seen.add(root);

    const s = scoreCandidate(root);

    if(s > best.score){
      best = {
        score:s,
        obj:root
      };
    }

    for(const k in root){
      let v;

      try{
        v = root[k];
      }catch(_){
        continue;
      }

      if(v && typeof v==='object'){
        best = deepBest(
          v,
          best,
          depth+1,
          seen
        );
      }
    }

    return best;
  }

  // Pull JSON objects out of Next.js flight/embedded payloads.
  function jsonEndFrom(str, start){
    let depth=0;
    let inStr=false;
    let esc=false;

    for(let i=start;i<str.length;i++){
      const c = str[i];

      if(inStr){
        if(esc) esc=false;
        else if(c==='\\') esc=true;
        else if(c==='"') inStr=false;
        continue;
      }

      if(c==='"'){
        inStr=true;
      }else if(c==='{'){
        depth++;
      }else if(c==='}'){
        depth--;

        if(!depth){
          return i+1;
        }
      }
    }

    return -1;
  }

  function objectsAroundMarkers(text){
    const out=[];

    const markers=/"(?:personality|persona|definition|greeting|firstMessage|first_mes|scenario|exampleDialogs)"\s*:/g;

    let m;
    let guard=0;

    while(
      (m = markers.exec(text)) &&
      guard++ < 60
    ){
      let starts=[];
      let i=m.index;

      while(i>=0 && starts.length<25){
        i = text.lastIndexOf('{', i-1);

        if(i<0) break;

        starts.push(i);
      }

      for(const st of starts){
        const end = jsonEndFrom(text, st);

        if(end > m.index){
          try{
            out.push(
              JSON.parse(
                text.slice(st, end)
              )
            );
          }catch(_){}

          break;
        }
      }
    }

    return out;
  }

  function embeddedPayloads(){
    const blobs=[];

    try{
      if(window.__NEXT_DATA__){
        blobs.push(window.__NEXT_DATA__);
      }
    }catch(_){}

    try{
      const f = self.__next_f;

      if(Array.isArray(f)){
        const text = f
          .map(x=>Array.isArray(x)? x[1] : '')
          .filter(x=>typeof x==='string')
          .join('');

        if(text){
          objectsAroundMarkers(
            text
              .replace(/\\"/g,'"')
              .replace(/\\n/g,'\n')
          ).forEach(
            o=>blobs.push(o)
          );
        }
      }
    }catch(_){}

    qsa(
      'script[type="application/json"], script[type="application/ld+json"]'
    ).forEach(s=>{
      try{
        blobs.push(
          JSON.parse(s.textContent)
        );
      }catch(_){}
    });

    return blobs;
  }

  // ---------- tRPC character lookup ----------
  function mergeChar(a, b){
    if(
      !b ||
      typeof b!=='object' ||
      Array.isArray(b)
    ){
      return a;
    }

    if(!a){
      return Object.assign({}, b);
    }

    for(const k in b){
      let v;

      try{
        v = b[k];
      }catch(_){
        continue;
      }

      const cur = a[k];

      if(
        v === null ||
        v === undefined ||
        v === ''
      ){
        continue;
      }

      if(typeof v === 'string'){
        if(
          typeof cur !== 'string' ||
          v.length > cur.length
        ){
          a[k] = v;
        }

        continue;
      }

      if(Array.isArray(v)){
        if(
          !Array.isArray(cur) ||
          v.length > cur.length
        ){
          a[k] = v;
        }

        continue;
      }

      if(typeof v === 'object'){
        a[k] = mergeChar(
          cur &&
          typeof cur==='object' &&
          !Array.isArray(cur)
            ? cur
            : null,
          v
        );

        continue;
      }

      if(
        cur === undefined ||
        cur === null ||
        cur === ''
      ){
        a[k] = v;
      }
    }

    return a;
  }

  function unwrapChar(j){
    if(!j || typeof j!=='object'){
      return null;
    }

    if(pick(j, CARD_KEYS.name)){
      return j;
    }

    for(const k of [
      'character',
      'oc',
      'data',
      'info',
      'characterInfo',
      'detail'
    ]){
      const v = j[k];

      if(
        v &&
        typeof v==='object' &&
        pick(v, CARD_KEYS.name)
      ){
        return v;
      }
    }

    const best = deepBest(j);

    return best.obj;
  }

  async function trpcCharacterLookup(id, onStep, request=trpc){
    if(!id){
      return null;
    }

    const step = onStep || (()=>{});

    let acc = null;
    let hits = [];

    const attempt = async (proc, input) => {
      try{
        const j = await request(proc, input);
        const c = unwrapChar(j);

        if(c){
          acc = mergeChar(acc, c);
          hits.push(proc);
          return true;
        }
      }catch(_){}

      return false;
    };

    step('getCharacterForNewChat');

    await attempt(
      'character.getCharacterForNewChat',
      {characterId:id}
    );

    step('getOriginalCharacterInfo');

    await attempt(
      'character.getOriginalCharacterInfo',
      {characterId:id}
    );

    if(
      !pick(acc||{}, CARD_KEYS.personality) ||
      !pick(acc||{}, CARD_KEYS.first_mes)
    ){
      step('getCharacter');

      for(const dp of [
        2,5,6,8,9,
        0,1,3,4,7,
        10,11,12
      ]){
        if(
          await attempt(
            'character.getCharacter',
            {
              characterId:id,
              displayPosition:dp
            }
          )
        ){
          break;
        }
      }
    }

    if(!acc){
      step('getCharacter4Memory');

      await attempt(
        'character.getCharacter4Memory',
        {characterId:id}
      );
    }

    // Owner-only details are not part of normal character lookups. The
    // server is the authority: if it denies a request we never retry with
    // forged ownership or merge any unauthorized data.
    const me=await currentUserId();
    if(me && (!acc || !characterCreatorId(acc) || characterCreatorId(acc)===me)){
      step('queryOwnCharacter');
      await attempt('character.queryOwnCharacter',{characterId:id});
    }

    step('queryRecentCharacters');

    try{
      const j = await request(
        'character.queryRecentCharacters',
        {
          nsfw:true,
          locale:'en'
        }
      );

      const list =
        j?.characters ||
        j?.items ||
        (
          Array.isArray(j)
            ? j
            : []
        );

      const row = Array.isArray(list)
        ? list.find(
            x =>
              x &&
              String(x.id)===String(id)
          )
        : null;

      if(row){
        acc = mergeChar(acc, row);
        hits.push('queryRecentCharacters');
      }
    }catch(_){}

    if(acc){
      acc.__procs = hits;
    }

    return acc;
  }

  // ---------- DOM fallback ----------
  function domFallback(){
    const meta = n =>
      document.querySelector(
        `meta[property="${n}"], meta[name="${n}"]`
      )?.content || '';

    const name = cleanAiNameExact(
      meta('og:title') ||
      document.title
    );

    if(
      !name ||
      name==='AI'
    ){
      return null;
    }

    return {
      name,
      description:
        meta('og:description') || '',

      avatar:
        meta('og:image') ||
        document.querySelector(
          'img[src*="avatar"], #chat-container img'
        )?.src ||
        '',

      __fallback:true
    };
  }

  // ---------- access gate ----------
  let _meId = null;

  async function currentUserId(){
    if(_meId !== null){
      return _meId;
    }

    _meId = '';

    try{
      const r = await fetch(
        location.origin + '/api/auth/session',
        {
          credentials:'include',
          headers:{
            accept:'application/json'
          }
        }
      );

      if(r.ok){
        const j = await r.json();
        const u = j?.user || j;

        const v =
          u?.id ||
          u?.userId ||
          u?.sub ||
          j?.userId ||
          '';

        if(v){
          _meId = String(v);
        }
      }
    }catch(_){}

    if(!_meId){
      const hunt = (
        o,
        d=0,
        seen=new Set()
      ) => {
        if(
          !o ||
          typeof o!=='object' ||
          d>8 ||
          seen.has(o)
        ){
          return '';
        }

        seen.add(o);

        if(
          (o.id || o.userId || o._id) &&
          (
            o.email ||
            o.userName ||
            o.username ||
            o.nickName
          )
        ){
          return String(
            o.id ||
            o.userId ||
            o._id
          );
        }

        for(const k in o){
          let v;

          try{
            v=o[k];
          }catch(_){
            continue;
          }

          if(v && typeof v==='object'){
            const r=hunt(
              v,
              d+1,
              seen
            );

            if(r){
              return r;
            }
          }
        }

        return '';
      };

      for(const b of embeddedPayloads()){
        const r = hunt(b);

        if(r){
          _meId = r;
          break;
        }
      }
    }

    return _meId;
  }

  function characterCreatorId(c){
    const v =
      (
        c &&
        c.user &&
        (
          c.user.id ??
          c.user.userId
        )
      )
      ??
      (
        c &&
        c.creator &&
        (
          c.creator.id ??
          c.creator.userId
        )
      )
      ??
      c?.creatorId
      ??
      c?.userId
      ??
      c?.authorId
      ??
      c?.ownerId;

    return v
      ? String(v)
      : '';
  }

  async function accessCheck(c){
    const owner = characterCreatorId(c);
    const me = await currentUserId();

    if(
      owner &&
      me &&
      owner === me
    ){
      return {
        allowed:true,
        why:'you own this character'
      };
    }

    const vis = c?.visibility;

    const visStr = String(
      vis ??
      c?.status ??
      c?.privacy ??
      ''
    ).toLowerCase();

    const isUnlisted = vis === 1 || visStr === '1' || visStr === 'unlisted';
    const isPrivate =
      c?.isPrivate === true ||
      c?.private === true ||
      vis === 2 ||
      visStr === '2' ||
      /^(private|draft|hidden)$/.test(visStr) ||
      (!isUnlisted && (c?.isPublic === false || c?.public === false));

    if(isPrivate){
      return {
        allowed:false,
        why:'this character is private and not yours — export blocked'
      };
    }

    return {
      allowed:true,
      why:isUnlisted ? 'unlisted profile accessible to you' : 'public profile'
    };
  }

  // ---------- PNG writing ----------
  const PNG_SIG = [
    137,80,78,71,
    13,10,26,10
  ];

  const CRC_TABLE = (()=>{
    const t=new Uint32Array(256);

    for(let n=0;n<256;n++){
      let c=n;

      for(let k=0;k<8;k++){
        c = (c&1)
          ? (0xEDB88320 ^ (c>>>1))
          : (c>>>1);
      }

      t[n]=c>>>0;
    }

    return t;
  })();

  function crc32(bytes){
    let c=0xFFFFFFFF;

    for(let i=0;i<bytes.length;i++){
      c = CRC_TABLE[
        (c ^ bytes[i]) & 255
      ] ^ (c>>>8);
    }

    return (
      c ^ 0xFFFFFFFF
    )>>>0;
  }

  function be32(n){
    return [
      (n>>>24)&255,
      (n>>>16)&255,
      (n>>>8)&255,
      n&255
    ];
  }

  function latin1(str){
    const a=new Uint8Array(str.length);

    for(let i=0;i<str.length;i++){
      a[i]=str.charCodeAt(i)&255;
    }

    return a;
  }

  function makeChunk(type, dataBytes){
    const body = new Uint8Array(
      4 + dataBytes.length
    );

    body.set(
      latin1(type),
      0
    );

    body.set(
      dataBytes,
      4
    );

    const out = new Uint8Array(
      4 + body.length + 4
    );

    out.set(
      be32(dataBytes.length),
      0
    );

    out.set(
      body,
      4
    );

    out.set(
      be32(crc32(body)),
      4 + body.length
    );

    return out;
  }

  function textChunk(keyword, text){
    const k = latin1(keyword);
    const t = latin1(text);

    const d = new Uint8Array(
      k.length + 1 + t.length
    );

    d.set(k,0);
    d[k.length]=0;
    d.set(t, k.length+1);

    return makeChunk(
      'tEXt',
      d
    );
  }

  function b64utf8(str){
    const bytes = new TextEncoder()
      .encode(str);

    let s='';
    const CH=0x8000;

    for(
      let i=0;
      i<bytes.length;
      i+=CH
    ){
      s += String.fromCharCode.apply(
        null,
        bytes.subarray(
          i,
          i+CH
        )
      );
    }

    return btoa(s);
  }

  function cardCrushonId(card){
    const source = card?.data?.extensions?.crushon || card?.extensions?.crushon;
    if(source?.id) return String(source.id).toLowerCase();
    const id = String(source?.url || '').match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i);
    return id ? id[0].toLowerCase() : null;
  }

  function pngCardCrushonId(bytes){
    return cardCrushonId(pngCardJson(bytes));
  }

  // True for a card whose creator hid the definition (see buildV2Card).
  function pngCardPartial(bytes){
    return pngCardJson(bytes)?.data?.extensions?.crushon?.definition_hidden === true;
  }

  function pngCardJson(bytes){
    if(!PNG_SIG.every((value, index)=>bytes[index]===value)) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder();
    for(let offset=8; offset+12<=bytes.length;){
      const size = view.getUint32(offset);
      const next = offset + 12 + size;
      if(next > bytes.length) break;
      if(view.getUint32(offset+4) === 0x74455874){ // tEXt
        const text = decoder.decode(bytes.subarray(offset+8, next-4));
        if(text.startsWith('chara\0')){
          try{
            const binary = atob(text.slice(6));
            const card = JSON.parse(decoder.decode(Uint8Array.from(binary, c=>c.charCodeAt(0))));
            return card;
          }catch(_){ return null; }
        }
      }
      offset = next;
    }
    return null;
  }

  function embedCharaChunk(png, jsonStr){
    if(
      !PNG_SIG.every(
        (b,i)=>png[i]===b
      )
    ){
      throw new Error(
        'not a PNG'
      );
    }

    const keep=[];
    let end=null;
    let p=8;

    const dv = new DataView(
      png.buffer,
      png.byteOffset,
      png.byteLength
    );

    while(p + 8 <= png.length){
      const len = dv.getUint32(p);

      const type =
        String.fromCharCode(
          png[p+4],
          png[p+5],
          png[p+6],
          png[p+7]
        );

      const chunk = png.subarray(
        p,
        p + 12 + len
      );

      if(type === 'IEND'){
        end = chunk;
        break;
      }

      const isOldCard =
        type==='tEXt' &&
        /^(chara|ccv3)\0/.test(
          String.fromCharCode(
            ...chunk.subarray(
              8,
              Math.min(
                8+8,
                chunk.length
              )
            )
          )
        );

      if(!isOldCard){
        keep.push(chunk);
      }

      p += 12 + len;
    }

    const b64 = b64utf8(jsonStr);

    const parts = [
      new Uint8Array(PNG_SIG),
      ...keep,
      textChunk('chara', b64),
      end ||
      makeChunk(
        'IEND',
        new Uint8Array(0)
      )
    ];

    const total = parts.reduce(
      (n,a)=>n+a.length,
      0
    );

    const out = new Uint8Array(total);

    let o=0;

    for(const a of parts){
      out.set(a, o);
      o += a.length;
    }

    return out;
  }

  // ---------- image fetching / conversion ----------
  function gmFetchBlob(url){
    return new Promise((resolve,reject)=>{
      if(
        typeof GM_xmlhttpRequest !== 'function'
      ){
        return reject(
          new Error(
            'no GM_xmlhttpRequest'
          )
        );
      }

      GM_xmlhttpRequest({
        method:'GET',
        url,
        responseType:'blob',

        onload:r=>{
          if(
            r.status>=200 &&
            r.status<300 &&
            r.response
          ){
            resolve(r.response);
          }else{
            reject(
              new Error(
                'http '+r.status
              )
            );
          }
        },

        onerror:()=>{
          reject(
            new Error('gm error')
          );
        },

        ontimeout:()=>{
          reject(
            new Error('timeout')
          );
        }
      });
    });
  }

  async function getImageBlob(url){
    if(!url){
      throw new Error(
        'no avatar url'
      );
    }

    const abs = directImageUrl(new URL(
      url,
      location.href
    ).href);

    try{
      const r = await fetch(
        abs,
        {
          mode:'cors',
          credentials:'omit'
        }
      );

      if(r.ok){
        return await r.blob();
      }
    }catch(_){}

    return await gmFetchBlob(abs);
  }

  async function blobToPngBytes(blob){
    const head = new Uint8Array(
      await blob
        .slice(0,8)
        .arrayBuffer()
    );

    if(
      PNG_SIG.every(
        (b,i)=>head[i]===b
      )
    ){
      return new Uint8Array(
        await blob.arrayBuffer()
      );
    }

    let src;

    try{
      src = await createImageBitmap(blob);
    }catch(_){
      src = await new Promise(
        (res,rej)=>{
          const u=URL.createObjectURL(blob);
          const im=new Image();

          im.onload=()=>{
            URL.revokeObjectURL(u);
            res(im);
          };

          im.onerror=()=>{
            URL.revokeObjectURL(u);
            rej(
              new Error(
                'decode failed'
              )
            );
          };

          im.src=u;
        }
      );
    }

    const cv = document.createElement(
      'canvas'
    );

    cv.width = src.width || 400;
    cv.height = src.height || 600;

    cv.getContext('2d')
      .drawImage(
        src,
        0,
        0
      );

    const out = await new Promise(
      res => cv.toBlob(
        res,
        'image/png'
      )
    );

    return new Uint8Array(
      await out.arrayBuffer()
    );
  }

  async function placeholderPngBytes(name){
    const cv = document.createElement(
      'canvas'
    );

    cv.width=400;
    cv.height=600;

    const g = cv.getContext('2d');

    g.fillStyle='#15151a';
    g.fillRect(
      0,
      0,
      400,
      600
    );

    g.fillStyle='#e6e6e6';
    g.font='bold 120px system-ui,sans-serif';
    g.textAlign='center';
    g.textBaseline='middle';

    g.fillText(
      (name||'?')
        .trim()
        .slice(0,2)
        .toUpperCase(),
      200,
      280
    );

    g.fillStyle='#9a9aa8';
    g.font='22px system-ui,sans-serif';

    g.fillText(
      String(name||'').slice(0,24),
      200,
      400
    );

    const blob = await new Promise(
      res => cv.toBlob(
        res,
        'image/png'
      )
    );

    return new Uint8Array(
      await blob.arrayBuffer()
    );
  }

  // ---------- card assembly ----------
  function normalizeExamples(v){
    if(Array.isArray(v)){
      return v
        .map(
          x =>
            typeof x==='string'
              ? x
              : (
                  x?.text ||
                  x?.content ||
                  ''
                )
        )
        .filter(Boolean)
        .join('\n');
    }

    return typeof v==='string'
      ? v
      : '';
  }

  function exampleTextOf(c){
    const s = stripHTML(
      normalizeExamples(
        c?.example_conversation
        ??
        c?.exampleDialogs
        ??
        c?.exampleDialogue
        ??
        c?.exampleConversation
        ??
        c?.mes_example
        ??
        c?.examples
      )
    );

    if(s && s.trim()){
      return s;
    }

    const msgs =
      c?.newExampleConversation
        ?.messages;

    if(
      Array.isArray(msgs) &&
      msgs.length
    ){
      const out = msgs
        .map(m => {
          const txt = stripHTML(
            (
              m?.content
              ??
              m?.text
              ??
              m?.message
              ??
              ''
            ).toString()
          );

          if(!txt){
            return '';
          }

          const who = String(
            m?.role
            ??
            m?.who
            ??
            ''
          ).toLowerCase();

          const tag =
            /user|human/.test(who)
              ? '{{user}}'
              : '{{char}}';

          return tag + ': ' + txt;
        })
        .filter(Boolean);

      if(out.length){
        return '<START>\n' +
          out.join('\n');
      }
    }

    return '';
  }

  function cardQuality(c, source){
    const fromApi =
      /^trpc/.test(
        String(source||'')
      );

    const f = {
      name:
        !!cleanAiNameExact(
          pick(
            c,
            CARD_KEYS.name
          )
        ),

      description:
        !!stripHTML(
          pick(
            c,
            CARD_KEYS.description
          )
        ),

      personality:
        !!String(
          c?.personality || ''
        ).trim(),

      scenario:
        !!String(
          c?.scenario || ''
        ).trim(),

      first_mes:
        !!String(
          pick(
            c,
            CARD_KEYS.first_mes
          ) || ''
        ).trim(),

      mes_example:
        !!exampleTextOf(c)
    };

    const filled = [
      'description',
      'personality',
      'scenario',
      'first_mes',
      'mes_example'
    ].filter(k=>f[k]);

    const defMissing =
      !f.personality &&
      !f.scenario &&
      !f.mes_example;

    const explicitHidden =
      c?.definitionVisibility === 2 ||
      c?.definitionVisibility === '2' ||
      c?.definitionHidden === true ||
      c?.hideDefinition === true ||
      c?.isDefinitionHidden === true;
    const defHidden = defMissing && explicitHidden;

    return {
      fromApi,
      fields:f,
      filled,
      defHidden,

      ok:
        fromApi &&
        f.name &&
        filled.length > 0,

      why:
        !fromApi
          ? 'only page text was available (no API data)'
          : !f.name
            ? 'no character name'
            : !filled.length
              ? 'the character record came back empty'
              : ''
    };
  }

  function creatorName(c){
    const cand = [
      c?.creator,
      c?.user,
      c?.author
    ];

    for(const v of cand){
      if(
        typeof v === 'string' &&
        v.trim()
      ){
        return v.trim();
      }

      if(
        v &&
        typeof v === 'object'
      ){
        const n =
          v.name ||
          v.userName ||
          v.username ||
          v.nickName;

        if(
          typeof n === 'string' &&
          n.trim()
        ){
          return n.trim();
        }
      }
    }

    return pick(
      c,
      CARD_KEYS.creator
    );
  }

  function avatarUrlOf(c){
    const ca = c?.characterAvatar;

    const cands = [
      ca?.avatar,
      ca?.originalAvatar,
      ca?.thumbnailAvatar,
      c?.avatar,
      c?.avatarUrl,
      c?.image,
      c?.imageUrl,
      c?.cover
    ];

    for(const v of cands){
      if(
        typeof v==='string' &&
        v.trim()
      ){
        return v.trim();
      }
    }

    return pick(
      c,
      CARD_KEYS.avatar
    );
  }

  function buildV2Card(c, meta){
    const data = {
      name:
        cleanAiNameExact(
          pick(
            c,
            CARD_KEYS.name
          )
        ),

      description:
        stripHTML(
          pick(
            c,
            CARD_KEYS.description
          )
        ),

      personality:
        stripHTML(
          pick(
            c,
            CARD_KEYS.personality
          )
        ),

      scenario:
        stripHTML(
          pick(
            c,
            CARD_KEYS.scenario
          )
        ),

      first_mes:
        stripHTML(
          pick(
            c,
            CARD_KEYS.first_mes
          )
        ),

      mes_example:
        exampleTextOf(c),

      creator_notes:
        `Exported from ${location.href} on ${new Date().toISOString()}`,

      system_prompt:'',
      post_history_instructions:'',

      alternate_greetings:
        Array.isArray(
          c.alternateGreetings
        )
          ? c.alternateGreetings.map(String)
          : Array.isArray(c.greetings)
            ? c.greetings
                .slice(1)
                .map(String)
            : [],

      tags:
        Array.isArray(c.tags)
          ? c.tags
              .map(
                t =>
                  typeof t==='string'
                    ? t
                    : (
                        t?.slug ||
                        t?.name ||
                        t?.title ||
                        ''
                      )
              )
              .filter(Boolean)
          : [],

      creator:
        creatorName(c),

      character_version:
        String(
          c.version ??
          '1.0'
        ),

      extensions:{
        crushon:{
          id:meta.id || '',
          url:location.href,
          source:meta.source
        }
      }
    };

    const extra = [];

    const appearance =
      String(
        c?.appearance || ''
      ).trim();

    if(appearance){
      extra.push(
        'Appearance: ' +
        stripHTML(appearance)
      );
    }

    if(c?.age){
      extra.push(
        'Age: ' + c.age
      );
    }

    if(extra.length){
      data.description =
        (
          data.description
            ? data.description + '\n\n'
            : ''
        )
        +
        extra.join('\n');
    }

    const q = cardQuality(
      c,
      meta.source
    );

    if(q.defHidden){
      // Lets the ST sender spot a partial card from the PNG alone.
      data.extensions.crushon.definition_hidden = true;
      data.creator_notes +=
        '\nNOTE: the creator hid this character’s definition on CrushOn, ' +
        'so personality / scenario / example dialogue were not available.';
    }

    const card = {
      spec:'chara_card_v2',
      spec_version:'2.0',
      data
    };

    return Object.assign(
      {
        name:data.name,
        description:data.description,
        personality:data.personality,
        scenario:data.scenario,
        first_mes:data.first_mes,
        mes_example:data.mes_example
      },
      card
    );
  }

  async function findCharacter(onStep){
    const id = characterIdFromPage();

    if(id){
      const api =
        await trpcCharacterLookup(
          id,
          onStep
        );

      if(api){
        return {
          c:api,
          id,
          source:
            'trpc:' +
            (
              api.__procs ||
              []
            ).join('+')
        };
      }
    }

    let best = {
      score:0,
      obj:null
    };

    for(const b of embeddedPayloads()){
      best = deepBest(
        b,
        best
      );
    }

    if(best.obj){
      return {
        c:best.obj,
        id,
        source:'page-data'
      };
    }

    const dom = domFallback();

    if(dom){
      return {
        c:dom,
        id,
        source:'dom'
      };
    }

    return null;
  }

  // SillyTavern v2 card PNG for a looked-up character ({c, id, source}).
  // The page's og:image is only a valid avatar fallback for the character on
  // screen. Returns {bytes, name}.
  async function characterPngBytes(found, nameFallback, onScreen){
    const card = buildV2Card(found.c, {id:found.id, source:found.source});
    if(!card.name || card.name==='AI'){
      card.name = card.data.name = nameFallback || 'Character';
    }
    const avatarUrl =
      avatarUrlOf(found.c) ||
      (onScreen ? document.querySelector('meta[property="og:image"]')?.content : '') ||
      '';
    let png;
    try{
      png = await blobToPngBytes(await getImageBlob(avatarUrl));
    }catch(err){
      png = await placeholderPngBytes(card.name);
    }
    return {bytes:embedCharaChunk(png, JSON.stringify(card)), name:card.name};
  }

  // Card for a character that isn't on screen (bulk export). Same access and
  // quality gates as the ↓ PNG export. Returns {ok, bytes, name, filled} or {ok:false, why}.
  async function characterPngById(characterId, nameFallback, onStep){
    await paceWait();
    const c = await trpcCharacterLookup(characterId, onStep);
    if(!c) return {ok:false, why:'CrushOn returned no character data'};
    const gate = await accessCheck(c);
    if(!gate.allowed) return {ok:false, why:gate.why};
    const source = 'trpc:' + (c.__procs || []).join('+');
    const q = cardQuality(c, source);
    if(!q.ok) return {ok:false, why:q.why};
    const built = await characterPngBytes({c, id:characterId, source}, nameFallback, false);
    return {ok:true, ...built, filled:q.filled};
  }

  async function exportCharacterPNG(remote){
    const {c, id, source, q} = CHAR;
    const built = await characterPngBytes({c, id, source}, currentAIName(), true);
    if(sendFormat('char')) remote.push({name:built.name + '.png', data:built.bytes});
    if(!EXPORT_FORMATS.png) return;
    const result = await saveCharacterCard(built.name, id, built.bytes);
    return `${result} — ${q.filled.join(', ')}`;
  }

  // ---------- CrushOn tRPC + RSC access ----------
  function trpcInput(v){
    return (
      v === undefined ||
      v === null
    )
      ? {
          json:null,
          meta:{
            values:[
              'undefined'
            ]
          }
        }
      : {
          json:v
        };
  }

  async function trpc(proc, input){
    const url =
      `${location.origin}/api/trpc/${proc}?batch=1&input=` +
      encodeURIComponent(
        JSON.stringify({
          0:trpcInput(input)
        })
      );

    const r = await fetch(
      url,
      {
        credentials:'include',
        headers:{
          'trpc-accept':'application/json',
          'content-type':'application/json'
        }
      }
    );

    let j = null;

    try{
      j = await r.json();
    }catch(_){}

    const slot =
      Array.isArray(j)
        ? j[0]
        : j;

    if(
      slot &&
      slot.error
    ){
      throw new Error(
        slot.error?.json?.message ||
        slot.error?.message ||
        'trpc error'
      );
    }

    return (
      slot?.result?.data?.json
      ??
      slot?.result?.data
      ??
      null
    );
  }

  async function rscFetch(path){
    const r = await fetch(
      location.origin + path,
      {
        credentials:'include',
        headers:{
          'RSC':'1',
          'Next-Router-Prefetch':'1',
          'accept':'*/*'
        }
      }
    );

    if(!r.ok){
      throw new Error(
        'http ' + r.status
      );
    }

    return await r.text();
  }

  // ---------- character data probe ----------
  async function trpcRaw(proc, input){
    const url =
      `${location.origin}/api/trpc/${proc}?batch=1&input=` +
      encodeURIComponent(
        JSON.stringify({
          0:trpcInput(input)
        })
      );

    const r = await fetch(
      url,
      {
        credentials:'include',
        headers:{
          'trpc-accept':'application/json',
          'content-type':'application/json'
        }
      }
    );

    const t = await r.text();

    return {
      status:r.status,
      body:t
    };
  }

  async function probeCharacterData(){
    closeMenus();

    setStatus(
      'probing…',
      'muted'
    );

    showPrompt(
      'Probing…',
      {
        ok:false,
        cancel:false
      }
    );

    const id =
      characterIdFromPage();

    const out = [];

    out.push(
      'URL: ' + location.href
    );

    out.push(
      'character id: ' +
      (
        id ||
        '(none found)'
      )
    );

    try{
      out.push(
        'your user id: ' +
        (
          await currentUserId()
          ||
          '(unknown)'
        )
      );
    }catch(e){
      out.push(
        'your user id: error ' +
        e.message
      );
    }

    out.push('');

    const PROCS = [
      [
        'character.getCharacterForNewChat',
        {characterId:id}
      ],
      [
        'character.getOriginalCharacterInfo',
        {characterId:id}
      ],
      [
        'character.getCharacter4Memory',
        {characterId:id}
      ],
      [
        'character.queryOwnCharacter',
        {characterId:id}
      ]
    ];

    for(let dp=0; dp<=12; dp++){
      PROCS.push(
        [
          'character.getCharacter',
          {
            characterId:id,
            displayPosition:dp
          }
        ]
      );
    }

    for(const [proc, input] of PROCS){
      updatePrompt(
        'Probing ' + proc + '…',
        {
          ok:false,
          cancel:false
        }
      );

      try{
        const {
          status,
          body
        } = await trpcRaw(
          proc,
          input
        );

        const tag =
          proc +
          ' ' +
          JSON.stringify(input);

        out.push(
          '--- ' +
          tag +
          ' -> HTTP ' +
          status +
          ' ---'
        );

        out.push(
          String(body)
            .slice(0, 20000)
        );

        out.push('');
      }catch(e){
        out.push(
          '--- ' +
          proc +
          ' -> threw: ' +
          e.message +
          ' ---'
        );

        out.push('');
      }
    }

    updatePrompt(
      'Merging…',
      {
        ok:false,
        cancel:false
      }
    );

    out.push(
      '########## merged character object ##########'
    );

    try{
      const found =
        await findCharacter();

      if(!found){
        out.push(
          '(findCharacter returned nothing)'
        );
      }else{
        out.push(
          'source: ' +
          found.source
        );

        const gate =
          await accessCheck(
            found.c
          );

        out.push(
          'access: ' +
          (
            gate.allowed
              ? 'ALLOWED'
              : 'BLOCKED'
          )
          +
          ' — ' +
          gate.why
        );

        out.push(
          'avatar url: ' +
          (
            avatarUrlOf(found.c)
            ||
            '(none)'
          )
        );

        out.push('');

        out.push(
          JSON.stringify(
            found.c,
            null,
            2
          ).slice(
            0,
            60000
          )
        );

        out.push('');

        out.push(
          '########## card that would be written ##########'
        );

        out.push(
          JSON.stringify(
            buildV2Card(
              found.c,
              {
                id,
                source:found.source
              }
            ),
            null,
            2
          ).slice(
            0,
            40000
          )
        );
      }
    }catch(e){
      out.push(
        'merge failed: ' +
        e.message
      );
    }

    const text =
      out.join('\n');

    const stamp =
      new Date()
        .toISOString()
        .replace(
          /[:.]/g,
          '-'
        );

    download(
      'crushon-probe4-' +
      stamp +
      '.txt',
      text,
      'text/plain'
    );

    try{
      await navigator.clipboard
        .writeText(text);
    }catch(_){}

    updatePrompt(
      'Probe saved as crushon-probe4-' +
      stamp +
      '.txt',
      {
        cancel:false,
        okText:'ok',
        onOK:hidePrompt
      }
    );

    setStatus(
      'probe done',
      'ok'
    );
  }

  // ---------- simple prompt helpers ----------
  function promptOKCancel(
    message,
    okText='ok',
    cancelText='Cancel'
  ){
    return new Promise(
      (resolve,reject)=>{
        showPrompt(
          message,
          {
            okText,
            cancelText,

            onOK:()=>{
              resolve(true);
            },

            onCancel:()=>{
              reject(
                new Error(
                  'cancel'
                )
              );
            }
          }
        );
      }
    );
  }

  function cancelAndClear(){
    clearCaptured(true);
    hidePrompt();
    setStatus(
      'canceled',
      'warn'
    );
  }

})();
