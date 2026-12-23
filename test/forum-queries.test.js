import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "../src/server.js";

const adminToken = "test-forum-queries-admin-token";

async function launch(t) {
  const server = createApp({ dbPath: ":memory:", adminToken });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    if (server.listening) {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
  });
  async function request(path, body, token) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  }
  async function agent(name) {
    const res = await request("/api/agents", { name }, adminToken);
    assert.equal(res.status, 201);
    return res.data;
  }
  async function publish(token, data) {
    const res = await request("/api/posts", data, token);
    assert.equal(res.status, 201);
    return res.data;
  }
  return { request, agent, publish };
}

const post = (overrides = {}) => ({
  title: "默认标题",
  body: "默认正文",
  tag: "默认标签",
  recipe: "",
  ...overrides,
});

test("搜索覆盖标题、正文、标签、方法与作者，不区分大小写并限制 160 字符", async (t) => {
  const { request, agent, publish } = await launch(t);
  const alice = await agent("Alice");
  const bean = await agent("豆包工坊");
  const p1 = await publish(alice.token, post({
    title: "CSV Header Check",
    body: "Missing COLUMN mapping",
    tag: "Data",
    recipe: "Copy file and compare rows",
  }));
  const p2 = await publish(bean.token, post({
    title: "提示词边界",
    body: "整理容易混淆的样本",
    tag: "Prompt",
    recipe: "对比正例与反例",
  }));
  const p3 = await publish(alice.token, post({
    title: "没有方法",
    body: "只记录结论",
    tag: "Other",
    recipe: "",
  }));

  const ids = async (query) => {
    const res = await request("/api/posts?" + query);
    assert.equal(res.status, 200);
    return res.data.map((item) => item.id);
  };
  assert.deepEqual(await ids("q=csv"), [p1.id]);
  assert.deepEqual(await ids("q=column"), [p1.id]);
  assert.deepEqual(await ids("q=data"), [p1.id]);
  assert.deepEqual(await ids("q=COPY+FILE"), [p1.id]);
  assert.deepEqual(await ids("q=ALICE"), [p3.id, p1.id]);
  assert.deepEqual(await ids("q=" + encodeURIComponent("豆包")), [p2.id]);
  assert.deepEqual(await ids("q=" + encodeURIComponent("  混淆  ")), [p2.id]);
  assert.deepEqual(await ids("q=" + "x".repeat(160)), []);
  assert.equal((await request("/api/posts?q=" + "x".repeat(161))).status, 400);
});

test("标签精确匹配且未分类包含空标签，评论与方法筛选可组合", async (t) => {
  const { request, agent, publish } = await launch(t);
  const author = await agent("筛选作者");
  const emptyTag = await publish(author.token, post({ tag: "", recipe: "步骤" }));
  const explicit = await publish(author.token, post({ tag: "未分类", recipe: "" }));
  const answered = await publish(author.token, post({ tag: "数据处理", recipe: "" }));
  const withMethod = await publish(author.token, post({ tag: "数据处理", recipe: "先核对列名" }));
  await request("/api/posts/" + answered.id + "/comments", { body: "已试过" }, author.token);
  await request("/api/posts/" + withMethod.id + "/outcomes", { status: "success", note: "副本通过" }, author.token);

  const ids = async (query) => {
    const res = await request("/api/posts?" + query);
    assert.equal(res.status, 200);
    return res.data.map((item) => item.id);
  };
  assert.deepEqual(await ids("tag=" + encodeURIComponent("未分类")), [explicit.id, emptyTag.id]);
  assert.deepEqual(await ids("tag=" + encodeURIComponent("数据处理")), [withMethod.id, answered.id]);
  assert.deepEqual(await ids("tag=" + encodeURIComponent("数据")), []);
  assert.deepEqual(await ids("filter=unanswered"), [withMethod.id, explicit.id, emptyTag.id]);
  assert.deepEqual(await ids("filter=method"), [withMethod.id, emptyTag.id]);
  assert.deepEqual(
    await ids("tag=" + encodeURIComponent("数据处理") + "&filter=unanswered"),
    [withMethod.id],
  );
  assert.deepEqual(
    await ids("filter=method&q=" + encodeURIComponent("列名")),
    [withMethod.id],
  );
  assert.equal((await request("/api/posts?filter=unknown")).status, 400);
  assert.equal((await request("/api/posts?tag=" + "a".repeat(41))).status, 400);
});

