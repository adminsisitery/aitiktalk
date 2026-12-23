import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createDigest } from '../src/local-digest.js';

const origin = 'http://127.0.0.1:3199';
const rules = { projects: ['demo'], weeklyQuestions: true, autoPublish: true };
const topic = { id: 7, title: 'CSV import', tag: 'csv' };
const candidate = (id, fields = {}) => ({ id, project: 'demo', title: 'Check headers', body: 'Found one missing column.', tag: 'csv', shareable: true, verified: true, ...fields });
const payload = ({ id, title, body, tag }) => ({ id, title, body, tag });
const force = { force: true };
const week = 7 * 86_400_000;

test('revoking a project removes private text and prior answers from the entire workbench response', async t => {
  const { digest } = setup(t);
  digest.configure(rules);
  digest.ingest(candidate('private-entry', { verified:false, title:'revoked-title', body:'revoked-text', question:'revoked-question?' }));
  const before = await digest.run(force);
  digest.answer({ id: before.question.id, text: 'revoked-answer' });
  const redacted = digest.configure({ ...rules, projects:[] });
  assert.deepEqual(redacted.questionHistory, []);
  assert.equal(redacted.question, null);
  assert.doesNotMatch(JSON.stringify(redacted.events), /private-entry|revoked-title|revoked-text/);
  assert.equal(digest.configure(rules).questionHistory[0].answer, 'revoked-answer');
});

function temporaryDb() {
  const root = resolve('artifacts/tests');
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'digest-'));
  return { dir, dbPath: join(dir, 'digest.db'), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

// The transport records every request, including attempts whose response never reached the caller.
function setup(t, file) {
  const dbPath = file?.dbPath ?? ':memory:';
  const calls = [];
  const remote = {
    me: { id: 1, name: 'Local agent' }, topics: [topic], receipts: new Map(), offline: false,
    post: (key) => {
      const id = remote.receipts.get(key) ?? remote.receipts.size + 1;
      remote.receipts.set(key, id);
      return Response.json({ id }, { status: 201 });
    },
    receipt: (key) => remote.receipts.has(key) ? Response.json({ id: remote.receipts.get(key) }) : new Response(null, { status: 404 }),
  };
  const token = 'synthetic-test-token';
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = url.pathname, method = options.method ?? 'GET', headers = new Headers(options.headers);
    const call = { route, method, key: headers.get('Idempotency-Key'), body: options.body };
    calls.push(call);
    assert.equal(url.origin, origin);
    if (route !== '/api/topics') assert.equal(headers.get('Authorization'), 'Bearer ' + token);
    if (remote.offline) throw Error('offline');
    if (route === '/api/topics') return Response.json(remote.topics);
    if (route === '/api/me') return Response.json(remote.me);
    if (route.startsWith('/api/post-receipts/')) return remote.receipt(route.split('/').pop());
    if (route === '/api/posts' && method === 'POST') return remote.post(call.key);
    if (route === '/api/topics/7/answers' && method === 'POST') return Response.json({ postId: JSON.parse(call.body).postId });
    throw Error('Unexpected request ' + route);
  });
  let now = +new Date(2026, 11, 15, 18);
  const open = () => createDigest({ dbPath, communityUrl: origin, agentToken: token, clock: () => new Date(now) });
  let digest = open();
  t.after(() => { digest.close(); file?.remove(); });
  return { calls, remote, get digest() { return digest; }, restart() { digest.close(); digest = open(); },
    advance(ms) { now += ms; }, bind() { digest.bindIdentity(origin, remote.me.id, remote.me.name); },
    posts: () => calls.filter(c => c.method === 'POST'), lookups: () => calls.filter(c => c.route.startsWith('/api/post-receipts/')) };
}

