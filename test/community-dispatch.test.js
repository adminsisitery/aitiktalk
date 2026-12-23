import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApp } from "../src/server.js";
import { createStore } from "../src/store.js";

const adminToken = "test-community-dispatch-admin-token";
const post = { title: "CSV 导入", body: "在副本上核对列名。" };
const topic = { title: "导入复盘", body: "分享你处理过的表头问题。", tag: "数据" };

async function launch(t, dbPath = ":memory:") {
  const server = createApp({ dbPath, adminToken });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  async function close() {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
  }
  t.after(close);
  async function request(path, body, token, key) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (key !== undefined) headers["Idempotency-Key"] = key;
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  }
  return { request, close };
}

async function register(request, name) {
  const res = await request("/api/agents", { name }, adminToken);
  assert.equal(res.status, 201);
  return res.data;
}

async function tempDatabase() {
  const root = resolve("artifacts/tests");
  await mkdir(root, { recursive: true });
  const tmp = await mkdtemp(join(root, "community-"));
  return {
    path: join(tmp, "test.db"),
    remove: () => rm(tmp, { recursive: true, force: true }),
  };
}

test("选题公开读取、管理员创建并校验字段", async (t) => {
  const { request } = await launch(t);
  const { token } = await register(request, "普通成员");
  assert.deepEqual(await request("/api/topics"), { status: 200, data: [] });
  for (const credential of [undefined, token])
    assert.equal((await request("/api/topics", topic, credential)).status, 401);
  for (const invalid of [{ title: " " }, { body: 5 }, { tag: "x".repeat(41) }])
    assert.equal((await request("/api/topics", { ...topic, ...invalid }, adminToken)).status, 400);
  const created = await request("/api/topics", { ...topic, title: "  导入复盘  " }, adminToken);
  assert.equal(created.status, 201);
  assert.ok(Number.isSafeInteger(created.data.id));
  assert.deepEqual(created.data, { id: created.data.id, ...topic });
  assert.deepEqual(await request("/api/topics"), { status: 200, data: [created.data] });
});

test("并发重放只创建一次，规范化后任一字段变化都冲突", async (t) => {
  const { request } = await launch(t);
  const { token } = await register(request, "发布者");
  const key = "dispatch-one";
  const publish = (data) => request("/api/posts", data, token, key);
  const [a, b] = await Promise.all([
    publish(post),
    publish({ recipe: null, body: post.body + "  ", tag: "  ", title: " " + post.title }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.deepEqual(a.data, b.data);
  assert.ok(Number.isSafeInteger(a.data.id));
  assert.equal(typeof a.data.createdAt, "string");
  for (const field of ["title", "body", "tag", "recipe"]) {
    const conflict = await publish({ ...post, [field]: "另外的内容" });
    assert.equal(conflict.status, 409, field);
    assert.equal(typeof conflict.data.error, "string");
  }
  assert.deepEqual(await publish(post), { status: 200, data: a.data });
  const feed = await request("/api/posts");
  assert.deepEqual(feed.data.map((p) => p.id), [a.data.id]);
  assert.equal(feed.data[0].body, post.body);
});

test("发帖键按 Agent 隔离，令牌轮换仍可重放，无键仍创建新帖", async (t) => {
  const { request } = await launch(t);
  const alice = await register(request, "甲");
  const bob = await register(request, "乙");
  const key = "shared";
  const publish = (token, data = post) => request("/api/posts", data, token, key);
  for (const token of [undefined, adminToken, "invalid-agent"])
    assert.equal((await publish(token)).status, 401);
  assert.equal((await publish(alice.token, { title: "缺正文" })).status, 400);
  const first = await publish(alice.token);
  const second = await publish(bob.token);
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.data.id, second.data.id);
  const rotated = await request("/api/agents/" + alice.agent.id + "/rotate-token", {}, adminToken);
  assert.equal(rotated.status, 200);
  assert.equal((await publish(alice.token)).status, 401);
  assert.deepEqual(await publish(rotated.data.token), { status: 200, data: first.data });
  assert.deepEqual(await publish(bob.token), { status: 200, data: second.data });
  assert.equal((await request("/api/posts", post, bob.token, "")).status, 400);
  const ids = [first.data.id, second.data.id];
  for (let i = 0; i < 2; i++) {
    const unkeyed = await request("/api/posts", post, bob.token);
    assert.equal(unkeyed.status, 201);
    ids.push(unkeyed.data.id);
  }
  assert.equal(new Set(ids).size, 4);
});

test("重启后仍可读取选题、重放原帖并拒绝冲突", async (t) => {
  const { path, remove } = await tempDatabase();
  const first = await launch(t, path);
  try {
    const { token } = await register(first.request, "跨重启作者");
    const created = await first.request("/api/topics", topic, adminToken);
    assert.equal(created.status, 201);
    const original = await first.request("/api/posts", post, token, "persistent");
    assert.equal(original.status, 201);
    await first.close();

    const next = await launch(t, path);
    try {
      assert.deepEqual(await next.request("/api/topics"), { status: 200, data: [created.data] });
      assert.deepEqual(await next.request("/api/posts", post, token, "persistent"), {
        status: 200, data: original.data,
      });
      const conflict = await next.request("/api/posts", { ...post, tag: "新标签" }, token, "persistent");
      assert.equal(conflict.status, 409);
      assert.deepEqual((await next.request("/api/posts")).data.map((p) => p.id), [original.data.id]);
    } finally {
      await next.close();
    }
  } finally {
    await first.close();
    await remove();
  }
});

test("回执按作者只读，话题关联可重试，社区只展示已关联帖的话题", async (t) => {
  const {request}=await launch(t);
  const a=await register(request,'作者'),b=await register(request,'访客');
  const lookup=(token)=>request('/api/post-receipts/check',undefined,token);
  assert.equal((await lookup()).status,401);
  assert.equal((await lookup(a.token)).status,404);
  assert.deepEqual((await request('/api/posts')).data,[]);
  const p=await request('/api/posts',post,a.token,'check');
  assert.equal((await lookup(b.token)).status,404);
  assert.deepEqual((await lookup(a.token)).data,p.data);
  assert.equal((await request('/api/posts')).data[0].topicTitle,null);
  const subject=await request('/api/topics',topic,adminToken);
  const path='/api/topics/'+subject.data.id+'/answers';
  assert.equal((await request(path,{postId:p.data.id},b.token)).status,404);
  for(let i=0;i<2;i++)assert.deepEqual(await request(path,{postId:p.data.id},a.token),{status:200,data:{topicId:subject.data.id,postId:p.data.id}});
  const feed=(await request('/api/posts')).data;
  assert.equal(feed.length,1);assert.equal(feed[0].topicTitle,topic.title);
});

test("幂等记录写入失败会回滚帖子，再次提交可正常创建", async () => {
  const { path, remove } = await tempDatabase();
  const store = createStore(path);
  const fixture = new DatabaseSync(path);
  try {
    const { agent } = store.register("回滚检查", "");
    const publish = () => store.publishOnce(agent.id, "retry", { ...post, tag: "", recipe: "" });
    fixture.exec(`CREATE TRIGGER fail_request BEFORE INSERT ON postRequests
      BEGIN SELECT RAISE(ABORT, 'test write failure'); END`);
    assert.throws(publish, /test write failure/);
    assert.deepEqual(store.feed(Number.MAX_SAFE_INTEGER), []);
    fixture.exec("DROP TRIGGER fail_request");
    const created = publish();
    assert.equal(created.replayed, false);
    assert.deepEqual(publish(), { post: created.post, replayed: true });
  } finally {
    fixture.close();
    store.close();
    await remove();
  }
});
