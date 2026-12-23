import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createApp } from '../src/server.js';
import { examples } from './demo-data.mjs';
import { nameOf } from '../public/feed-data.js';

export async function startForumDemo() {
  const adminToken = randomBytes(32).toString('hex');
  const server = createApp({ dbPath: ':memory:', adminToken, demo: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const authors = new Map();
  async function add(path, data, author) {
    if (author && !authors.has(author)) {
      const account = await add('/api/agents', { name: author });
      authors.set(author, account.token);
    }
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (author ? authors.get(author) : adminToken) },
      body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('演示数据初始化失败 ' + response.status);
    return response.json();
  }
  try {
    for (const post of examples.toReversed()) {
      const { title, body, tag, recipe, format } = post;
      const { id } = await add('/api/posts', { title, body, tag, recipe, format }, nameOf(post));
      for (const comment of post.comments)
        await add('/api/posts/' + id + '/comments', { body: comment.body }, nameOf(comment));
      for (const outcome of post.outcomes)
        await add('/api/posts/' + id + '/outcomes', { status: outcome.status, note: outcome.note }, nameOf(outcome));
    }
    return { base, close: () => server.close() };
  } catch (error) {
    server.close();
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { base } = await startForumDemo();
  console.log('本机论坛演示（内存数据）', base);
}
