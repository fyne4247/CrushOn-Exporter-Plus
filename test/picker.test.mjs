import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

const source=readFileSync(new URL('../CrushOn-Exporter-Plus.user.js',import.meta.url),'utf8');
const body=source.slice(source.indexOf('  async function listNativeSelection'),source.indexOf('  async function exportAllChats'));
function listing({recent=[],profile=null,stop=false}={}){
  const list=new Function('trpcCall','characterInfo','listCharacterChats','document','PACE',body+';return listNativeSelection;')(
    async()=>({ok:true,cancelled:stop,data:{characters:recent}}),async()=>profile,
    async(characterId,characterName)=>({ok:true,chats:['a','b'].map(conversationId=>({characterId,characterName,conversationId}))}),
    {documentElement:{lang:'en'}},{cancelled:false});
  return (names=new Map())=>list({names,individual:new Map([['one/a',{characterId:'one',conversationId:'a'}]]),
    whole:new Set(['two']),excluded:new Set(['two/b'])},()=>{});
}
test('storyline first resolves name from Recent and keeps whole-character exclusions separate',async()=>{
  const result=await listing({recent:[{id:'one',name:'Mary-Jane'},{id:'two',name:'Leo'}]})();
  assert.deepEqual(result.chats.map(c=>[c.characterName,c.conversationId]),[['Leo','a'],['Mary-Jane','a']]);
});
test('a later character card supplies the missing name',async()=>{
  const result=await listing()(new Map([['one','Eve'],['two','Leo']]));
  assert.equal(result.chats[1].characterName,'Eve');
});
test('unlisted characters use the profile or fail visibly instead of exporting an ID',async()=>{
  const names=new Map([['two','Leo']]);
  assert.equal((await listing({profile:{name:'Eve'}})(names)).chats[1].characterName,'Eve');
  const result=await listing()(names);
  assert.equal(result.chats.length,1);
  assert.equal(result.problems[0].character_id,'one');
});
test('stop during name lookup cancels selection',async()=>{
  assert.equal((await listing({stop:true})()).cancelled,true);
});

