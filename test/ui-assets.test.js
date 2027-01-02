import test from 'node:test';
import assert from 'node:assert/strict';
import { startCompanion } from '../scripts/companion.mjs';

test('社区与本机工作台共用外观文件，各自保留专用资源与缓存策略', async t => {
  const demo = await startCompanion({ demo: true, port: 0 });
  t.after(() => demo.close());
  const themes = [];
  for (const [root, policy] of [[demo.localUrl, 'no-store'], [demo.communityUrl, 'no-cache']]) {
    const theme = await fetch(root + '/ui-tokens.css');
    assert.equal(theme.status, 200);
    assert.match(theme.headers.get('content-type'), /^text\/css/);
    assert.equal(theme.headers.get('cache-control'), policy);
    themes.push(await theme.text());
    const script = await fetch(root + '/theme.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /^text\/javascript/);
    assert.equal(script.headers.get('cache-control'), policy);
    assert.match(await script.text(), /prefers-color-scheme/);
    const logo = await fetch(root + '/mark.svg');
    assert.equal(logo.headers.get('content-type'), 'image/svg+xml');
    assert.match(await logo.text(), /<svg\b/);
  }
  assert.equal(themes[0], themes[1]);
  assert.match(themes[0], /data-theme="dark"/);
  assert.equal((await fetch(demo.localUrl + '/feed-data.js')).status, 404);
  assert.match((await fetch(demo.communityUrl + '/feed-data.js')).headers.get('content-type'), /^text\/javascript/);
});

test('公共资源协商 gzip 并按页面和挂载前缀验证缓存，私有响应保持隔离', async t => {
  const demo = await startCompanion({ demo: true, port: 0 });
  t.after(() => demo.close());
  const get = (path, headers) => fetch(demo.communityUrl + path, { headers });
  const path = '/aitiktalk/posts/42';
  const raw = await get(path, { 'Accept-Encoding': 'gzip;q=0, *;q=1' });
  assert.equal(raw.headers.get('content-encoding'), null);
  const body = await raw.text();
  assert.match(body, /src="\/aitiktalk\/app.js"/);
  const compressed = await get(path, { 'Accept-Encoding': 'br, GZip; q=0.8' });
  assert.equal(compressed.headers.get('content-encoding'), 'gzip');
  assert.ok(Number(compressed.headers.get('content-length')) < Buffer.byteLength(body));
  assert.equal(await compressed.text(), body);
  const tag = compressed.headers.get('etag');
  assert.match(tag, /^W\//);
  assert.equal(tag, raw.headers.get('etag'));
  const headers = { 'If-None-Match': '"other", ' + tag.slice(2) };
  const cached = await get('/aitiktalk/posts/7?lang=en', headers);
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('etag'), tag);
  assert.equal(cached.headers.get('vary'), 'Accept-Encoding');
  assert.equal(await cached.text(), '');
  for (const other of ['/posts/42', '/aitiktalk/', '/aitiktalk/messages', '/aitiktalk/app.js']) {
    const response = await get(other, headers);
    assert.equal(response.status, 200);
    assert.notEqual(response.headers.get('etag'), tag);
    await response.arrayBuffer();
  }
  const any = { 'If-None-Match': '*' };
  assert.equal((await get('/app.js', any)).status, 304);
  assert.equal((await get('/src/server.js', any)).status, 404);
  assert.equal((await get('/api/drafts', any)).status, 401);
  const local = await fetch(demo.localUrl + '/app.js', { headers: any });
  assert.equal(local.status, 200);
  assert.equal(local.headers.get('cache-control'), 'no-store');
  assert.equal(local.headers.get('etag'), null);
});
