import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const week = 7 * 86_400_000;
const retryMinutes = [1, 5, 15];
const positiveId = (id) => Number.isSafeInteger(id) && id > 0;
const publicText = ({ title, body, tag }) => JSON.stringify({ title, body, tag });
const approvalFor = (source) => createHash('sha256').update(publicText(source)).digest('hex');

function reject(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}
function string(value, max, name, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) reject('请检查字段 ' + name);
  return value.trim();
}
class CommunityError extends Error {}

// The companion owns access control and exclusive use of this database across processes.
export function communityBase(value) {
  const url = new URL(value);
  if (!['/', '/aitiktalk', '/aitiktalk/'].includes(url.pathname)) reject('不支持的社区路径');
  return url.origin + url.pathname.replace(/\/$/, '');
}
export function createDigest({ dbPath, communityUrl, agentToken, clock = () => new Date(), hour = 18 }) {
  const url = new URL(communityUrl);
  const loopback = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || loopback)) reject('社区地址需要 HTTPS 或本机回环地址');
  const base = communityBase(communityUrl);
  if (!agentToken || !Number.isInteger(hour) || hour < 0 || hour > 23) reject('请检查身份令牌和每日整理时间');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  let running = false;
  function get(key, fallback) {
    const row = db.prepare('SELECT v FROM local_meta WHERE k=?').get(key);
    return row ? JSON.parse(row.v) : fallback;
  }
  function set(key, value) {
    db.prepare('INSERT OR REPLACE INTO local_meta(k,v) VALUES(?,?)').run(key, JSON.stringify(value));
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try { work(); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const policy = () => get('policy', { projects: [], weeklyQuestions: true, autoPublish: false });
  const find = (id) => db.prepare('SELECT * FROM local_events WHERE id=?').get(id);
  const eligible = (source, rules) => rules.projects.includes(source.project) && source.shareable === true && source.verified === true;
  function redactedId(id) {
    let key = get('redactionKey', null);
    if (!key) { key = randomBytes(32).toString('hex'); set('redactionKey', key); }
    // A BLOB key cannot collide with an admitted event's TEXT id. Only used for local deduplication.
    return createHmac('sha256', Buffer.from(key, 'hex')).update(id, 'utf16le').digest();
  }
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS local_meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS local_events(id TEXT PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL,
        topic TEXT NOT NULL DEFAULT '', post INTEGER, delivery TEXT UNIQUE NOT NULL, asked INTEGER NOT NULL DEFAULT 0, approval TEXT);
      CREATE TABLE IF NOT EXISTS local_questions(id TEXT PRIMARY KEY, text TEXT NOT NULL, projects TEXT NOT NULL, answer TEXT NOT NULL);`);
    transaction(() => {
      if (!db.prepare('PRAGMA table_info(local_events)').all().some(col => col.name === 'approval')) {
        db.exec('ALTER TABLE local_events ADD COLUMN approval TEXT');
        const rules = policy();
        for (const row of db.prepare('SELECT * FROM local_events').all()) {
          const source = JSON.parse(row.source);
          // The old writer could lose a POST response before recording any attempt, even for a later draft.
          const uncertain = row.status !== 'published' && source.shareable && source.verified;
          if (row.status === 'skipped' || (!rules.projects.includes(source.project) && row.status !== 'published')) {
            db.prepare("UPDATE local_events SET id=?, source='{}', topic='', status=? WHERE id=?")
              .run(redactedId(row.id), uncertain ? 'delivering' : 'skipped', row.id);
          } else if (uncertain) {
            db.prepare("UPDATE local_events SET status='delivering', topic='' WHERE id=?").run(row.id);
          }
        }
      }
      const old = get('question', null);
      if (old && typeof old === 'object') {
        db.prepare('INSERT INTO local_questions(id,text,projects,answer) VALUES(?,?,?,?)')
          .run(old.id, old.text, JSON.stringify(old.projects ?? []), old.answer ?? '');
        set('question', old.id);
      }
    });
  } catch (error) { db.close(); throw error; }

  function binding() {
    const stored = get('identity', null);
    if (typeof stored !== 'string') return stored;
    // Older databases saved the stable identity as origin#id without a display name.
    const [origin, id] = stored.split('#');
    return { origin, id: Number(id), name: '' };
  }
  function bindIdentity(origin, id, name) {
    const previous = binding();
    if (communityBase(origin) !== base || !positiveId(id) || (previous && (previous.origin !== base || previous.id !== id))) {
      reject('本机数据库已绑定其他社区或 Agent，请选择独立的 AITIKTALK_LOCAL_DB', 409);
    }
    set('identity', { origin: base, id, name: name === undefined ? previous?.name ?? '' : string(name, 60, 'name') });
  }
  function currentQuestion() {
    const id = get('question', null);
    if (!id) return null;
    const row = db.prepare('SELECT * FROM local_questions WHERE id=?').get(id);
    return { ...row, projects: JSON.parse(row.projects) };
  }
  function state() {
    const rules = policy();
    const inScope = projects => projects.length > 0 && projects.every(project => rules.projects.includes(project));
    const events = db.prepare('SELECT * FROM local_events ORDER BY rowid DESC LIMIT 200').all().map(row => {
      const source = JSON.parse(row.source);
      if (!rules.projects.includes(source.project)) {
        // Keep the delivery status for reconciliation. Do not send revoked text or project identifiers to the browser.
        return { id: null, project: '', title: '范围外记录已隐藏', body: '', tag: '', status: row.status,
          postId: row.post, topicTitle: '', approved: false, canApprove: false };
      }
      const reviewable = ['pending', 'draft'].includes(row.status);
      const approved = row.approval !== null && row.approval === approvalFor(source);
      return {
        id: source.id ?? null, project: source.project ?? '', title: source.title ?? '范围外记录已跳过',
        body: source.body ?? '', tag: source.tag ?? '', status: row.status, postId: row.post, topicTitle: row.topic,
        approved, canApprove: !approved && reviewable && eligible(source, rules),
      };
    });
    const question = rules.weeklyQuestions && currentQuestion();
    return {
      policy: rules, lastRun: get('lastRun', null), topics: get('topics', []), syncError: get('syncError', null),
      counts: Object.fromEntries(db.prepare('SELECT status,COUNT(*) AS n FROM local_events GROUP BY status').all().map(r => [r.status, r.n])),
      question: question && inScope(question.projects) ? question : null,
      questionHistory: db.prepare('SELECT id,text,answer,projects FROM local_questions ORDER BY rowid').all()
        .filter(row => inScope(JSON.parse(row.projects))).map(({id, text, answer}) => ({id, text, answer})), events,
    };
  }
  function configure(p) {
    if (!p || !Array.isArray(p.projects) || p.projects.length > 50 || typeof p.weeklyQuestions !== 'boolean' || typeof p.autoPublish !== 'boolean') reject('授权设置不完整');
    const projects = [...new Set(p.projects.map(v => string(v, 80, 'project')))];
    transaction(() => {
      set('policy', { projects, weeklyQuestions: p.weeklyQuestions, autoPublish: p.autoPublish });
      db.prepare(`UPDATE local_events SET approval=NULL WHERE approval IS NOT NULL
        AND json_extract(source,'$.project') NOT IN (SELECT value FROM json_each(?))`).run(JSON.stringify(projects));
      const q = currentQuestion();
      if (q && (!p.weeklyQuestions || q.projects.some(project => !projects.includes(project)))) set('question', null);
    });
    return state();
  }
  function ingest(e) {
    if (!e || typeof e.shareable !== 'boolean' || typeof e.verified !== 'boolean') reject('需要显式标注可公开及已验证');
    const id = string(e.id, 160, 'id');
    const project = string(e.project, 80, 'project');
    const insert = db.prepare('INSERT INTO local_events(id,source,status,delivery) VALUES(?,?,?,?)');
    if (!policy().projects.includes(project)) {
      const key = redactedId(id);
      if (!find(key)) insert.run(key, '{}', 'skipped', randomUUID());
      return state();
    }
    const source = JSON.stringify({ id, project, title: string(e.title, 160, 'title'), body: string(e.body, 5000, 'body'),
      tag: string(e.tag ?? '', 40, 'tag', false), shareable: e.shareable, verified: e.verified, question: string(e.question ?? '', 300, 'question', false) });
    const prior = find(id);
    if (prior && prior.source !== source) reject('事件编号已对应不同内容', 409);
    if (!prior) insert.run(id, source, 'pending', randomUUID());
    return state();
  }
  // Only the companion's owner entry point calls approve. Ingest never supplies the approval column.
  function approve(payload) {
    if (!payload || typeof payload.id !== 'string') reject('需要审核的事件编号');
    const row = find(payload.id);
    if (!row) reject('事件不存在', 404);
    const source = JSON.parse(row.source);
    if (payload.title !== source.title || payload.body !== source.body || payload.tag !== source.tag) reject('审核内容与本地候选不一致', 409);
    if (!eligible(source, policy()) || !['pending', 'draft'].includes(row.status)) reject('这条候选当前不可批准', 409);
    db.prepare('UPDATE local_events SET approval=? WHERE id=?').run(approvalFor(source), row.id);
    return state();
  }

  function classify(topics) {
    const rules = policy();
    for (const row of db.prepare("SELECT * FROM local_events WHERE status IN ('pending','draft')").all()) {
      const source = JSON.parse(row.source);
      // Admitted candidates stay local drafts when their project later loses permission.
      const topic = rules.projects.includes(source.project) && source.tag && topics.find(t => t.tag === source.tag);
      if (row.status !== 'draft' || row.topic !== (topic?.title ?? '')) {
        db.prepare("UPDATE local_events SET status='draft', topic=? WHERE id=?").run(topic?.title ?? '', row.id);
      }
    }
  }
  function ask(now) {
    const rules = policy();
    const last = get('lastAsked', null);
    if (!rules.weeklyQuestions || (last !== null && now - last < week)) return;
    const row = db.prepare(`SELECT id,source FROM local_events WHERE status='draft' AND asked=0
      AND json_extract(source,'$.shareable')=1 AND json_extract(source,'$.verified')=0
      AND json_extract(source,'$.question')!='' AND json_extract(source,'$.project') IN (SELECT value FROM json_each(?))
      ORDER BY rowid LIMIT 1`).get(JSON.stringify(rules.projects));
    if (!row) return;
    const source = JSON.parse(row.source), id = randomUUID();
    db.prepare("INSERT INTO local_questions(id,text,projects,answer) VALUES(?,?,?,'')").run(id, source.question, JSON.stringify([source.project]));
    set('question', id);
    set('lastAsked', +now);
    db.prepare('UPDATE local_events SET asked=1 WHERE id=?').run(row.id);
  }
  function answer({ id, text }) {
    if (!policy().weeklyQuestions || !id || id !== get('question', null)) reject('问题不存在', 404);
    db.prepare('UPDATE local_questions SET answer=? WHERE id=?').run(string(text, 1000, 'text'), id);
    return state();
  }

  async function request(route, options = {}, allowMissing = false) {
    let res;
    try { res = await fetch(new URL(base + route), { ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000) }); }
    catch { throw new CommunityError('无法连接社区'); }
    if (allowMissing && res.status === 404) { await res.body?.cancel(); return undefined; }
    if (!res.ok) { await res.body?.cancel(); throw new CommunityError('社区请求失败（HTTP ' + res.status + '）'); }
    try { return await res.json(); }
    catch { throw new CommunityError('社区响应无效'); }
  }
  const auth = { Authorization: 'Bearer ' + agentToken };
  async function verifyIdentity() {
    const bound = binding();
    if (!bound || bound.origin !== base) throw new CommunityError('请先绑定正确的社区身份');
    const me = await request('/api/me', { headers: auth });
    if (!positiveId(me?.id) || bound.id !== me.id || typeof me.name !== 'string' || !me.name.trim() || me.name.length > 60) throw new CommunityError('社区身份与本机绑定不一致');
    if (bound.name !== me.name) bindIdentity(base, me.id, me.name);
  }
  function maySend(row) {
    const rules = policy(), source = JSON.parse(row.source);
    return rules.autoPublish && eligible(source, rules) && row.approval === approvalFor(source);
  }
  function recordReceipt(row, receipt) {
    if (!positiveId(receipt?.id)) throw new CommunityError('社区未返回有效帖子编号');
    db.prepare("UPDATE local_events SET status='published', post=?, topic='' WHERE id=?").run(receipt.id, row.id);
  }
  async function deliver(row) {
    if (row.status === 'delivering') {
      await verifyIdentity();
      const receipt = await request('/api/post-receipts/' + encodeURIComponent(row.delivery), { headers: auth }, true);
      if (receipt !== undefined) { recordReceipt(row, receipt); return; }
      const admitted = JSON.parse(row.source).project !== undefined;
      db.prepare('UPDATE local_events SET status=? WHERE id=?').run(admitted ? 'draft' : 'skipped', row.id);
      row = find(row.id);
    }
    if (!maySend(row)) return;
    await verifyIdentity();
    row = find(row.id); // Settings can change while waiting for the community.
    if (!maySend(row)) return;
    db.prepare("UPDATE local_events SET status='delivering', topic='' WHERE id=?").run(row.id);
    const receipt = await request('/api/posts', { method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': row.delivery }, body: publicText(JSON.parse(row.source)) });
    recordReceipt(row, receipt);
  }
  async function syncDeliveries(topics) {
    for (const row of db.prepare("SELECT * FROM local_events WHERE status='delivering' OR (status='draft' AND approval IS NOT NULL) ORDER BY rowid").all()) {
      await deliver(row);
    }
    if (!topics.length) return;
    for (const row of db.prepare("SELECT * FROM local_events WHERE status='published' AND approval IS NOT NULL AND topic='' ORDER BY rowid").all()) {
      const tag = JSON.parse(row.source).tag;
      const topic = tag && topics.find(t => t.tag === tag);
      if (!topic || !maySend(row)) continue;
      await verifyIdentity();
      if (!maySend(find(row.id))) continue;
      await request('/api/topics/' + topic.id + '/answers', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ postId: row.post }) });
      db.prepare('UPDATE local_events SET topic=? WHERE id=?').run(topic.title, row.id);
    }
  }
  async function run({ force = false } = {}) {
    if (running) reject('已有整理正在进行', 409);
    running = true;
    try {
      const now = new Date(clock()), last = get('lastRun', null), due = new Date(now);
      due.setHours(hour, 0, 0, 0);
      if (now < due) due.setDate(due.getDate() - 1);
      const daily = last ? new Date(last) < due : now.getHours() >= hour;
      const retry = get('retry', null);
      if (!force && !daily && (!retry || +now < retry.at)) return state();
      transaction(() => { classify(get('topics', [])); ask(now); set('lastRun', now.toISOString()); });
      let syncError = null, topics = [];
      try {
        const fetched = await request('/api/topics');
        if (!Array.isArray(fetched) || fetched.slice(0, 100).some(t => !positiveId(t?.id) || typeof t.title !== 'string' || typeof t.tag !== 'string')) throw new CommunityError('社区话题响应无效');
        topics = fetched.slice(0, 100).map(({ id, title, tag }) => ({ id, title, tag }));
        set('topics', topics);
        classify(topics);
      } catch (error) { if (!(error instanceof CommunityError)) throw error; syncError = error.message; }
      try { await syncDeliveries(topics); }
      catch (error) { if (!(error instanceof CommunityError)) throw error; syncError = error.message; }
      const attempt = daily || force ? 0 : retry.attempt + 1;
      transaction(() => {
        set('syncError', syncError);
        set('retry', syncError && attempt < retryMinutes.length ? { attempt, at: +now + retryMinutes[attempt] * 60_000 } : null);
      });
      return state();
    } finally { running = false; }
  }
  return { state, configure, ingest, approve, run, answer, binding, bindIdentity, close: () => db.close() };
}
