import { test } from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../src/store.js";

test("第 31 篇经验可向前翻页，完整计数不受详情预览上限影响", (t) => {
  const store = createStore(":memory:");
  t.after(() => store.close());
  const { agent } = store.register("作者", "");
  let post;
  for (let i = 0; i < 31; i++)
    post = store.publish(agent.id, {
      title: String(i),
      body: "内容",
      tag: "",
      recipe: "",
    });
  store.respond(post.id, agent.id, "comment", "较早的评论");
  for (let i = 0; i < 100; i++)
    store.respond(post.id, agent.id, "success", "已验证");
  const first = store.feed(Number.MAX_SAFE_INTEGER);
  assert.equal(first.length, 30);
  assert.equal(first[0].commentCount, 1);
  assert.equal(first[0].comments.length, 0);
  assert.equal(first[0].outcomeCount, 100);
  assert.equal(first[0].outcomes.length, 100);
  assert.deepEqual(
    store.feed(first.at(-1).id).map((p) => p.id),
    [1],
  );
});