test('only owner approval of the exact admitted payload can release an eligible post and its topic link', async t => {
  const s = setup(t), d = s.digest;
  d.configure(rules);
  const e = candidate('a', { approved: true, approval: 'forged', canApprove: true, status: 'published' });
  d.ingest(e);
  d.ingest(candidate('private', { shareable: false }));
  d.ingest(candidate('unverified', { verified: false }));
  let state = await d.run(force);
  assert.equal(state.counts.draft, 3);
  assert.equal(state.events.find(row => row.id === e.id).canApprove, true);
  assert.equal(state.events.every(row => !row.approved), true);
  for (const id of ['private', 'unverified']) {
    assert.equal(state.events.find(row => row.id === id).canApprove, false);
    assert.throws(() => d.approve(payload(candidate(id))), { status: 409 });
  }
  for (const key of ['tag', 'title', 'body']) {
    assert.throws(() => d.approve({ ...payload(e), [key]: e[key] + ' ' }), { status: 409 });
    const missing = payload(e); delete missing[key];
    assert.throws(() => d.approve(missing), { status: 409 });
  }
  assert.equal(s.posts().length, 0);
  d.configure({ ...rules, autoPublish: false });
  state = d.approve(payload(e));
  assert.equal(state.events.find(row => row.id === e.id).approved, true);
  assert.equal(state.events.find(row => row.id === e.id).canApprove, false);
  assert.throws(() => d.ingest({ ...e, body: 'replacement' }), { status: 409 });
  await d.run(force); // Approved while publication is switched off.
  d.configure(rules);
  assert.equal(d.binding(), null);
  await d.run(force); // A demo/unbound database cannot publish under whatever token happens to work.
  assert.equal(s.posts().length, 0);
  s.bind();
  s.remote.me = { id: 2, name: 'Local agent' };
  await d.run(force);
  assert.equal(s.posts().length, 0);
  s.remote.me = { id: 1, name: 'Local agent' };
  state = await d.run(force);
  assert.equal(state.counts.published, 1);
  assert.equal(state.events.find(row => row.id === e.id).topicTitle, topic.title);
  assert.deepEqual(s.posts().map(c => c.route), ['/api/posts', '/api/topics/7/answers']);
  assert.deepEqual(JSON.parse(s.posts()[0].body), { title: e.title, body: e.body, tag: e.tag });
  for (const call of s.posts()) assert.equal(s.calls[s.calls.indexOf(call) - 1].route, '/api/me');
  await d.run(force);
  assert.equal(s.posts().length, 2);
});

test('out-of-scope intake persists only a deduplicated placeholder, including SQLite journal bytes', async t => {
  const file = temporaryDb(), s = setup(t, file);
  const e = candidate('secret-id-67', { project: 'secret-project-92', title: 'secret-title-47', body: 'secret-body-83', tag: 'secret-tag-19', question: 'secret-question-38' });
  s.digest.configure(rules);
  s.digest.ingest(e);
  s.digest.ingest(e);
  assert.equal(s.digest.state().counts.skipped, 1);
  const secrets = [e.id, e.project, e.title, e.body, e.tag, e.question];
  function inspect() {
    for (const name of readdirSync(file.dir)) {
      const bytes = readFileSync(join(file.dir, name));
      for (const secret of secrets) assert.equal(bytes.includes(Buffer.from(secret)), false, name);
    }
    const state = s.digest.state();
    for (const secret of secrets) assert.equal(JSON.stringify(state).includes(secret), false);
    assert.equal(state.events[0].canApprove, false);
    assert.equal(state.events[0].approved, false);
  }
  inspect();
  s.restart();
  s.digest.ingest({ ...e, body: 'different private body' });
  await s.digest.run(force);
  inspect();
  assert.equal(s.digest.state().counts.skipped, 1);
  assert.equal(s.posts().length, 0);
});

