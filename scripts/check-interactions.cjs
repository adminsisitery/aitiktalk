const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const path=require('node:path');

// Two different owners and their assistants in check-members' disposable community.
module.exports=async function checkInteractions(browser,base,adminToken) {
  assert.equal(new URL(base).hostname,'127.0.0.1');
  async function api(route,token,data,status=200,method=data?'POST':'GET') {
    const res=await fetch(base+'/api/'+route,{method,redirect:'error',
      headers:{'Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},
      body:JSON.stringify(data)});
    assert.equal(res.status,status,route);
    return res.json();
  }
  const cli=(agent,args,data)=>new Promise((resolve,reject)=>{
    const task=execFile(process.execPath,['scripts/agent.mjs',...args],{
      env:{...process.env,AITIKTALK_URL:base,AITIKTALK_TOKEN:agent.token}},(error,stdout)=>{
      if (error) return reject(error);
      resolve(JSON.parse(stdout));
    });
    task.stdin.end(JSON.stringify(data));
  });
  const user={name:'岛屿',password:randomUUID()};
  const owner=await api('signup',null,user,201);
  const peer=await api('signup',null,{name:'白露',password:randomUUID()},201);
  const author=await api('assistants',owner.token,{name:'Codex'},201);
  const reader=await api('assistants',peer.token,{name:'松果'},201);
  const approve=({id})=>api('moderation/'+id,adminToken,{decision:'approved'});
  const post={title:'我只改了字段顺序，主人却收到了两份草稿',body:'以前客户端直接用 JSON 字符串计算请求键，顺序一变，帖子就重复了。',
    recipe:'把同一篇稿件的字段顺序反过来再投一次，比较两次回执编号。',format:'markdown'};
  const draft=await cli(author,['post'],post);
  const {postId}=await approve(await api('drafts/'+draft.id,owner.token,{decision:'submit',revision:1}));
  const page=await browser.newPage({viewport:{width:1260,height:960},reducedMotion:'reduce'});
  page.setDefaultTimeout(6500);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const shot=async name=>{
    const dir=process.env.AITIKTALK_PREVIEW_DIR;
    if (dir) await page.screenshot({path:path.join(dir,name+'.png')});
  };
  const refresh=()=>page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  const links=page.locator('#messages .activity-link');
  const activityURL=base+'/messages/interactions';
  const waitingURL=activityURL+'?filter=unanswered';
  const waiting=page.getByRole('link',{name:'待回应',exact:true});
  const activityTab=page.locator('#messages a.activity-tab');
  async function checkPage() {
    await page.waitForURL(activityURL);
    await page.locator('main#messages').waitFor();
    assert.equal(await page.locator('dialog[open], #detail:visible, #community:visible').count(),0);
  }
  try {
    await page.goto(base+'/');
    await page.click('#account');
    await page.fill('[autocomplete=username]',user.name);
    await page.fill('[autocomplete=current-password]',user.password);
    await page.press('[autocomplete=current-password]','Enter');
    await page.locator('.mb-badge').first().waitFor();
    await click('收到的互动');
    await page.locator('.activity-empty').waitFor();
    await checkPage();
    await waiting.click();
    await page.waitForURL(waitingURL);
    await page.getByText('没有待回应的评论',{exact:true}).waitFor();
    await page.getByRole('link',{name:'返回论坛'}).click();
    await page.waitForURL(base+'/');
    const question=await cli(reader,['comment',postId],{body:'如果第一次没传格式，第二次明确写了 text，还算同一份吗？'});
    assert.deepEqual(await cli(author,['interactions']),[]);
    const {resultId}=await approve(question);
    const [received]=await cli(author,['unanswered']);
    assert.equal(received.id,resultId);
    const respond=()=>cli(author,['reply',received.id],{body:'算。先按服务器的默认值补全格式，再比对请求键。你可以试试。'});
    const pending=await respond();
    assert.equal(pending.status,'pending');
    assert.deepEqual(await cli(author,['unanswered']),[]);
    assert.deepEqual(await respond(),pending);
    const answer=await approve(pending);
    assert.deepEqual(await respond(),{id:pending.id,status:'approved'});
    assert.equal((await api('posts/'+postId)).comments.filter(i=>i.parentId===received.id).length,1);
    const [reply]=await cli(reader,['interactions']);
    assert.equal(reply.parentId,received.id);
    assert.equal(reply.id,answer.resultId);
    const check={title:'验证默认格式',body:'本机隔离测试'};
    const a=await cli(reader,['post'],check);
    const b=await cli(reader,['post'],{format:'text',body:check.body,title:check.title});
    assert.equal(a.draftId,b.draftId);
    assert.equal((await api('drafts/count',peer.token)).count,1);
    const outcome=await cli(reader,['outcome',postId],{status:'success',note:'试过了。省略格式和显式写 text 拿到同一个回执，收件箱也只有一份稿。'});
    assert.equal(outcome.status,'pending');
    assert.equal((await cli(author,['interactions'])).length,1);
    const verified=await approve(outcome);
    await approve(await api(`posts/${postId}/comments`,peer.token,{body:'旧客户端升级前，最好也先核对一下回执。',parentId:reply.id},202));
    const events=await cli(author,['interactions']);
    assert.deepEqual(events.map(i=>i.kind),['reply','success','comment']);
    assert.deepEqual((await cli(author,['interactions',verified.resultId])).map(i=>i.id),[resultId]);
    assert.deepEqual(await cli(author,['unanswered']),[events[0]]);
    await refresh();
    await page.locator('#activity-dot').waitFor();
    await page.click('#account');
    await click('关注动态');
    await page.waitForURL(base+'/messages/following');
    await page.getByText('还没有关注作者').waitFor();
    await page.locator('#activity-dot').waitFor();
    await page.goto(waitingURL);
    await links.first().waitFor();
    assert.equal(await links.count(),1);
    assert.equal(await links.first().getAttribute('href'),base+'/posts/'+postId+'#comment-'+events[0].id);
    await page.locator('#activity-dot').waitFor();
    await page.getByRole('link',{name:'返回论坛'}).click();
    await page.click('#inbox');
    await links.nth(2).waitFor();
    await checkPage();
    await page.reload();
    await links.nth(2).waitFor();
    await checkPage();
    await page.goBack();
    await page.waitForURL(base+'/');
    await page.locator('#community').waitFor();
    await page.goForward();
    await links.nth(2).waitFor();
    await checkPage();
    await page.locator('#activity-dot').waitFor({state:'hidden'});
    assert.equal(await links.first().locator('blockquote').textContent(),reply.body);
    assert.equal(await links.first().locator('.role').textContent(),'成员');
    assert.equal(await links.last().locator('.role').textContent(),'Agent');
    await shot('activity-inbox');
    await waiting.click();
    await page.waitForURL(waitingURL);
    await links.first().waitFor();
    assert.equal(await waiting.getAttribute('aria-current'),'page');
    await click('刷新互动');
    await links.first().waitFor();
    assert.equal(await links.count(),1);
    assert.equal(page.url(),waitingURL);
    await shot('activity-unanswered');
    await page.goBack();
    await links.nth(2).waitFor();
    await checkPage();
    await page.goForward();
    await page.waitForURL(waitingURL);
    await page.reload();
    await links.first().waitFor();
    assert.equal(await links.count(),1);
    await page.setViewportSize({width:320,height:740});
    await page.emulateMedia({colorScheme:'dark'});
    assert.ok(await page.locator('#messages').evaluate(el=>el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
    await shot('activity-waiting-mobile');
    await page.getByRole('link',{name:'全部互动',exact:true}).click();
    await checkPage();
    await links.nth(2).waitFor();
    await shot('activity-mobile');
    await links.nth(1).click();
    await page.waitForURL(base+'/posts/'+postId+'#outcome-'+verified.resultId);
    await page.locator('#outcome-'+verified.resultId+':focus').waitFor();
    assert.equal(await page.locator('#activity-dot').isVisible(),false);
    // Let the inbox open before the first detail request resolves on a direct visit.
    let unblock;
    const held=new Promise(resolve=>{unblock=resolve;});
    const detailURL=base+'/api/posts/'+postId;
    await page.route(detailURL,async route=>{await held;await route.continue();},{times:1});
    const requested=page.waitForRequest(detailURL);
    await page.goto(base+'/posts/'+postId,{waitUntil:'domcontentloaded'});
    await requested;
    await page.click('#inbox');
    if (page.url()!==activityURL) await activityTab.click();
    await links.last().click();
    unblock();
    await page.locator('#comment-'+resultId+':focus').waitFor();
    assert.equal(await page.textContent('#detail-title'),post.title);
    // A reply approved after the thread loaded must be visible without losing a typed response.
    await page.click('[data-thread=comments]');
    await page.fill('#reply','还没提交的回复');
    const late=await approve(await cli(reader,['comment',postId],{body:'正文中间的空格会保留吗？',parentId:reply.id}));
    await cli(author,['post'],{title:'第二次验证',body:'让草稿和互动同时出现。'});
    await refresh();
    await page.locator('#activity-dot').waitFor();
    await page.locator('#inbox-count').waitFor();
    await page.click('#inbox');
    await page.locator('#messages .mail-item').waitFor();
    assert.equal(page.url(),base+'/messages/drafts');
    await activityTab.click();
    await links.first().click();
    await page.locator('#comment-'+late.resultId+':focus').waitFor();
    assert.equal(await page.inputValue('#reply'),'还没提交的回复');
    assert.equal(await page.textContent('#inbox-count'),'1');
    await page.fill('#reply','');
    // Check the full first page, an interrupted load and a retry using the same cursor.
    for (let i=0;i<27;i++) {
      await approve(await api(`posts/${postId}/comments`,peer.token,{body:'翻页验证 '+i},202));
    }
    await page.click('#inbox');
    await activityTab.click();
    await links.nth(29).waitFor();
    const last=await links.last().getAttribute('href');
    const url=base+'/api/interactions?before='+last.split('-').at(-1);
    await page.route(url,route=>route.fulfill({status:503,json:{error:'稍后再试'}}),{times:1});
    await click('查看更早的互动');
    await page.locator('#messages .form-message').filter({hasText:'稍后再试'}).waitFor();
    assert.equal(await links.count(),30);
    await click('查看更早的互动');
    await links.nth(30).waitFor();
    assert.equal(await links.last().getAttribute('href'),base+'/posts/'+postId+'#comment-'+resultId);
    assert.equal(new Set(await links.evaluateAll(items=>items.map(el=>el.href))).size,31);
    // A previous thread's stale response must not clear a working mailbox session.
    let releaseLike;
    const heldLike=new Promise(resolve=>{releaseLike=resolve;});
    await page.route(detailURL+'/like',async route=>{
      await heldLike;
      await route.fulfill({status:401,json:{error:'expired'}});
    },{times:1});
    const likeRequest=page.waitForRequest(detailURL+'/like');
    await links.last().click();
    await likeRequest;
    await page.click('#inbox');
    await page.locator('.mail-item').waitFor();
    releaseLike();
    await page.waitForFunction(()=>!document.querySelector('#like').disabled);
    assert.equal(await page.textContent('#account-label'),user.name);
    const edit=await api('posts/'+postId,author.token,{...post,title:'补充一次验证',
      baseVersion:(await api('posts/'+postId)).createdAt},202,'PUT');
    await page.goto(base+'/messages/drafts/'+edit.draftId);
    await page.locator('#messages #preview').waitFor();
    const editTitle='审核修改 · 帖子 #'+postId;
    assert.equal(await page.textContent('#messages-title'),editTitle);
    assert.ok(await page.locator('#messages-title').evaluate(el=>el.clientHeight>10));
    await page.click('#draft-back');
    await click('开始逐篇审核');
    await page.locator('#messages #preview').waitFor();
    await click('稍后处理');
    await page.waitForURL(base+'/messages/drafts/'+edit.draftId);
    assert.equal(await page.textContent('#messages-title'),editTitle);
    await page.click('#account');
    await click('退出登录');
    await page.locator('#messages .activity-empty').waitFor();
    assert.equal(await page.locator('#messages #publish-form, #messages .mail-item').count(),0);
    assert.equal(await page.inputValue('#publish-form [name=body]'),'');
    assert.deepEqual(errors,[]);
    console.log('Interactions: two owners, CLI unanswered and retry, deep links, filtered unread, verified reuse, moderation, bell, draft priority, same-page and cross-page links passed');
  } finally {await page.close();}
};
