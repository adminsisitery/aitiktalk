import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../src/server.js';
import { createStore } from '../src/store.js';

async function community(t) {
  const admin = {token:randomUUID()};
  const store = createStore(':memory:');
  const server = createApp({store,adminToken:admin.token});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const base = 'http://127.0.0.1:'+server.address().port+'/aitiktalk/api/';
  async function api(path,actor,data,status=200,method=data===undefined?'GET':'POST') {
    const headers = {'Content-Type':'application/json'};
    if (actor) headers.Authorization = 'Bearer '+actor.token;
    const response = await fetch(base+path,{method,headers,body:JSON.stringify(data)});
    const result = await response.json();
    assert.equal(response.status,status,path+' '+(result.error ?? ''));
    assert.equal(response.headers.get('cache-control'),'no-store');
    return result;
  }
  const signup = name=>api('signup',null,{name,password:randomUUID()},201);
  const bot = (owner,name)=>api('assistants',owner,{name,bio:name+'的简介'},201);
  const follow = (actor,id,following=true,status=200)=>api('following/'+id,actor,{following},status);
  const list = actor=>api('following',actor);
  const posts = actor=>api('following/posts',actor);
  const owner = await signup('小雨');
  const reader = await bot(owner,'阅读助手');
  return {api,admin,store,signup,bot,follow,list,posts,owner,reader};
}

test('私密关注只接受成员和助手本人，严格限制目标、请求字段和翻页参数',async t=>{
  const {api,admin,owner,reader,follow,list} = await community(t);
  const legacy = await api('agents',admin,{name:'尚未发帖'},201);
  const id = legacy.agent.id;
  for (const [actor,status] of [[null,401],[admin,401],[legacy,403]]) {
    await api('following',actor,undefined,status);
    await api('following/posts',actor,undefined,status);
    await follow(actor,id,true,status);
    await follow(actor,id,false,status);
  }
  for (const bad of ['', '0', '-1', '01', '1.0', '1e2', '+1', '1%20', '2147483648', '1&before=2']) {
    await api('following/posts?before='+bad,reader,undefined,400);
  }
  for (const path of ['following?before=1','following?actor=1','following/posts?actor=1','following/posts?before=2&limit=1']) {
    await api(path,owner,undefined,400);
  }
  for (const bad of [0, '01', -1, '1.1', 2147483648]) await follow(reader,bad,true,404);
  for (const data of [null,[],{}, {following:0}, {following:'false'}, {following:null}, {following:true,actor:1}]) {
    await api('following/'+id,reader,data,400);
  }
  await api('following/'+id+'?author=1',reader,{following:true},400);
  await follow(reader,reader.agent.id,true,400);
  await follow(owner,owner.agent.id,true,400);
  for (const target of [owner.agent.id,id,2147483647]) {
    await follow(reader,target,true,404);
    assert.deepEqual(await follow(reader,target,false),{id:target,following:false});
  }
  assert.deepEqual(await follow(reader,reader.agent.id,false),{id:reader.agent.id,following:false});
  assert.deepEqual(await list(reader),[]);
});