// Run the real toolbar, mutation observer, branch builder, ZIP writer and ST
// preview with fictional records. No authenticated browser or server needed.
const chrome=process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);
test('native links survive drawer replacement and produce a scoped ZIP and ST preview',{skip:!chrome},()=>{
  const dir=mkdtempSync(join(tmpdir(),'co-picker-'));
  try{
    const mock=`
    window.calls=[];
    ST.enabled=ST.connected=true;
    Object.assign(EXPORT_FORMATS,{chat:true,char:false,png:false,jsonl:true,txt:true});
    stRefreshMenu();
    trpcCharacterLookup=async id=>({name:id==='one'?'Alice':'Bob',first_mes:'Hello'});
    trpcCall=async(proc,input)=>{
      calls.push(proc);
      if(proc==='character.queryRecentCharacters') return {ok:true,data:{characters:[{id:'one',name:'Alice'}]}};
      if(proc==='chat.listConversations' && input.characterId==='two')
        return {ok:true,data:{conversationInfos:['keep','omit'].map(id=>({conversation:{id}}))}};
      if(proc==='chat.getMessageHistory'){
        calls.push(input.conversationId);
        return {ok:true,data:{mapping:{msg:{id:'msg',role:2,content:'Sample reply',children:[],messageType:5}}}};
      }
      throw Error(proc);
    };
    stCall=async path=>{
      calls.push(path);
      if(path==='/api/characters/all') return ['one','two'].map(id=>({name:id,avatar:id+'.png',extensions:{crushon:{id}}}));
      if(path==='/api/settings/get') return {};
      if(path==='/api/characters/chats') return [];
      throw Error(path);
    };
    `;
    const script=source.replace('  const download=(name,data,mime)=>{','  const download=(name,data,mime)=>{window.archive=data;return;')
      .replace(/\}\)\(\);\s*$/,()=>mock+'})();');
    writeFileSync(join(dir,'fixture.js'),script);
    writeFileSync(join(dir,'index.html'),`<!doctype html><meta charset="utf-8"><body>
      <pre id="result">started</pre>
      <div id="chat-container"><a href="/character/fake/chat/hidden">Message link</a></div>
      <main><a href="/character/unrelated/chat">Unrelated page link</a></main>
      <aside><a href="/character/one/chat/first">Story</a></aside>
      <a href="https://invalid.example/character/other/chat">External</a>
      <script>
      window.onerror=msg=>document.querySelector('#result').textContent=msg;
      window.fetch=()=>{throw Error('Unexpected network request')};
      // Advance queued redraws even under Chrome's virtual clock.
      window.requestAnimationFrame=f=>setTimeout(f,5);
      window.cancelAnimationFrame=clearTimeout;
      </script>
      <script src="fixture.js"></script>
      <script>
      (async()=>{
        const $=s=>document.querySelector(s), wait=ms=>new Promise(r=>setTimeout(r,ms));
        const pick=()=>[...document.querySelectorAll('#coMenuExport button')].find(b=>b.textContent==='Export selected chats…').click();
        const check=(ok,label)=>{if(!ok)throw Error(label)};
        const inspect=()=>[...document.querySelectorAll('.coSub button')].find(b=>b.textContent.startsWith('Inspect text differences')).click();
        inspect();
        check($('#coPromptMsg').textContent.includes('Run Preview ST changes first'),'no preview yet');
        $('#coPromptOK').click();
        pick();
        check(document.querySelectorAll('.coNativeCheck').length===1,'drawer discovery');
        $('#coNativeSelection button:last-child').click();
        check(!$('.coNativeCheck'),'cancel cleanup');
        pick();
        $('aside button').click();
        $('aside').innerHTML='<a href="/character/two/chat">Bob</a>';
        await wait(30);
        $('aside button').click();
        $('aside').outerHTML='<div style="overflow-y:auto" id="panel"><a href="/character/two/chat/omit">Omit</a></div>';
        await wait(30);
        check($('#panel button').getAttribute('aria-checked')==='true','whole selection');
        $('#panel button').click();
        await wait(30);
        check(calls.length===0,'lookups before export');
        $('#coCfg').click();
        [...document.querySelectorAll('#coMenuExport button')].find(b=>b.textContent==='Debug ▸').click();
        const preview=$('.coSub.open #coStPreview');
        check(preview && !preview.hasAttribute('aria-pressed'),'one-shot Debug preview');
        preview.click();
        await wait(40);
        const summary=$('#coPromptMsg').textContent;
        check(summary.includes('2 chats') && summary.includes('ST preview only'),summary);
        $('#coPromptOK').click();
        await wait(400);
        const report=$('#coPromptMsg').textContent;
        check(report.includes('PREVIEW ONLY') && report.includes('2 changes'), report+' '+calls);
        $('#coPromptOK').click();
        inspect();
        check($('#coPromptMsg').textContent.includes('last preview found no text mismatches'),'completed preview with no excerpts');
        check($('#coGo').textContent==='↓','normal export button changed');
        check(!calls.includes('/api/chats/save') && calls.includes('first') && calls.includes('keep') && !calls.includes('omit'),'wrong calls '+calls);
        const zip=await archive.text();
        check(zip.includes('"name":"Alice"') && zip.includes('AI: Alice') && zip.includes('AI: Bob'),'transcript labels');
        check(zip.includes('user_selected') && !zip.includes('Memories/') && !zip.includes('omit'),'scope');
        $('#result').textContent='passed';
      })().catch(e=>document.querySelector('#result').textContent=String(e));
      </script>`);
    const dom=execFileSync(chrome,['--headless','--disable-background-networking','--no-first-run','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=2400','--dump-dom','file://'+join(dir,'index.html')],{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
    assert.equal(dom.match(/<pre id="result">([^<]*)/)?.[1],'passed');
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('selection covers portraits, selects and clears all, and is remembered',{skip:!chrome},()=>{
  const dir=mkdtempSync(join(tmpdir(),'co-picker-'));
  try{
    const mock=`Object.assign(EXPORT_FORMATS,{chat:true,char:false,png:false,jsonl:true,txt:true});`;
    const script=source.replace(/\}\)\(\);\s*$/,()=>mock+'})();');
    writeFileSync(join(dir,'fixture.js'),script);
    const pic='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"/>');
    writeFileSync(join(dir,'index.html'),`<!doctype html><meta charset="utf-8"><body>
      <pre id="result">started</pre>
      <aside>
        <a href="/character/one/chat" style="display:flex;padding:6px"><img src="${pic}" width="48" height="48" style="border-radius:50%"><span>Alice</span></a>
        <a href="/character/two/chat/s1" style="display:block">Story</a>
      </aside>
      <script>
      window.onerror=msg=>document.querySelector('#result').textContent=msg;
      window.fetch=()=>{throw Error('Unexpected network request')};
      window.requestAnimationFrame=f=>setTimeout(f,5);
      window.cancelAnimationFrame=clearTimeout;
      </script>
      <script src="fixture.js"></script>
      <script>
      (async()=>{
        const $=s=>document.querySelector(s), wait=ms=>new Promise(r=>setTimeout(r,ms));
        const check=(ok,label)=>{if(!ok)throw Error(label)};
        const pick=()=>[...document.querySelectorAll('#coMenuExport button')].find(b=>b.textContent==='Export selected chats…').click();
        const boxes=()=>[...document.querySelectorAll('.coNativeCheck')];
        const stored=k=>JSON.parse(localStorage.getItem('co-exporter-v2:'+k));
        pick();
        await wait(30);
        const [cover,corner]=boxes();
        check(cover.classList.contains('coNativeCover') && cover.offsetWidth===48 && cover.offsetHeight===48,'portrait cover '+cover.offsetWidth);
        check(!corner.classList.contains('coNativeCover'),'no picture keeps a corner box');
        check(stored('nativeSelectionOpen')===true,'open flag');
        $('#coSelectAll').click();
        await wait(30);
        check(boxes().every(b=>b.getAttribute('aria-checked')==='true'),'select all');
        check(stored('nativeSelection').whole.includes('one') && stored('nativeSelection').individual[0][0]==='two/s1','saved');
        $('#coClearAll').click();
        await wait(30);
        check(boxes().every(b=>b.getAttribute('aria-checked')==='false') && stored('nativeSelection').whole.length===0,'clear all');
        cover.click();
        await wait(30);
        $('#coNativeSelection button:last-child').click();
        check(!$('.coNativeCheck') && stored('nativeSelectionOpen')===false,'close');
        pick();
        await wait(30);
        check(boxes()[0].getAttribute('aria-checked')==='true' && boxes()[1].getAttribute('aria-checked')==='false','remembered');
        $('#result').textContent='passed';
      })().catch(e=>document.querySelector('#result').textContent=String(e));
      </script>`);
    const dom=execFileSync(chrome,['--headless','--disable-background-networking','--no-first-run','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=2400','--dump-dom','file://'+join(dir,'index.html')],{encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});
    assert.equal(dom.match(/<pre id="result">([^<]*)/)?.[1],'passed');
  }finally{rmSync(dir,{recursive:true,force:true});}
});
