import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';

const js=readFileSync(new URL('../CrushOn-Exporter-Plus.user.js',import.meta.url),'utf8');
const sender=js.slice(js.indexOf('  function stStamp'),js.indexOf('  // ---------- CSS'));
const jsonl=data=>data.map(row=>JSON.stringify(row)).join('\n');
function chat(text,opts={}){
  const crushon={chat_id:'story',character_id:'bot',complete:true,capture:'message_tree',leaf_message_id:text.at(-1),...opts};
  return [{chat_metadata:{crushon,exported_at:'2026-01-01T01:00:00Z'}},
    ...Array.from(text,mes=>({mes,is_user:false,is_system:false,name:'AI',extra:mes==='X'?{}:{crushon:{message_id:mes}}}))];
}
function fixture(initial={},opts={}){
  const files=new Map(Object.entries(initial)), writes=[];
  const ST={generation:0,connected:true,enabled:true};
  async function api(path,{json}){
    const custom=opts.intercept?.(path,json,files);
    if(custom!==undefined) return custom;
    switch(path){
      case '/api/characters/all': return Array(opts.cards??1).fill({name:'AI',avatar:'AI.png'});
      case '/api/characters/chats':
        if(!files.size && !json.simple) return {error:true};
        return Array.from(files,([file,data])=>({file_name:file+'.jsonl',chat_metadata:json.simple?undefined:data[0].chat_metadata}));
      case '/api/chats/export': return {result:jsonl(files.get(json.file.slice(0,-6)))};
      case '/api/chats/save':
        assert.equal(json.force,undefined);
        writes.push(json.file_name);
        files.set(json.file_name,structuredClone(json.chat));
        return {ok:true};
      default: throw Error('Unexpected '+path);
    }
  }
  const send=new Function('ST','stCall','stPersonaName','cardCrushonId','window','updatePrompt','crypto','stPreview',
    'let stSending=false;'+sender+'; return stSendEntries;')(ST,api,async()=>'User',()=>'bot',{confirm:()=>opts.approve??true},()=>{},webcrypto,!!opts.preview);
  return {files,writes,run:(...chats)=>send(chats.map(data=>({name:'story.jsonl',data:jsonl(data)})))};
}

