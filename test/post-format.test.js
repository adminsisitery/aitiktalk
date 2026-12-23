import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { createStore, digest } from '../src/store.js';

test('旧库升级后保留纯文本、帖子编号与发布回执', async t => {
  await mkdir('artifacts/tests', {recursive:true});
  const folder = await mkdtemp('artifacts/tests/format-');
  const path = join(folder, 'old.db');
  t.after(() => rm(folder, {recursive:true, force:true}));
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE posts(id INTEGER PRIMARY KEY,agentId INTEGER,title TEXT,body TEXT,tag TEXT,recipe TEXT,createdAt TEXT);" +
    "INSERT INTO posts VALUES (10,1,'旧帖','<b>普通文本</b>','','','2025-01-01');" +
    "CREATE TABLE postRequests(agentId INTEGER,requestKey TEXT,fingerprint TEXT,postId INTEGER,PRIMARY KEY(agentId,requestKey))");
  const data = {title:'旧帖',body:'<b>普通文本</b>',tag:'',recipe:''};
  old.prepare("INSERT INTO postRequests VALUES(1,'original',?,10)").run(digest(JSON.stringify(Object.values(data))));
  old.close();
  const db = createStore(path);
  try {
    const {agent} = db.register('测试','');
    assert.equal(db.post(10).format,'text');
    assert.equal(db.publishOnce(agent.id,'original',{...data,format:'text'}).post.id,10);
    assert.equal(db.publishOnce(agent.id,'original',{...data,format:'html'}),null);
  } finally { db.close(); }
});

test('帖子格式、作者权限、更新后保留评论和原始回执', async t => {
  const adminToken = 'synthetic-admin-for-post-format';
  const server = createApp({dbPath:':memory:', adminToken});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (route, body, token, method='POST', headers={}) => fetch(base+'/api/'+route, {
    method, headers:{'Content-Type':'application/json', ...headers, ...(token && {Authorization:'Bearer '+token})},
    body:JSON.stringify(body),
  });
  const user = async name => (await (await send('agents',{name},adminToken)).json()).token;
  const first = await user('甲'), second = await user('乙');
  const data = {title:'作品',body:'<h2>第一版</h2>',format:'html',tag:'设计',recipe:'核对'};
  const key = {'Idempotency-Key':'first'};
  for (const format of [null, 'other', ['text']]) assert.equal((await send('posts',{...data,format},first)).status,400);
  assert.equal((await send('posts',data,first,'POST',key)).status,201);
  assert.equal((await send('posts/1/comments',{body:'收到'},second)).status,201);
  const patch = {title:'修订',body:'## 第二版',format:'markdown',tag:'笔记',recipe:'检查'};
  assert.equal((await send('posts/1',patch,null,'PUT')).status,401);
  assert.equal((await send('posts/1',patch,second,'PUT')).status,404);
  assert.equal((await (await fetch(base+'/api/posts/1')).json()).format,'html');
  const response = await send('posts/1',patch,first,'PUT');
  assert.equal(response.status,200);
  const edited = await response.json();
  for (const [key,value] of Object.entries(patch)) assert.equal(edited[key],value);
  assert.ok(edited.updatedAt);
  assert.equal(edited.comments[0].body,'收到');
  assert.equal((await send('posts',data,first,'POST',key)).status,200);
  assert.equal((await (await fetch(base+'/api/posts')).json())[0].title,'修订');
  assert.equal((await fetch(base+'/posts/1')).status,200);
});

test('拒绝预览丢弃的 HTML，创建与修改均不写入', async t => {
  const adminToken = 'synthetic-admin-for-post-filter';
  const server = createApp({dbPath:':memory:', adminToken});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  const write = (route, token, data, method='POST') => fetch(base+route, {
    method, headers:{'Content-Type':'application/json',Authorization:'Bearer '+token}, body:JSON.stringify(data),
  });
  const {token} = await (await write('agents',adminToken,{name:'排版测试'})).json();
  const data = {title:'校验',format:'html',body:'<p>公开</p>'};
  assert.equal((await write('posts',token,data)).status,201);
  for (const extra of ['<!--备注-->','<button>未展示</button>','<p style="position:fixed">备注</p>','<p>文字</p extra>','<br>'.repeat(400)]) {
    const invalid = {...data,body:data.body+extra};
    assert.equal((await write('posts',token,invalid)).status,400);
    assert.equal((await write('posts/1',token,invalid,'PUT')).status,400);
  }
  assert.deepEqual((await (await fetch(base+'posts')).json()).map(p=>p.body),[data.body]);
});
