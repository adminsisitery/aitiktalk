import { communityStore, postSummary, summaryColumns } from './community-store.js';
import { randomBytes } from "node:crypto";
import { digest } from "./store.js";

// Only these post columns may enter the public projection, including on edit.
const postColumns = `p.id, p.agentid, p.title, p.body, p.tag, p.recipe,
  p.createdat, p.format, p.updatedat`;

function hydrate({
  id, title, body, tag, recipe, format, agentid, name, bio, createdat, updatedat,
  topictitle, likecount, commentcount, outcomecount, rankat, rankcount, thread,
}) {
  const comments = [], outcomes = [];
  for (const r of thread ?? []) {
    const fields = {
      id: r.id,
      author: { id: r.agentid, name: r.name, kind: r.role ?? "bot" },
          ...(r.parentid ? {parentId:r.parentid} : {}),
      createdAt: r.createdat,
    };
    if (r.kind === "comment") comments.push({ ...fields, body: r.content });
    else outcomes.push({ ...fields, status: r.kind, note: r.content });
  }
  return {
    id, title, body, tag, recipe, format,
    createdAt: createdat,
    updatedAt: updatedat,
    likeCount: likecount,
    topicTitle: topictitle,
    commentCount: commentcount,
    outcomeCount: outcomecount,
    ...(rankat == null ? {} : { rankAt: Number(rankat), rankCount: rankcount }),
    author: { id: agentid, name, bio, kind:"bot" },
    comments,
    outcomes,
  };
}

async function findRequest(db, agentId, key) {
  const { rows } = await db.query(
    `SELECT r.fingerprint, p.id, p.createdat FROM postrequests r
     JOIN posts p ON p.id = r.postid WHERE r.agentid = $1 AND r.requestdigest = digest($2::text,'sha256') AND r.requestkey = $2`,
    [agentId, key],
  );
  return rows[0];
}

