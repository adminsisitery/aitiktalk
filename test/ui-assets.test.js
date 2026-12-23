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