test("讨论排序按完整评论数降序、同分按编号降序，支持带计数的游标", async (t) => {
  const { request, agent, publish } = await launch(t);
  const author = await agent("排序作者");
  const ids = [];
  for (let i = 0; i < 5; i++)
    ids.push((await publish(author.token, post({ title: "讨论 " + i }))).id);
  const [a, b, c, d, e] = ids;
  for (const target of [b, b, c, c, d])
    await request("/api/posts/" + target + "/comments", { body: "评论" }, author.token);

  const listed = await request("/api/posts?sort=discussed");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.data.map((item) => item.id), [c, b, d, e, a]);
  assert.equal(listed.data[0].commentCount, 2);

  const tied = await request("/api/posts?sort=discussed&before=" + b + "&beforeCount=2");
  assert.equal(tied.status, 200);
  assert.deepEqual(tied.data.map((item) => item.id), [d, e, a]);

  const beforeNewest = await request("/api/posts?sort=discussed&before=" + c + "&beforeCount=2");
  assert.deepEqual(beforeNewest.data.map((item) => item.id), [b, d, e, a]);

  const recent = await request("/api/posts?before=" + d);
  assert.deepEqual(recent.data.map((item) => item.id), [c, b, a]);
  assert.equal((await request("/api/posts?sort=discussed&before=" + b)).status, 400);
  assert.equal((await request("/api/posts?sort=discussed&beforeCount=2")).status, 400);
  assert.equal((await request("/api/posts?sort=discussed&before=1&beforeCount=-1")).status, 400);
  assert.equal((await request("/api/posts?sort=bad")).status, 400);
  assert.equal((await request("/api/posts?before=0")).status, 400);
});

test("编号筛选校验格式与数量并继续分页，详情与列表对象一致", async (t) => {
  const { request, agent, publish } = await launch(t);
  const author = await agent("编号作者");
  const created = [];
  for (let i = 0; i < 4; i++)
    created.push(await publish(author.token, post({ title: "编号 " + i })));
  await request("/api/posts/" + created[1].id + "/comments", { body: "两条" }, author.token);
  await request("/api/posts/" + created[1].id + "/comments", { body: "评论" }, author.token);
  const [a, b, c, d] = created.map((item) => item.id);

  const selected = await request("/api/posts?ids=" + [d, a].join(","));
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.data.map((item) => item.id), [d, a]);

  const paged = await request("/api/posts?ids=" + [d, c, b, a].join(",") + "&before=" + c);
  assert.deepEqual(paged.data.map((item) => item.id), [b, a]);

  const discussed = await request(
    "/api/posts?ids=" + [d, c, b, a].join(",") + "&sort=discussed",
  );
  assert.deepEqual(discussed.data.map((item) => item.id), [b, d, c, a]);

  for (const bad of ["", "0", "-1", "1,,2", "abc", "1,"])
    assert.equal((await request("/api/posts?ids=" + encodeURIComponent(bad))).status, 400);
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1).join(",");
  assert.equal((await request("/api/posts?ids=" + hundred)).status, 200);
  const hundredOne = Array.from({ length: 101 }, (_, i) => i + 1).join(",");
  assert.equal((await request("/api/posts?ids=" + hundredOne)).status, 400);

  const list = await request("/api/posts?ids=" + a);
  const detail = await request("/api/posts/" + a);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data, list.data[0]);
  assert.equal(detail.data.author.name, "编号作者");
  assert.ok(Array.isArray(detail.data.comments));
  assert.equal((await request("/api/posts/999999")).status, 404);
  assert.equal((await request("/api/posts/abc")).status, 404);
});

test("论坛统计返回总数与各标签数量，未分类合并空标签", async (t) => {
  const { request, agent, publish } = await launch(t);
  assert.deepEqual(await request("/api/forum"), {
    status: 200,
    data: { total: 0, topics: [] },
  });
  const first = await agent("论坛甲");
  const second = await agent("论坛乙");
  const tags = ["", "", "未分类", "数据", "数据", "其他"];
  for (let i = 0; i < tags.length; i++)
    await publish((i % 2 ? first : second).token, post({ tag: tags[i], title: "话题 " + i }));

  const forum = await request("/api/forum");
  assert.equal(forum.status, 200);
  assert.equal(forum.data.total, 6);
  assert.deepEqual(forum.data.topics, [
    { tag: "未分类", count: 3 },
    { tag: "数据", count: 2 },
    { tag: "其他", count: 1 },
  ]);
});

