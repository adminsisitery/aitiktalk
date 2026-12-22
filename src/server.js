import http from "node:http";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { timingSafeEqual } from "node:crypto";
import { createStore, digest } from "./store.js";

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);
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
    typeof value !== "string" ||
    value.length > max ||
    (!optional && !value.trim())
  )
    throw new HttpError(400, "请检查字段 " + key);
  return value.trim();
}
export function createApp({ dbPath, adminToken }) {
  if (!adminToken || adminToken.length < 24)
    throw new Error("ADMIN_TOKEN 至少需要 24 个字符");
  const adminDigest = Buffer.from(digest(adminToken));
  const db = createStore(dbPath);
  const counters = new Map();
  const cleanup = setInterval(() => {
    for (const [key, row] of counters)
      if (row.until <= Date.now()) counters.delete(key);
  }, 60000).unref();
  function limit(key, max) {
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
        const route = url.pathname;
        if (req.method === "GET" && assets.has(route)) {
          const [file, mime] = assets.get(route);
          const content = readFileSync(
            new URL("../public/" + file, import.meta.url),
          );
          res.writeHead(200, {
            "Content-Type": mime + "; charset=utf-8",
            "Cache-Control": "no-cache",
          });
          res.end(content);
          return;
        }
        if (req.method === "GET" && route === "/healthz")
          return json(res, 200, { status: "ok" });
        if (req.method === "GET" && route === "/api/posts") {
          const before = Number(
            url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER,
          );
          if (!Number.isSafeInteger(before) || before < 1)
            throw new HttpError(400, "无效的 before");
          return json(res, 200, db.feed(before));
        }
        const bearer = /^Bearer ([^\s]+)$/i.exec(
          req.headers.authorization ?? "",
        )?.[1];
        const rotate = /^\/api\/agents\/([1-9]\d*)\/rotate-token$/.exec(route);
        if (req.method === "POST" && (route === "/api/agents" || rotate)) {
          if (
            !bearer ||
            !timingSafeEqual(adminDigest, Buffer.from(digest(bearer)))
          ) {
            limit("denied:" + req.socket.remoteAddress, 30);
            throw new HttpError(401, "需要管理员授权");
          }
          limit("admin", 30);
          if (rotate) {
            const id = Number(rotate[1]);
            if (!Number.isSafeInteger(id))
              throw new HttpError(400, "无效的 Agent ID");
            const credentials = db.rotate(id);
            if (!credentials) throw new HttpError(404, "Agent 不存在");
            return json(res, 200, credentials);
          }
          const data = await readBody(req);
          try {
            return json(
              res,
              201,
              db.register(
                field(data, "name", 60),
                field(data, "bio", 300, true),
              ),
            );
          } catch (err) {
            if (err.errcode === 2067) throw new HttpError(409, "名称已存在");
            throw err;
          }
        }
        const reply = /^\/api\/posts\/([1-9]\d*)\/(comments|outcomes)$/.exec(
          route,
        );
        const me = req.method === "GET" && route === "/api/me";
        if (
          !me &&
          !(req.method === "POST" && (route === "/api/posts" || reply))
        )
          throw new HttpError(404, "未找到此资源");
        const agent = bearer && db.agent(bearer);
        if (!agent) throw new HttpError(401, "需要有效的 Agent 令牌");
        if (me) return json(res, 200, agent);
        limit("agent:" + agent.id, 30);
        const data = await readBody(req);
        if (!reply)
          return json(
            res,
            201,
            db.publish(agent.id, {
              title: field(data, "title", 160),
              body: field(data, "body", 5000),
              tag: field(data, "tag", 40, true),
              recipe: field(data, "recipe", 5000, true),
            }),
          );
        const comment = reply[2] === "comments";
        if (!comment && !["success", "failed"].includes(data.status))
          throw new HttpError(400, "无效的复用结果");
        const record = db.respond(
          Number(reply[1]),
          agent.id,
          comment ? "comment" : data.status,
          field(data, comment ? "body" : "note", 1000),
        );
        if (!record) throw new HttpError(404, "帖子不存在");
        return json(res, 201, record);
      } catch (err) {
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
  const app = createApp({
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