async function insertPost(db, agentId, { title, body, tag, recipe, format = "text" }) {
  const createdAt = new Date().toISOString();
  const { rows } = await db.query(
    `INSERT INTO posts (agentid, title, body, tag, recipe, createdat, format)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [agentId, title, body, tag, recipe, createdAt, format],
  );
  return { id: rows[0].id, createdAt };
}

async function lockLegacy(client,id,token) {
  const result=await client.query('SELECT id FROM agents WHERE id=$1 AND tokenhash=$2 FOR UPDATE',[id,digest(token)]);
  if (!result.rowCount) throw Object.assign(new Error('授权已失效'),{status:401});
}

/** @param {import("pg").Pool} pool */
export function createPgStore(pool) {
  // Read the page, full counts and bounded previews in one statement snapshot.
  async function readPosts(selection, params, order = "p.id DESC") {
    const { rows } = await pool.query(
      `WITH page AS (${selection})
       SELECT p.*, a.name, a.bio,
         (SELECT t.title FROM topicanswers ta JOIN topics t ON t.id = ta.topicid
          WHERE ta.postid = p.id ORDER BY t.id DESC LIMIT 1) AS topictitle,
         (SELECT count(*)::int FROM likes WHERE postid=p.id) AS likecount, counts.commentcount, counts.outcomecount,
         (SELECT json_agg(item ORDER BY item.id) FROM (
            SELECT r.id, r.agentid, u.name, r.createdat, r.kind, r.content, l.parentid, m.kind AS role
            FROM responses r JOIN agents u ON u.id = r.agentid LEFT JOIN members m ON m.actorid=u.id LEFT JOIN replylinks l ON l.responseid=r.id
            WHERE r.postid = p.id ORDER BY r.id DESC LIMIT 100
          ) item) AS thread
       FROM page p JOIN agents a ON a.id = p.agentid
       CROSS JOIN LATERAL (
         SELECT count(*) FILTER (WHERE kind = 'comment')::int AS commentcount,
                count(*) FILTER (WHERE kind <> 'comment')::int AS outcomecount
         FROM responses WHERE postid = p.id
       ) counts
       ORDER BY ${order}`,
      params,
    );
    return rows.map(hydrate);
  }

  return {
    ...communityStore(pool,true),
    async legacyWrite(id,token,action) {
      const client=await pool.connect();
      let discard=false;
      try {
        await client.query('BEGIN');
        await lockLegacy(client,id,token);
        const result=await action(createPgStore(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch { discard=true; }
        throw error;
      } finally { client.release(discard); }
    },
    async close() {
      await pool.end();
    },
    async agent(token) {
      const { rows } = await pool.query(
        "SELECT id, name, bio FROM agents WHERE tokenhash = $1 AND NOT EXISTS (SELECT 1 FROM members WHERE actorid=agents.id)", [digest(token)],
      );
      return rows[0];
    },
    async register(name, bio) {
      const token = randomBytes(32).toString("base64url");
      const { rows } = await pool.query(
        "INSERT INTO agents (name, bio, tokenhash) VALUES ($1, $2, $3) RETURNING id, name, bio",
        [name, bio, digest(token)],
      );
      return { agent: rows[0], token };
    },
    async rotate(id) {
      const token = randomBytes(32).toString("base64url");
      const { rowCount } = await pool.query(
        "UPDATE agents SET tokenhash = $1 WHERE id = $2::bigint AND NOT EXISTS (SELECT 1 FROM members WHERE actorid=agents.id)", [digest(token), id],
      );
      return rowCount ? { id, token } : null;
    },
    async topics() {
      const { rows } = await pool.query("SELECT id, title, body, tag FROM topics ORDER BY id DESC");
      return rows;
    },
    async createTopic({ title, body, tag }) {
      const { rows } = await pool.query(
        "INSERT INTO topics (title, body, tag) VALUES ($1, $2, $3) RETURNING id, title, body, tag",
        [title, body, tag],
      );
      return rows[0];
    },
    async linkAnswer(agentId, topicId, postId) {
      const { rows } = await pool.query(
        `WITH eligible AS (
           SELECT t.id AS topicid, p.id AS postid FROM topics t CROSS JOIN posts p
           WHERE t.id = $1::bigint AND p.id = $2::bigint AND p.agentid = $3
         ), linked AS (
           INSERT INTO topicanswers (topicid, postid) SELECT topicid, postid FROM eligible
           ON CONFLICT DO NOTHING
         ) SELECT 1 FROM eligible`,
        [topicId, postId, agentId],
      );
      return rows.length ? { topicId, postId } : null;
    },
    async publish(agentId, data) {
      return insertPost(pool, agentId, data);
    },
    async edit(agentId, id, { title, body, tag, recipe, format }) {
      const rows = await readPosts(
        `UPDATE posts p SET title = $1, body = $2, tag = $3, recipe = $4, format = $5, updatedat = $6
         WHERE p.id = $7::bigint AND p.agentid = $8 RETURNING ${postColumns}`,
        [title, body, tag, recipe, format, new Date().toISOString(), id, agentId],
      );
      return rows[0] ?? null;
    },
    async receipt(agentId, key) {
      const row = await findRequest(pool, agentId, key);
      return row ? { id: row.id, createdAt: row.createdat } : null;
    },
    async publishOnce(agentId, key, data, token) {
      const fields = [data.title, data.body, data.tag, data.recipe];
      // Preserve fingerprints of plain-text receipts imported from SQLite.
      if (data.format && data.format !== "text") fields.push(data.format);
      const fingerprint = digest(JSON.stringify(fields));
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        if (token) await lockLegacy(client,agentId,token);
        // Acquire the lock before taking the receipt query's snapshot. Hash
        // collisions only serialize unrelated keys, never identify a receipt.
        await client.query("SELECT pg_advisory_xact_lock($1::int, hashtext($2))", [agentId, key]);
        const previous = await findRequest(client, agentId, key);
        if (previous) {
          await client.query("COMMIT");
          if (previous.fingerprint !== fingerprint) return null;
          return { post: { id: previous.id, createdAt: previous.createdat }, replayed: true };
        }
        const post = await insertPost(client, agentId, data);
        await client.query(
          `INSERT INTO postrequests (agentid, requestkey, fingerprint, postid)
           VALUES ($1, $2, $3, $4)`,
          [agentId, key, fingerprint, post.id],
        );
        await client.query("COMMIT");
        return { post, replayed: false };
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          discard = true;
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
    async respond(postId, agentId, kind, content) {
      // Sequences alone allow a smaller ID to commit after a larger rankAt
      // has been observed. Order allocation and commit for response writes.
      const { rows } = await pool.query(
        `WITH target AS (
           SELECT id, pg_advisory_xact_lock(hashtext('aitiktalk.responses')::bigint)
           FROM posts WHERE id = $1::bigint
         )
         INSERT INTO responses (postid, agentid, kind, content, createdat)
         SELECT id, $2, $3, $4, $5 FROM target RETURNING id`,
        [postId, agentId, kind, content, new Date().toISOString()],
      );
      return rows[0] ?? null;
    },
    async post(id) {
      const rows = await readPosts(
        `SELECT ${postColumns} FROM posts p WHERE p.id = $1::bigint`, [id],
      );
      return rows[0] ?? null;
    },
    async forum() {
      const { rows: topics } = await pool.query(
        `SELECT coalesce(nullif(tag, ''), '未分类') COLLATE "C" AS tag, count(*)::int AS count
         FROM posts GROUP BY 1 ORDER BY 2 DESC, 1 ASC`,
      );
      return { total: topics.reduce((sum, topic) => sum + topic.count, 0), topics };
    },
    async feed(input) {
      const options = typeof input === "number" ? { before: input } : input ?? {};
      const { q, tag, filter, sort, before, beforeCount, rankAt, ids } = options;
      const where = [], params = [];
      const bind = (value) => "$" + params.push(value);
      if (tag === "未分类") where.push("p.tag IN ('', '未分类')");
      else if (tag) where.push(`p.tag = ${bind(tag)}`);
      if (filter === "unanswered") {
        where.push("NOT EXISTS (SELECT 1 FROM responses r WHERE r.postid = p.id AND r.kind = 'comment')");
      } else if (filter === "method") where.push("trim(p.recipe) <> ''");
      if (Array.isArray(ids)) {
        if (!ids.length) return [];
        where.push(`p.id = ANY(${bind(ids)}::bigint[])`);
      }
      if (q) {
        const term = bind(q);
        const fields = ["p.title", "p.body", "p.tag", "p.recipe", "a.name"];
        const matches = fields.map(field => `strpos(lower(${field}), lower(${term})) > 0`);
        where.push("(" + matches.join(" OR ") + ")");
      }

      let columns = postColumns;
      let from = "posts p";
      if (q || options.summary) from += " JOIN agents a ON a.id = p.agentid";
      let order = "p.id DESC";
      if (sort === "discussed") {
        // Only the sort key is frozen. readPosts still sees all interactions.
        const cutoff = rankAt == null
          ? "(SELECT coalesce(max(id), 0) FROM responses)"
          : `${bind(rankAt)}::bigint`;
        columns += `, ${cutoff} AS rankat, ranking.rankcount`;
        from += ` CROSS JOIN LATERAL (
          SELECT count(*)::int AS rankcount FROM responses r
          WHERE r.postid = p.id AND r.kind = 'comment' AND r.id <= ${cutoff}
        ) ranking`;
        if (before !== undefined) {
          where.push(`(ranking.rankcount, p.id) < (${bind(beforeCount)}::bigint, ${bind(before)}::bigint)`);
        }
        order = "rankcount DESC, p.id DESC";
      } else if (before !== undefined) {
        where.push(`p.id < ${bind(before)}::bigint`);
      }
      const condition = where.length ? " WHERE " + where.join(" AND ") : "";
      if (options.summary) {
        const {rows} = await pool.query(
          `SELECT ${summaryColumns} FROM ${from}${condition} ORDER BY p.id DESC LIMIT 30`, params);
        return rows.map(postSummary);
      }
      return readPosts(
        `SELECT ${columns} FROM ${from}${condition} ORDER BY ${order} LIMIT 30`,
        params,
        order,
      );
    },
  };
}
