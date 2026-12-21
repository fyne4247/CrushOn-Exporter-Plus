import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../CrushOn-Exporter-Plus.user.js',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end));
const exportCode=[
  section('  const PACE =','  async function trpcOnce'),
  section('  async function exportSelectedIntros','  // ---------- regular ↓ export'),
  section('  async function introductionFiles','  async function exportHTML'),
  section('  async function trpcCharacterLookup','  // ---------- DOM fallback'),
  section('  function buildIssuesReport','  function startNativeSelection'),
].join('\n');

const chat=(characterId,conversationId)=>({characterId,characterName:characterId.toUpperCase(),conversationId});

function fixture(chats,{combined=false,histories={},rateLimited=false}={}){
  let clock=100000;
  const lookups=[],requests=[],archives=[],historyReads=[];
  const formats={txt:combined,jsonl:combined,png:false};
  const fields={name:'name',personality:'personality',first_mes:'first_mes'};
  const noop=()=>{};
  const deps={
    introMode:'both', introTypes:()=>['html','md'], EXPORT_FORMATS:formats, INCLUDE_BRANCHES:false,
    SCRIPT_VERSION:'test', KEEP_REGENS:false, CARD_KEYS:fields, location:{origin:'https://mock.invalid'},
    sendFormat:()=>false, hasDownloads:()=>true, onlyPngDownload:()=>false, noFormatPicked:()=>false,
    closeMenus:noop, hidePrompt:noop, setStatus:noop, updatePrompt:noop, stResultButtons:()=>({}),
    showPrompt:(text,buttons)=>buttons.onOK?.(),
    listNativeSelection:async()=>({ok:true,chats,characters:new Set(chats.map(row=>row.characterId)).size,problems:[]}),
    ts:()=>'now', safeFilePart:value=>value,
    pick:(record,field)=>record?.[field], unwrapChar:record=>record,
    mergeChar:(previous,next)=>({...previous,...next}), currentUserId:async()=>null,
    trpc:async(proc,input)=>{
      lookups.push({proc,id:input.characterId,time:clock,paced:false});
      return {name:input.characterId,personality:'Sample',first_mes:'Hi',intro:'<p>Hello</p>'};
    },
    trpcOnce:async(proc,input,method)=>{
      requests.push({proc,id:input.characterId,time:clock,paced:true});
      assert.equal(method,'GET');
      if(proc==='character.getCharacterForNewChat' && input.characterId==='one' && rateLimited){
        rateLimited=false;
        return {ok:false,status:429,error:'rate limited',retryAfter:1};
      }
      if(proc==='character.queryRecentCharacters') return {ok:true,data:{characters:[]}};
      const data={name:input.characterId,personality:'Sample',first_mes:'Hi',description:'Short'};
      if(proc==='character.getCharacter') data.htmlIntroduction='<p>Hello</p>';
      return {ok:true,data};
    },
    Date:class extends Date { static now(){return clock;} },
    Math:Object.assign(Object.create(Math),{random:()=>0.5}),
    console:{warn:noop}, sleep:async ms=>{clock+=ms;},
    fetchConversationTree:async id=>{
      historyReads.push(id);
      return histories[id] ?? {ok:true,nodes:new Map()};
    },
    exportOptions:()=>({formats:['jsonl','txt'].filter(format=>formats[format])}),
    attachGreeting:async()=>{},
    buildChatBranchFiles:()=>({
      tree:{branches:[{}],forks:[],detached:[],missingChildren:new Set(),warnings:[],foldedRegens:0},
      ctx:{},files:[{name:'story.jsonl',data:'chat JSONL',txtName:'story.txt',txt:'chat TXT'}],
    }),
    routeEntry:(entry,format,local)=>{if(formats[format]) local.push(entry);},
    chatManifestEntries:(files,ctx,folder)=>files.map(file=>({file:folder+file.name})),
    makeZip:entries=>({entries,size:100}),
    download:(name,archive)=>archives.push({name,entries:archive.entries}),
  };
  const run=new Function(...Object.keys(deps),exportCode+'; return exportAllChats;')(...Object.values(deps));
  return {run:()=>run(null,{}),lookups,requests,archives,historyReads};
}

const readManifest=archive=>JSON.parse(archive.entries.find(entry=>entry.name.endsWith('/manifest.json')).data);

test('intro-only selection paces and retries every profile request and deduplicates characters',async()=>{
  const f=fixture([chat('one','a'),chat('one','b'),chat('two','c')],{rateLimited:true});
  assert.equal(await f.run(),true);
  assert.deepEqual(f.historyReads,[]);
  assert.deepEqual(f.lookups,[]);
  assert.equal(f.requests.length,9);
  assert.equal(f.requests[0].proc,'character.getCharacterForNewChat');
  assert.equal(f.requests[1].proc,f.requests[0].proc);
  assert.ok(f.requests[1].time-f.requests[0].time>=1000);
  assert.ok(f.requests.slice(1).every((r,i)=>r.time-f.requests[i].time>=500));
  const manifest=readManifest(f.archives[0]);
  assert.deepEqual(manifest.introductions.map(row=>row.character_id),['one','two']);
  assert.ok(manifest.introductions.every(row=>row.files.length===2));
});

test('combined export saves introductions when every history is empty or failed',async()=>{
  const f=fixture([chat('one','empty'),chat('one','failed'),chat('two','no-history')],{
    combined:true,histories:{failed:{ok:false,error:'mock history unavailable'}},
  });
  assert.equal(await f.run(),true);
  assert.deepEqual(f.historyReads,['empty','failed','no-history']);
  assert.equal(f.archives.length,1);
  const archive=f.archives[0];
  const manifest=readManifest(archive);
  assert.deepEqual(manifest.introductions.map(row=>row.character_id),['one','two']);
  assert.equal(manifest.totals.files,0);
  assert.equal(manifest.totals.chats_failed,1);
  assert.equal(manifest.chats[0].note,'empty conversation');
  assert.equal(manifest.chats[1].error,'mock history unavailable');
  assert.equal(archive.entries.filter(row=>/introduction\.(html|md)$/.test(row.name)).length,4);
  assert.equal(archive.entries.some(row=>row.name.endsWith('.jsonl')),false);
});

test('combined export keeps chat formats and only one introduction after a later chat succeeds',async()=>{
  const f=fixture([chat('one','empty'),chat('one','success')],{
    combined:true,histories:{success:{ok:true,nodes:new Map([['reply',{}]]),memory:[],complete:true,notes:[]}},
  });
  assert.equal(await f.run(),true);
  const archive=f.archives[0];
  const manifest=readManifest(archive);
  assert.equal(manifest.introductions.length,1);
  assert.deepEqual(archive.entries.map(row=>row.name.split('/').at(-1)),[
    'manifest.json','one - introduction.html','one - introduction.md','story.jsonl','story.txt',
  ]);
});
