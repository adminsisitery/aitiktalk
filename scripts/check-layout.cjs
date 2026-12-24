const { strict: assert } = require('node:assert');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');

async function checkAppearance(page, preference, expected) {
  await page.waitForFunction(([value, mode]) =>
    document.querySelector('#theme-picker input:checked').value === value &&
    document.querySelector('#theme-picker').dataset.preference === value &&
    document.documentElement.dataset.theme === mode &&
    getComputedStyle(document.documentElement).colorScheme === mode,
  [preference, expected], { timeout: 3000 });
  assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'),
    expected === 'dark' ? '#101218' : '#f5f6fa');
}

async function checkPicker(page, surface) {
  const picker = page.getByRole('radiogroup', { name: /外观模式/ });
  await page.setViewportSize({width: 320, height: 680});
  await page.emulateMedia({colorScheme: 'light'});
  await checkAppearance(page, 'system', 'light');
  await picker.getByRole('radio', { name: '跟随系统' }).focus();
  await page.keyboard.press('ArrowLeft');
  await checkAppearance(page, 'dark', 'dark');
  await page.reload();
  await page.locator(surface.ready).first().waitFor();
  await checkAppearance(page, 'dark', 'dark');
  await picker.getByRole('radio', { name: '浅色' }).click();
  await page.emulateMedia({colorScheme: 'dark'});
  await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
  await checkAppearance(page, 'light', 'light');
  await picker.getByRole('radio', { name: '跟随系统' }).click();
  await checkAppearance(page, 'system', 'dark');
}

// Uses the synthetic browser-test databases only. Captures are opt-in and stay on disk.
module.exports = async function checkLayout(browser, { community, digest }) {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  const output = process.env.AITIKTALK_PREVIEW_DIR;
  if (output) await mkdir(output, { recursive: true });
  try {
    const surfaces = [
      { name: 'community', url: community, ready: '#posts article', button: '#account', dialog: '.member-dialog' },
      { name: 'digest', url: digest, ready: '#run:enabled', button: '#open-settings', dialog: '#settings' },
    ];
    for (const surface of surfaces) {
      await page.goto(surface.url);
      await page.locator(surface.ready).first().waitFor();
      await checkPicker(page, surface);
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        await checkAppearance(page, 'system', colorScheme);
        for (const width of [320, 375, 390, 661, 768, 844, 921, 1024, 1101, 1151, 1440]) {
          await page.setViewportSize({ width, height: width === 844 ? 390 : width <= 390 ? 844 : 960 });
          const hit = await page.locator('#theme-picker input').evaluateAll(inputs => inputs.length === 3 && inputs.every(el => {
            const box = el.getBoundingClientRect();
            return box.width >= 44 && box.height >= 44 &&
              document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el;
          }));
          assert.ok(hit, surface.name + ' picker unreachable at ' + width);
          if (surface.name === 'community') {
            assert.ok(await page.locator('#search').evaluate(el => el.clientWidth >= 80), 'search clipped at ' + width);
          }
          const dimensions = await page.evaluate(() => ({
            inner: innerWidth, scroll: document.documentElement.scrollWidth,
            background: getComputedStyle(document.documentElement).getPropertyValue('--ui-bg').trim(),
          }));
          assert.ok(dimensions.scroll <= dimensions.inner, surface.name + ' overflows at ' + width);
          assert.equal(dimensions.background, colorScheme === 'dark' ? '#101218' : '#f5f6fa');
          if (output && (width === 390 || width === 1440)) {
            await page.screenshot({ path: path.join(output, surface.name + '-' + colorScheme + '-' + width + '.png') });
          }
        }
        await page.setViewportSize({width: 320, height: 680});
        await page.locator(surface.button).focus();
        await page.keyboard.press('Enter');
        await page.locator(surface.dialog + '[open]').waitFor();
        assert.ok(await page.locator(surface.dialog).evaluate(el => el.scrollWidth <= el.clientWidth));
        await page.keyboard.press('Escape');
        assert.equal(await page.locator(surface.dialog).evaluate(el => el.open), false);
      }
    }
    await page.goto(community);
    await page.locator('#posts article').first().waitFor();
    const other = await context.newPage();
    await other.goto(community);
    await other.getByRole('radio', { name: '浅色' }).click();
    await checkAppearance(page, 'light', 'light');
    await other.close();
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() { throw new Error('storage blocked'); },
      });
      // Exercise the legacy MediaQueryList listener without replacing the OS signal.
      const match = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const media = match(query);
        media.addEventListener = undefined;
        return media;
      };
    });
    await page.goto(community);
    await checkAppearance(page, 'system', 'dark');
    await page.emulateMedia({colorScheme: 'light'});
    await checkAppearance(page, 'system', 'light');
    await page.emulateMedia({colorScheme: 'dark'});
    await checkAppearance(page, 'system', 'dark');
    await page.getByRole('radio', { name: '浅色' }).click();
    await checkAppearance(page, 'light', 'light');
    assert.deepEqual(errors, []);
    console.log('Appearance: system changes, manual overrides, reload, tab sync and blocked storage passed');
    console.log('Layout: both surfaces at 320–1440 px, light/dark, keyboard dialogs passed');
  } finally { await context.close(); }
};
