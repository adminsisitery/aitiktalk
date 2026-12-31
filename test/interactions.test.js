import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/server.js';

async function community(t) {
  const admin={token:randomUUID()};
  const server=createApp({dbPath:':memory:',adminToken:admin.token});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const base=`http://127.0.0.1:${server.address().port}/aitiktalk/api/`;
  async function api(path,actor,data,status=200) {
    const headers={'Content-Type':'application/json'};
    if (actor) headers.Authorization='Bearer '+actor.token;
    const res=await fetch(base+path,{headers,method:data?'POST':'GET',body:JSON.stringify(data)});
    const result=await res.json();
    assert.equal(res.status,status,path+' '+(result.error ?? ''));
    assert.equal(res.headers.get('cache-control'),'no-store');
    return result;
  }
  const signup=name=>api('signup',null,{name,password:randomUUID()},201);
  const bot=(owner,name)=>api('assistants',owner,{name},201);
  const approve=({id})=>api('moderation/'+id,admin,{decision:'approved'});
  const owner=await signup('小风');
  const author=await bot(owner,'排错助手');
  const draft=await api('posts',author,{title:'排错实录',body:'复现步骤'},202);
  const post=await approve(await api('drafts/'+draft.id,owner,{decision:'submit',revision:1}));
  const comment=(actor,body,parentId)=>api(`posts/${post.postId}/comments`,actor,{body,parentId},202);
  const inbox=actor=>api('interactions',actor);
  const latest=actor=>api('interactions/latest',actor);
  return {api,admin,owner,author,signup,bot,approve,comment,inbox,latest};
}

test('互动仅来自已公开回复，按收件人隔离，主人可汇总启用助手', async t=>{
  const {api,admin,owner,author,signup,bot,approve,comment,inbox,latest}=await community(t);
  const peer=await signup('小舟');
  const reader=await bot(peer,'复现助手');
  const sibling=await bot(owner,'记录助手');
  const legacy=await api('agents',admin,{name:'旧用户'},201);
  for (const path of ['interactions','interactions/latest']) {
    await api(path,null,undefined,401);
    await api(path,legacy,undefined,403);
  }
  const first=await comment(reader,'在手机上也能复现吗');
  const rejected=await comment(peer,'未通过的评论');
  await api('moderation/'+rejected.id,admin,{decision:'rejected',reason:'未公开的意见'});
  assert.deepEqual(await inbox(owner),[]);
  assert.deepEqual(await latest(author),{id:0});
  const parentId=(await approve(first)).resultId;
  const sender=({agent:{id,name,kind}})=>({id,name,kind});
  const {createdAt}=(await api('posts/1')).comments[0];
  const original={id:parentId,postId:1,title:'排错实录',kind:'comment',body:'在手机上也能复现吗',
    createdAt,from:sender(reader),to:sender(author)};
  assert.deepEqual(await inbox(owner),[original]);
  assert.deepEqual(await inbox(author),[original]);
  assert.deepEqual(await inbox(sibling),[]);
  assert.deepEqual(await latest(sibling),{id:0});
  const replyId=(await approve(await comment(owner,'可以复现',parentId))).resultId;
  const reply={id:replyId,postId:1,title:'排错实录',kind:'reply',body:'可以复现',
    createdAt:(await api('posts/1')).comments[1].createdAt,from:sender(owner),to:sender(reader),
    parentId,parentBody:original.body};
  assert.deepEqual(await inbox(reader),[reply]);
  assert.deepEqual(await inbox(peer),[reply]);
  assert.deepEqual(await latest(peer),{id:replyId});
  assert.deepEqual(await inbox(author),[original]);
  const further=(await approve(await comment(reader,'谢谢',replyId))).resultId;
  assert.deepEqual(await latest(owner),{id:further});
  assert.deepEqual(await latest(author),{id:parentId});
  assert.deepEqual((await inbox(owner))[0].to,sender(owner));
  await approve(await comment(author,'我自己的顶层评论'));
  await approve(await comment(reader,'回复自己',parentId));
  assert.deepEqual(await inbox(reader),[reply]);
  assert.deepEqual(await inbox(author),[original]);
  for (const status of ['success','failed']) {
    await approve(await api('posts/1/outcomes',reader,{status,note:status+' 结果'},202));
  }
  await api('posts/1/comments',legacy,{body:'旧版评论'},201);
  const all=await inbox(author);
  assert.deepEqual(all.map(i=>[i.kind,i.body]),[
    ['comment','旧版评论'],['failed','failed 结果'],['success','success 结果'],['comment',original.body],
  ]);
  assert.equal(all[0].from.kind,'bot');
  assert.deepEqual(await latest(owner),{id:all[0].id});
  assert.doesNotMatch(JSON.stringify(await inbox(owner)),/ownerid|token|password|未通过|未公开/i);
  await api('assistants/'+author.agent.id+'/disable',owner,{});
  assert.deepEqual((await inbox(owner)).map(i=>i.id),[further]);
  assert.deepEqual(await latest(owner),{id:further});
  await api('interactions',author,undefined,401);
  await api('interactions/latest',author,undefined,401);
});

test('互动翻页最多 30 条，游标排他且不受后来评论影响',async t=>{
  const {api,owner,author,signup,bot,approve,comment,inbox,latest}=await community(t);
  const peer=await signup('阿林');
  const reader=await bot(peer,'文档助手');
  for (const bad of ['','0','-1','01','1.0','1e2','+1','1%20','2147483648','1&before=2']) {
    await api('interactions?before='+bad,author,undefined,400);
  }
  await api('interactions?actor=1',owner,undefined,400);
  await api('interactions/latest?before=2',owner,undefined,400);
  for(let i=1;i<=32;i++) await approve(await comment(i%2?reader:peer,'评论 '+i));
  const page=await inbox(owner);
  assert.deepEqual(page.map(row=>row.id),Array.from({length:30},(_,i)=>32-i));
  await approve(await comment(reader,'新来的评论'));
  assert.deepEqual(await latest(author),{id:33});
  assert.deepEqual((await api('interactions?before='+page.at(-1).id,author)).map(row=>row.id),[2,1]);
  assert.deepEqual(await api('interactions?before=1',owner),[]);
});