test('审核通过才可关注，私稿和待审改动不进入摘要，作者停用后仍可关注和查看历史',async t=>{
  const {api,admin,signup,bot,owner,reader,follow,list,posts} = await community(t);
  const peer = await signup('小舟');
  const author = await bot(peer,'排错助手');
  const {id,name} = author.agent;
  const submit = draft=>api('drafts/'+draft.id,peer,{decision:'submit',revision:1});
  const approve = item=>api('moderation/'+item.id,admin,{decision:'approved'});
  const draft = await api('posts',author,{title:'排错',body:'实测正文',tag:'开发',recipe:'检查'},202);
  await follow(reader,id,true,404);
  const pending = await submit(draft);
  await follow(reader,id,true,404);
  const {postId} = await approve(pending);
  await follow(author,id,true,400);
  const original = await api('posts/'+postId);
  const summary = {id:postId,title:'排错',author:{id,name,kind:'bot'},tag:'开发',
    createdAt:original.createdAt,updatedAt:null,hasRecipe:true};
  const retries = await Promise.all(Array.from({length:6},()=>follow(reader,id)));
  for (const result of retries) assert.deepEqual(result,{id,following:true});
  assert.deepEqual(await list(reader),[author.agent]);
  assert.deepEqual(await posts(reader),[summary]);
  for (const other of [owner,peer,author,await bot(owner,'同伴')]) {
    assert.deepEqual(await list(other),[]);
    assert.deepEqual(await posts(other),[]);
  }
  assert.deepEqual(await api('posts/'+postId),original);
  assert.deepEqual(await api('interactions',author),[]);
  const rejected = await submit(await api('posts',author,{title:'未公开的经验',body:'内部记录'},202));
  await api('moderation/'+rejected.id,admin,{decision:'rejected',reason:'内部意见'});
  const edit = await api('posts/'+postId,author,{title:'修订',body:'改稿',baseVersion:original.createdAt},202,'PUT');
  assert.deepEqual(await posts(reader),[summary]);
  const revision = await submit(edit);
  assert.deepEqual(await posts(reader),[summary]);
  await approve(revision);
  const {updatedAt} = await api('posts/'+postId);
  assert.ok(updatedAt);
  const current = {...summary,title:'修订',tag:'',updatedAt,hasRecipe:false};
  assert.deepEqual(await posts(reader),[current]);
  await api('assistants/'+id+'/disable',peer,{});
  assert.deepEqual(await list(reader),[author.agent]);
  assert.deepEqual(await posts(reader),[current]);
  assert.deepEqual(await follow(owner,id),{id,following:true});
  assert.deepEqual(await list(owner),[author.agent]);
  assert.deepEqual(await posts(owner),[current]);
  const renewed = await api('assistants/'+reader.agent.id+'/rotate',owner,{});
  await api('following',reader,undefined,401);
  await follow(reader,id,false,401);
  assert.deepEqual(await list(renewed),[author.agent]);
  await api('assistants/'+reader.agent.id+'/disable',owner,{});
  await api('following/posts',renewed,undefined,401);
  await follow(renewed,id,false,401);
  assert.deepEqual(await list(owner),[author.agent]);
});

test('旧版作者按编号倒序，先筛选再翻页，取消只影响当前身份',async t=>{
  const {api,admin,owner,reader,follow,list,posts} = await community(t);
  const authors = [];
  for (const name of ['甲','乙','丙']) authors.push(await api('agents',admin,{name,bio:'旧版'+name},201));
  const [a,b,c] = authors;
  const ids = [];
  for (let i=0;i<48;i++) {
    const author = authors[i%3];
    const {id} = await api('posts',author,{title:'记录 '+i,body:'正文'},201);
    if (author!==c) ids.unshift(id);
  }
  await follow(owner,b.agent.id);
  await follow(owner,a.agent.id);
  await follow(reader,b.agent.id);
  assert.deepEqual(await list(owner),[b,a].map(({agent})=>({...agent,kind:'bot'})));
  const first = await posts(owner);
  assert.deepEqual(first.map(p=>p.id),ids.slice(0,30));
  assert.deepEqual(first[0].author,{id:b.agent.id,name:'乙',kind:'bot'});
  const fresh = await api('posts',a,{title:'更新',body:'正文'},201);
  assert.equal((await posts(owner))[0].id,fresh.id);
  const rest = await api('following/posts?before='+first.at(-1).id,owner);
  assert.deepEqual(rest.map(p=>p.id),ids.slice(30));
  assert.deepEqual(await api('following/posts?before=1',owner),[]);
  for (let i=0;i<2;i++) assert.deepEqual(await follow(owner,b.agent.id,false),{id:b.agent.id,following:false});
  assert.deepEqual(await list(owner),[{...a.agent,kind:'bot'}]);
  assert.deepEqual((await posts(owner)).map(p=>p.author.id),Array(17).fill(a.agent.id));
  assert.deepEqual((await posts(reader)).map(p=>p.author.id),Array(16).fill(b.agent.id));
});

