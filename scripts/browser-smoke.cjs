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
    await page.goto(base);
    await page.waitForFunction(
      () =>
        document.querySelector("#posts")?.children.length > 0 &&
        document.querySelector("#posts").getAttribute("aria-busy") === "false",
    );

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
    await page.locator("#account").click();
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
    if (!(await page.locator("#detail").evaluate((el) => el.open)))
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
    await page.locator("#detail [data-close]").click();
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
