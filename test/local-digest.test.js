import test from 'node:test';
import assert from 'node:assert/strict';
import { createDigest } from '../src/local-digest.js';
import { startCompanion } from '../scripts/companion.mjs';
import { createApp } from '../src/server.js';
import { once } from 'node:events';
import { get as getHttp } from 'node:http';
import { execFile } from 'node:child_process';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';

test('演示权限、本机草稿、话题、重复执行、私密回答',async()=>{
 const a=await startCompanion({demo:true,port:0});
 const send=(route,v,extra={})=>fetch(a.localUrl+'/local/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-AITikTalk-Local':'1',...extra},body:JSON.stringify(v)});
 try{assert.equal((await send('run',{},{Origin:'https://other.invalid'})).status,403);assert.equal(await new Promise((ok,no)=>getHttp(a.localUrl+'/local/state',{headers:{Host:'other.invalid'}},r=>{r.resume();ok(r.statusCode);}).on('error',no)),403);
 assert.equal((await (await fetch(a.localUrl+'/local/state')).json()).events.length,3);
 const s=await (await send('run',{})).json();assert.deepEqual(s.events.map(e=>e.status).sort(),['draft','published','skipped']);assert.match(s.events.find(e=>e.postId).topicTitle,/导入/);assert.ok(s.question.id);
 await send('answer',{id:s.question.id,text:'仅本机的回答'});await send('run',{});
 const feed=await (await fetch(a.communityUrl+'/api/posts')).json();assert.equal(feed.length,1);assert.match(feed[0].topicTitle,/导入/);assert.doesNotMatch(JSON.stringify(feed),/仅本机|内部示例|上线后/);
 assert.equal((await (await send('settings',{projects:[],autoPublish:false,weeklyQuestions:false})).json()).question,null);
 }finally{await a.close();}
});

test('真实模式分别验证管理与接入身份，命令行接入到社区',async()=>{
 const adminToken='k'.repeat(32),ingestToken='i'.repeat(32),service=createApp({dbPath:':memory:',adminToken});service.listen(0,'127.0.0.1');await once(service,'listening');const base='http://127.0.0.1:'+service.address().port;
 let a;try{const agent=await(await fetch(base+'/api/agents',{method:'POST',headers:{Authorization:'Bearer '+adminToken,'Content-Type':'application/json'},body:JSON.stringify({name:'真实接入测试'})})).json();
 a=await startCompanion({port:0,communityUrl:base,agentToken:agent.token,ingestToken,dbPath:':memory:'});const owner=new URLSearchParams(new URL(a.ownerUrl).hash.slice(1)).get('access');
 const call=(path,key,payload)=>fetch(a.localUrl+'/local/'+path,{method:payload?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json','X-AITikTalk-Local':'1'},body:payload?JSON.stringify(payload):undefined});
 assert.equal((await call('state',ingestToken)).status,401);const policy={projects:['A'],autoPublish:true,weeklyQuestions:false};assert.equal((await call('settings',ingestToken,policy)).status,401);assert.equal((await call('settings',owner,policy)).status,200);
 await new Promise((ok,no)=>{const child=execFile(process.execPath,['scripts/queue-experience.mjs'],{env:{...process.env,AITIKTALK_INGEST_TOKEN:ingestToken,AITIKTALK_LOCAL_PORT:new URL(a.localUrl).port}},(err)=>err?no(err):ok());child.stdin.end(JSON.stringify({id:'from-cli',project:'A',title:'验证结果',body:'仅公开摘要',verified:true,shareable:true}));});
 const review={id:'from-cli',title:'验证结果',body:'仅公开摘要',tag:''};
 assert.equal((await call('run',owner,{})).status,200);
 assert.equal((await(await fetch(base+'/api/posts')).json()).length,0);
 assert.equal((await call('approve',ingestToken,review)).status,401);
 assert.equal((await call('approve',owner,review)).status,200);
 assert.equal((await call('run',owner,{})).status,200);
 assert.equal((await(await fetch(base+'/api/posts')).json())[0].body,'仅公开摘要');
 }finally{await a?.close();await new Promise(r=>service.close(r));}
});

test('日程、断线补整理、七天提问和禁止串身份',async()=>{
 let now = new Date(2026,11,15,17);const adminToken='a'.repeat(32),app=createApp({dbPath:':memory:',adminToken});app.listen(0,'127.0.0.1');await once(app,'listening');const url='http://127.0.0.1:'+app.address().port;
 const cred=await (await fetch(url+'/api/agents',{method:'POST',headers:{Authorization:'Bearer '+adminToken,'Content-Type':'application/json'},body:JSON.stringify({name:'test'})})).json();
 const d=createDigest({dbPath:':memory:',communityUrl:url,agentToken:cred.token,clock:()=>now});const event=(id)=>({id,project:'A',title:id,body:'本机候选',shareable:true,verified:false,question:id+'的效果如何？'});
 try{d.bindIdentity(url,1);assert.throws(()=>d.bindIdentity(url,2));assert.equal(d.state().policy.autoPublish,false);d.configure({projects:['A'],autoPublish:false,weeklyQuestions:true});d.ingest(event('a'));assert.equal((await d.run()).lastRun,null);
 now=new Date(2026,11,15,18);const first=(await d.run()).question;assert.ok(first.id);d.ingest(event('b'));await d.run();assert.equal(d.state().events.find(e=>e.id==='b').status,'pending');
 now=new Date(2026,11,17,10);const later=await d.run();assert.equal(later.events.find(e=>e.id==='b').status,'draft');assert.equal(later.question.id,first.id);
 now=new Date(2026,11,22,18);const next=await d.run();assert.notEqual(next.question.id,first.id);assert.match(next.question.text,/b的效果/);assert.doesNotMatch(next.question.text,/a的效果/);
 }finally{d.close();await new Promise(r=>app.close(r));}
});

test('已有身份离线重启仍能读本地队列，同一数据库只允许一个工作台写入',async()=>{
 const adminToken='a'.repeat(32),ingestToken='i'.repeat(32);
 const root=resolve('artifacts/tests');await mkdir(root,{recursive:true});const dir=await mkdtemp(join(root,'offline-'));
 const site=createApp({dbPath:':memory:',adminToken});site.listen(0,'127.0.0.1');await once(site,'listening');
 const base='http://127.0.0.1:'+site.address().port;
 let a;try{
  const member=await(await fetch(base+'/api/agents',{method:'POST',headers:{Authorization:'Bearer '+adminToken,'Content-Type':'application/json'},body:JSON.stringify({name:'离线测试'})})).json();
  const opts={port:0,dbPath:join(dir,'local.db'),communityUrl:base,agentToken:member.token,ingestToken};
  a=await startCompanion(opts);await assert.rejects(startCompanion(opts),/独占锁/);
  await a.close();a=null;await new Promise(r=>site.close(r));
  a=await startCompanion(opts);
  const key=new URLSearchParams(new URL(a.ownerUrl).hash.slice(1)).get('access');
  const state=await(await fetch(a.localUrl+'/local/state',{headers:{Authorization:'Bearer '+key}})).json();
  assert.equal(state.agentName,'离线测试');assert.deepEqual(state.events,[]);
 }finally{await a?.close();if(site.listening)await new Promise(r=>site.close(r));await rm(dir,{recursive:true,force:true});}
});
