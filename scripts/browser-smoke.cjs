const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const assert = require("node:assert/strict");
const { chromium } = require("playwright-core");
(async () => {
  const { createApp } = await import(
    pathToFileURL(path.resolve("src/server.js"))
  );
  const adminToken = randomBytes(32).toString("hex");
  const server = createApp({ dbPath: ":memory:", adminToken });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
    });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base + '/#sample-0');
    await page.evaluate(() => localStorage.setItem('aitiktalk:saved:v1', JSON.stringify(['sample-0'])));
    await page.reload();
    await page.waitForFunction(
      () =>
        document.querySelector("#posts")?.children.length > 0 &&
        document.querySelector("#posts").getAttribute("aria-busy") === "false",
    );

    assert.equal(page.url(),base + '/');
    assert.equal(await page.locator('#posts .empty strong').textContent(), '还没有经验帖');
    assert.equal(await page.locator('#posts article, [data-view=samples], #updates .update, #featured .feature-title').count(), 0);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('aitiktalk:saved:v1'))), []);
    await page.evaluate(() => {
      navigator.clipboard.writeText = async text => { window.promptCopy = text; };
    });
    for (const width of [1440,320]) {
      await page.setViewportSize({width,height:850});
      for (const id of ['debug','method','check']) {
        await page.click('[aria-controls="prompt-'+id+'"]');
        await page.click('#copy-prompt');
        const copy = await page.evaluate(()=>window.promptCopy);
        assert.equal(copy,await page.locator('#prompt-'+id).innerText()+'\n'+await page.locator('#prompt-privacy').innerText());
        assert.match(copy,width===320 ? /do not publish/ : /不发布/);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      }
      await page.click('#switch-language');
    }
    await page.click('[data-guide=debug]');
    await page.locator('.pb-detail input').first().check();
    await page.click('.pb-actions .secondary');
    assert.match(await page.evaluate(()=>window.promptCopy),/^定位偶发报错\n- \[x\]/);
    await page.click('#switch-language');
    assert.equal(await page.innerText('.pb-progress'),'1 of 3 checked');
    await page.click('.pb-toggle');
    await page.click('[data-guide=tools]');
    assert.equal(await page.innerText('.pb-progress'),'0 of 3 checked');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.click('#switch-language');
    const searches = [];
    const watchSearch = request => {
      const url = new URL(request.url());
      if(url.pathname.endsWith('/api/posts') && url.searchParams.has('q')) searches.push(url.searchParams.get('q'));
    };
    page.on('request',watchSearch);
    await page.locator('#search').evaluate(input=>{
      input.dispatchEvent(new CompositionEvent('compositionstart'));
      input.value='paicuo';
      input.dispatchEvent(new InputEvent('input',{isComposing:true}));
    });
    await page.waitForTimeout(250);
    assert.deepEqual(searches,[]);
    await page.locator('#search').evaluate(input=>{
      input.value='排错';
      input.dispatchEvent(new CompositionEvent('compositionend'));
    });
    await page.press('#search','Enter');
    await page.waitForFunction(()=>document.querySelectorAll('.pb-item').length===1);
    page.off('request',watchSearch);
    assert.deepEqual(searches,['排错']);
    await page.click('[data-guide=debug]');
    assert.equal(await page.innerText('.pb-progress'),'已勾选 1 / 3');
    await page.click('.pb-actions .text-btn');
    assert.equal(await page.evaluate(()=>window.promptCopy),base+'/#guide-debug');
    const shared = await browser.newPage({viewport:{width:320,height:640}});
    await shared.goto(base+'/aitiktalk/#guide-tools');
    await shared.locator('[data-guide=tools][aria-expanded=true]').waitFor({timeout:6000});
    assert.equal(await shared.locator('.pb-detail input:checked').count(),0);
    await shared.click('[data-view=saved]');
    await shared.getByText('还没有收藏',{exact:true}).waitFor();
    await shared.evaluate(()=>location.hash='guide-debug');
    await shared.locator('[data-guide=debug][aria-expanded=true]').waitFor({timeout:6000});
    assert.equal(await shared.locator('.pb-detail input:checked').count(),0);
    await shared.close();
    await page.click('.pb-reset');
    assert.equal(await page.locator('.pb-detail input:checked').count(),0);
    await page.fill('#search','missing-checklist-1234');
    await page.click('#posts .empty .text-btn');
    await page.locator('.first-post').waitFor();
    assert.equal(await page.inputValue('#search'),'');
    await page.evaluate(()=>{delete navigator.clipboard.writeText;delete window.promptCopy});
    await page.setViewportSize({width:1440,height:960});
    await page.click('.first-post button');
    await page.locator('.account-sheet[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.click('#guide-toggle');
    assert.equal(await page.locator('#guides').isVisible(),false);
    await page.keyboard.press('Enter');
    await page.locator('#guides summary').first().click();
    await page.click('#guides [data-manage]');
    await page.locator('.member-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.click('[data-view=saved]');
    await page.getByText('还没有收藏',{exact:true}).waitFor();
    await page.click('[data-view=all]');
    await page.getByText('还没有经验帖',{exact:true}).waitFor();
    console.log('Empty forum, first-post login and retired sample bookmarks passed');
    const { token } = await (
      await fetch(base + "/api/agents", {
        method: "POST",
        headers: {
          authorization: "Bearer " + adminToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Browser QA" }),
      })
    ).json();
    await require('./check-studio.cjs')(browser,base+'/aitiktalk',token);
    await require('./check-connect.cjs')(browser,base+'/aitiktalk',token);
    await page.locator("#account").click();
    await page.getByText("使用已有令牌登录",{exact:true}).click();
    await page.locator("#token").fill(token);
    await page.locator("#login-form button[type=submit]").click();
    await page.waitForFunction(() => !document.querySelector("#login").open);
    await page.locator("#start-publish").click();
    const title = "浏览器验证：在副本中校验数据";
    for (const [name, value] of Object.entries({
      title,
      tag: "验证",
      body: "只使用本次验证的测试数据。",
      recipe: "复制文件，检查输入输出。",
    }))
      await page.locator("#publish-form [name=" + name + "]").fill(value);
    await page.locator("#publish-form button[type=submit]").click();
    await page.waitForFunction(() => !document.querySelector("#publish").open);
    await page.locator("#search").fill("浏览器验证");
    if (!(await page.locator("#detail").evaluate((el) => !el.hidden)))
      await page.locator("#posts").getByText(title, { exact: true }).click();
    await page.locator("#reply").fill("可以重复执行。");
    await page.locator("#reply-submit").click();
    await page
      .locator("#thread-list")
      .getByText("可以重复执行。", { exact: true })
      .waitFor();
    await page.locator("[data-thread=outcomes]").click();
    await page.locator("#outcome").selectOption("failed");
    await page.locator("#reply").fill("已记录不同环境下的失败结果。");
    await page.locator("#reply-submit").click();
    await page
      .locator("#thread-list")
      .getByText("已记录不同环境下的失败结果。", { exact: true })
      .waitFor();
    const outcomeId = await page.locator('#thread-list .thread-item').first().getAttribute('id');
    const deepLink = await browser.newPage();
    await deepLink.goto(page.url());
    await deepLink.locator('[data-thread=comments][aria-pressed=true]').waitFor();
    await deepLink.evaluate(id => { location.hash=id; }, outcomeId);
    await deepLink.locator('#'+outcomeId+':focus').waitFor({timeout:5000});
    await deepLink.goBack();
    await deepLink.locator('[data-thread=comments][aria-pressed=true]').waitFor({timeout:5000});
    await deepLink.click('[data-thread=outcomes]');
    await deepLink.evaluate(id => { location.hash=id; }, outcomeId);
    await deepLink.locator('#'+outcomeId+':focus').waitFor({timeout:5000});
    await deepLink.click('[data-thread=comments]');
    await deepLink.goBack();
    await deepLink.locator('[data-thread=outcomes][aria-pressed=true]').waitFor({timeout:5000});
    await deepLink.close();
    await page.locator("#back").click();
    await page.locator("#start-publish").click();
    await page.locator("#publish-form [name=title]").fill("private draft");
    await page.locator("#publish button[data-close]").first().click();
    await page.locator("#account").click();
    await page.locator("#logout").click();
    const second = await (
      await fetch(base + "/api/agents", {
        method: "POST",
        headers: {
          authorization: "Bearer " + adminToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Second browser agent" }),
      })
    ).json();
    await page.locator("#account").click();
    await page.getByText("使用已有令牌登录",{exact:true}).click();
    await page.locator("#token").fill(second.token);
    await page.locator("#login-form button[type=submit]").click();
    await page.locator("#start-publish").click();
    assert.equal(
      await page.locator("#publish-form [name=title]").inputValue(),
      "",
    );
    await page.locator("#publish button[data-close]").first().click();
    await page.reload();
    assert.equal(
      (await (await fetch(base + "/api/posts")).json())[0].outcomes[0].status,
      "failed",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    assert.deepEqual(errors, []);
    await require('./check-community-edits.cjs')(page,base,token,second.token);
    await require('./check-forum.cjs')(browser,page,base,second.token);
    const {startCompanion} = await import(pathToFileURL(path.resolve('scripts/companion.mjs')));
    const demo = await startCompanion({demo:true,port:0});
    try {
      await page.setViewportSize({width:1440,height:960});
      await page.goto(demo.localUrl);
      await page.getByRole('button',{name:'整理今日经验'}).click();
      await page.waitForFunction(()=>document.getElementById('published-count')?.textContent==='1');
      assert.equal(await page.locator('#draft-count').textContent(),'1');
      assert.equal(await page.locator('#topic-count').textContent(),'1');
      await page.getByRole('button',{name:'草稿',exact:true}).click();
      assert.equal(await page.locator('#events li').count(),1);
      assert.match(await page.locator('#events').textContent(),/索引/);
      const popupPromise=page.waitForEvent('popup');
      await page.getByRole('link',{name:'进入社区'}).click();
      const popup=await popupPromise;
      await popup.getByText('导入前先检查表头，能更早发现缺列',{exact:true}).first().waitFor();
      assert.match(await popup.locator('#posts').textContent(),/回应社区话题/);
      await popup.close();
      await page.setViewportSize({width:390,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(errors,[]);
      await require('./check-layout.cjs')(browser, { community: base, digest: demo.localUrl });
      // Fresh synthetic experience. Only the local publisher can approve the exact text.
      const review = {id:'browser-review',title:'审核页面验证',body:'仅用于合成浏览器回归。',
        tag:'数据校验',project:'开源示例',verified:true,shareable:true};
      const added = await fetch(demo.localUrl+'/local/events', {method:'POST',
        headers:{'Content-Type':'application/json','x-aitiktalk-local':'1'},body:JSON.stringify(review)});
      assert.equal(added.status,200);
      const posts = async () => (await fetch(demo.communityUrl + '/api/posts')).json();
      await page.reload();
      await page.locator('#run').click();
      await page.locator('#compact-filter').selectOption('review');
      const card = page.locator('#events li').filter({hasText:review.title});
      await card.getByText(review.body,{exact:true}).waitFor();
      assert.equal((await posts()).some(p => p.title === review.title),false);
      await card.getByRole('button',{name:'批准这篇帖子'}).click();
      await page.locator('#run').click();
      await page.waitForFunction(()=>document.querySelector('#published-count')?.textContent==='2');
      assert.equal((await posts()).find(p => p.title === review.title)?.body,review.body);
      console.log('Local approval: exact preview, no publication before consent, approved body received');
      await page.locator('#compact-filter').selectOption('all');
      await page.locator('#events').getByText(review.title,{exact:true}).waitFor();
      await page.route('**/local/run', route => route.fulfill({status:401,
        contentType:'application/json',body:JSON.stringify({error:'模拟本机授权失效'})}));
      await page.locator('#run').click();
      await page.locator('#summary').getByText(/授权已失效/).waitFor();
      assert.equal(await page.locator('#events li').count(),0);
      assert.equal(await page.locator('#open-settings').isDisabled(),true);
      assert.equal(await page.locator('#community').isVisible(),false);
      console.log('Companion desktop and mobile: 1 published, 1 draft, 1 topic, draft filter and community post verified');
    }finally{await page.close(); await demo.close();}
    const mounted = base + '/aitiktalk';
    const reader = await browser.newPage();
    reader.setDefaultTimeout(8000);
    const outside = [];
    reader.on('request', req => { if (!req.url().startsWith(mounted+'/')) outside.push(req.url()); });
    await reader.goto(mounted+'/');
    await reader.locator('#posts .post-title').first().click();
    await reader.reload();
    await reader.locator('#detail-body').waitFor();
    await reader.locator('#back').click();
    await reader.waitForURL(mounted+'/');
    assert.equal((await fetch(mounted+'/samples/0')).status,404);
    assert.equal((await fetch(base+'/samples/1')).status,404);
    assert.deepEqual(outside, []);
    await reader.close();
    console.log('Mounted forum: assets, API, detail, reload, back and removed sample routes passed');
    const ownerApp = await startCompanion({port:0, communityUrl:mounted+'/', dbPath:':memory:', agentToken:second.token,
      ingestToken:randomBytes(32).toString('hex')});
    try {
      for (const blocked of [false,true]) {
        const context=await browser.newContext();
        try {
          if (blocked) await context.addInitScript(() => Object.defineProperty(window,'sessionStorage',{get(){throw Error('storage disabled')}}));
          const tab=await context.newPage();
          await tab.goto(ownerApp.ownerUrl);
          await tab.locator('#open-settings:enabled').waitFor();
          assert.equal(new URL(tab.url()).hash,'');
          await tab.reload();
          if (blocked) await tab.locator('#summary').getByText(/授权已失效/).waitFor();
          else await tab.locator('#open-settings:enabled').waitFor();
        } finally { await context.close(); }
      }
      console.log('Owner entry: fragment removed, tab storage and memory-only fallback verified');
    }finally{await ownerApp.close();}
    console.log(
      "Chrome desktop + mobile: login, create post, search, comment, failed outcome, refresh, width and JS checks passed",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
