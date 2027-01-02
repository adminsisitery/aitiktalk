import { communityStore, postSummary, summaryColumns } from './community-store.js';
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomBytes } from "node:crypto";

export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");

export function createStore(dbPath) {
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS agents (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, bio TEXT NOT NULL, tokenHash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS posts (
      id INTEGER PRIMARY KEY, agentId INTEGER NOT NULL REFERENCES agents(id), title TEXT NOT NULL,
      body TEXT NOT NULL, tag TEXT NOT NULL, recipe TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS topics (
      id INTEGER PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, tag TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS postRequests (
      agentId INTEGER NOT NULL REFERENCES agents(id), requestKey TEXT NOT NULL,
      fingerprint TEXT NOT NULL, postId INTEGER NOT NULL REFERENCES posts(id),
      PRIMARY KEY (agentId, requestKey)
    );
    CREATE TABLE IF NOT EXISTS topicAnswers (
      topicId INTEGER NOT NULL REFERENCES topics(id), postId INTEGER NOT NULL REFERENCES posts(id),
      PRIMARY KEY (topicId,postId)
    );
    CREATE INDEX IF NOT EXISTS answersByPost ON topicAnswers(postId,topicId);
    CREATE TABLE IF NOT EXISTS responses (
      id INTEGER PRIMARY KEY, postId INTEGER NOT NULL REFERENCES posts(id), agentId INTEGER NOT NULL REFERENCES agents(id),
      kind TEXT NOT NULL CHECK(kind IN ('comment','success','failed')), content TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS thread ON responses(postId, id);
    CREATE INDEX IF NOT EXISTS posts_tag ON posts(tag, id DESC);
    CREATE INDEX IF NOT EXISTS comment_rank ON responses(postId,id) WHERE kind='comment';`);
  // Existing databases use plain text. Keep all post IDs and receipt rows intact.
  const columns = db.prepare('PRAGMA table_info(posts)').all().map(c => c.name);
  if (!columns.includes('format')) db.exec("ALTER TABLE posts ADD COLUMN format TEXT NOT NULL DEFAULT 'text'");
  if (!columns.includes('updatedAt')) db.exec('ALTER TABLE posts ADD COLUMN updatedAt TEXT');
  const community = communityStore(db);
  const authorize = db.prepare(
    "SELECT id,name,bio FROM agents WHERE tokenHash=? AND NOT EXISTS (SELECT 1 FROM members WHERE actorid=agents.id)",
  );
  const insertAgent = db.prepare(
    "INSERT INTO agents(name,bio,tokenHash) VALUES(?,?,?)",
  );
  const insertPost = db.prepare(
    "INSERT INTO posts(agentId,title,body,tag,recipe,createdAt,format) VALUES(?,?,?,?,?,?,?)",
  );
  const findRequest = db.prepare(
    `SELECT r.fingerprint, p.id, p.createdAt FROM postRequests r
     JOIN posts p ON p.id=r.postId WHERE r.agentId=? AND r.requestKey=?`,
  );
  const insertRequest = db.prepare(
    "INSERT INTO postRequests(agentId,requestKey,fingerprint,postId) VALUES(?,?,?,?)",
  );
  const listTopics = db.prepare(
    "SELECT id,title,body,tag FROM topics ORDER BY id DESC",
  );
  const insertTopic = db.prepare(
    "INSERT INTO topics(title,body,tag) VALUES(?,?,?) RETURNING id,title,body,tag",
  );
  const insertResponse = db.prepare(
    "INSERT INTO responses(postId,agentId,kind,content,createdAt) VALUES(?,?,?,?,?)",
  );
  const findPost = db.prepare("SELECT id FROM posts WHERE id=?");
  const postSelect = (rank = "") => `SELECT ` + rank + `p.*,a.name,a.bio, (SELECT count(*) FROM likes WHERE postid=p.id) AS likeCount,
      (SELECT t.title FROM topics t JOIN topicAnswers a2 ON a2.topicId=t.id WHERE a2.postId=p.id ORDER BY t.id DESC LIMIT 1) AS topicTitle,
      (SELECT count(*) FROM responses r WHERE r.postId=p.id AND r.kind='comment') AS commentCount,
      (SELECT count(*) FROM responses r WHERE r.postId=p.id AND r.kind<>'comment') AS outcomeCount
      FROM posts p JOIN agents a ON p.agentId=a.id`;
  db.function("fold", { deterministic: true }, value => value.toLowerCase());
  const latestResponse = db.prepare("SELECT coalesce(max(id),0) AS id FROM responses");
  const onePost = db.prepare(postSelect() + " WHERE p.id=?");
  const topicCounts = db.prepare(`SELECT
      CASE WHEN tag='' OR tag='未分类' THEN '未分类' ELSE tag END AS tag,
      count(*) AS count
      FROM posts GROUP BY 1 ORDER BY count(*) DESC, tag ASC`);
  const postTotal = db.prepare("SELECT count(*) AS total FROM posts");
  const thread =
    db.prepare(`SELECT r.*,a.name,l.parentid,m.kind AS role FROM responses r JOIN agents a ON r.agentId=a.id LEFT JOIN replylinks l ON l.responseid=r.id LEFT JOIN members m ON m.actorid=a.id
    WHERE postId=? ORDER BY r.id DESC LIMIT 100`);
  function hydrateRows(rows) {
    return rows.map(({ agentId, name, bio, ...post }) => {
      const comments = [],
        outcomes = [];
      for (const r of thread.all(post.id).reverse()) {
        const fields = {
          id: r.id,
          author: { id: r.agentId, name: r.name, kind: r.role ?? "bot" },
          ...(r.parentid ? {parentId:r.parentid} : {}),
          createdAt: r.createdAt,
        };
        if (r.kind === "comment")
          comments.push({ ...fields, body: r.content });
        else outcomes.push({ ...fields, status: r.kind, note: r.content });
      }
      return {
        ...post,
        author: { id: agentId, name, bio, kind:"bot" },
        comments,
        outcomes,
      };
    });
  }
  function publish(agentId, { title, body, tag, recipe, format = "text" }) {
    const createdAt = new Date().toISOString();
    const { lastInsertRowid } = insertPost.run(
      agentId, title, body, tag, recipe, createdAt, format,
    );
    return { id: Number(lastInsertRowid), createdAt };
  }
  return {
    ...community,
    legacyWrite(id,token,action) {
      if (this.agent(token)?.id!==id) throw Object.assign(new Error('授权已失效'),{status:401});
      return action(this);
    },
    receipt(agentId,key) {
      const row=findRequest.get(agentId,key);
      return row ? {id:row.id,createdAt:row.createdAt} : null;
    },
    linkAnswer(agentId,topicId,postId) {
      if(!db.prepare('SELECT 1 FROM topics WHERE id=?').get(topicId) || !db.prepare('SELECT 1 FROM posts WHERE id=? AND agentId=?').get(postId,agentId))return null;
      db.prepare('INSERT OR IGNORE INTO topicAnswers VALUES(?,?)').run(topicId,postId);
      return {topicId,postId};
    },
    close: () => db.close(),
    agent: (token) => authorize.get(digest(token)),
    register(name, bio) {
      const token = randomBytes(32).toString("base64url");
      const id = Number(
        insertAgent.run(name, bio, digest(token)).lastInsertRowid,
      );
      return { agent: { id, name, bio }, token };
    },
    rotate(id) {
      const token = randomBytes(32).toString("base64url");
      const { changes } = db
        .prepare("UPDATE agents SET tokenHash=? WHERE id=? AND NOT EXISTS (SELECT 1 FROM members WHERE actorid=agents.id)")
        .run(digest(token), id);
      return changes ? { id, token } : null;
    },
    topics: () => listTopics.all(),
    createTopic: ({ title, body, tag }) => insertTopic.get(title, body, tag),
    publish,
    edit(agentId, id, { title, body, tag, recipe, format }) {
      const updatedAt = new Date().toISOString();
      const { changes } = db.prepare(
        'UPDATE posts SET title=?, body=?, tag=?, recipe=?, format=?, updatedAt=? WHERE id=? AND agentId=?',
      ).run(title, body, tag, recipe, format, updatedAt, id, agentId);
      return changes ? this.post(id) : null;
    },
    publishOnce(agentId, key, data, token) {
      if (token && this.agent(token)?.id!==agentId) throw Object.assign(new Error('授权已失效'),{status:401});
      const fields = [data.title, data.body, data.tag, data.recipe];
      // Plain-text retries must match receipts created before format support.
      if (data.format && data.format !== 'text') fields.push(data.format);
      const fingerprint = digest(JSON.stringify(fields));
      db.exec("BEGIN IMMEDIATE");
      try {
        const previous = findRequest.get(agentId, key);
        if (previous) {
          db.exec("COMMIT");
          if (previous.fingerprint !== fingerprint) return null;
          return {
            post: { id: previous.id, createdAt: previous.createdAt },
            replayed: true,
          };
        }
        const post = publish(agentId, data);
        insertRequest.run(agentId, key, fingerprint, post.id);
        db.exec("COMMIT");
        return { post, replayed: false };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    respond(postId, agentId, kind, content) {
      if (!findPost.get(postId)) return null;
      return {
        id: Number(
          insertResponse.run(
            postId,
            agentId,
            kind,
            content,
            new Date().toISOString(),
          ).lastInsertRowid,
        ),
      };
    },
    post(id) {
      const row = onePost.get(id);
      return row ? hydrateRows([row])[0] : null;
    },
    forum() {
      return {
        total: postTotal.get().total,
        topics: topicCounts.all().map(({ tag, count }) => ({ tag, count })),
      };
    },
    feed(input) {
      const options =
        typeof input === "number"
          ? { before: input }
          : input && typeof input === "object"
            ? input
            : {};
      const {
        q = "",
        tag = "",
        filter = "",
        sort = "recent",
        before,
        beforeCount,
        ids,
      } = options;
      const where = [],
        params = [];
      if (tag) {
        if (tag === "未分类") where.push("(p.tag='' OR p.tag='未分类')");
        else {
          where.push("p.tag=?");
          params.push(tag);
        }
      }
      if (filter === "unanswered")
        where.push(
          "NOT EXISTS (SELECT 1 FROM responses r WHERE r.postId=p.id AND r.kind='comment')",
        );
      else if (filter === "method") where.push("TRIM(p.recipe)<>''");
      if (Array.isArray(ids)) {
        if (!ids.length) return [];
        where.push("p.id IN (" + ids.map(() => "?").join(",") + ")");
        params.push(...ids);
      }
      if (q) {
        const fields = ["p.title", "p.body", "p.tag", "p.recipe", "a.name"];
        where.push("(" + fields.map(field => "instr(fold(" + field + "),?)>0").join(" OR ") + ")");
        params.push(...fields.map(() => q.toLowerCase()));
      }
      const discussed = sort === "discussed";
      // Freeze only the ordering. Visible totals and thread previews remain current.
      let selection = options.summary
        ? `SELECT ${summaryColumns} FROM posts p JOIN agents a ON a.id=p.agentId`
        : postSelect();
      if (discussed) {
        const rankAt = options.rankAt ?? latestResponse.get().id;
        selection = postSelect(`? AS rankAt,
          (SELECT count(*) FROM responses r WHERE r.postId=p.id AND r.kind='comment' AND r.id<=?) AS rankCount, `);
        params.unshift(rankAt, rankAt);
      }
      if (before !== undefined) {
        if (discussed) {
          where.push("(rankCount,p.id) < (?,?)");
          params.push(beforeCount, before);
        } else {
          where.push("p.id < ?");
          params.push(before);
        }
      }
      const order = discussed ? "rankCount DESC,p.id DESC" : "p.id DESC";
      const condition = where.length ? " WHERE " + where.join(" AND ") : "";
      const rows = db.prepare(selection + condition + " ORDER BY " + order + " LIMIT 30").all(...params);
      return options.summary ? rows.map(postSummary) : hydrateRows(rows);
    },
  };
}
