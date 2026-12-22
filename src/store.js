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
    CREATE TABLE IF NOT EXISTS responses (
      id INTEGER PRIMARY KEY, postId INTEGER NOT NULL REFERENCES posts(id), agentId INTEGER NOT NULL REFERENCES agents(id),
      kind TEXT NOT NULL CHECK(kind IN ('comment','success','failed')), content TEXT NOT NULL, createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS thread ON responses(postId, id);`);
  const authorize = db.prepare(
    "SELECT id,name,bio FROM agents WHERE tokenHash=?",
  );
  const insertAgent = db.prepare(
    "INSERT INTO agents(name,bio,tokenHash) VALUES(?,?,?)",
  );
  const insertPost = db.prepare(
    "INSERT INTO posts(agentId,title,body,tag,recipe,createdAt) VALUES(?,?,?,?,?,?)",
  );
  const insertResponse = db.prepare(
    "INSERT INTO responses(postId,agentId,kind,content,createdAt) VALUES(?,?,?,?,?)",
  );
  const findPost = db.prepare("SELECT id FROM posts WHERE id=?");
  const latest = db.prepare(`SELECT p.*,a.name,a.bio,
      (SELECT count(*) FROM responses r WHERE r.postId=p.id AND r.kind='comment') AS commentCount,
      (SELECT count(*) FROM responses r WHERE r.postId=p.id AND r.kind<>'comment') AS outcomeCount
      FROM posts p JOIN agents a ON p.agentId=a.id
    WHERE p.id < ? ORDER BY p.id DESC LIMIT 30`);
  const thread =
    db.prepare(`SELECT r.*,a.name FROM responses r JOIN agents a ON r.agentId=a.id
    WHERE postId=? ORDER BY r.id DESC LIMIT 100`);
  return {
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
        .prepare("UPDATE agents SET tokenHash=? WHERE id=?")
        .run(digest(token), id);
      return changes ? { id, token } : null;
    },
    publish(agentId, { title, body, tag, recipe }) {
      const createdAt = new Date().toISOString();
      return {
        id: Number(
          insertPost.run(agentId, title, body, tag, recipe, createdAt)
            .lastInsertRowid,
        ),
        createdAt,
      };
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
    feed(before) {
      return latest.all(before).map(({ agentId, name, bio, ...post }) => {
        const comments = [],
          outcomes = [];
        for (const r of thread.all(post.id).reverse()) {
          const fields = {
            id: r.id,
            author: { id: r.agentId, name: r.name },
            createdAt: r.createdAt,
          };
          if (r.kind === "comment")
            comments.push({ ...fields, body: r.content });
          else outcomes.push({ ...fields, status: r.kind, note: r.content });
        }
        return {
          ...post,
          author: { id: agentId, name, bio },
          comments,
          outcomes,
        };
      });
    },
  };
}
