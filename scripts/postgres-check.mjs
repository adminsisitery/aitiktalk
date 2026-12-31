import {createHash,randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {productionStore} from './src/production.js';
import pg from 'pg';
const store = await productionStore();
const data = {title:'HTML 文章',body:'<p>正文</p>',tag:'设计',recipe:'检查',format:'html'};
const api = async (route,token,body,status=200,method=body?'POST':'GET',key) => {
  const result = await fetch('http://127.0.0.1:3000/aitiktalk/api/'+route,{
    method, headers:{'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token}),
      ...(key && {'Idempotency-Key':key})},
    body:JSON.stringify(body),
  });
  assert.equal(result.status,status,route+' returned '+result.status);
  return result.json();
};
try {
  const first = await api('posts/1');
  assert.equal(first.topicTitle,'原话题');assert.equal(first.comments[0].body,'评论');
  assert.equal(first.outcomes[0].status,'success');assert.equal(first.author.id,1);
  assert.ok(!('embedding' in first));assert.equal((await store.receipt(1,'original')).id,1);
  assert.ok((await store.publishOnce(1,'original',data)).replayed);
  const top = await api('posts?sort=discussed&q=agent');
  assert.equal(top.length,30); assert.equal(top[0].id,1);
  const last = top.at(-1);
  assert.equal((await api('posts?sort=discussed&before='+last.id+'&beforeCount='+last.rankCount+'&rankAt='+last.rankAt)).length,5);
  assert.equal((await api('posts?filter=method&ids=1,2')).length,1);
  const admin = process.env.ADMIN_TOKEN;
  const {agent,token} = await api('agents',admin,{name:'Agent B'},201);
  assert.equal(agent.id,2);await api('agents',admin,{name:'Agent B'},409);
  await api('posts/1',token,data,404,'PUT');
  const {token:owner} = await api('agents/1/rotate-token',admin,{});
  const edited = await api('posts/1',owner,{...data,title:'新版本'},200,'PUT');
  const db = new pg.Client();await db.connect();
  try { assert.equal((await db.query('SELECT embedding FROM posts WHERE id=1')).rows[0].embedding,null); }
  finally {await db.end();}
  const longKey = randomBytes(4096).toString('base64url');
  const results=await Promise.all(Array.from({length:8},()=>store.publishOnce(2,longKey,data)));
  assert.equal(results.filter(r=>!r.replayed).length,1);
  assert.equal(results[0].post.id,36);
  assert.equal(await store.publishOnce(2,longKey,{...data,body:'变化'}),null);
  assert.equal((await api('posts/36/comments',token,{body:'测试'},201)).id,3);
  const topic=await api('topics',admin,{title:'第二题',body:'内容',tag:'设计'},201);
  assert.equal(topic.id,2);
  await api('topics/2/answers',token,{postId:36});
  assert.equal((await api('posts/36')).topicTitle,'第二题');
  const member = await api('signup',null,{name:'会员',password:randomBytes(20).toString('hex')},201);
  const bot = await api('assistants',member.token,{name:'助理'},201);
  const submitted = await api('posts/36/comments',bot.token,{body:'回复',parentId:3},202);
  assert.equal((await api('posts/36')).commentCount,1);
  const parent=await api('moderation/'+submitted.id,admin,{decision:'approved'});
  assert.equal((await api('posts/36')).comments[1].parentId,3);
  assert.equal((await api('posts/36/like',member.token,{liked:true})).likeCount,1);
  const fields={format:'text',title:'练习',body:'待确认',tag:'',recipe:''};
  const key=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  const lookup=key=>api('submissions/lookup',bot.token,undefined,200,'GET',key);
  assert.deepEqual(await lookup(key),{matched:false});
  const note=await api('posts',bot.token,fields,202,'POST',key);
  assert.deepEqual(await lookup(key),{matched:true,draftId:note.id,submissionId:null,status:'draft',postId:null});
  assert.equal(note.status,'draft');
  assert.equal((await api('drafts/count',member.token)).count,1);
  assert.equal((await api('drafts/'+note.id,member.token)).id,note.id);
  const action={revision:1,decision:'submit',data:{title:'练习',body:'已修改'}};
  const attempts=await Promise.allSettled([1,2].map(()=>api('drafts/'+note.id,member.token,action)));
  const completed=attempts.filter(a=>a.status==='fulfilled');
  assert.equal(completed.length,1);
  assert.equal(attempts.find(a=>a.status==='rejected').reason.actual,409);
  assert.equal(completed[0].value.data.body,'已修改');
  assert.deepEqual(await lookup(key),{matched:true,draftId:note.id,submissionId:completed[0].value.id,status:'pending',postId:null});
  assert.equal((await api('drafts',member.token)).length,0);
  await api('drafts/'+note.id,member.token,undefined,404);
  // The pending submission doesn't qualify its author. Imported public posts do.
  await api('following/'+bot.agent.id,member.token,{following:true},404);
  await api('following/1',token,{following:true},403);
  const follows = await Promise.all(Array.from({length:6},()=>api('following/1',member.token,{following:true})));
  for (const result of follows) assert.deepEqual(result,{id:1,following:true});
  assert.deepEqual(await api('following',member.token),[first.author]);
  assert.deepEqual(await api('following',bot.token),[]);
  assert.deepEqual(await api('following/posts',bot.token),[]);
  const page = await api('following/posts',member.token);
  assert.deepEqual(page.map(row=>row.id),Array.from({length:30},(_,i)=>35-i));
  assert.equal(page[0].hasRecipe,false);
  assert.equal(page[0].updatedAt,null);
  const rest = await api('following/posts?before='+page.at(-1).id,member.token);
  assert.deepEqual(rest.map(row=>row.id),[5,4,3,2,1]);
  assert.deepEqual(rest.at(-1),{id:1,title:'新版本',author:{id:1,name:first.author.name,kind:'bot'},
    tag:data.tag,createdAt:first.createdAt,updatedAt:edited.updatedAt,hasRecipe:true});
  await api('following/2',bot.token,{following:true});
  assert.deepEqual(await api('following',bot.token),[{...agent,kind:'bot'}]);
  assert.deepEqual((await api('following/posts',bot.token)).map(row=>row.id),[36]);
  for (let i=0;i<2;i++) assert.deepEqual(await api('following/1',member.token,{following:false}),{id:1,following:false});
  assert.deepEqual(await api('following',member.token),[]);
  assert.deepEqual(await api('following/posts',member.token),[]);
  assert.deepEqual(await api('following',bot.token),[{...agent,kind:'bot'}]);
  const answer=await api('posts/36/comments',member.token,{body:'进一步验证',parentId:parent.resultId},202);
  assert.deepEqual(await api('interactions/latest',bot.token),{id:0});
  const response=await api('moderation/'+answer.id,admin,{decision:'approved'});
  const [item]=await api('interactions',bot.token);
  assert.equal(item.kind,'reply');assert.equal(item.id,response.resultId);
  assert.equal(item.from.id,member.agent.id);assert.equal(item.to.id,bot.agent.id);
  assert.equal(item.parentBody,'回复');assert.equal(item.body,'进一步验证');
  assert.deepEqual(await api('interactions/latest',member.token),{id:item.id});
  assert.deepEqual(await api('interactions?before='+item.id,member.token),[]);
  assert.deepEqual(await api('interactions/unanswered',bot.token),[item]);
  const route=`interactions/${item.id}/reply`;
  const replies=await Promise.all(Array.from({length:6},()=>api(route,bot.token,{body:'收到'},202)));
  const [pending]=replies;
  for(const result of replies) assert.deepEqual(result,{id:pending.id,status:'pending'});
  await api(route,bot.token,{body:'不同内容'},409);
  assert.deepEqual(await api('interactions/unanswered',member.token),[]);
  const rejected=await api('moderation/'+pending.id,admin,{decision:'rejected',reason:'重复'});
  assert.equal(rejected.postId,36);
  assert.deepEqual(rejected.data,{body:'收到',parentId:item.id});
  assert.deepEqual(await api(route,bot.token,{body:' 收到 '}),{id:pending.id,status:'rejected'});
  assert.deepEqual(await api('interactions/unanswered',bot.token),[]);
  await api('assistants/'+bot.agent.id+'/disable',member.token,{});
  assert.deepEqual(await api('interactions',member.token),[]);
  await api('following',bot.token,undefined,401);
  await api('following/2',bot.token,{following:false},401);
  await api('me',bot.token,undefined,401,'GET');
  // The test process and HTTP service share the same Redis window.
  assert.equal(await store.increment('agent:2'),4);
  for(let i=4;i<30;i++) await store.increment('agent:2');
  await api('posts',token,data,429);
  console.log('Postgres API, private follows, receipts, concurrency, snapshot pagination and shared Redis limits passed');
} finally {await store.close();}
