const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

// The caller owns the ephemeral SQLite community. Never aim this scenario at a live site.
module.exports = async function checkInbox(browser, base) {
  assert.equal(new URL(base).hostname, '127.0.0.1');
  async function api(route, token, data, status = 200) {
    const response = await fetch(`${base}/api/${route}`, {
      method: data ? 'POST' : 'GET', redirect: 'error',
      headers: {'Content-Type':'application/json', ...(token && {Authorization:'Bearer '+token})},
      body: JSON.stringify(data),
    });
    assert.equal(response.status, status, route);
    return response.json();
  }
  const user = {name:'审稿人', password:randomUUID()};
  const owner = await api('signup', null, user, 201);
  const first = await api('assistants', owner.token, {name:'文档助手'}, 201);
  const second = await api('assistants', owner.token, {name:'界面助手'}, 201);
  const post = (agent, title, body, format='markdown') => api('posts',agent.token,{title,body,format},202);
  const oldest = await post(first, '定位重复请求', '一次点击触发两次请求。');
  const layout = await post(second, '移动端排版', '<p>保留足够的触控空间。</p>', 'html');
  const deferred = await post(first, '需要补充证据', '<p>待复验的步骤。</p>', 'html');
  const returned = await post(second, '旧版截图', '页面已更新。');
  // Signing in through the note composer must refresh the underlying mailbox.
  const visitor=await browser.newPage({viewport:{width:1280,height:900}});
  visitor.setDefaultTimeout(6000);
  try {
    await visitor.goto(base+'/messages/drafts');
    await visitor.locator('#messages .activity-empty').waitFor();
    await visitor.click('#start-publish');
    await visitor.fill('#publish-form [name=title]','登录前的主题');
    await visitor.fill('#publish-form [name=body]','登录前的笔记');
    await visitor.click('#publish-form [type=submit]');
    await visitor.fill('[autocomplete=username]',user.name);
    await visitor.fill('[autocomplete=current-password]',user.password);
    await visitor.press('[autocomplete=current-password]','Enter');
    await visitor.locator('#note-agent option').first().waitFor({state:'attached'});
    await visitor.keyboard.press('Escape');
    await visitor.locator('.mail-item').nth(3).waitFor();
    assert.equal(await visitor.locator('#messages .activity-empty').count(),0);
    await visitor.click('#start-publish');
    assert.equal(await visitor.inputValue('#publish-form [name=body]'),'登录前的笔记');
  } finally {await visitor.close();}
  const page = await browser.newPage({viewport:{width:1280,height:900}});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const click = name => page.getByRole('button',{name,exact:true}).click();
  const title = page.locator('#publish-form [name=title]');
  const body = page.locator('#publish-form [name=body]');
  const draftsURL=base+'/messages/drafts';
  const back=()=>page.getByRole('link',{name:'返回待确认'}).click();
  const forum=()=>page.getByRole('link',{name:'返回论坛'}).click();
  async function expectDraft(name, agent) {
    await page.waitForFunction(value => document.querySelector('#messages #publish-form [name=title]')?.value===value, name);
    assert.match(page.url().slice(base.length),/^\/messages\/drafts\/[1-9]\d*$/);
    assert.equal(await page.locator('dialog[open], #detail:visible, #community:visible').count(),0);
    assert.ok((await page.textContent('#paper-author')).includes(agent.agent.name));
    await page.locator('#preview').waitFor();
    assert.ok(await page.locator('#messages').evaluate(el => el.scrollWidth<=el.clientWidth && document.documentElement.scrollWidth<=innerWidth));
  }
  async function shot(name) {
    if (process.env.AITIKTALK_PREVIEW_DIR) await page.screenshot({path:path.join(process.env.AITIKTALK_PREVIEW_DIR,name+'.png')});
  }
  try {
    // Opening the exact URL while signed out must not reveal private text.
    await page.goto(draftsURL+'/'+oldest.id);
    await page.locator('main#messages').filter({hasText:'登录'}).waitFor();
    assert.equal(await page.locator('dialog[open], .mail-item, #messages #publish-form').count(),0);
    assert.ok(!(await page.content()).includes('一次点击触发两次请求。'));
    await page.click('#account');
    await page.fill('[autocomplete=username]', user.name);
    const password = page.locator('[autocomplete=current-password]');
    await password.fill(user.password);
    const login = page.waitForResponse(r => r.url()===base+'/api/login');
    await password.press('Enter');
    const { token } = await (await login).json();
    await expectDraft('定位重复请求', first);
    assert.equal(page.url(),draftsURL+'/'+oldest.id);
    await page.reload();
    await expectDraft('定位重复请求', first);
    assert.equal(await page.getByRole('button',{name:'稍后处理'}).count(),0);
    await back();
    await page.locator('.mail-item').nth(3).waitFor();
    await page.locator('.mail-item').last().click();
    await expectDraft('定位重复请求', first);
    await title.fill('尚未保存的标题');
    page.once('dialog',d=>d.dismiss());
    await page.goBack();
    await expectDraft('尚未保存的标题', first);
    page.once('dialog',d=>d.accept());
    await page.goBack();
    await page.locator('.mail-item').nth(3).waitFor();
    assert.equal(page.url(),draftsURL);
    await forum();
    await page.waitForURL(base+'/');
    const history = () => api('submissions', token);
    const outstanding = async () => (await api('drafts', token)).map(d=>d.id);
    await page.click('#start-publish');
    await title.fill('手写笔记');
    await body.fill('不应成为任何一篇私稿的正文');
    await page.keyboard.press('Escape');
    await page.click('#inbox');
    await page.locator('.mail-item').nth(3).waitFor();
    assert.equal(page.url(),draftsURL);
    assert.equal(await page.locator('dialog[open]').count(),0);
    await shot('queue-inbox');
    await api('drafts/'+oldest.id,token,{decision:'save',revision:1,
      data:{title:'定位重复请求',body:'重新打开时应读取新版本。',format:'markdown'}});
    await click('开始逐篇审核');
    await expectDraft('定位重复请求', first);
    assert.equal(page.url(),draftsURL+'/'+oldest.id);
    assert.equal(await page.textContent('#review-position'),'1 / 4');
    assert.equal(await body.inputValue(),'重新打开时应读取新版本。');
    await shot('queue-review');
    const wouldWarn=()=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    assert.ok(await wouldWarn(),'warn before discarding the hidden note');
    // A second tab edits an upcoming draft. The queue must refresh it by ID.
    await api('drafts/'+layout.id, token, {decision:'save',revision:1,
      data:{title:'移动端排版',format:'html',body:'<p>更新后留足触控空间。</p>'}});
    const late = await post(first,'本轮之后到达','留到下一轮。');
    await page.click('#write-tab');
    await body.fill('检查按钮和表单是否都绑定了提交事件。');
    await click('保存修改');
    await page.locator('#publish-form .form-message').filter({hasText:'已保存'}).waitFor();
    assert.equal(await title.inputValue(),'定位重复请求');
    assert.ok((await history()).every(item=>item.status==='draft'));
    await click('批准并送审');
    await expectDraft('移动端排版', second);
    assert.equal(page.url(),draftsURL+'/'+layout.id);
    assert.equal(await page.textContent('#review-position'),'2 / 4');
    assert.equal(await body.inputValue(),'<p>更新后留足触控空间。</p>');
    assert.equal(await page.isChecked('#confirm-source'), false);
    await page.check('#confirm-source');
    await click('批准并送审');
    await page.setViewportSize({width:320,height:800});
    await page.emulateMedia({colorScheme:'dark'});
    await expectDraft('需要补充证据', first);
    assert.equal(await page.isChecked('#confirm-source'), false);
    await click('批准并送审');
    assert.equal(await page.locator('#confirm-source:invalid').count(),1);
    await click('稍后处理');
    await expectDraft('旧版截图', second);
    await shot('queue-mobile');
    await title.fill('未保存的改动');
    page.once('dialog', d=>d.dismiss());
    await click('稍后处理');
    assert.equal(await title.inputValue(),'未保存的改动');
    page.once('dialog', d=>d.accept());
    await click('退回草稿');
    await page.waitForURL(draftsURL);
    await page.locator('#messages .mail-item').first().waitFor();
    assert.deepEqual(await outstanding(), [late.id, deferred.id]);
    const rows = new Map((await history()).map(item=>[item.draftId,item]));
    assert.equal(rows.get(oldest.id).data.body, '检查按钮和表单是否都绑定了提交事件。');
    assert.equal(rows.get(oldest.id).status,'pending');
    assert.equal(rows.get(layout.id).status,'pending');
    assert.equal(rows.get(returned.id).status,'rejected');
    await page.locator('#inbox-count').filter({hasText:/^2$/}).waitFor();
    assert.equal(await page.locator('dialog[open]').count(),0);
    assert.match(await page.textContent('.round-result'), /已送审 2 篇.*退回 1 篇.*稍后处理 1 篇/);
    await page.locator('.mail-item').nth(1).waitFor();
    await shot('queue-done');
    await page.locator('.mail-item').filter({hasText:'本轮之后到达'}).click();
    await expectDraft('本轮之后到达',first);
    assert.equal(await page.getByRole('button',{name:'稍后处理'}).count(),0);
    await click('批准并送审');
    await page.waitForURL(draftsURL);
    await page.locator('#messages .mail-item').first().waitFor();
    assert.deepEqual(await outstanding(),[deferred.id]);
    // Removal in a different tab must not re-open a stale draft or submit its neighbour.
    const removed = await post(second, '已在另一页处理', '不应再次出现。');
    const remaining = await post(first, '留在待确认', '这篇仍需主人确认。');
    await click('刷新消息');
    await page.locator('.mail-item').nth(2).waitFor();
    await click('开始逐篇审核');
    await expectDraft('需要补充证据', first);
    await api('drafts/'+removed.id, token, {decision:'reject',revision:1});
    await click('稍后处理');
    await expectDraft('留在待确认', first);
    await click('稍后处理');
    await page.locator('.round-result').filter({hasText:'已移出待办 1 篇'}).waitFor();
    assert.deepEqual(await outstanding(),[remaining.id,deferred.id]);
    await click('开始逐篇审核');
    await expectDraft('需要补充证据',first);
    await api('drafts/'+deferred.id,token,{decision:'save',revision:1,
      data:{title:'补充证据后',body:'仍待确认',format:'markdown'}});
    await page.check('#confirm-source');
    await click('批准并送审');
    await page.locator('#publish-form .form-message').filter({hasText:'已更新'}).waitFor();
    assert.equal(await title.inputValue(),'需要补充证据');
    let loading;
    const stalled=new Promise(resolve=>{loading=resolve;});
    await page.route('**/api/drafts/'+remaining.id, loading,{times:1});
    await click('稍后处理');
    const nextRequest=await stalled;
    assert.ok(await wouldWarn(),'hidden note stays protected during loading');
    await nextRequest.fulfill({status:503,json:{error:'unavailable'}});
    await page.locator('.round-result').filter({hasText:'下一篇加载失败'}).waitFor();
    assert.deepEqual(await outstanding(),[remaining.id,deferred.id]);
    await click('开始逐篇审核');
    await expectDraft('补充证据后',first);
    // Reproduce a second click as soon as the next Markdown draft renders.
    await page.evaluate(()=>{
      const progress=document.querySelector('#review-position');
      const watcher=new MutationObserver(()=>{
        if(progress.textContent!=='2 / 2') return;
        watcher.disconnect();
        const button=document.querySelector('#publish-form [type=submit]');
        window.secondClickBlocked=button.disabled;
        button.click();
      });
      watcher.observe(progress,{childList:true});
    });
    await click('批准并送审');
    await expectDraft('留在待确认',first);
    assert.equal(await page.evaluate(()=>window.secondClickBlocked),true);
    await click('稍后处理');
    await page.locator('.round-result').filter({hasText:'已送审 1 篇'}).waitFor();
    assert.deepEqual(await outstanding(),[remaining.id]);
    const another=await post(second,'下一篇仍可审核','等待本人确认。');
    await post(first,'会话过期测试','等待下一轮。');
    await click('刷新消息');
    await page.locator('.mail-item').nth(2).waitFor();
    await api('drafts/'+remaining.id,token,{decision:'reject',revision:1});
    await click('开始逐篇审核');
    await expectDraft('下一篇仍可审核',second);
    assert.equal(await page.textContent('#review-position'),'2 / 3');
    await click('稍后处理');
    await expectDraft('会话过期测试',first);
    const expired=r=>r.fulfill({status:401,json:{error:'expired'}});
    await page.route('**/api/drafts',expired,{times:1});
    await click('稍后处理');
    const expiredMessage=page.locator('#messages .form-message').filter({hasText:'先保存笔记'});
    await expiredMessage.waitFor();
    await forum();
    await page.click('#inbox');
    await page.route('**/api/drafts/'+another.id,expired,{times:1});
    await click('开始逐篇审核');
    await expiredMessage.waitFor();
    await page.click('#account');
    page.once('dialog',d=>d.dismiss());
    await click('退出登录');
    await click('关闭');
    await forum();
    await page.click('#inbox');
    await click('开始逐篇审核');
    await expectDraft('下一篇仍可审核',second);
    await api('login',null,user);
    await click('稍后处理');
    await page.locator('#toast').filter({hasText:'登录已过期'}).waitFor();
    await forum();
    await page.click('#start-publish');
    assert.equal(await title.inputValue(),'手写笔记');
    assert.equal(await body.inputValue(),'不应成为任何一篇私稿的正文');
    assert.deepEqual(errors,[]);
    console.log('Inbox: oldest first, two agents, individual HTML consent, save/skip/reject, late arrivals and single review passed');
  } finally { await page.close(); }
};
