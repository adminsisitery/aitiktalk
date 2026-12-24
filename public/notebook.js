const KEY = 'aitiktalk.notebook.v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STALE = '笔记已被修改或删除，请刷新后重试';
const fields = [
  ['title', '标题', 160], ['body', '正文', 5000],
  ['tag', '标签', 40], ['recipe', '提示词', 5000]
];

function fail(message) { throw new Error(message); }

function validate(notes) {
  if (!Array.isArray(notes)) fail('笔记格式错误');
  if (notes.length > 50) fail('最多保存 50 条笔记');
  const ids = new Set();
  for (const n of notes) {
    if (Object.keys(n).length !== 8 || typeof n.id !== 'string' || !UUID.test(n.id) ||
        ids.has(n.id) || !Number.isSafeInteger(n.updatedAt) || n.updatedAt < 0 || n.updatedAt > 8640000000000000)
      fail('笔记编号、版本或字段无效');
    if (!Array.isArray(n.trials) || n.trials.length > 10) fail('每篇最多保留 10 次验证记录');
    for (const trial of n.trials) {
      if (Object.keys(trial).length !== 4 || typeof trial.previous !== 'boolean' ||
          !Number.isSafeInteger(trial.at) || trial.at < 0 || trial.at > n.updatedAt ||
          !['success','failed'].includes(trial.status) || typeof trial.evidence !== 'string' ||
          !trial.evidence.trim() || trial.evidence.length > 600) fail('请选择结果并填写验证记录');
    }
    ids.add(n.id);
    for (const [key, label, max] of fields) {
      const value = n[key];
      if (typeof value !== 'string' || value.includes('\0')) fail(`${label}包含无效内容`);
      if (value.length > max) fail(`${label}不能超过 ${max} 个字符`);
    }
    if (!n.title || n.title !== n.title.trim() || !n.body.trim()) fail('标题和正文不能为空');
    if (!['text', 'markdown', 'html'].includes(n.format)) fail('不支持的笔记格式');
  }
}

function access(fn) {
  try { return fn(); }
  catch { fail('无法读写本地存储，请检查浏览器权限或剩余空间'); }
}

export function createNotebook(storage) {
  const get = () => access(() => storage.getItem(KEY));
  function read() {
    const raw = get();
    if (raw === null) return { raw, notes: [] };
    try {
      if (typeof raw !== 'string') fail('存储格式错误');
      const notes = JSON.parse(raw);
      validate(notes);
      return { raw, notes };
    } catch { fail('本地笔记数据已损坏或格式不兼容，已停止写入'); }
  }
  function write(raw, notes) {
    validate(notes);
    if (get() !== raw) fail(STALE);
    access(() => storage.setItem(KEY, JSON.stringify(notes)));
  }
  function locate(notes, id, version) {
    const i = notes.findIndex(n => n.id === id);
    if (i < 0 || notes[i].updatedAt !== version) fail(STALE);
    return i;
  }
  return {
    list() { return read().notes.sort((a, b) => b.updatedAt - a.updatedAt); },
    save(input) {
      const { id, title, body, updatedAt } = input ?? {};
      const { raw, notes } = read();
      if (id === undefined && updatedAt !== undefined) fail('新建笔记不能指定版本');
      const old = id === undefined ? null : notes.splice(locate(notes, id, updatedAt), 1)[0];
      const { tag = old?.tag ?? '', recipe = old?.recipe ?? '', format = old?.format ?? 'markdown' } = input ?? {};
      const note = {
        id: id ?? crypto.randomUUID(), title: typeof title === 'string' ? title.trim() : title,
        body, tag, format, recipe, updatedAt: Math.max(Date.now(), (old?.updatedAt ?? -1) + 1)
      };
      const changed = old && (fields.some(([key]) => old[key] !== note[key]) || old.format !== format);
      note.trials = (old?.trials ?? []).map(t => ({ ...t, previous: t.previous || changed }));
      notes.unshift(note);
      write(raw, notes);
      return note;
    },
    check(id, updatedAt) {
      locate(read().notes, id, updatedAt);
    },
    record(id, updatedAt, status, evidence, replaceOldest = false) {
      const { raw, notes } = read();
      const note = notes[locate(notes, id, updatedAt)];
      note.updatedAt = Math.max(Date.now(), updatedAt + 1);
      note.trials.unshift({ status, evidence, at:note.updatedAt, previous:false });
      if (replaceOldest && note.trials.length > 10) note.trials.pop();
      write(raw, notes);
      return note.updatedAt;
    },
    remove(id, updatedAt) {
      const { raw, notes } = read();
      notes.splice(locate(notes, id, updatedAt), 1);
      write(raw, notes);
    }
  };
}
