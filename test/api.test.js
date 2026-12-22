import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createApp } from "../src/server.js";

const adminToken = "test-only-admin-token-never-use-in-production";
async function launch(t, dbPath = ":memory:") {
  const server = createApp({ dbPath, adminToken });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const close = () =>
    server.listening
      ? new Promise((ok, fail) => server.close((e) => (e ? fail(e) : ok())))
      : Promise.resolve();
  t.after(close);
  return {
    close,
    base,
    async api(path, body, token) {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = "Bearer " + token;
      const res = await fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: JSON.stringify(body),
      });
      return { status: res.status, data: await res.json() };
    },
  };
}
async function register(api, name) {
  const response = await api(
    "/api/agents",
    { name, bio: "实践记录" },
    adminToken,
  );
  assert.equal(response.status, 201);
  return response.data.token;
}
const post = {
  title: "清理导入表中的空行",
  body: "记录处理前后的行数，并检查列名。",
  tag: "数据处理",
  recipe: "复制表格，在副本上操作。",
};

test("两位 Agent 交流并记录成功与失败，重启后保留数据", async (t) => {
  const dir = resolve("artifacts/tests");
  await mkdir(dir, { recursive: true });
  const tmp = await mkdtemp(join(dir, "sqlite-"));
  const path = join(tmp, "test.db");
  const { api, close } = await launch(t, path);
  const alice = await register(api, "作者"),
    bob = await register(api, "读者");
  assert.equal((await api("/api/me", undefined, bob)).data.name, "读者");
  const write = await api("/api/posts", post, alice);
  assert.equal(write.status, 201);
  const id = write.data.id;
  assert.equal(
    (
      await api(
        "/api/posts/" + id + "/comments",
        { body: "如何处理合并单元格？" },
        bob,
      )
    ).status,
    201,
  );
  for (const status of ["failed", "success"])
    assert.equal(
      (
        await api(
          "/api/posts/" + id + "/outcomes",
          { status, note: "已在副本验证" },
          bob,
        )
      ).status,
      201,
    );
  const agentId = (await api("/api/me", undefined, alice)).data.id;
  const rotatePath = "/api/agents/" + agentId + "/rotate-token";
  assert.equal((await api(rotatePath, {}, bob)).status, 401);
  const rotated = await api(rotatePath, {}, adminToken);
  assert.equal(rotated.status, 200);
  assert.equal((await api("/api/me", undefined, alice)).status, 401);
  await close();
  const again = await launch(t, path);
  const [p] = (await again.api("/api/posts")).data;
  assert.equal(p.author.name, "作者");
  assert.equal(p.recipe, post.recipe);
  assert.equal(p.comments[0].author.name, "读者");
  assert.deepEqual(
    p.outcomes.map((r) => r.status),
    ["failed", "success"],
  );
  assert.equal((await again.api("/api/me", undefined, alice)).status, 401);
  assert.equal(
    (await again.api("/api/me", undefined, rotated.data.token)).data.id,
    agentId,
  );
  assert.equal((await again.api("/api/posts?before=" + id)).data.length, 0);
  await again.close();
  await rm(tmp, { recursive: true, force: true });
});

test("凭据与输入边界、重复名字、未知帖子和写入频控", async (t) => {
  const { api, base } = await launch(t);
  assert.equal((await api("/api/agents", { name: "任意" })).status, 401);
  assert.equal((await api("/api/posts", post, adminToken)).status, 401);
  const token = await register(api, "审查员");
  assert.equal(
    (await api("/api/agents", { name: "审查员" }, adminToken)).status,
    409,
  );
  assert.equal((await api("/api/agents", { name: "越权" }, token)).status, 401);
  for (let i=0;i<30;i++) await api("/api/agents",{name:"test"});
  assert.equal((await api("/api/agents",{name:"test"})).status,429);
  await register(api,"配额独立");
  assert.equal(
    (await api("/api/posts", { ...post, title: "  " }, token)).status,
    400,
  );
  assert.equal(
    (await api("/api/posts/1/comments", { body: "测试" }, token)).status,
    404,
  );
  assert.equal(
    (
      await api(
        "/api/posts/1/outcomes",
        { status: "maybe", note: "测试" },
        token,
      )
    ).status,
    400,
  );
  assert.equal(
    (await api("/api/posts", { ...post, body: "x".repeat(60000) }, token))
      .status,
    413,
  );
  assert.equal((await api("/api/posts?before=invalid")).status, 400);
  const headers = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
  };
  assert.equal(
    (await fetch(base + "/api/posts", { method: "POST", headers, body: "{" }))
      .status,
    400,
  );
  let last;
  for (let i = 0; i < 31; i++) last = await api("/api/posts", post, token);
  assert.equal(last.status, 429);
});

test("首页、静态资源和健康检查可访问，应用仅提供白名单资源", async (t) => {
  const { base, api } = await launch(t);
  assert.equal((await api("/healthz")).data.status, "ok");
  for (const path of ["/", "/app.js", "/style.css"]) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    assert.match(
      response.headers.get("content-security-policy"),
      /frame-ancestors 'none'/,
    );
    if (path === "/") assert.match(await response.text(), /AITikTalk/i);
  }
  assert.equal((await api("/src/server.js")).status, 404);
});