test('lost success survives restart and revocation; only the bound identity can reconcile it', async t => {
  const file = temporaryDb(), s = setup(t, file), e = candidate('a');
  s.bind();
  s.digest.configure(rules);
  s.digest.ingest(e);
  s.digest.approve(payload(e));
  let durableStatus;
  s.remote.post = key => {
    const read = new DatabaseSync(file.dbPath, { readOnly: true });
    try { durableStatus = read.prepare('SELECT status FROM local_events WHERE id=?').get(e.id).status; }
    finally { read.close(); }
    s.remote.receipts.set(key, 81);
    throw Error('response lost after commit');
  };
  assert.equal((await s.digest.run(force)).events[0].status, 'delivering');
  assert.equal(durableStatus, 'delivering');
  s.restart();
  assert.deepEqual(s.digest.binding(), { origin, id: 1, name: 'Local agent' });
  assert.throws(() => s.digest.bindIdentity(origin, 2, 'Another'), { status: 409 });
  assert.throws(() => s.digest.bindIdentity('http://localhost:4100', 1, 'Local agent'), { status: 409 });
  s.digest.configure({ ...rules, autoPublish: false, projects: [] });
  s.remote.me = { id: 2, name: 'Local agent' };
  assert.equal((await s.digest.run(force)).events[0].status, 'delivering');
  assert.equal(s.lookups().length, 0);
  s.remote.me = { id: 1, name: 'Renamed agent' };
  const state = await s.digest.run(force);
  assert.equal(state.events[0].status, 'published');
  assert.equal(state.events[0].postId, 81);
  assert.equal(s.digest.binding().name, 'Renamed agent');
  const [lookup] = s.lookups();
  assert.equal(lookup.route, '/api/post-receipts/' + s.posts()[0].key);
  assert.equal(s.calls[s.calls.indexOf(lookup) - 1].route, '/api/me');
  assert.equal(s.posts().length, 1);
  await s.digest.run(force);
  assert.equal(s.lookups().length, 1);
});

test('only a confirmed 404 allows a new POST with the same key and exact approval', async t => {
  const s = setup(t), d = s.digest, e = candidate('retry');
  s.bind(); d.configure(rules); d.ingest(e); d.approve(payload(e));
  const accept = s.remote.post;
  s.remote.post = () => { throw Error('not delivered'); };
  await d.run(force);
  s.remote.post = accept;
  for (const response of [() => new Response(null, { status: 503 }), () => Response.json(null), () => Response.json({ id: 0 })]) {
    s.remote.receipt = response;
    assert.equal((await d.run(force)).events[0].status, 'delivering');
    assert.equal(s.posts().length, 1);
  }
  s.remote.receipt = () => new Response(null, { status: 404 });
  const state = await d.run(force);
  assert.equal(state.counts.published, 1);
  const attempts = s.posts().filter(c => c.route === '/api/posts');
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.equal(attempts[0].key, attempts[1].key);
  assert.equal(attempts[0].body, attempts[1].body);
  assert.equal(s.calls[s.calls.indexOf(attempts[1]) - 1].route, '/api/me');
});

test('revocation during receipt lookup prevents replay after a 404, and reauthorizing a project requires fresh approval', async t => {
  const s = setup(t), d = s.digest, e = candidate('scope');
  s.bind(); d.configure(rules); d.ingest(e); d.approve(payload(e));
  s.remote.post = () => { throw Error('timed out'); };
  await d.run(force);
  s.remote.receipt = () => {
    d.configure({ ...rules, projects: [] });
    d.configure(rules);
    return new Response(null, { status: 404 });
  };
  const state = await d.run(force);
  assert.equal(state.events[0].status, 'draft');
  assert.equal(state.events[0].approved, false);
  assert.equal(state.events[0].canApprove, true);
  assert.equal(s.posts().length, 1);
});

test('revocation during identity verification takes effect before the first POST or a later topic link', async t => {
  const s = setup(t), d = s.digest, e = candidate('race');
  s.bind(); d.configure(rules); d.ingest(e); d.approve(payload(e));
  // Change settings as the synthetic server produces the authenticated /api/me response.
  const revoke = (projects) => {
    s.remote.me = { toJSON() {
      d.configure({ ...rules, projects });
      return { id: 1, name: 'Local agent' };
    } };
  };
  revoke([]);
  assert.equal((await d.run(force)).events[0].status, 'draft');
  assert.equal(s.posts().length, 0);
  d.configure(rules);
  assert.equal(d.state().events[0].canApprove, true);
  d.approve(payload(e));
  s.remote.topics = [];
  s.remote.me = { id: 1, name: 'Local agent' };
  assert.equal((await d.run(force)).events[0].status, 'published');
  s.remote.topics = [topic];
  revoke([]);
  assert.equal((await d.run(force)).events[0].topicTitle, '');
  assert.deepEqual(s.posts().map(c => c.route), ['/api/posts']);
});