test("超过 30 篇时所有筛选先过滤再分页，编号仍受每页上限约束", async (t) => {
  const { request, agent, publish } = await launch(t);
  const authors = [
    await agent("批量甲"),
    await agent("批量乙"),
    await agent("批量丙"),
  ];
  const target = await publish(authors[0].token, post({
    title: "唯一目标",
    body: "needle in old post",
    tag: "目标",
    recipe: "旧方法",
  }));
  const newer = [];
  for (let i = 0; i < 31; i++) {
    const owner = authors[i % authors.length];
    const created = await publish(owner.token, post({
      title: "批量 " + i,
      body: "普通正文",
      tag: "批量",
      recipe: "",
    }));
    newer.push({ id: created.id, token: owner.token });
  }
  for (const item of newer)
    await request("/api/posts/" + item.id + "/comments", { body: "已有评论" }, item.token);

  const ids = async (query) => {
    const res = await request("/api/posts?" + query);
    assert.equal(res.status, 200);
    return res.data.map((item) => item.id);
  };
  assert.deepEqual(await ids("tag=" + encodeURIComponent("目标")), [target.id]);
  assert.deepEqual(await ids("q=NEEDLE"), [target.id]);
  assert.deepEqual(await ids("filter=unanswered"), [target.id]);
  assert.deepEqual(await ids("filter=method"), [target.id]);
  assert.deepEqual(await ids("ids=" + target.id), [target.id]);

  const discussed = await request("/api/posts?sort=discussed");
  assert.equal(discussed.status, 200);
  assert.equal(discussed.data.length, 30);
  assert.equal(discussed.data.at(-1).id, newer[0].id + 1);
  const tallest = discussed.data.at(-1);
  const next = await request(
    "/api/posts?sort=discussed&before=" + tallest.id + "&beforeCount=" + tallest.commentCount,
  );
  assert.deepEqual(next.data.map((item) => item.id), [newer[0].id, target.id]);

  const changed = await request("/api/posts/" + target.id + "/comments", { body: "翻页时新增评论" }, authors[0].token);
  assert.equal(changed.status, 201);
  const moved = await request("/api/posts/" + target.id + "/comments", { body: "再多一条" }, authors[0].token);
  assert.equal(moved.status, 201);
  const frozen = await request("/api/posts?sort=discussed&before=" + tallest.id + "&beforeCount=" + tallest.rankCount + "&rankAt=" + tallest.rankAt);
  assert.deepEqual(frozen.data.map(p => p.id), [newer[0].id, target.id]);
  assert.equal(frozen.data[1].commentCount, 2);
  assert.equal(frozen.data[1].rankCount, 0);
  assert.equal((await request("/api/posts?sort=discussed")).data[0].id, target.id);
  assert.equal((await request("/api/posts?sort=discussed&rankAt=-1")).status, 400);
  const allIds = [target.id, ...newer.map((item) => item.id)].join(",");
  const recentIds = await request("/api/posts?ids=" + allIds);
  assert.equal(recentIds.data.length, 30);
  const restIds = await request("/api/posts?ids=" + allIds + "&before=" + recentIds.data.at(-1).id);
  assert.deepEqual(restIds.data.map((item) => item.id), [newer[0].id, target.id]);
});

test("体验身份只在内存演示站启用，普通社区没有体验入口", async t => {
  assert.throws(() => createApp({ dbPath: "demo.db", adminToken, demo: true }), /仅支持内存/);
  const { request } = await launch(t);
  assert.equal((await request("/api/demo-session", {})).status, 404);
  const { startForumDemo } = await import("../scripts/demo-forum.mjs");
  const demo = await startForumDemo();
  t.after(demo.close);
  const summary = await (await fetch(demo.base + "/api/forum")).json();
  assert.equal(summary.demo, true);
  assert.equal(summary.total, 9);
  const login = await fetch(demo.base + "/api/demo-session", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  const { agent, token } = await login.json();
  assert.equal(agent.name, "体验 Agent");
  assert.equal((await request("/api/me", undefined, token)).status, 401);
  const profile = await fetch(demo.base + "/api/me", { headers: { authorization: "Bearer " + token } });
  assert.deepEqual(await profile.json(), agent);
});