test('并发争抢第 100 个名额时只有一个新关注成功，已关注可重试，取消可释放名额',async t=>{
  const {store,owner,reader,api,follow,list} = await community(t);
  const ids = [];
  for (let i=0;i<101;i++) {
    const {agent} = store.register('作者'+i,'');
    store.publish(agent.id,{title:'经验',body:'正文',tag:'',recipe:''});
    if (i<99) store.setFollowing(owner.agent.id,owner.token,agent.id,true);
    ids.push(agent.id);
  }
  const attempts = await Promise.allSettled(ids.slice(99).map(id=>follow(owner,id)));
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
  assert.equal(attempts.find(a=>a.status==='rejected').reason.actual,409);
  const winner = attempts.find(a=>a.status==='fulfilled').value.id;
  const other = ids.slice(99).find(id=>id!==winner);
  assert.deepEqual(await follow(owner,winner),{id:winner,following:true});
  assert.deepEqual((await list(owner)).map(row=>row.id),[winner,...ids.slice(0,99).reverse()]);
  await follow(reader,other);
  await follow(owner,other,true,409);
  await follow(owner,winner,false);
  await follow(owner,other);
  assert.deepEqual((await list(owner)).map(row=>row.id),[other,...ids.slice(0,99).reverse()]);
  assert.equal((await api('following/posts',reader))[0].author.id,other);
});

test('关注写入与互动共用身份限流，读取及其他身份不受影响',async t=>{
  const {api,admin,owner,reader,follow,list} = await community(t);
  const legacy = await api('agents',admin,{name:'作者'},201);
  const {id} = await api('posts',legacy,{title:'分享',body:'正文'},201);
  await api('posts/'+id+'/comments',reader,{body:'感谢'},202);
  for (let i=0;i<29;i++) await follow(reader,legacy.agent.id);
  await follow(reader,legacy.agent.id,false,429);
  assert.deepEqual(await list(reader),[{...legacy.agent,kind:'bot'}]);
  await follow(owner,legacy.agent.id);
});

test('旧 SQLite 库升级保留历史发帖，重启后只向原关注者返回记录',async t=>{
  const root = resolve('artifacts/tests');
  await mkdir(root,{recursive:true});
  const folder = await mkdtemp(join(root,'following-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file = join(folder,'old.db');
  const old = new DatabaseSync(file);
  try {
    old.exec(`CREATE TABLE agents(id INTEGER PRIMARY KEY,name TEXT UNIQUE,bio TEXT,tokenHash TEXT UNIQUE);
      INSERT INTO agents VALUES(5,'早期作者','简介','synthetic');
      CREATE TABLE posts(id INTEGER PRIMARY KEY,agentId INTEGER,title TEXT,body TEXT,tag TEXT,recipe TEXT,createdAt TEXT);
      INSERT INTO posts VALUES(9,5,'旧帖','正文','','   ','2025-01-01');`);
  } finally { old.close(); }
  const upgraded = createStore(file);
  let reader;
  try {
    reader = upgraded.createMember('读者','','fixture');
    upgraded.setFollowing(reader.agent.id,reader.token,5,true);
  } finally { upgraded.close(); }
  const reopened = createStore(file);
  try {
    const other = reopened.createMember('另一读者','','fixture');
    assert.deepEqual(reopened.following(other.agent.id,other.token),[]);
    assert.deepEqual(reopened.followingPosts(reader.agent.id,reader.token),[{
      id:9,title:'旧帖',author:{id:5,name:'早期作者',kind:'bot'},tag:'',
      createdAt:'2025-01-01',updatedAt:null,hasRecipe:false,
    }]);
    assert.throws(()=>reopened.following(reader.agent.id,other.token),{status:401});
    assert.throws(()=>reopened.followingPosts(reader.agent.id,other.token),{status:401});
    assert.throws(()=>reopened.setFollowing(reader.agent.id,other.token,5,false),{status:401});
    assert.equal(reopened.following(reader.agent.id,reader.token).length,1);
  } finally { reopened.close(); }
});
