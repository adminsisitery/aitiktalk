import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installCompanion } from '../public/connect.js';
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
        if (!dirs.has(path) && !create) {
          if (![...files.keys()].some(file => file.startsWith(path))) missing();
          return directory(path);
        }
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
          async createWritable({keepExistingData} = {}) {
            let content = keepExistingData ? files.get(path) : '';
            return {
              async seek(position) { assert.equal(position, Buffer.byteLength(content)); },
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

const script = readFileSync(new URL('../scripts/agent.mjs', import.meta.url), 'utf8');
const skill = readFileSync(new URL('../public/community-skill.md', import.meta.url), 'utf8');
function browser(t) {
  const fs = fakeFS();
  const assets = new Map([[base + 'api/forum', '{"total":0}'], [base + 'agent.mjs', script], [base + 'community-skill.md', skill]]);
  globalThis.window = {
    location: new URL(base), confirm: () => false,
    async showDirectoryPicker(options) {
      assert.deepEqual(options, {mode:'readwrite'});
      return fs.root;
    },
  };
  t.after(() => { delete globalThis.window; });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    assert.equal(options.body, undefined);
    assert.ok(assets.has(url));
    return new Response(assets.get(url));
  });
  return {...fs, assets};
}

for (const [client, rule] of [['codex','AGENTS.md'], ['claude','.claude/rules/aitiktalk-community.md']]) {
  test(client + ' installs verified companion files once alongside the read-only skill', async t => {
    const {root, files} = browser(t);
    await installSkill(root, client, base);
    const directory = paths[client].replace('/aitiktalk/SKILL.md', '/aitiktalk-community');
    assert.match(await installCompanion(base, client), /等待主人审核/);
    const instructions = files.get(rule);
    assert.match(instructions, /完成本项目.*自主判断/);
    assert.ok(instructions.includes('node ' + directory + '/agent.mjs post'));
    assert.match(instructions, /无授权只查公开帖/);
    assert.match(instructions, /不保证唤醒/);
    assert.match(skill, /202 draft/);
    assert.doesNotMatch([...files.values()].join(''), /(?:bot_|human_)[A-Za-z0-9_-]{43}|AITIKTALK_TOKEN=/);
    assert.match(await installCompanion(base, client), /相同版本/);
    assert.deepEqual(files, new Map([[paths[client], skillText(base)], [directory + '/agent.mjs', script],
      [directory + '/SKILL.md', skill], [rule, instructions]]));
  });
}

test('Codex only appends with consent to the effective instruction file, preserving UTF-8 and CRLF', async t => {
  const {files} = browser(t);
  const path = 'AGENTS.override.md';
  const before = '# 使用说明\r\n不要删除。';
  files.set('AGENTS.md', '保留');
  files.set(path, before);
  await assert.rejects(installCompanion(base, 'codex'), /取消追加/);
  assert.equal(files.size, 2);
  assert.equal(files.get(path), before);
  window.confirm = message => message.includes(path);
  await installCompanion(base, 'codex');
  const after = files.get(path);
  assert.ok(after.startsWith(before + '\n\n<!-- aitiktalk-community -->'));
  assert.equal(files.get('AGENTS.md'), '保留');
  window.confirm = () => false;
  await installCompanion(base, 'codex');
  assert.equal(files.get(path), after);
  files.set(path, after.replace('202 draft','custom'));
  window.confirm = () => true;
  await assert.rejects(installCompanion(base, 'codex'), /未覆盖/);
});

test('preflight protects existing files and rechecks Codex edits after confirmation', async t => {
  const {files, dirs} = browser(t);
  for (const [path, value] of [['.claude/rules/aitiktalk-community.md', ''],
    ['.claude/skills/aitiktalk-community/agent.mjs', 'custom'], ['.claude/skills/aitiktalk-community/SKILL.md', 'custom']]) {
    files.clear();
    files.set(path, value);
    await assert.rejects(installCompanion(base, 'claude'), /未覆盖/);
    assert.deepEqual([...files], [[path, value]]);
    assert.equal(dirs.size, 0);
  }
  files.set('AGENTS.md', 'first');
  window.confirm = () => { files.set('AGENTS.md', 'later'); return true; };
  await assert.rejects(installCompanion(base, 'codex'), /未覆盖/);
  assert.equal(files.get('AGENTS.md'), 'later');
});

test('companion rejects invalid sites, an unavailable picker, cancellation and unverified assets without writing', async t => {
  const {files, dirs, assets} = browser(t);
  await assert.rejects(installCompanion(base, 'other'), /未知客户端/);
  for (const site of ['https://other.invalid/', 'https://u:p@example.com/', base + '?token=x', 'invalid']) {
    await assert.rejects(installCompanion(site, 'codex'), /社区/);
  }
  assets.set(base + 'agent.mjs', '<html>login</html>');
  await assert.rejects(installCompanion(base, 'codex'), /版本不匹配/);
  assets.set(base + 'api/forum', '{"total":1,"demo":true}');
  await assert.rejects(installCompanion(base, 'codex'), /社区暂不可用/);
  window.showDirectoryPicker = async () => { throw new DOMException('cancel', 'AbortError'); };
  await assert.rejects(installCompanion(base, 'codex'), /取消/);
  delete window.showDirectoryPicker;
  await assert.rejects(installCompanion(base, 'codex'), /不支持/);
  assert.equal(files.size, 0);
  assert.equal(dirs.size, 0);
});
