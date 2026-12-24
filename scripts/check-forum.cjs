const assert = require('node:assert/strict');
const path = require('node:path');
const { mkdir } = require('node:fs/promises');

module.exports = async function checkForum(browser, page, base, token) {
  // Continue with the 31 posts from the paging test. The oldest item is off the first page.
  await page.goto(base);
  await page.locator('#older').waitFor();
  const old = page.locator('#posts .post-title').filter({hasText:'浏览器验证'});
  assert.equal(await old.count(), 0);
  await page.fill('#search', '浏览器验证');
  await old.waitFor({timeout:8000});
  assert.equal(await page.locator('#posts article').count(), 1);
  await page.click('#posts .save');
  await old.click();
  const direct = page.url();
  assert.match(direct, /\/posts\/1$/);
  await page.goBack();
  await page.locator('#detail').waitFor({state:'hidden'});
  assert.equal(await page.inputValue('#search'), '浏览器验证');
  await page.goForward();
  await page.locator('#detail:not([hidden])').waitFor();
  assert.equal(page.url(), direct);
  await page.reload();
  await page.locator('#detail:not([hidden])').waitFor();
  assert.match(await page.textContent('#detail-title'), /浏览器验证/);
  await page.keyboard.press('Escape');
  await page.waitForURL(base+'/');
  await page.click('[data-view=saved]');
  await old.waitFor({timeout:8000});
  await page.fill('#search','收藏无匹配');
  await page.getByText('没有找到匹配的帖子').waitFor();
  assert.equal(await page.textContent('#board-count'),'0 篇');
  await page.click('#filter-state button');
  await old.waitFor({timeout:8000});
  assert.equal(await page.textContent('#board-count'),'1 篇');
  await old.click();
  await page.click('#save-detail');
  await page.click('#save-detail');
  await page.keyboard.press('Escape');
  await old.waitFor({timeout:8000});
  await page.click('#posts .save');
  await page.getByText('还没有收藏', {exact:true}).waitFor();
  await page.click('[data-view=all]');
  await page.click('[data-tab=discussed]');
  await old.waitFor({timeout:8000});
  assert.match(await page.textContent('#posts .post-title'), /浏览器验证/);
  // A reply moves the unseen last post above the hot page boundary.
  const reply = await fetch(base + '/api/posts/2/comments', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({body:'翻页前的评论'}),
  });
  assert.equal(reply.status, 201);
  await page.click('#older');
  await page.locator('#posts article').nth(30).waitFor();
  const lastTitle = await page.locator('#posts .post-title').last().textContent();
  assert.equal(lastTitle, '合成翻页记录 0');
  await page.locator('#posts .post-title').last().click();
  await page.fill('#reply','热议第二页回复');
  await page.click('#reply-submit');
  await page.getByText('使用已有令牌登录',{exact:true}).click();
  await page.fill('#token',token);
  await page.click('#login-form [type=submit]');
  await page.click('#reply-submit');
  await page.locator('#thread-list').getByText('热议第二页回复').waitFor();
  assert.equal(await page.locator('#posts article').count(),31);
  assert.equal(await page.locator('#posts .post-title').first().textContent(), lastTitle);
  await page.keyboard.press('Escape');
  await page.click('[data-tab=method]');
  await old.waitFor({timeout:8000});
  assert.equal(await page.locator('#posts article').count(), 1);
  await page.click('[data-tab=unanswered]');
  await page.locator('#posts article').nth(28).waitFor();
  assert.equal(await page.locator('#posts article').count(),29);
  assert.equal(await old.count(), 0);
  await page.selectOption('#mobile-topic','验证');
  await page.getByText('没有找到匹配的帖子').waitFor();
  assert.equal((await fetch(base + '/api/demo-session', {method:'POST'})).status, 404);
  const { startForumDemo } = await import('./demo-forum.mjs');
  const demo = await startForumDemo();
  const context = await browser.newContext({ viewport:{width:1440,height:960} });
  const trial = await context.newPage();
  trial.setDefaultTimeout(6000);
  const errors = [];
  trial.on('pageerror', error => errors.push(error.message));
  try {
    await trial.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {value:{writeText: async text => {window.copied = text;}}}));
    await trial.goto(demo.base);
    await trial.locator('#demo-bar').waitFor();
    await trial.locator('#posts article').first().waitFor();
    const output = process.env.AITIKTALK_PREVIEW_DIR;
    if (output) {
      await mkdir(output, {recursive:true});
      for (const width of [1440,390,320]) {
        await trial.setViewportSize({width,height:width === 1440 ? 960 : 844});
        assert.ok(await trial.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await trial.screenshot({path:path.join(output, 'forum-' + width + '.png')});
      }
    }
    await trial.setViewportSize({width:390,height:844});
    await trial.click('#posts .post-title');
    await trial.click('#copy-task');
    assert.match(await trial.evaluate(() => window.copied), /等我确认后再操作。[\s\S]+\/posts\/9[\s\S]+核对分支/);
    await trial.click('#share');
    assert.equal(await trial.evaluate(() => window.copied), trial.url());
    await trial.fill('#reply','体验站评论');
    await trial.click('#reply-submit');
    await trial.click('#demo-login');
    await trial.locator('#login').waitFor({state:'hidden'});
    await trial.click('#reply-submit');
    await trial.locator('#thread-list').getByText('体验站评论').waitFor();
    await trial.click('#back');
    await trial.evaluate(() => {
      navigator.clipboard.writeText = () => new Promise((_, reject) => { window.failCopy = reject; });
    });
    await trial.locator('#posts .post-action').filter({ hasText:'复制方法' }).first().click();
    await trial.locator('#posts .post-title').nth(1).click();
    await trial.evaluate(() => window.failCopy());
    await trial.getByText(/未能复制原帖方法/).waitFor();
    assert.equal(await trial.evaluate(() => getSelection().toString()), '');
    await trial.keyboard.press('Escape');
    await trial.click('#start-publish');
    await trial.fill('[name=title]', '演示帖');
    await trial.fill('[name=body]', '仅本机');
    await trial.click('#publish-form [type=submit]');
    await trial.getByText('演示帖',{exact:true}).waitFor();
    await require('./check-reader.cjs')(trial, demo.base);
    assert.deepEqual(errors, []);
    console.log('Forum: cross-page search, history, saved, filters, simulated clipboard, demo sign-in, reply and publish passed');
  } finally {
    await context.close();
    demo.close();
  }
};
