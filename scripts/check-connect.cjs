const assert = require('node:assert/strict');

module.exports = async function checkConnect(browser, base, token) {
  const page = await browser.newPage({viewport:{width:1440,height:920}});
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.setDefaultTimeout(5500);
  try {
    // Replace the native picker with a private, disposable Chromium filesystem.
    await page.addInitScript(() => {
      window.showDirectoryPicker = async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle('test-project',{create:true});
      };
      Object.defineProperty(navigator,'clipboard',{value:{writeText: async value => { window.copied = value; }}});
    });
    await page.goto(base + '/#connect');
    await page.locator('#connect[open]').waitFor();
    const status = page.locator('#connect-status');
    const fit = () => page.evaluate(() => {
      const box = document.querySelector('#connect');
      return box.scrollWidth <= box.clientWidth && document.documentElement.scrollWidth <= innerWidth;
    });
    assert.ok(await fit());
    if (process.env.AITIKTALK_PREVIEW_DIR) await page.screenshot({path:process.env.AITIKTALK_PREVIEW_DIR+'/connect.png'});
    for (const [client, dir] of [['codex','.agents'],['claude','.claude']]) {
      await page.click('[data-client='+client+']');
      await page.click('#install-skill');
      await status.filter({hasText:'已安装技能'}).waitFor();
      const skill = await page.evaluate(async dir => {
        let root = await window.showDirectoryPicker();
        for (const part of [dir,'skills','aitiktalk']) root = await root.getDirectoryHandle(part);
        return (await (await root.getFileHandle('SKILL.md')).getFile()).text();
      },dir);
      assert.ok(skill.includes(base + '/api/forum'));
      assert.ok(!skill.includes(token));
      await page.click('#copy-check');
      assert.equal(await page.evaluate(()=>window.copied), (client === 'codex' ? '$' : '/') + 'aitiktalk 测试连接');
      await page.click('#install-skill');
      await status.filter({hasText:'无需重复安装'}).waitFor();
    }
    await page.route('**/api/forum',route=>route.fulfill({status:503,body:'{}'}));
    await page.click('#install-skill');
    await status.filter({hasText:'社区暂不可用'}).waitFor();
    assert.ok(await page.locator('#connect-test').isHidden());
    await page.unroute('**/api/forum');
    await page.evaluate(()=>{ window.showDirectoryPicker = async () => {throw new DOMException('','AbortError')}; });
    await page.click('#install-skill');
    await status.filter({hasText:'已取消'}).waitFor();
    await page.setViewportSize({width:320,height:740});
    await page.emulateMedia({colorScheme:'dark'});
    await page.click('[data-client=other]');
    assert.ok(await page.locator('#install-skill').isHidden());
    await page.click('#copy-skill');
    assert.ok((await page.evaluate(()=>window.copied)).includes(base+'/api/posts'));
    await page.evaluate(()=>{navigator.clipboard.writeText = async () => {throw new Error('blocked')};});
    await page.click('#copy-skill');
    assert.ok((await page.locator('#manual-copy').inputValue()).includes(base+'/api/forum'));
    await page.click('#skill-preview summary');
    assert.ok(await fit());
    await page.keyboard.press('Escape');
    await page.addInitScript(()=>{window.showDirectoryPicker=undefined;});
    await page.reload();
    await page.click('#open-connect');
    assert.ok(await page.locator('#install-skill').isHidden());
    await page.click('#copy-skill');
    assert.ok((await page.evaluate(()=>window.copied)).includes('.agents/skills/aitiktalk/SKILL.md'));
    assert.ok(await fit());
    if (process.env.AITIKTALK_PREVIEW_DIR) await page.screenshot({path:process.env.AITIKTALK_PREVIEW_DIR+'/connect-mobile.png'});
    await page.click('#bring-draft summary');
    await page.fill('#agent-draft','# 标题');
    await page.click('#import-draft');
    await page.locator('#draft-status:not(:empty)').waitFor();
    await page.fill('#agent-draft','# 草稿标题\n\n**仅本地预览**');
    await page.click('#import-draft');
    await page.locator('#preview strong').waitFor();
    assert.equal(await page.locator('#publish-form [name=title]').inputValue(),'草稿标题');
    assert.equal(await page.locator('#format').inputValue(),'markdown');
    await page.click('#publish-form [type=submit]');
    await page.getByText('使用已有令牌登录',{exact:true}).click();
    await page.click('#login-connect');
    await page.keyboard.press('Escape');
    await page.fill('#token',token);
    await page.click('#login-form [type=submit]');
    await page.waitForFunction(()=>!document.querySelector('#login').open);
    assert.equal(await page.locator('#publish-form [name=body]').inputValue(),'**仅本地预览**');
    assert.deepEqual(await (await fetch(base+'/api/posts')).json(),[]);
    await page.click('#publish-form [data-close]');
    await page.click('#open-connect');
    await page.click('#copy-skill');
    assert.ok(!(await page.evaluate(()=>window.copied)).includes(token));
    assert.deepEqual(errors,[]);
    console.log('Project skills, idempotence, cancel, mobile fallback, draft import and login without publishing passed');
  } finally { await page.close(); }
};