test('new card without chat directory, repeat and append',async()=>{
  const f=fixture();
  assert.deepEqual((await f.run(chat('AB'))).out.failed,[]);
  assert.equal((await f.run(chat('AB'))).out.chatsHad,1);
  await f.run(chat('ABC'));
  assert.equal(f.files.size,1);
  assert.equal(f.writes.length,2);
});
test('append preserves renamed file, settings, books, notes and original swipes',async()=>{
  const old=chat('AB');
  Object.assign(old[0].chat_metadata,{integrity:'stable',world_info:'Book',STMemoryBooks:{id:1},note:'note'});
  old[1].swipes=['A','Alt'];
  old[2].extra.branches=['Other'];
  const f=fixture({Renamed:old});
  assert.deepEqual((await f.run(chat('ABCD'))).out.failed,[]);
  const saved=f.files.get('Renamed');
  assert.deepEqual(f.writes,['Renamed']);
  assert.deepEqual(saved.slice(1,3),old.slice(1));
  assert.deepEqual({...saved[0].chat_metadata,crushon:null},{...old[0].chat_metadata,crushon:null});
  assert.equal(saved.at(-1).mes,'D');
});
for(const tail of ['AB','ABC']) test('local continuation vs '+tail+' branches once then extends child',async()=>{
  const old=chat('ABX',{leaf_message_id:'B'});
  old[0].chat_metadata.world_info='Future';
  old[2].extra.branches=['Previous'];
  const f=fixture({Original:old});
  assert.deepEqual((await f.run(chat(tail))).out.failed,[]);
  const child=f.writes[0], data=f.files.get(child);
  assert.equal(data[0].chat_metadata.main_chat,'Original');
  assert.equal(data[0].chat_metadata.world_info,undefined);
  assert.deepEqual(f.files.get('Original')[2].extra.branches,['Previous',child]);
  assert.equal(f.files.get('Original').at(-1).mes,'X');
  assert.equal((await f.run(chat(tail))).out.chatsHad,1);
  assert.deepEqual((await f.run(chat(tail+'D'))).out.failed,[]);
  assert.deepEqual(f.writes,[child,'Original',child]);
});
test('retry repairs interrupted parent link',async()=>{
  let fail=true;
  const f=fixture({Parent:chat('ABX')},{intercept(path,json){
    if(path.endsWith('/save') && json.file_name==='Parent' && fail){fail=false;return {error:true};}
  }});
  assert.match((await f.run(chat('ABC'))).text,/could not link/);
  assert.match((await f.run(chat('ABC'))).text,/Repaired/);
  assert.equal(f.files.size,2);
});
test('retry that appends to the child also repairs the interrupted parent link',async()=>{
  let fail=true;
  const f=fixture({Parent:chat('ABX')},{intercept(path,json){
    if(path.endsWith('/save') && json.file_name==='Parent' && fail){fail=false;return {error:true};}
  }});
  assert.match((await f.run(chat('ABC'))).text,/could not link/);
  const child=f.writes[0], result=await f.run(chat('ABCD'));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Repaired/);
  assert.deepEqual(f.files.get('Parent')[2].extra.branches,[child]);
  assert.equal(f.files.get(child).at(-1).mes,'D');
});
test('append stops when the pending parent link still cannot be repaired',async()=>{
  const f=fixture({Parent:chat('ABX')},{intercept(path,json){
    if(path.endsWith('/save') && json.file_name==='Parent') return {error:true};
  }});
  await f.run(chat('ABC'));
  const child=f.writes[0], result=await f.run(chat('ABCD'));
  assert.equal(result.out.failed.length,1);
  assert.match(result.text,/refused to save Parent/);
  assert.equal(f.files.get(child).at(-1).mes,'C');
});
test('bulk links siblings sharing the same fork point',async()=>{
  const f=fixture();
  const result=await f.run(...['ABC','ABD','ABE'].map((t,i)=>chat(t,{branch_number:i+1,branch_id:'b'+i,parent_branch_id:i?'b0':null})));
  assert.deepEqual(result.out.failed,[]);
  assert.equal(f.files.size,3);
  assert.equal(f.files.get(f.writes[0])[2].extra.branches.length,2);
});
test('preview simulates writes without touching ST',async()=>{
  const f=fixture({Old:chat('AB')},{preview:true});
  const result=await f.run(chat('ABC'),chat('ABD'));
  assert.match(result.text,/PREVIEW ONLY/);
  assert.equal(result.out.changes.length,2);
  assert.deepEqual(f.writes,[]);
});
test('detected concurrent edit stops append',async()=>{
  let reads=0;
  const f=fixture({Old:chat('AB')},{intercept(path,json,files){
    if(path.endsWith('/export') && ++reads===2) files.get('Old')[1].mes='Changed';
  }});
  assert.match((await f.run(chat('ABC'))).text,/changed during sync/);
  assert.deepEqual(f.writes,[]);
});
for(const [name,opts,data,initial] of [
  ['broken inventory',{intercept:p=>p.endsWith('/chats')?{}:undefined}],
  ['damaged raw chat',{intercept:p=>p.endsWith('/export')?{result:'bad'}:undefined}],
  ['declined branch',{approve:false},chat('AD')],
  ['ambiguous character',{cards:2}],
  ['incomplete capture',{},chat('ABC',{complete:false})],
  ['missing ID',{},chat('ABX')],
  ['duplicate ID',{},chat('ABB')],
  ['possible local deletion',{},chat('ABC'),{Old:chat('AB',{leaf_message_id:'C'})}],
  ['shorter export',{},chat('A')],
  ['ambiguous chat',{},chat('ABC'),{One:chat('AB'),Two:chat('AB')}],
]){
  test(name+' makes no writes',async()=>{
    const f=fixture(initial??{Old:chat('AB')},opts);
    assert.equal((await f.run(data??chat('ABC'))).out.failed.length,1);
    assert.deepEqual(f.writes,[]);
  });
}

