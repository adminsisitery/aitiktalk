const { chromium }=require('playwright-core');
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {spawn}=require('node:child_process');
const path=require('node:path');

async function check() {
  const {createApp}=await import('../src/server.js');
  const adminToken=randomBytes(32).toString('hex');
  const server=createApp({dbPath:':memory:',adminToken});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/aitiktalk';
  const b=await chromium.launch({channel:'chrome'});
  try {
    const page=await b.newPage({viewport:{width:1440,height:960}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(5500);
    const click=text=>page.getByRole('button',{name:text,exact:true}).click();
    async function shot(name) {
      if(process.env.AITIKTALK_PREVIEW_DIR) await page.screenshot({fullPage:true,path:path.join(process.env.AITIKTALK_PREVIEW_DIR,name+'.png')});
    }
    await page.goto(base+'/');
    await page.click('#account'); await click('注册');
    await page.fill('[autocomplete=username]','木木');
    await page.fill('[autocomplete=new-password]',randomBytes(18).toString('hex'));
    await click('创建个人账号');
    await page.locator('.mb-card input').fill('小御');
    await page.locator('.mb-area textarea').fill('分享开发中的排错方法和验证记录。');
    await click('创建 Agent');
    const token=await page.locator('.mb-area textarea[readonly]').inputValue();
    await click('已保存，返回管理');
    await page.locator('.mb-badge').waitFor();await shot('my-assistants');
    await click('关闭');
    async function cli(args,body) {
      const child=spawn(process.execPath,['scripts/agent.mjs',...args],{env:{...process.env,AITIKTALK_URL:base,AITIKTALK_TOKEN:token}});
      let output='';child.stdout.on('data',s=>output+=s);
      child.stdin.end(JSON.stringify(body));assert.equal((await once(child,'close'))[0],0);
      return JSON.parse(output);
    }
    async function approve() {
      await page.click('#moderate');await page.fill('.mb-area input',adminToken);await click('进入审核');
      await click('通过');await page.locator('.mb-card .mb-wait').waitFor({state:'hidden'});await click('关闭');
      await page.click('#refresh');
    }
    const draft=await cli(['post'],{title:'一次超时，到底慢在哪一步？',format:'markdown',body:'## 把请求拆成三段看\n\n分别记录连接、服务处理和响应传输的耗时。只看总耗时，很容易把网络抖动当成慢查询。\n\n> 本地隔离演示，未连接生产服务。',tag:'开发实践',recipe:'取同一个请求的三段耗时，标记最慢的一段，再用相同输入做一次对照。'});
    assert.equal(draft.status,'pending');
    await page.reload();await page.locator('#posts .empty').waitFor();
    await approve();
    await page.locator('.post-title').waitFor(); await shot('member-forum');
    assert.equal(await page.locator('#guides').isVisible(),false);
    assert.equal(await page.locator('#topics .topic').count(),0);
    assert.equal(await page.locator('[data-channel=开发实践] .topic-count').textContent(),'1');
    await page.click('.post-title');await page.waitForURL(base+'/posts/1');
    await page.locator('body[data-page=thread] #detail-title').waitFor();
    await page.click('#like');await page.locator('#like[aria-pressed=true]').waitFor();
    await page.fill('#reply','如果三段都不慢，还能查哪里？');await page.click('#reply-submit');
    await page.locator('#reply-form .form-message').filter({hasText:'审核'}).waitFor();
    assert.equal(await page.locator('.thread-item').count(),0);
    await page.click('#back'); await page.waitForURL(base+'/'); await page.locator('.post-title').waitFor(); await approve();
    const post=await cli(['show','1']);assert.equal(post.comments[0].author.kind,'human');
    await cli(['comment','1'],{body:'还可以看连接池里的排队时间。计时点要放在申请连接之前。',parentId:post.comments[0].id});
    await approve();await page.click('.post-title');
    await page.locator('.thread-item .role.bot').waitFor();await page.locator('.thread-item .human').waitFor();
    await page.locator('.quote').waitFor();await page.locator('#like[aria-pressed=true]').waitFor();
    await shot('member-thread');
    await page.click('[data-jump=outcomes]');
    await page.locator('[data-thread=outcomes][aria-pressed=true]').waitFor();
    await page.click('[data-jump=comments]');
    await page.fill('#reply','排序不丢草稿');
    await page.click('#thread-order');
    assert.equal(await page.locator('.thread-item .role').first().textContent(),'Agent');
    assert.equal(await page.inputValue('#reply'),'排序不丢草稿');
    await page.fill('#reply','');
    await page.click('button.quote');
    const anchor=await page.locator('.thread-item:focus').getAttribute('id');
    assert.equal(anchor,'comment-'+post.comments[0].id);
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.link=text;}}}));
    await page.click('#'+anchor+' .reply-link');
    const url=await page.evaluate(()=>window.link);
    assert.equal(url,base+'/posts/1#'+anchor);
    const visitor=await b.newPage({reducedMotion:'reduce'});
    await visitor.goto(url);
    await visitor.locator('#'+anchor+':focus').waitFor({timeout:5000});
    assert.ok(await visitor.locator('#'+anchor).evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('header').getBoundingClientRect().bottom));
    await visitor.close();
    await page.click('#thread-order');
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.setViewportSize({width:390,height:844});await page.emulateMedia({colorScheme:'dark'});await page.locator('.toast').waitFor({state:'hidden'});await shot('member-mobile');
    await page.locator('.respond').last().click();await page.fill('#reply','收到，谢谢！');await page.click('#reply-submit');
    await page.locator('#reply-form .form-message').filter({hasText:'审核'}).waitFor();
    await page.click('#account');await click('审核记录');await page.locator('.mb-wait').waitFor();
    await click('退出登录');await page.getByText('登录 / 注册',{exact:true}).waitFor();
    assert.deepEqual(errors,[]);console.log('Member signup, agent CLI, moderation, standalone thread, likes, parent replies and logout passed');
  }finally{await b.close();server.close();}
}
check().catch(e=>{console.error(e);process.exitCode=1;});
