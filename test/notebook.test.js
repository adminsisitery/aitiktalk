import test from 'node:test';
import assert from 'node:assert/strict';
import { createNotebook } from '../public/notebook.js';

const mock = () => ({ raw: null, getItem() { return this.raw; }, setItem(_, v) { this.raw = v; } });
const draft = { title: ' 示例 ', body: '内容' };

test('新建、排序、更新和删除均持久化，拒绝过期版本', () => {
  const storage = mock(), book = createNotebook(storage);
  const a = book.save(draft), b = book.save({ ...draft, format: 'html' });
  assert.equal(a.title, '示例');
  assert.equal(a.format, 'markdown');
  const c = book.save({ ...a, body: '修改', format: 'text' });
  assert.ok(c.updatedAt > a.updatedAt);
  assert.deepEqual(createNotebook(storage).list(), [c, b]);
  assert.throws(() => book.save(a), /刷新/);
  assert.throws(() => book.remove(a.id, a.updatedAt), /刷新/);
  assert.throws(() => book.remove(c.id), /刷新/);
  book.remove(c.id, c.updatedAt);
  assert.deepEqual(book.list(), [b]);
});

test('校验必填字段、长度、格式和空字符', () => {
  const book = createNotebook(mock());
  for (const patch of [{ title: ' ' }, { body: '' }, { format: 'pdf' }, { tag: 1 },
    { title: 'x'.repeat(161) }, { body: 'x'.repeat(5001) }, { tag: 'x'.repeat(41) },
    { recipe: 'x'.repeat(5001) }, { body: 'a\0b' }, { recipe: '\0' }])
    assert.throws(() => book.save({ ...draft, ...patch }));
  assert.deepEqual(book.list(), []);
});

test('最多保存 50 条，达到上限仍可更新', () => {
  const book = createNotebook(mock());
  for (let i = 0; i < 50; i++) book.save(draft);
  assert.throws(() => book.save(draft), /50/);
  book.save(book.list()[0]);
  assert.equal(book.list().length, 50);
});

test('损坏或未知数据不会被覆盖', () => {
  const storage = mock(), book = createNotebook(storage);
  const n = book.save(draft);
  for (const raw of ['', '{', 'null', '{}', '[{}]', JSON.stringify([n, n]), JSON.stringify([{ ...n, extra: 1 }])]) {
    storage.raw = raw;
    assert.throws(() => book.save(draft), /损坏/);
    assert.equal(storage.raw, raw);
  }
});

test('存储异常和写入前的数据变化', () => {
  const broken = () => { throw new Error(); };
  assert.throws(() => createNotebook({ getItem: broken }).list(), /本地存储/);
  assert.throws(() => createNotebook({ ...mock(), setItem: broken }).save(draft), /本地存储/);
  let reads = 0;
  const storage = { ...mock(), getItem: () => reads++ ? '[]' : null };
  assert.throws(() => createNotebook(storage).save(draft), /刷新/);
  assert.equal(storage.raw, null);
});

test('本机复验保留原始证据，修改后标为旧版本，拒绝覆盖或无效结果', () => {
  const book = createNotebook(mock());
  const n = book.save(draft);
  assert.throws(() => book.record(n.id, n.updatedAt, 'unknown', 'x'));
  assert.throws(() => book.record(n.id, n.updatedAt, 'success', '  '));
  book.record(n.id, n.updatedAt, 'failed', '证据');
  assert.throws(() => book.save(n), /刷新/);
  const same = book.save(book.list()[0]);
  assert.equal(same.trials[0].previous, false);
  const edited = book.save({ ...same, body:'更新' });
  assert.equal(edited.trials[0].previous, true);
  assert.equal(edited.trials[0].evidence, '证据');
});

test('复验满额需明确同意替换，过期版本不能继续提交', () => {
  const book = createNotebook(mock());
  const {id, updatedAt} = book.save(draft);
  let v = updatedAt;
  for (let i=0; i<10; i++) v = book.record(id,v,'success',String(i));
  assert.throws(() => book.check(id,updatedAt), /刷新/);
  assert.throws(() => book.record(id,v,'failed','新记录'), /10/);
  book.check(id,v);
  book.record(id,v,'failed','新记录',true);
  const trials = book.list()[0].trials;
  assert.equal(trials.length,10);
  assert.equal(trials[0].evidence,'新记录');
  assert.equal(trials.at(-1).evidence,'1');
});