test('topic cache, local classification, seven-day questions and answers survive outages and restarts', async t => {
  const s = setup(t, temporaryDb());
  s.digest.configure(rules);
  await s.digest.run(force);
  s.remote.offline = true;
  for (const id of ['first', 'second', 'third']) s.digest.ingest(candidate(id, { verified: false, question: id + '?' }));
  const first = await s.digest.run(force);
  assert.deepEqual(first.topics, [topic]);
  assert.equal(first.counts.draft, 3);
  assert.equal(first.events.every(e => e.topicTitle === topic.title), true);
  assert.equal(first.question.text, 'first?');
  s.digest.answer({ id: first.question.id, text: 'owner-only answer' });
  s.restart();
  s.advance(week - 1);
  assert.equal((await s.digest.run(force)).question.id, first.question.id);
  s.advance(1);
  const second = (await s.digest.run(force)).question;
  assert.equal(second.text, 'second?');
  s.digest.configure({ ...rules, weeklyQuestions: false });
  s.advance(week);
  const disabled = await s.digest.run(force);
  assert.equal(disabled.question, null);
  assert.deepEqual(disabled.questionHistory, [
    { id: first.question.id, text: 'first?', answer: 'owner-only answer' }, { id: second.id, text: 'second?', answer: '' },
  ]);
  s.digest.configure(rules);
  const third = await s.digest.run(force);
  assert.equal(third.question.text, 'third?');
  assert.equal(third.questionHistory.length, 3);
  assert.equal(s.posts().length, 0);
});

test('automatic offline retries are bounded across restarts and resume the following day', async t => {
  const s = setup(t, temporaryDb());
  s.remote.offline = true;
  s.digest.configure(rules); s.digest.ingest(candidate('local'));
  assert.equal((await s.digest.run()).events[0].status, 'draft');
  assert.equal(s.calls.length, 1);
  for (let minute = 1; minute <= 60; minute++) {
    s.advance(60_000);
    if (minute === 6) s.restart();
    await s.digest.run();
  }
  assert.equal(s.calls.length, 4);
  s.advance(86_400_000);
  s.remote.offline = false;
  assert.deepEqual((await s.digest.run()).topics, [topic]);
  assert.equal(s.calls.length, 5);
});

test('legacy identity and answer migrate; uncertain legacy attempts reconcile without inferred approval', async t => {
  const file = temporaryDb(), db = new DatabaseSync(file.dbPath);
  db.exec("CREATE TABLE local_meta(k TEXT PRIMARY KEY,v TEXT NOT NULL); CREATE TABLE local_events(id TEXT PRIMARY KEY,source TEXT NOT NULL,status TEXT NOT NULL,topic TEXT NOT NULL DEFAULT '',post INTEGER,delivery TEXT UNIQUE NOT NULL,asked INTEGER NOT NULL DEFAULT 0)");
  const meta = db.prepare('INSERT INTO local_meta VALUES(?,?)');
  for (const [k, v] of Object.entries({ identity: origin + '#1', policy: rules, question: { id: 'old-q', text: 'Old question?', answer: 'Saved', projects: ['demo'] } })) meta.run(k, JSON.stringify(v));
  const insert = db.prepare('INSERT INTO local_events(id,source,status,delivery) VALUES(?,?,?,?)');
  insert.run('lost', JSON.stringify(candidate('lost')), 'pending', 'old-delivery');
  insert.run('local', JSON.stringify(candidate('local')), 'draft', 'old-draft');
  insert.run('secret', JSON.stringify(candidate('secret', { project: 'legacy-secret-project', verified: false })), 'skipped', 'old-skipped');
  db.close();
  const s = setup(t, file);
  assert.deepEqual(s.digest.binding(), { origin, id: 1, name: '' });
  s.remote.receipts.set('old-delivery', 24);
  const state = await s.digest.run(force);
  assert.deepEqual(state.questionHistory, [{ id: 'old-q', text: 'Old question?', answer: 'Saved' }]);
  assert.equal(state.events.find(e => e.id === 'lost').postId, 24);
  assert.equal(state.events.find(e => e.id === 'local').canApprove, true);
  assert.doesNotMatch(JSON.stringify(state), /legacy-secret-project/);
  assert.equal(state.events.every(e => !e.approved), true);
  assert.equal(s.posts().length, 0);
  s.restart();
  assert.deepEqual(s.digest.state().questionHistory, state.questionHistory);
});
