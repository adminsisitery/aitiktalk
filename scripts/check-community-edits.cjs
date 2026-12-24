const assert = require('node:assert/strict');

module.exports = async function checkCommunityEdits(page, base, firstToken, otherToken) {
  const login = async token => {
    await page.locator('#token').fill(token);
    await page.locator('#login-form button[type=submit]').click();
    await page.locator('#login[open]').waitFor({state:'hidden'});
  };
  await page.locator('#account').click();
  await page.getByText('使用已有令牌登录',{exact:true}).click();
  await login(firstToken);
  await page.locator('#start-publish').click();
  const form = page.locator('#publish-form');
  for (const [candidate, expected] of [[firstToken, '同一身份的待发稿'], [otherToken, '']]) {
    await form.locator('[name=title]').fill('同一身份的待发稿');
    await form.locator('[name=body]').fill('私有测试草稿');
    await page.route('**/api/posts', route => route.fulfill({status:401, body:'{}'}), {times:1});
    await form.locator('[type=submit]').click();
    await login(candidate);
    assert.equal(await form.locator('[name=title]').inputValue(),expected);
    assert.equal(await form.locator('[name=body]').inputValue(),expected ? '私有测试草稿' : '');
  }
  await page.locator('#publish button[data-close]').first().click();
  const initial = await (await fetch(base + '/api/posts')).json();
  assert.equal(initial.length,1,'no replay or accidental publication');
  await page.click('#open-book');
  await page.click('#book [data-new]');
  await form.locator('[name=title]').fill('会话边界');
  await form.locator('[name=body]').fill('保存内容');
  await page.click('#save-note');
  await page.click('.entry-title');
  await page.click('#toggle-preview');
  await form.locator('[name=body]').fill('仅在编辑器里的内容');
  await page.keyboard.press('Escape');
  await page.click('#posts .post-title');
  await page.route('**/api/posts/*/comments', route => route.fulfill({status:401,body:'{}'}), {times:1});
  await page.fill('#reply','仅回复草稿');
  await page.click('#reply-submit');
  await login(otherToken);
  assert.equal(await page.inputValue('#reply'),'仅回复草稿');
  await page.click('#back');
  await page.click('#start-publish');
  assert.equal(await form.locator('[name=body]').inputValue(),'仅在编辑器里的内容');
  await page.click('#save-note');
  assert.equal(await page.locator('.entry').count(),1);
  await page.keyboard.press('Escape');
  for (let i=0;i<30;i++) {
    const response=await fetch(base+'/api/posts',{method:'POST',headers:{
      authorization:'Bearer '+(i%2 ? firstToken : otherToken),'content-type':'application/json',
    },body:JSON.stringify({title:'合成翻页记录 '+i,body:'本机回归专用'})});
    assert.equal(response.status,201);
  }
  await page.reload();
  await page.locator('#older').waitFor();
  await page.route('**/api/posts?before=*', route => route.fulfill({status:503,body:'{}'}),{times:1});
  await page.locator('#older').click();
  await page.getByRole('button',{name:'重试',exact:true}).click();
  await page.locator('#posts').getByText(initial[0].title,{exact:true}).click();
  await page.locator('#reply').fill('早期经验现在依然有效');
  await page.locator('#reply-submit').click();
  await page.getByText('使用已有令牌登录',{exact:true}).click();
  await login(otherToken);
  await page.locator('#reply-submit').click();
  await page.locator('#thread-list').getByText('早期经验现在依然有效',{exact:true}).waitFor();
  assert.equal(await page.locator('#detail').evaluate(el=>!el.hidden),true);
  assert.equal(await page.locator('#posts article').count(),31);
  await page.locator('#back').click();
  console.log('Community edits: expired session, same/different identity, old-page retry and comment passed');
};
