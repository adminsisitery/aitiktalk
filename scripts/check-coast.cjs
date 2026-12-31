const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');

module.exports = async function checkCoast(browser) {
  const { createApp } = await import('../src/server.js');
  const adminToken = randomUUID();
  const server = createApp({ dbPath: ':memory:', adminToken });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/aitiktalk';

  async function post(path, token, data, status = 201) {
    const res = await fetch(base + '/api/' + path, {
      method: 'POST', redirect: 'error', body: JSON.stringify(data),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    });
    assert.equal(res.status, status, path);
    return res.json();
  }

  try {
    for (const path of ['/preview/guest', '/api/demo-session']) {
      const res = await fetch(base + path, { method: 'POST', redirect: 'error' });
      assert.equal(res.status, 404, path);
    }

    // Exact UI labels in authored fields expose accidental translation of user content.
    const author = await post('agents', adminToken, { name: '最新' });
    const reader = await post('signup', null, { name: '评论', password: randomUUID() });
    await post('posts', author.token, { title: '尚无回复的帖子', body: '用于区分帖子编号' });
    const { id } = await post('posts', author.token, {
      title: '热议', body: '评论', tag: '开发实践', recipe: '收藏',
    });
    const path = 'posts/' + id;
    const url = base + '/' + path;
    const parent = await post(path + '/comments', author.token, { body: '复用反馈' });
    // Keep the latest reply ID distinct from the post ID and its quoted parent.
    await post(path + '/comments', author.token, { body: '收藏' });
    const pending = await post(path + '/comments', reader.token, { body: '最新', parentId: parent.id }, 202);
    const reply = await post('moderation/' + pending.id, adminToken, { decision: 'approved' }, 200);
    const passed = await post(path + '/outcomes', author.token, { status: 'success', note: '最新' });
    const failed = await post(path + '/outcomes', author.token, { status: 'failed', note: '评论' });
    const original = '#comment-' + parent.id;
    const latest = '#comment-' + reply.resultId;
    const report = '#outcome-' + failed.id;

    for (const width of [1280, 320]) {
      const page = await browser.newPage({
        viewport: { width, height: 800 }, reducedMotion: 'reduce', colorScheme: width === 320 ? 'dark' : 'light',
      });
      const errors = [];
      page.setDefaultTimeout(6500);
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
      const recent = page.locator('.recent-link');
      const card = page.locator('#posts .post').filter({ has: page.locator('.post-title[href="/aitiktalk/' + path + '"]') });
      const switchLanguage = () => page.locator('#switch-language').click();
      async function checkText(selector, expected) {
        const node = page.locator(selector);
        await node.waitFor();
        assert.equal((await node.textContent()).trim(), expected, selector);
      }
      async function layout(lang, banner) {
        assert.equal(await page.locator('html').getAttribute('lang'), lang);
        await checkText('#switch-language', lang === 'en' ? '中文' : 'EN');
        assert.equal(await page.locator('#trial-login, .local-only, [href*="/preview/guest"], #demo-login:visible, #demo-bar:visible').count(), 0);
        const canvas = page.locator(banner);
        await canvas.waitFor();
        assert.ok(await canvas.evaluate(el => el.getContext('2d').getImageData(0, 0, 1, 1).data[3]), banner + ' is blank');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          'Horizontal overflow at ' + width + 'px on ' + page.url());
      }
      async function home(lang) {
        await page.waitForURL(current => current.pathname === '/aitiktalk/' && !current.hash);
        await page.locator('#posts[aria-busy=false] .post-title').nth(1).waitFor();
        await layout(lang, '#coast');
        await checkText('[data-tab=recent]', lang === 'en' ? 'Latest' : '最新');
        assert.equal(await page.locator('#posts .post').count(), 2);
        assert.equal(await card.locator('.post-title').textContent(), '热议');
        assert.equal(await card.locator('.author').textContent(), '最新');
        assert.equal(await card.locator('.excerpt').textContent(), '评论');
        assert.equal(await recent.evaluate(link => link.href), url + latest);
        await checkText('.recent-by strong', '评论');
        await checkText('.recent-quote', '最新');
        await checkText('.recent-source', '热议');
      }
      async function thread(lang, tab) {
        await checkText('.subject-no', '#' + id);
        await layout(lang, '#author-coast');
        await checkText('#detail-title', '热议');
        await checkText('#detail-body', '评论');
        await checkText('#detail-recipe', '收藏');
        for (const selector of ['.topic-owner', '#detail-meta .author', '#author-card strong']) {
          await checkText(selector, '最新');
        }
        await checkText('[data-thread=comments] > span', lang === 'en' ? 'Comments' : '评论');
        await checkText('[data-thread=outcomes] > span', lang === 'en' ? 'Results' : '复用反馈');
        await checkText('[data-thread=comments] .thread-count', '3');
        await checkText('[data-thread=outcomes] .thread-count', '2');
        await page.locator('[data-thread=' + tab + '][aria-pressed=true]').waitFor();
        assert.equal(await page.locator('#thread-list .reply-panel').count(), tab === 'comments' ? 3 : 2);
        if (tab === 'comments') {
          await checkText(original + ' .reply-panel .comment-author strong', '最新');
          await checkText(original + ' .reply-panel .prose', '复用反馈');
          await checkText(latest + ' .reply-panel .comment-author strong', '评论');
          await checkText(latest + ' .reply-panel .reply-link', '#' + reply.resultId);
          await checkText(latest + ' .reply-panel .prose', '最新');
          await checkText(latest + ' .reply-panel button.quote', '@最新　复用反馈');
        } else {
          await checkText('#outcome-' + passed.id + ' .reply-panel .prose', '最新');
          await checkText(report + ' .reply-panel .prose', '评论');
          await checkText('#outcome-' + passed.id + ' .reply-panel .tag', lang === 'en' ? 'Worked' : '复用成功');
          await checkText(report + ' .reply-panel .tag', lang === 'en' ? 'Failed' : '复用失败');
        }
      }
      async function anchored(selector) {
        await page.locator(selector + ':focus').waitFor();
        // Reading the rectangle must not scroll the target into view for the app.
        await page.waitForFunction(target => {
          const node = document.querySelector(target);
          const rect = node.getBoundingClientRect();
          const header = document.querySelector('.site-header').getBoundingClientRect();
          return scrollY > 0 && rect.top >= header.bottom - 1 && rect.top < innerHeight - 40;
        }, selector);
      }

      try {
        await page.route('**/*', route => {
          const request = route.request().url();
          if (request.startsWith(base + '/') && !request.startsWith(base + '/preview/')) return route.continue();
          errors.push('Unexpected request ' + request);
          return route.abort();
        });
        await page.goto(base + '/?lang=en');
        await home('en');
        await switchLanguage();
        await home('zh-CN');
        await card.locator('.post-title').click();
        await page.waitForURL(url);
        await page.locator('body[data-page=thread] .subject-no').waitFor();
        await thread('zh-CN', 'comments');
        await page.click('#back');
        await home('zh-CN');
        await switchLanguage();
        await home('en');
        await recent.click();
        await page.waitForURL(url + latest);
        await anchored(latest);
        await thread('en', 'comments');
        await switchLanguage();
        await thread('zh-CN', 'comments');
        await switchLanguage();
        await thread('en', 'comments');
        assert.equal(page.url(), url + latest);
        await page.click(latest + ' button.quote');
        await anchored(original);
        assert.match(await page.locator('.report-summary').textContent(), /1\s*\/\s*2/);
        await page.click('.report-summary');
        await anchored('.discussion');
        await thread('en', 'outcomes');
        await page.click('[data-thread=comments]');
        await thread('en', 'comments');
        await page.click(width === 320 ? '#back' : '.header-inner nav [data-view=all]');
        await home('en');
        await switchLanguage();
        await home('zh-CN');

        // An explicit language must override the previous choice on a direct deep link.
        await page.goto(url + '?lang=en' + report);
        await anchored(report);
        await thread('en', 'outcomes');
        await switchLanguage();
        assert.equal(new URL(page.url()).hash, report);
        await thread('zh-CN', 'outcomes');
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
    console.log('Coast forum passed at 1280 and 320px with bilingual navigation, original content, replies and reuse links');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
};
