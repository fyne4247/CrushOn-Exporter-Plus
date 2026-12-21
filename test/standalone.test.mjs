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
  // opts.newCard: ST has no card yet; /api/characters/import adds it without a chats folder, as ST does.
  let imported=false, dir=!opts.newCard;
  const ST={generation:0,connected:true,enabled:true};
  async function api(path,{json}){
    const custom=opts.intercept?.(path,json,files);
    if(custom!==undefined) return custom;
    switch(path){
      case '/api/characters/all': return opts.newCard && !imported ? [] : Array(opts.cards??1).fill({name:'AI',avatar:'AI.png'});
      case '/api/characters/import': imported=true; return {file_name:'AI'};
      case '/api/characters/chats':
        if(opts.legacy && !json.simple) return [...Array.from(files,([file,data])=>({file_name:file+'.jsonl',chat_metadata:data[0].chat_metadata})),
          ...opts.legacy.map(([file,url])=>({file_name:file+'.jsonl',chat_metadata:{imported_from:'crushon.ai',source_url:url}}))];
        if(opts.legacy) return [...files.keys(),...opts.legacy.map(([file])=>file)].map(file=>({file_name:file+'.jsonl'}));
        // Like ST: {error:true} when the character has no chats folder, checked before `simple`.
        if(!dir) return {error:true};
        return Array.from(files,([file,data])=>({file_name:file+'.jsonl',chat_metadata:json.simple?undefined:data[0].chat_metadata}));
      case '/api/chats/export': return {result:jsonl(files.get(json.file.slice(0,-6)))};
      case '/api/chats/save':
        assert.equal(json.force,undefined);
        writes.push(json.file_name);
        dir=true;
        files.set(json.file_name,structuredClone(json.chat));
        return {ok:true};
      default: throw Error('Unexpected '+path);
    }
  }
  // opts.partial: every card is partial; opts.choice: the answer to the partial-card question.
  const asks=[];
  const {send,excerpts,pending}=new Function('ST','stCall','stPersonaName','cardCrushonId','pngCardCrushonId','pngCardPartial','stAsk','isContinueText','window','updatePrompt','crypto',
    'let stSending=false,lastPreviewExcerpts=null,stPending=null;'+sender+'; return {send:stSendEntries,excerpts:()=>lastPreviewExcerpts,pending:()=>stPending};')(
    ST,api,async()=>'User',()=>'bot',()=>'bot',()=>!!opts.partial,async msg=>{asks.push(msg);return opts.choice??'ok';},t=>t.trim().toLowerCase()==='continue',
    {confirm:()=>opts.approve??true},()=>{},webcrypto);
  const items=chats=>chats.map(data=>({name:'story.jsonl',data:jsonl(data)}));
  return {files,writes,excerpts,pending,asks,ST,send:(list,preview=opts.preview)=>send(list,preview),run:(...chats)=>send(items(chats),opts.preview),
    withCard:(...chats)=>send([{name:'AI.png',data:new Uint8Array([1])},...items(chats)],opts.preview)};
}

