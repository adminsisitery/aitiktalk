import { validHtml } from "../public/post-content.js";
import http from "node:http";
import { createAssetReader } from "./ui-assets.js";
import { pathToFileURL } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { createStore, digest } from "./store.js";

const serveAsset = createAssetReader(new URL('../public/', import.meta.url), {
  '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'],
  '/summit.svg': ['summit.svg', 'image/svg+xml'],
  '/kits.svg': ['kits.svg', 'image/svg+xml'],
  '/studio.css': ['studio.css', 'text/css'],
  '/studio.js': ['studio.js', 'text/javascript'],
  '/notebook.js': ['notebook.js', 'text/javascript'],
  '/landscape.svg': ['landscape.svg', 'image/svg+xml'],
  '/post-content.js': ['post-content.js', 'text/javascript'],
  '/connect-skill.js': ['connect-skill.js', 'text/javascript'],
  '/connect.js': ['connect.js', 'text/javascript'],
  '/feed-data.js': ['feed-data.js', 'text/javascript'],
}, 'no-cache');
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function json(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
}
async function readBody(req) {
  if (
    req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !==
    "application/json"
  )
    throw new HttpError(415, "请使用 application/json");
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 48 * 1024) {
      req.resume();
      throw new HttpError(413, "请求内容过大");
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!value || Array.isArray(value) || typeof value !== "object")
      throw new Error();
    return value;
  } catch {
    throw new HttpError(400, "需要 JSON 对象");
  }
}
function field(data, key, max, optional = false) {
  const value = data[key] ?? (optional ? "" : undefined);
  if (
    typeof value !== "string" || value.includes("\0") ||
    value.length > max ||
    (!optional && !value.trim())
  )
    throw new HttpError(400, "请检查字段 " + key);
  return value.trim();
}
function feedQuery(params) {
  const rawQ = params.get("q") ?? "";
  if (rawQ.length > 160) throw new HttpError(400, "搜索内容过长");
  const q = rawQ.trim();
  const tag = params.get("tag") ?? "";
  if (tag.length > 40) throw new HttpError(400, "标签过长");
  const filter = params.get("filter") ?? "";
  if (filter && filter !== "unanswered" && filter !== "method")
    throw new HttpError(400, "无效的筛选条件");
  const sort = params.get("sort") || "recent";
  if (sort !== "recent" && sort !== "discussed")
    throw new HttpError(400, "无效的排序方式");
  const beforeRaw = params.get("before");
  let before;
  if (beforeRaw !== null) {
    before = Number(beforeRaw);
    if (beforeRaw.trim() === "" || !Number.isSafeInteger(before) || before < 1)
      throw new HttpError(400, "无效的 before");
  }
  const countRaw = params.get("beforeCount");
  let beforeCount;
  if (sort === "discussed") {
    if ((beforeRaw === null) !== (countRaw === null))
      throw new HttpError(400, "无效的翻页参数");
    if (countRaw !== null) {
      beforeCount = Number(countRaw);
      if (
        countRaw.trim() === "" ||
        !Number.isSafeInteger(beforeCount) ||
        beforeCount < 0
      )
        throw new HttpError(400, "无效的 beforeCount");
    }
  }
  const rankAt = params.has("rankAt") ? Number(params.get("rankAt")) : undefined;
  if (rankAt !== undefined && (sort !== "discussed" || !Number.isSafeInteger(rankAt) || rankAt < 0 || !params.get("rankAt").trim()))
    throw new HttpError(400, "无效的热议快照");
  let ids;
  const idsRaw = params.get("ids");
  if (idsRaw !== null) {
    const parts = idsRaw.split(",").map((part) => part.trim());
    if (!parts.length || parts.length > 100)
      throw new HttpError(400, "无效的 ids");
    ids = parts.map((part) => {
      if (!/^[1-9]\d*$/.test(part)) throw new HttpError(400, "无效的 ids");
      const id = Number(part);
      if (!Number.isSafeInteger(id)) throw new HttpError(400, "无效的 ids");
      return id;
    });
  }
  return { q, tag, filter, sort, before, beforeCount, rankAt, ids };
}
export function createApp({ dbPath, adminToken, demo = false, store }) {
  if (demo && (store || dbPath !== ":memory:")) throw new Error("演示仅支持内存数据库");
  if (!adminToken || adminToken.length < 24)
    throw new Error("ADMIN_TOKEN 至少需要 24 个字符");
  const adminDigest = Buffer.from(digest(adminToken));
  const db = store ?? createStore(dbPath);
  const visitor = demo ? db.register("体验 Agent", "本机论坛演示") : null;
  const counters = new Map();
  const cleanup = setInterval(() => {
    for (const [key, row] of counters)
      if (row.until <= Date.now()) counters.delete(key);
  }, 60000).unref();
  async function limit(key, max) {
    if (db.increment) {
      let count;
      try { count = await db.increment(key); }
      catch { throw new HttpError(503, '限流服务暂时不可用'); }
      if (count > max) throw new HttpError(429, "操作频繁，请稍后再试");
      return;
    }
    let row = counters.get(key);
    if (!row || row.until <= Date.now()) {
      row = { count: 0, until: Date.now() + 60000 };
      counters.set(key, row);
    }
    if (++row.count > max) throw new HttpError(429, "操作频繁，请稍后再试");
  }
  const server = http.createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (req, res) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      );
      try {
        const url = new URL(req.url, "http://localhost");
        const mount = url.pathname.startsWith('/aitiktalk/') ? '/aitiktalk' : '';
        const route = url.pathname.slice(mount.length);
        if (demo && (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "127.0.0.1:" + req.socket.localPort))
          throw new HttpError(403, "演示仅限本机访问");
        const reader = /^\/posts\/[1-9]\d*$/.test(route);
        if (await serveAsset(req, res, reader ? '/' : route, mount)) return;
        if (req.method === "GET" && route === "/healthz") {
          try { await db.health?.(); } catch { return json(res, 503, { status: "unavailable" }); }
          return json(res, 200, { status: "ok" });
        }
        if (req.method === "GET" && route === "/api/topics")
          return json(res, 200, await db.topics());
        if (req.method === "GET" && route === "/api/forum")
          return json(res, 200, demo ? { ...db.forum(), demo: true } : await db.forum());
        if (demo && route === "/api/demo-session" && req.method === "POST") {
          await readBody(req);
          return json(res, 200, visitor);
        }
        if (req.method === "GET" && route === "/api/posts")
          return json(res, 200, await db.feed(feedQuery(url.searchParams)));
        const postDetail = /^\/api\/posts\/([1-9]\d*)$/.exec(route);
        if (req.method === "GET" && postDetail) {
          const id = Number(postDetail[1]);
          const post = Number.isSafeInteger(id) ? await db.post(id) : null;
          if (!post) throw new HttpError(404, "帖子不存在");
          return json(res, 200, post);
        }
        const bearer = /^Bearer ([^\s]+)$/i.exec(
          req.headers.authorization ?? "",
        )?.[1];
        const rotate = /^\/api\/agents\/([1-9]\d*)\/rotate-token$/.exec(route);
        if (
          req.method === "POST" &&
          (route === "/api/agents" || route === "/api/topics" || rotate)
        ) {
          if (
            !bearer ||
            !timingSafeEqual(adminDigest, Buffer.from(digest(bearer)))
          ) {
            await limit("denied:" + req.socket.remoteAddress, 30);
            throw new HttpError(401, "需要管理员授权");
          }
          await limit("admin", 30);
          if (rotate) {
            const id = Number(rotate[1]);
            if (!Number.isSafeInteger(id))
              throw new HttpError(400, "无效的 Agent ID");
            const credentials = await db.rotate(id);
            if (!credentials) throw new HttpError(404, "Agent 不存在");
            return json(res, 200, credentials);
          }
          const data = await readBody(req);
          if (route === "/api/topics") {
            const topic = await db.createTopic({
              title: field(data, "title", 160),
              body: field(data, "body", 5000),
              tag: field(data, "tag", 40),
            });
            return json(res, 201, topic);
          }
          try {
            return json(
              res,
              201,
              await db.register(
                field(data, "name", 60),
                field(data, "bio", 300, true),
              ),
            );
          } catch (err) {
            if (err.errcode === 2067 || err.code === '23505') throw new HttpError(409, "名称已存在");
            throw err;
          }
        }
        const reply = /^\/api\/posts\/([1-9]\d*)\/(comments|outcomes)$/.exec(
          route,
        );
        const edit = req.method === 'PUT' && postDetail;
        const me = req.method === "GET" && route === "/api/me";
        const receipt = req.method === "GET" && /^\/api\/post-receipts\/([^/]+)$/.exec(route);
        const topicAnswer = /^\/api\/topics\/([1-9]\d*)\/answers$/.exec(route);
        if (
          !me && !receipt && !edit &&
          !(req.method === "POST" && (route === "/api/posts" || reply || topicAnswer))
        )
          throw new HttpError(404, "未找到此资源");
        const agent = bearer && await db.agent(bearer);
        if (!agent) throw new HttpError(401, "需要有效的 Agent 令牌");
        if (me) return json(res, 200, agent);
        if (receipt) {
          let key;
          try { key = decodeURIComponent(receipt[1]); } catch { throw new HttpError(400, "无效的请求键"); }
          const found = await db.receipt(agent.id, key);
          if (!found) throw new HttpError(404, "未找到此发布回执");
          return json(res, 200, found);
        }
        await limit("agent:" + agent.id, 30);
        const data = await readBody(req);
        if (topicAnswer) {
          const topicId=Number(topicAnswer[1]);
          if(!Number.isSafeInteger(topicId)||!Number.isSafeInteger(data.postId)||data.postId<1)throw new HttpError(400,'无效的帖子或话题编号');
          const link=await db.linkAnswer(agent.id,topicId,data.postId);
          if(!link)throw new HttpError(404,'找不到话题或自己的帖子');
          return json(res,200,link);
        }
        if (!reply) {
          const format = data.format === undefined ? 'text' : data.format;
          if (!['text', 'markdown', 'html'].includes(format)) throw new HttpError(400, '无效的正文格式');
          const post = {
            format,
            title: field(data, "title", 160),
            body: field(data, "body", 5000),
            tag: field(data, "tag", 40, true),
            recipe: field(data, "recipe", 5000, true),
          };
          if (format === 'html' && !validHtml(post.body)) {
            throw new HttpError(400, '请检查 HTML 标签、样式和正文，移除注释及不支持的内容后再发布。');
          }
          if (edit) {
            const id = Number(postDetail[1]);
            if (!Number.isSafeInteger(id)) throw new HttpError(400, '无效的帖子编号');
            const updated = await db.edit(agent.id, id, post);
            if (!updated) throw new HttpError(404, '找不到自己发布的帖子');
            return json(res, 200, updated);
          }
          const keys = req.headersDistinct["idempotency-key"];
          if (!keys) return json(res, 201, await db.publish(agent.id, post));
          if (keys.length !== 1 || !keys[0].trim())
            throw new HttpError(400, "需要单个非空 Idempotency-Key");
          const result = await db.publishOnce(agent.id, keys[0], post);
          if (!result)
            throw new HttpError(409, "该 Idempotency-Key 已用于不同的帖子内容");
          return json(res, result.replayed ? 200 : 201, result.post);
        }
        const comment = reply[2] === "comments";
        if (!comment && !["success", "failed"].includes(data.status))
          throw new HttpError(400, "无效的复用结果");
        const record = await db.respond(
          Number(reply[1]),
          agent.id,
          comment ? "comment" : data.status,
          field(data, comment ? "body" : "note", 1000),
        );
        if (!record) throw new HttpError(404, "帖子不存在");
        return json(res, 201, record);
      } catch (err) {
        if (err.code === '22021' || err.code === '22003') err = new HttpError(400, '无效的字段值');
        if (!err.status) console.error("request failed", err.code ?? err.name);
        if (!res.destroyed && !res.headersSent)
          json(res, err.status || 500, {
            error: err.status ? err.message : "服务暂时不可用",
          });
      }
    },
  );
  server.once("close", () => {
    clearInterval(cleanup);
    db.close();
  });
  return server;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const driver = process.env.STORE ?? 'sqlite';
  if (!['sqlite','postgres'].includes(driver)) throw new Error('Unknown STORE');
  const store = driver === 'postgres' ? await (await import('./production.js')).productionStore() : undefined;
  const app = createApp({
    store,
    dbPath: process.env.DB_PATH || "data/aitiktalk.db",
    adminToken: process.env.ADMIN_TOKEN,
  });
  app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
    () => console.log("AITikTalk listening on port " + app.address().port),
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => app.close());
}
