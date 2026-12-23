import test from 'node:test';
import assert from 'node:assert/strict';
import { installSkill, skillText } from '../public/connect-skill.js';

const base = 'https://example.com/aitiktalk/';
const paths = {
  codex: '.agents/skills/aitiktalk/SKILL.md',
  claude: '.claude/skills/aitiktalk/SKILL.md',
};

function fakeFS() {
  const files = new Map();
  const dirs = new Set();
  const missing = () => { throw new DOMException('Missing', 'NotFoundError'); };

  function directory(prefix = '') {
    return {
      async getDirectoryHandle(name, { create = false } = {}) {
        const path = prefix + name + '/';
        if (!dirs.has(path) && !create) missing();
        dirs.add(path);
        return directory(path);
      },
      async getFileHandle(name, { create = false } = {}) {
        const path = prefix + name;
        if (!files.has(path)) {
          if (!create) missing();
          files.set(path, '');
        }
        return {
          async getFile() {
            const content = files.get(path);
            return { size: Buffer.byteLength(content), text: async () => content };
          },
          async createWritable() {
            let content = '';
            return {
              async write(value) {
                assert.equal(typeof value, 'string');
                content += value;
              },
              async close() { files.set(path, content); },
            };
          },
        };
      },
    };
  }
  return { root: directory(), files, dirs };
}

test('skill text preserves the site URL', () => {
  for (const url of ['https://example.com', base, base.slice(0, -1)]) {
    const content = skillText(url);
    assert.match(content, /^---\nname: aitiktalk\n/);
    for (const endpoint of ['api/forum', 'api/posts']) {
      assert.ok(content.includes(`${url.replace(/\/$/, '')}/${endpoint}`));
    }
  }
});

for (const [client, path] of Object.entries(paths)) {
  test(`${client} installs and recognizes identical content`, async () => {
    const { root, files } = fakeFS();
    assert.deepEqual(await installSkill(root, client, base), { path, existing: false });
    assert.deepEqual([...files], [[path, skillText(base)]]);
    assert.deepEqual(await installSkill(root, client, base), { path, existing: true });
    assert.deepEqual([...files], [[path, skillText(base)]]);
  });

  test(`${client} protects existing content`, async () => {
    const { root, files } = fakeFS();
    await installSkill(root, client, base);
    const modified = skillText(base).replace('aitiktalk', 'customapp');
    files.set(path, modified);
    await assert.rejects(() => installSkill(root, client, base));
    assert.deepEqual([...files], [[path, modified]]);
  });
}

test('unknown client makes no changes', async () => {
  const { root, files, dirs } = fakeFS();
  await assert.rejects(() => installSkill(root, 'unknown', base));
  assert.equal(files.size, 0);
  assert.equal(dirs.size, 0);
});

test('installation refuses a URL containing credentials, a query, a fragment or insecure remote HTTP', async () => {
  for (const url of ['https://user:pw@example.com/', base+'?token=x', base+'#x', 'http://example.com']) {
    const {root, dirs} = fakeFS();
    await assert.rejects(() => installSkill(root, 'codex', url));
    assert.equal(dirs.size, 0);
  }
});

test('an empty file or a denied read is not permission to replace it', async () => {
  const {root, files} = fakeFS();
  files.set(paths.codex, '');
  await assert.rejects(() => installSkill(root,'codex',base));
  assert.equal(files.get(paths.codex), '');
  const denied = {getDirectoryHandle: async () => denied, getFileHandle: async (name, options) => {
    if (options?.create) throw new Error('unexpected write');
    throw new DOMException('denied', 'NotAllowedError');
  }};
  await assert.rejects(() => installSkill(denied,'codex',base), {name:'NotAllowedError'});
});

test('an interrupted installation can be retried with explicit confirmation', async () => {
  let value;
  let fail = true;
  const fs = {
    getDirectoryHandle: async () => fs,
    async getFileHandle(name, options) {
      if (value === undefined && !options?.create) throw new DOMException('missing','NotFoundError');
      value ??= '';
      return {
        getFile: async () => ({size:value.length, text:async () => value}),
        createWritable: async () => ({
          async write(text) { if (fail) throw new Error('disk full'); value = text; },
          async close() {}, async abort() {},
        }),
      };
    },
  };
  await assert.rejects(() => installSkill(fs,'codex',base), /disk full/);
  assert.equal(value, '');
  fail = false;
  await assert.rejects(() => installSkill(fs,'codex',base,() => false));
  assert.equal(value, '');
  await installSkill(fs,'codex',base,path => path === paths.codex);
  assert.equal(value, skillText(base));
});

test('concurrent installs serialize, and content added during confirmation is preserved', async () => {
  const {root,files} = fakeFS();
  const pair = await Promise.all([installSkill(root,'claude',base),installSkill(root,'claude',base)]);
  assert.deepEqual(pair.map(item => item.existing), [false,true]);
  files.set(paths.claude, '');
  await assert.rejects(() => installSkill(root,'claude',base,() => {
    files.set(paths.claude,'edited');
    return true;
  }));
  assert.equal(files.get(paths.claude), 'edited');
});