test('new card without chat directory, repeat and append',async()=>{
  const f=fixture({},{newCard:true});
  const first=await f.withCard(chat('AB'));
  assert.deepEqual(first.out.failed,[]);
  assert.equal(first.out.cards,1);
  assert.equal(f.files.size,1);
  assert.equal((await f.run(chat('AB'))).out.chatsHad,1);
  await f.run(chat('ABC'));
  assert.equal(f.files.size,1);
  assert.equal(f.writes.length,2);
});
test('chat listing error for a card not imported in this send makes no writes',async()=>{
  const f=fixture({},{intercept:p=>p.endsWith('/chats')?{error:true}:undefined});
  assert.match((await f.run(chat('AB'))).text,/Cannot list ST chat files/);
  assert.deepEqual(f.writes,[]);
});
test('missing chats folder is only accepted until the first chat for a new card is saved',async()=>{
  const f=fixture({},{newCard:true,intercept:p=>p.endsWith('/chats')?{error:true}:undefined});
  const result=await f.withCard(chat('AB'),chat('AB',{chat_id:'other'}));
  assert.equal(result.out.changes.length,1);
  assert.equal(result.out.failed.length,1);
  assert.match(result.text,/Cannot list ST chat files/);
  assert.equal(f.writes.length,1);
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
  assert.equal(data[0].chat_metadata.crushon.sync_parent.linked,true);
  assert.equal((await f.run(chat(tail))).out.chatsHad,1);
  assert.deepEqual((await f.run(chat(tail+'D'))).out.failed,[]);
  assert.deepEqual(f.writes,[child,'Original',child,child]);
});
test('retry repairs interrupted parent link',async()=>{
  let fail=true;
  const f=fixture({Parent:chat('ABX')},{intercept(path,json){
    if(path.endsWith('/save') && json.file_name==='Parent' && fail){fail=false;return {error:true};}
  }});
  assert.match((await f.run(chat('ABC'))).text,/could not link/);
  assert.equal(f.files.get(f.writes[0])[0].chat_metadata.crushon.sync_parent.linked,undefined);
  assert.match((await f.run(chat('ABC'))).text,/Repaired/);
  assert.equal(f.files.size,2);
  assert.equal(f.files.get(f.writes[0])[0].chat_metadata.crushon.sync_parent.linked,true);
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
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,true);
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
for(const [change,edit] of [
  ['renamed',files=>{files.set('Renamed',files.get('Parent'));files.delete('Parent');}],
  ['deleted',files=>files.delete('Parent')],
  ['shortened before the fork point',files=>files.get('Parent').splice(1,1)],
]) test('finished branch link survives the parent being '+change,async()=>{
  const f=fixture({Parent:chat('ABX')});
  assert.match((await f.run(chat('ABC'))).text,/Branched/);
  const child=f.writes[0];
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,true);
  edit(f.files);
  const same=await f.run(chat('ABC'));
  assert.deepEqual([same.out.failed,same.out.warnings,same.out.chatsHad],[[],[],1]);
  const result=await f.run(chat('ABCD'));
  assert.deepEqual([result.out.failed,result.out.warnings],[[],[]]);
  assert.equal(f.files.get(child).at(-1).mes,'D');
  assert.deepEqual(f.writes,[child,'Parent',child,child]);
});
for(const [change,edit] of [
  ['renamed',files=>{files.set('Renamed',files.get('Parent'));files.delete('Parent');}],
  ['deleted',files=>files.delete('Parent')],
  ['shortened before the fork point',files=>files.get('Parent').splice(1,1)],
]) test('pending branch link with the parent '+change+' warns, writes no link and still appends',async()=>{
  const f=fixture({Parent:chat('ABX')});
  await f.run(chat('ABC'));
  const child=f.writes[0], marker=f.files.get(child)[0].chat_metadata.crushon.sync_parent;
  // A branch whose finished link was never recorded, as saved by earlier builds.
  delete marker.linked;
  edit(f.files);
  const parents=JSON.stringify([...f.files].filter(([file])=>file!==child));
  const same=await f.run(chat('ABC'));
  assert.deepEqual([same.out.failed,same.out.chatsHad],[[],1]);
  assert.match(same.text,/1 warning\(s\):\n– Could not link .* from its original chat Parent/);
  const result=await f.run(chat('ABCD'));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.out.warnings[0],/Could not link .*New messages were still appended/);
  assert.equal(f.files.get(child).at(-1).mes,'D');
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,undefined);
  assert.equal(JSON.stringify([...f.files].filter(([file])=>file!==child)),parents);
  assert.deepEqual(f.writes.slice(3),[child]);
});
test('pending branch link already present in the parent is not added twice',async()=>{
  const f=fixture({Parent:chat('ABX')});
  await f.run(chat('ABC'));
  const child=f.writes[0];
  delete f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked;
  const result=await f.run(chat('ABCD'));
  assert.deepEqual([result.out.failed,result.out.warnings],[[],[]]);
  assert.doesNotMatch(result.text,/Repaired/);
  assert.deepEqual(f.files.get('Parent')[2].extra.branches,[child]);
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,true);
});
test('retry records the finished link when the parent already links the branch',async()=>{
  let childSaves=0;
  const f=fixture({Parent:chat('ABX')},{intercept(path,json){
    if(path.endsWith('/save') && json.file_name!=='Parent' && ++childSaves===2) return {error:true};
  }});
  assert.match((await f.run(chat('ABC'))).text,/could not record the finished link/);
  const child=f.writes[0];
  assert.deepEqual(f.files.get('Parent')[2].extra.branches,[child]);
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,undefined);
  const retry=await f.run(chat('ABC'));
  assert.deepEqual([retry.out.failed,retry.out.warnings],[[],[]]);
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,true);
  assert.deepEqual(f.files.get('Parent')[2].extra.branches,[child]);
  f.files.set('Renamed',f.files.get('Parent'));f.files.delete('Parent');
  const after=await f.run(chat('ABC'));
  assert.deepEqual([after.out.failed,after.out.warnings,after.out.chatsHad],[[],[],1]);
  assert.deepEqual(f.writes,[child,'Parent',child]);
});
test('bulk links siblings sharing the same fork point',async()=>{
  const f=fixture();
  const result=await f.run(...['ABC','ABD','ABE'].map((t,i)=>chat(t,{branch_number:i+1,branch_id:'b'+i,parent_branch_id:i?'b0':null})));
  assert.deepEqual(result.out.failed,[]);
  assert.equal(f.files.size,3);
  assert.equal(f.files.get(f.writes[0])[2].extra.branches.length,2);
});
test('hidden first message on branch four still matches beyond the 110-message split',async()=>{
  const prefix=Array.from({length:110},(_,i)=>String.fromCharCode(0x400+i)).join('');
  function branch(tail){
    const data=chat(prefix+tail,{branch_id:'branch-04',parent_branch_id:'branch-01',branch_number:4});
    data[1].extra.crushon.role=2;
    if(data[112]) data[112].is_user=true;
    return data;
  }
  const old=branch('D');
  old[1].is_system=true;
  old[1].extra.crushon.role='2';
  const initial={Parent:branch('A'),Second:branch('B'),Third:branch('C'),Fourth:old};
  const parent=branch('A');
  Object.assign(parent[0].chat_metadata.crushon,{branch_id:'branch-01',parent_branch_id:null,branch_number:1});
  const incoming=branch('DEF');
  const preview=fixture(initial,{preview:true});
  assert.match((await preview.run(parent,incoming)).text,/Appended 2 messages to Fourth/);
  assert.deepEqual(preview.writes,[]);
  const live=fixture(initial);
  assert.deepEqual((await live.run(parent,incoming)).out.failed,[]);
  assert.deepEqual(live.writes,['Fourth']);
  assert.deepEqual(live.files.get('Fourth').slice(1,112),old.slice(1));
  assert.equal((await live.run(incoming)).out.chatsHad,1);
});
test('visibility cannot mask a changed speaker, source role, missing role or edited text',async()=>{
  for(const [edit,reason] of [
    [r=>r.is_user=true,/different speakers/],
    [r=>r.extra.crushon.role=3,/different CrushOn roles/],
    [r=>delete r.extra.crushon.role,/cannot verify/],
    [r=>r.mes='Edited',/different message text/],
  ]){
    const old=chat('AB'), next=chat('ABC');
    old[1].is_system=true;
    old[1].extra.crushon.role=next[1].extra.crushon.role=2;
    edit(old[1]);
    const f=fixture({Original:old});
    assert.match((await f.run(next)).text,reason);
    assert.deepEqual(f.writes,[]);
  }
});
test('an extended fourth branch beats a tied parent; other links are metadata only',async()=>{
  const initial={Parent:chat('ABC')};
  const incoming=[chat('ABC',{branch_id:'b1'})];
  for(const [i,path] of ['ABD','ABE','AB'].entries()){
    const file='Branch #'+(i+2);
    const marker={file:'Parent',index:2,id:'B',child:file};
    initial[file]=chat(path,{sync_parent:marker,sync_count:path.length,sync_last_id:path.at(-1)});
    initial[file][0].chat_metadata.integrity=file;
    (initial.Parent[2].extra.branches??=[]).push(file);
    incoming.push(chat(i===2?'ABFG':path,{branch_id:'b'+(i+2),parent_branch_id:'b1',branch_number:i+2}));
  }
  const preview=fixture(initial,{preview:true});
  const result=await preview.run(...incoming);
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Appended 2 messages to Branch #4/);
  assert.doesNotMatch(result.text,/Branched /);
  assert.deepEqual(preview.writes,[]);
  const live=fixture(initial);
  assert.deepEqual((await live.run(...incoming)).out.failed,[]);
  assert.deepEqual(live.writes,['Branch #2','Branch #3','Branch #4']);
  assert.deepEqual(live.files.get('Branch #4').slice(-2).map(r=>r.mes),['F','G']);
  assert.equal((await live.run(...incoming)).out.chatsHad,4);
});
test('an already matched endpoint stays intact when another sibling arrives',async()=>{
  const child=chat('AB',{sync_parent:{linked:true}});
  const f=fixture({Parent:chat('ABC'),Child:child},{preview:true});
  const result=await f.run(chat('ABC',{branch_id:'b1'}),chat('AB',{branch_id:'b2'}),
    chat('ABD',{branch_id:'b3',parent_branch_id:'b1'}));
  assert.match(result.text,/Branched Parent/);
  assert.match(result.text,/Comparison for b3:/);
  assert.match(result.text,/Parent: 2 shared, different message IDs \(selected\)/);
  assert.match(result.text,/Child: 2 shared, ST ended/);
  assert.deepEqual(f.writes,[]);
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

function withGreeting(data,mes){
  data.splice(1,0,{mes,is_user:false,extra:{crushon:{source:'character_greeting',message_id:null}}});
  return data;
}
test('persona sync and changed card greeting: append a turn to five branches across two chats',async()=>{
  const files={}, incoming=[];
  for(const id of 'BCDEF'){
    const opts={chat_id:id==='B'?'other':'story'};
    const old=withGreeting(chat('A'+id,opts),'Hello, previous persona');
    old[0].user_name='unused';
    old[0].chat_metadata.crushon.sync_count=3;
    Object.assign(old[2],{is_user:true,name:'New persona',force_avatar:'avatar.png'});
    files[id]=old;
    const next=withGreeting(chat('A'+id+'GH',opts),'Hello, {{user}}');
    next[2].is_user=next[4].is_user=true;
    incoming.push(next);
  }
  const f=fixture(files);
  assert.deepEqual((await f.run(...incoming)).out.failed,[]);
  assert.deepEqual(f.writes,Object.keys(files));
  for(const [id,data] of f.files){
    assert.deepEqual(data.slice(1,4),files[id].slice(1));
    assert.deepEqual(data.slice(4).map(r=>r.mes),['G','H']);
  }
  assert.equal((await f.run(...incoming)).out.chatsHad,5);
});
for(const oldGreeting of [true,false]) test('different greeting offsets preserve counts and fork links: '+oldGreeting,async()=>{
  const old=chat('AB',{sync_count:oldGreeting?3:2});
  if(oldGreeting) withGreeting(old,'Old');
  const next=text=>oldGreeting?chat(text):withGreeting(chat(text),'New');
  const f=fixture({Parent:old});
  assert.deepEqual((await f.run(next('ABC'),next('ABCD'))).out.failed,[]);
  const parent=f.files.get('Parent');
  assert.equal(parent[0].chat_metadata.crushon.sync_count,parent.length-1);
  assert.deepEqual(parent.slice(-2).map(r=>r.mes),['C','D']);
  assert.deepEqual((await f.run(next('ABE'))).out.failed,[]);
  const child=f.writes[2];
  assert.deepEqual(f.files.get('Parent')[oldGreeting?3:2].extra.branches,[child]);
  assert.equal(f.files.get(child)[0].chat_metadata.crushon.sync_parent.linked,true);
});
test('allow an exact previous persona expansion but not edits to an identified greeting',async()=>{
  const old=chat('AB'), next=chat('ABC');
  old[0].user_name='Dana';
  old[1].mes='AI welcomes Dana';
  next[1].mes='{{char}} welcomes {{user}}';
  const f=fixture({Original:old});
  assert.deepEqual((await f.run(next)).out.failed,[]);
  assert.equal(f.files.get('Original')[1].mes,old[1].mes);
  old[1].mes='AI welcomes Dana with edits';
  const edited=fixture({Original:old});
  const result=await edited.run(next);
  assert.match(result.text,/different message text at conversation row 1/);
  assert.doesNotMatch(result.text,/Dana/);
  assert.deepEqual(edited.writes,[]);
});
test('infer a lost persona only at source slots, preserving old text and expanding new swipes',async()=>{
  const old=chat('AB'), next=chat('ABC');
  old[0].user_name='unused';
  old[1].mes='AI: Welcome, Alex Lee! Hello Alex Lee.';
  next[1].mes='{{char}}: Welcome, {{ User }}! Hello {{user}}.';
  next[3].mes='Bye {{user}}';
  next[3].swipes=['Bye {{user}}','See you {{user}}'];
  const opts={preview:true}, f=fixture({Original:old},opts);
  assert.match((await f.run(next)).text,/1 matched via \{\{user\}\}/);
  assert.deepEqual(f.excerpts(),[]);
  assert.deepEqual(f.writes,[]);
  opts.preview=false;
  assert.match((await f.run(next)).text,/Appended 1/);
  const saved=f.files.get('Original');
  assert.equal(saved[1].mes,old[1].mes);
  assert.equal(saved[3].mes,'Bye User');
  assert.deepEqual(saved[3].swipes,['Bye User','See you User']);
  assert.equal(next[3].mes,'Bye {{user}}');
});
test('preview explains text differences without leaking excerpts into the report',async()=>{
  const old=chat('AB'), next=chat('ABC');
  old[1].mes='Hello Dana, bye Jess!';
  next[1].mes='Hello {{user}}, bye {{user}}!';
  const f=fixture({Original:old},{preview:true});
  const result=await f.run(next);
  assert.match(result.text,/first difference at 7/);
  assert.match(result.text,/source contains \{\{user\}\}/);
  assert.doesNotMatch(JSON.stringify(result),/Dana|Jess/);
  assert.match(f.excerpts()[0],/Dana/);
  assert.deepEqual(f.writes,[]);
});
test('a synthetic greeting never substitutes for a matching message ID',async()=>{
  const f=fixture({Original:withGreeting(chat('AB'),'Hello')});
  assert.match((await f.run(withGreeting(chat('CD'),'Hello'))).text,/different message IDs/);
  assert.deepEqual(f.writes,[]);
});

test('shared character-wide memory alone cannot identify a branch point',async()=>{
  const old=chat('AB'), incoming=chat('AC');
  for(const data of [old,incoming]) data[1].extra.crushon.memory=true;
  const f=fixture({Old:old});
  assert.match((await f.run(incoming)).text,/No verified common message/);
  assert.deepEqual(f.writes,[]);
});

test('a preview can be sent afterwards from the same files, once',async()=>{
  const f=fixture({Old:chat('AB')},{preview:true});
  const preview=await f.run(chat('ABCD'));
  assert.deepEqual(f.writes,[]);
  assert.equal(preview.out.pending,true);
  assert.match(preview.text,/Send these to ST now/);
  const saved=f.pending();
  assert.ok(saved);
  const sent=await f.send(saved.items,false);
  assert.deepEqual(sent.out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
  assert.equal(f.files.get('Old').at(-1).mes,'D');
  assert.equal(f.pending(),null);
  assert.equal(sent.out.pending,undefined);
});
test('a preview that loses the ST connection keeps nothing to send',async()=>{
  const f=fixture({Old:chat('AB')},{preview:true,intercept:p=>{ if(p.endsWith('/chats')) f.ST.connected=false; }});
  const preview=await f.run(chat('ABC'));
  assert.equal(f.pending(),null);
  assert.equal(preview.out.pending,undefined);
  assert.doesNotMatch(preview.text,/Send these to ST now/);
});
test('a new preview or send replaces the waiting preview',async()=>{
  const opts={preview:true}, f=fixture({Old:chat('AB')},opts);
  await f.run(chat('ABC'));
  const first=f.pending();
  await f.run(chat('ABCD'));
  assert.notEqual(f.pending(),first);
  opts.preview=false;
  await f.run(chat('ABCD'));
  assert.equal(f.pending(),null);
});
test('preview lists partial cards without asking',async()=>{
  const f=fixture({},{newCard:true,partial:true,preview:true});
  const result=await f.withCard(chat('AB'));
  assert.deepEqual(f.asks,[]);
  assert.match(result.text,/1 partial card .*would be added: AI\. The real send asks/);
  assert.equal(result.out.cards,1);
});
test('partial card: send anyway imports it',async()=>{
  const f=fixture({},{newCard:true,partial:true,choice:'ok'});
  const result=await f.withCard(chat('AB'));
  assert.equal(f.asks.length,1);
  assert.match(f.asks[0],/creator hid the definition[\s\S]*• AI/);
  assert.equal(result.out.cards,1);
  assert.deepEqual(result.out.failed,[]);
  assert.equal(f.files.size,1);
});
test('partial card: skip leaves the card and reports its chats',async()=>{
  const f=fixture({},{newCard:true,partial:true,choice:'extra'});
  const result=await f.withCard(chat('AB'));
  assert.equal(result.out.cards,0);
  assert.match(result.text,/AI\.png \(partial card, skipped\)/);
  assert.match(result.text,/No matching ST card/);
  assert.deepEqual(f.writes,[]);
});
test('partial card: cancel changes nothing and keeps the preview waiting',async()=>{
  const opts={newCard:true,partial:true,preview:true,choice:'cancel'}, f=fixture({},opts);
  await f.withCard(chat('AB'));
  const saved=f.pending();
  const result=await f.send(saved.items,false);
  assert.equal(result.out.cancelled,true);
  assert.match(result.text,/^Send cancelled\. Nothing was changed in ST\./);
  assert.deepEqual(f.writes,[]);
  assert.equal(result.out.cards,0);
  assert.equal(f.pending(),saved);
});
test('partial card already in ST is not asked about',async()=>{
  const f=fixture({},{partial:true,choice:'cancel'});
  const result=await f.withCard(chat('AB'));
  assert.deepEqual(f.asks,[]);
  assert.equal(result.out.cardsHad,1);
});
test('partial marker survives the PNG round trip',()=>{
  const start=js.indexOf('  function cardCrushonId'), end=js.indexOf('  function embedCharaChunk');
  const {partial,id}=new Function('PNG_SIG',js.slice(start,end)+'; return {partial:pngCardPartial,id:pngCardCrushonId};')([137,80,78,71,13,10,26,10]);
  const png=card=>{
    const text=new TextEncoder().encode('chara\0'+Buffer.from(JSON.stringify(card)).toString('base64'));
    const out=new Uint8Array(8+12+text.length);
    out.set([137,80,78,71,13,10,26,10]);
    new DataView(out.buffer).setUint32(8,text.length);
    out.set([0x74,0x45,0x58,0x74],12);
    out.set(text,16);
    return out;
  };
  const crushon={id:'0f0f0f0f-1111-2222-3333-444444444444'};
  assert.equal(partial(png({data:{extensions:{crushon:{...crushon,definition_hidden:true}}}})),true);
  assert.equal(partial(png({data:{extensions:{crushon}}})),false);
  assert.equal(id(png({data:{extensions:{crushon}}})),crushon.id);
  assert.equal(partial(new Uint8Array([1])),false);
  assert.ok(js.includes('data.extensions.crushon.definition_hidden = true;'));
});
test('blank lines around a message and CRLF are not edits',async()=>{
  const incoming=chat('ABC');
  incoming[1].mes='\n\nA';
  incoming[2].mes='B\r\n';
  const f=fixture({Old:chat('AB')});
  const result=await f.run(incoming);
  assert.deepEqual(result.out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
  assert.equal(f.files.get('Old')[1].mes,'A');
  assert.equal(f.files.get('Old').at(-1).mes,'C');
});
test('a line break inside a message is still a difference',async()=>{
  const incoming=chat('ABC');
  incoming[1].mes='A\nA';
  const old=chat('AB'); old[1].mes='AA';
  const f=fixture({Old:old},{preview:true});
  assert.match((await f.run(incoming)).text,/different message text/);
});
const withContinue=(text,skip)=>{
  const data=chat(text,{skip_continue:skip});
  data.forEach(r=>{ if(r.mes==='K'){ r.mes='continue'; r.is_user=true; } });
  return data;
};
test('mixed Skip "continue" settings are fine when the chat has no "continue" messages',async()=>{
  const f=fixture({Old:chat('AB',{skip_continue:false})});
  const result=await f.run(chat('ABC',{skip_continue:true}));
  assert.deepEqual(result.out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
});
test('mixed Skip "continue" settings name the setting when "continue" messages exist',async()=>{
  const f=fixture({Old:withContinue('AKB',false)});
  const result=await f.run(chat('ABC',{skip_continue:true}));
  assert.equal(result.out.failed.length,1);
  assert.match(result.text,/Skip "continue" messages OFF; this export has it ON[\s\S]*to OFF and retry/);
  assert.deepEqual(f.writes,[]);
});
test('a branch whose own path is whole syncs even when the tree has a gap',async()=>{
  const f=fixture({Old:chat('AB',{complete:false,path_complete:true})});
  const result=await f.run(chat('ABC',{complete:false,path_complete:true}));
  assert.deepEqual(result.out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
  const orphan=await f.run(chat('Z',{chat_id:'other',complete:false,path_complete:false,incomplete_ancestry:true}));
  assert.match(orphan.text,/did not return the start of this chat/);
});
test('tied ST chats that each continued past CrushOn branch from the first',async()=>{
  const f=fixture({One:chat('ABX',{leaf_message_id:'B'}),Two:chat('ABX',{leaf_message_id:'B'})});
  const result=await f.run(chat('AB'));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Branched (One|Two) after message 2/);
});
test('tied ST chats that differ in CrushOn messages are still ambiguous',async()=>{
  const a=chat('ABC'), b=chat('ABD');
  const f=fixture({One:a,Two:b});
  assert.match((await f.run(chat('ABE'))).text,/Multiple equally close chats/);
});
const ownUrl='https://crushon.ai/character/bot/chat/0f0f0f0f-1111-2222-3333-444444444444';
test('an older export of a different chat no longer blocks the character',async()=>{
  const f=fixture({},{legacy:[['Legacy',ownUrl.replace('0f0f0f0f','1e1e1e1e')]]});
  const result=await f.run(chat('AB',{chat_id:'0f0f0f0f-1111-2222-3333-444444444444'}));
  assert.deepEqual(result.out.failed,[]);
  assert.deepEqual(f.asks,[]);
  assert.match(result.text,/Created/);
});
for(const [label,url] of [['the same chat',ownUrl],['an unknown chat','https://crushon.ai/character/bot/chat?from=x']]){
  test('an older export of '+label+' asks once before creating copies',async()=>{
    const f=fixture({},{legacy:[['Legacy',url]],choice:'cancel'});
    const id='0f0f0f0f-1111-2222-3333-444444444444';
    const result=await f.run(chat('AB',{chat_id:id}),chat('CD',{chat_id:id,branch_id:'b2',branch_number:2}));
    assert.equal(f.asks.length,1);
    assert.match(f.asks[0],/older exports without message IDs[\s\S]*Legacy/);
    assert.equal(result.out.failed.length,2);
    assert.match(result.text,/Not created: .*Legacy/);
    assert.deepEqual(f.writes,[]);
    const yes=fixture({},{legacy:[['Legacy',url]],choice:'ok'});
    assert.match((await yes.run(chat('AB',{chat_id:id}))).text,/Created/);
    const preview=fixture({},{legacy:[['Legacy',url]],preview:true});
    const shown=await preview.run(chat('AB',{chat_id:id}));
    assert.deepEqual(preview.asks,[]);
    assert.match(shown.text,/Created[\s\S]*may already be in ST as an older export/);
  });
}
test('preview shows chats for a card it would add as created',async()=>{
  const f=fixture({},{newCard:true,preview:true});
  const result=await f.withCard(chat('AB'));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Created AI - /);
  assert.deepEqual(f.writes,[]);
});
test('userscript and manual install copy match',()=>{
  assert.equal(js,readFileSync(new URL('../CrushOn-Exporter-Plus.user.md',import.meta.url),'utf8'));
});

// Messages that record their CrushOn parents, as real exports do. Capped
// captures start at a message whose parent CrushOn did not return.
function linked(text,opts={},parent=null){
  const data=chat(text,opts);
  data.slice(1).forEach((r,i)=>{ r.extra.crushon.parent_message_id=i ? text[i-1] : parent; });
  return data;
}
const capped={complete:false,path_complete:false,stopped_early:true,incomplete_ancestry:true,truncated_tail:false};
test('ST copies saved before path_complete existed match when their own path is whole',async()=>{
  const f=fixture({Old:chat('AB',{complete:false,incomplete_ancestry:false,stopped_early:false,truncated_tail:false})});
  const result=await f.run(chat('ABC',{complete:false,path_complete:true}));
  assert.deepEqual(result.out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
  const g=fixture({Old:chat('AB',{complete:false,incomplete_ancestry:false,stopped_early:true})});
  assert.match((await g.run(chat('ABC',{complete:false,path_complete:true}))).text,/Different capture settings or incomplete history/);
});
test('a capped capture continues an ST copy that holds its start',async()=>{
  const f=fixture({Old:linked('ABCD',{complete:false,path_complete:true})});
  const result=await f.run(linked('CDEF',capped,'B'));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/first 2 messages come from ST's Old/);
  assert.match(result.text,/Appended 2 messages to Old/);
  assert.deepEqual(f.files.get('Old').slice(1).map(r=>r.mes).join(''),'ABCDEF');
  assert.equal((await f.run(linked('CDEF',capped,'B'))).out.chatsHad,1);
});
test('a capped capture that left ST behind branches with the ST start',async()=>{
  const old=linked('ABCY',{complete:false,path_complete:true});
  old[3].extra.branches=['Kept'];
  const f=fixture({Old:old});
  const result=await f.run(linked('DE',capped,'C'));
  assert.deepEqual(result.out.failed,[]);
  const child=f.files.get(f.writes[0]);
  assert.equal(child.slice(1).map(r=>r.mes).join(''),'ABCDE');
  assert.equal(child[3].extra.branches,undefined);
  assert.equal(child[0].chat_metadata.crushon.history_from_st.file,'Old');
  // Saved with the ST start, the branch is whole for later syncs.
  assert.deepEqual((await f.run(linked('DEF',capped,'C'))).out.failed,[]);
  assert.equal(f.files.get(f.writes[0]).at(-1).mes,'F');
});
test('a capped capture with no ST copy holding its start is not sent',async()=>{
  const f=fixture({Old:linked('AB',{complete:false,path_complete:true})});
  const result=await f.run(linked('DE',capped,'C'));
  assert.match(result.text,/did not return the start of this chat/);
  assert.deepEqual(f.writes,[]);
  const preview=fixture({Old:linked('ABCD',{complete:false,path_complete:true})},{preview:true});
  const shown=await preview.run(linked('CDEF',capped,'B'));
  assert.match(shown.text,/first 2 messages come from ST's Old/);
  assert.deepEqual(preview.writes,[]);
});
test('an incomplete older ST copy is left alone when a whole copy can be matched',async()=>{
  const f=fixture({Whole:linked('AB',{complete:false,path_complete:true}),Cut:linked('BY',capped,'A')});
  const result=await f.run(linked('ABC',{complete:false,path_complete:true}));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Left Cut alone/);
  assert.deepEqual(f.writes,['Whole']);
  const only=fixture({Cut:linked('BY',capped,'A')});
  assert.match((await only.run(linked('ABC',{complete:false,path_complete:true}))).text,/incomplete history in Cut/);
  assert.deepEqual(only.writes,[]);
});
test('an orphan already in ST as the same orphan is unchanged',async()=>{
  const f=fixture({Orphan:linked('Z',capped,'gone')});
  const result=await f.run(linked('Z',capped,'gone'));
  assert.deepEqual(result.out.failed,[]);
  assert.equal(result.out.chatsHad,1);
});
test('ST showing another swipe of the same message is not a difference',async()=>{
  const old=chat('AB');
  old[2]={...old[2],mes:'B2',swipes:['B','B2'],swipe_id:1};
  const f=fixture({Old:old});
  assert.equal((await f.run(chat('AB'))).out.chatsHad,1);
  assert.deepEqual((await f.run(chat('ABC'))).out.failed,[]);
  assert.deepEqual(f.writes,['Old']);
  assert.equal(f.files.get('Old')[2].mes,'B2');
  const g=fixture({Old:chat('AB').map((r,i)=>i===2?{...r,mes:'B2',swipes:['B2','B3']}:r)});
  assert.match((await g.run(chat('AB'))).text,/Branched Old/);
});
test('a card can take the chats of other CrushOn characters through merged_ids',async()=>{
  const card={name:'AI',avatar:'AI.png',data:{extensions:{crushon:{id:'bot',merged_ids:['Other-ID']}}}};
  const f=fixture({},{intercept:p=>p==='/api/characters/all'?[card]:undefined});
  const result=await f.run(chat('AB',{character_id:'other-id',chat_id:'second'}));
  assert.deepEqual(result.out.failed,[]);
  assert.match(result.text,/Created/);
  const plain=fixture({});
  assert.match((await plain.run(chat('AB',{character_id:'other-id',chat_id:'second'}))).text,/No matching ST card/);
});
test('history a new chat was started from takes its dates from the ST chat that holds it and links to it',async()=>{
  const original=chat('ABC');
  original.slice(1).forEach((row,i)=>{row.send_date='2026-01-01T00:00:0'+i+'Z';});
  const incoming=chat('ABYZ',{chat_id:'second'});
  incoming.slice(1).forEach((row,i)=>{
    if(i<2){row.send_date='';row.extra.crushon.memory=true;}
    else row.send_date='2026-02-01T00:00:0'+i+'Z';
  });
  const f=fixture({Original:original});
  assert.deepEqual((await f.run(incoming)).out.failed,[]);
  const child=f.writes.find(file=>file!=='Original'), data=f.files.get(child);
  assert.deepEqual(data.slice(1).map(r=>r.send_date),['2026-01-01T00:00:00Z','2026-01-01T00:00:01Z','2026-02-01T00:00:02Z','2026-02-01T00:00:03Z']);
  assert.equal(data[1].extra.crushon.time_source,'st_copy');
  assert.equal(data[0].chat_metadata.main_chat,'Original');
  assert.deepEqual(f.writes,[child]);
});
test('history that differs from every ST chat keeps blank dates and no link',async()=>{
  const original=chat('ABC');
  original.slice(1).forEach(row=>{row.send_date='2026-01-01T00:00:00Z';});
  const incoming=chat('AQYZ',{chat_id:'second'});
  incoming.slice(1,3).forEach(row=>{row.send_date='';row.extra.crushon.memory=true;});
  const f=fixture({Original:original});
  assert.deepEqual((await f.run(incoming)).out.failed,[]);
  const data=f.files.get(f.writes[0]);
  assert.equal(data[1].send_date,'');
  assert.equal(data[0].chat_metadata.main_chat,undefined);
});
