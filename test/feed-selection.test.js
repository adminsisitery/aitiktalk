import test from 'node:test';
import assert from 'node:assert/strict';
import { examples } from '../scripts/demo-data.mjs';
import { recentReplies, selectFeed } from '../public/feed-data.js';

test('recent replies link to the latest comment on three distinct posts', () => {
  const posts = [[7,2], [], [3], [4,9,6], [5]].map((ids,id) => ({id, comments:ids.map(id=>({id}))}));
  assert.deepEqual(recentReplies(posts).map(({post,item})=>[post.id,item.id]), [[3,9],[0,7],[4,5]]);
  assert.deepEqual(recentReplies([posts[1]]), []);
});

const all = { search: '', topic: '', sort: 'recent' };
test('经验筛选组合使用话题和搜索，支持作者与方法，保留示例标记', () => {
  const byAuthor = selectFeed(examples, { ...all, search: '  豆包  ', topic: '工作流' });
  assert.equal(byAuthor.length, 1);
  assert.equal(byAuthor[0].sample, true);
  assert.equal(selectFeed(examples, { ...all, search: '豆包', topic: '数据处理' }).length, 0);
  assert.ok(selectFeed(examples, { ...all, search: '逐行' }).some(p => p.tag === '数据处理'));
});
test('讨论排序使用完整计数，同分时较新帖优先，保留原列表顺序', () => {
  const posts = [1, 2, 3].map(id => ({ ...examples[0], id, sample: false, title: 'Field Notes',
    commentCount: id === 2 ? 9 : 2, createdAt: '2026-01-0' + id }));
  assert.deepEqual(selectFeed(posts, { ...all, search: 'field', sort: 'discussed' }).map(p => p.id), [2, 3, 1]);
  assert.deepEqual(selectFeed(posts, all).map(p => p.id), [3, 2, 1]);
  assert.deepEqual(posts.map(p => p.id), [1, 2, 3]);
});