test('a changed active reply with the same ID forks before that reply',async()=>{
  const old=chat('ABC');
  old[2].mes='Edited locally';
  const f=fixture({Old:old});
  await f.run(chat('ABC'));
  assert.deepEqual(f.files.get('Old')[1].extra.branches,[f.writes[0]]);
  assert.equal(f.files.get('Old')[2].mes,'Edited locally');
});
test('separate conversation with a colliding timestamp keeps both files',async()=>{
  const f=fixture();
  await f.run(chat('ABC'),chat('ABC',{chat_id:'different'}));
  assert.equal(f.files.size,2);
  assert.ok(!f.writes[1].includes('Branch'));
});
test('failed save verification is reported',async()=>{
  const f=fixture({}, {intercept(path,json,files){
    if(path.endsWith('/export')) return {result:jsonl([...files.values()][0].slice(0,-1))};
  }});
  assert.match((await f.run(chat('ABC'))).text,/Could not verify/);
});

const fetchBody=js.slice(js.indexOf('  async function fetchConversationTree'),js.indexOf('  function treeRole'));
function capture(pages){
  return new Function('TREE_MAX_PAGES','TREE_PROC','trpcCall',fetchBody+';return fetchConversationTree("story")')(
    3,'test', async()=>({ok:true,data:pages.shift()}));
}
test('an overlapping page with more history outstanding is incomplete',async()=>{
  const page={mapping:{A:{id:'A'}},hasHistory:true,pager:{offset:2}};
  const result=await capture([page,page]);
  assert.equal(result.complete,false);
  assert.equal(result.stoppedEarly,true);
});
test('attached history repeated across pages is included once',async()=>{
  const memoryMessages=[{id:'older',content:'Intro'}];
  const result=await capture([{mapping:{A:{id:'A'}},hasHistory:true,pager:{offset:2},memoryMessages},
    {mapping:{B:{id:'B'}},hasHistory:false,memoryMessages}]);
  assert.equal(result.complete,true);
  assert.deepEqual(result.memory,memoryMessages);
});
test('ZIP accepts distinct names and rejects duplicates',()=>{
  const zip=js.slice(js.indexOf('  function makeZip'),js.indexOf('  // ---------- Export all branches'));
  const crc=js.slice(js.indexOf('  const CRC_TABLE'),js.indexOf('  function be32'));
  const pack=new Function(crc+zip+';return makeZip')();
  const file={name:'alpha.txt',data:'a'};
  assert.equal(pack([file,{name:'beta.txt',data:'b'}]).type,'application/zip');
  assert.throws(()=>pack([file,file]),/Duplicate ZIP/);
});

test('a shared character greeting without an ID can precede a verified message',async()=>{
  const greeting={mes:'Hello',name:'AI',is_user:false,extra:{crushon:{message_id:null,source:'character_greeting'}}};
  const old=chat('AB'), incoming=chat('ABC');
  for(const data of [old,incoming]) data.splice(1,0,greeting);
  const f=fixture({Renamed:old});
  assert.deepEqual((await f.run(incoming)).out.failed,[]);
  assert.deepEqual(f.writes,['Renamed']);
  assert.deepEqual(f.files.get('Renamed')[1],greeting);
});

test('shared character-wide memory alone cannot identify a branch point',async()=>{
  const old=chat('AB'), incoming=chat('AC');
  for(const data of [old,incoming]) data[1].extra.crushon.memory=true;
  const f=fixture({Old:old});
  assert.match((await f.run(incoming)).text,/No verified common message/);
  assert.deepEqual(f.writes,[]);
});

test('userscript and manual install copy match',()=>{
  assert.equal(js,readFileSync(new URL('../CrushOn-Exporter-Plus.user.md',import.meta.url),'utf8'));
});
