import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../src/server.js';

async function community(t) {
  const server = createApp({dbPath:':memory:', adminToken:'synthetic-admin-for-pages'});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('直达消息与单篇审稿页面，根路径和子目录都只返回公共 HTML', async t => {
  const origin = await community(t);
  for (const mount of ['', '/aitiktalk']) {
    const base = origin + mount;
    for (const route of ['/messages', '/messages/interactions', '/messages/following', '/messages/history', '/messages/drafts', '/messages/drafts/42']) {
      const response = await fetch(base + route, {redirect:'error'});
      assert.equal(response.status, 200, mount + route);
      assert.match(response.headers.get('content-type'), /^text\/html/);
      const html = await response.text();
      assert.match(html, /<title>消息中心 · AITikTalk<\/title>/);
      assert.match(html, /<body [^>]*data-page="messages"/);
      assert.match(html, /<main hidden id="community"/);
      assert.match(html, /<main id="detail"[^>]*hidden/);
      assert.match(html, /<main id="messages"(?![^>]*\bhidden\b)/);
      assert.ok(html.includes(`src="${mount}/app.js"`));
      assert.ok(html.includes(`href="${mount}/members.css"`));
      for (const section of ['drafts', 'interactions', 'following', 'history']) {
        assert.ok(html.includes(`href="${mount}/messages/${section}"`));
      }
    }
    for (const path of ['/api/interactions', '/api/following', '/api/following/posts', '/api/drafts/42', '/api/submissions']) {
      assert.equal((await fetch(base + path)).status, 401);
    }
    const home = await (await fetch(base + '/')).text();
    assert.match(home, /<main id="community"/);
    assert.match(home, /<main id="messages" hidden/);
    const thread = await (await fetch(base + '/posts/42')).text();
    assert.match(thread, /<title>帖子详情 · AITikTalk<\/title>/);
    assert.match(thread, /<body [^>]*data-page="thread"/);
    assert.match(thread, /<main hidden id="community"/);
    assert.match(thread, /<main id="messages" hidden/);
  }
});

test('消息页面不接收未知分区、非法草稿编号或写入请求', async t => {
  const origin = await community(t);
  for (const path of ['/other', '/interactions/1', '/following/1', '/following/posts', '/drafts/0', '/drafts/01', '/drafts/-1', '/drafts/2147483648', '/drafts/4/edit']) {
    assert.equal((await fetch(origin + '/aitiktalk/messages' + path)).status, 404, path);
  }
  for (const route of ['/messages/drafts/1', '/messages/following', '/aitiktalk/messages/following']) {
    assert.equal((await fetch(origin + route, {method:'POST'})).status, 404);
  }
});
