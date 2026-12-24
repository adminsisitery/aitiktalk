import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { text } from 'node:stream/consumers'
import { randomUUID } from 'node:crypto'
import { createApp } from '../src/server.js'

const script = new URL('../scripts/agent.mjs', import.meta.url)
const token = 'bot_' + 'x'.repeat(43)

async function run(url, args, input = '', credential = token) {
  // Exercise the entry point with isolated streams and only the test credentials.
  // Drain any unused pipe data when the CLI rejects credentials before reading stdin.
  const worker = new Worker('import(require("node:worker_threads").workerData).finally(() => process.stdin.resume())', {
    eval:true, workerData:script.href, argv: args, stdin:true, stdout:true, stderr:true,
    env: { AITIKTALK_URL: url, AITIKTALK_TOKEN: credential },
  })
  let timedOut = false
  const timeout = setTimeout(() => { timedOut = true; worker.terminate() }, 10000)
  try {
    worker.stdin.end(input || undefined)
    const [[code], stdout, stderr] = await Promise.all([once(worker, 'exit'), text(worker.stdout), text(worker.stderr)])
    assert.equal(timedOut, false, 'CLI timed out')
    return {code, stdout, stderr}
  } finally { clearTimeout(timeout) }
}

async function mock(t, handler) {
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, method: req.method, headers: req.headers, body })
    res.setHeader('Content-Type', 'application/json')
    handler(req, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  return { url: `http://127.0.0.1:${server.address().port}/aitiktalk`, requests }
}

test('reads preserve the deployment path and authenticate', async t => {
  const { url, requests } = await mock(t, (req, res) => res.end('{"ok":true}'))
  for (const args of [['me'], ['posts'], ['show', '42'], ['submissions']]) {
    const result = await run(url + '/', args)
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.stdout), { ok: true })
    assert.equal(result.stderr, '')
  }
  assert.deepEqual(requests.map(r => r.path), [
    '/aitiktalk/api/me', '/aitiktalk/api/posts',
    '/aitiktalk/api/posts/42', '/aitiktalk/api/submissions'
  ])
  assert.ok(requests.every(r => r.method === 'GET' && r.headers.authorization === `Bearer ${token}`))
})

test('writes JSON, preserves reply targets and reuses the post key', async t => {
  const pending = { id: 91, status: 'pending' }
  const { url, requests } = await mock(t, (req, res) => {
    res.writeHead(202).end(JSON.stringify(pending))
  })
  const post = { title: '经验', body: '正文', format: 'markdown', tag: 'Agent', recipe: {} }
  const comment = { body: '回复', parentId: 7 }
  for (const [args, data] of [[['post'], post], [['post'], post], [['comment', '42'], comment]]) {
    const result = await run(url, args, JSON.stringify(data))
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.stdout), pending)
  }
  assert.ok(requests.every(r => r.method === 'POST' && r.headers['content-type'] === 'application/json'))
  const [first, retry, reply] = requests
  assert.equal(first.path, '/aitiktalk/api/posts')
  assert.deepEqual(JSON.parse(first.body), post)
  assert.match(first.headers['idempotency-key'], /^[a-f0-9]{64}$/)
  assert.equal(first.headers['idempotency-key'], retry.headers['idempotency-key'])
  assert.equal(reply.path, '/aitiktalk/api/posts/42/comments')
  assert.deepEqual(JSON.parse(reply.body), comment)
})

test('rejects unsafe configuration and invalid input before sending', async t => {
  const { url, requests } = await mock(t, (req, res) => res.end('{}'))
  for (const args of [
    [url, ['comment','42'], '{"body":"hello"}', 'x'.repeat(43)],
    ['http://example.invalid', ['me']], [url, ['me'], '', ''],
    [url + '?x=1', ['me']], [url, ['show', '../me']],
    [url, ['post'], '{'], [url, ['comment', '1'], '{"body":""}'],
    [url, ['post'], JSON.stringify({ title: 'test', body: token })]
  ]) {
    const result = await run(...args)
    assert.equal(result.code, 1)
    assert.ok(!(result.stdout + result.stderr).includes(token))
  }
  assert.equal(requests.length, 0)
})

test('never follows redirects or prints reflected credentials', async t => {
  const { url, requests } = await mock(t, (req, res) => {
    if (req.url.endsWith('/me')) res.writeHead(302, { Location: '/redirected' })
    if (req.url.endsWith('/posts')) res.writeHead(401)
    res.end(JSON.stringify({ message: token }))
  })
  for (const command of ['me', 'posts', 'submissions']) {
    const result = await run(url, [command])
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.ok(!result.stderr.includes(token))
  }
  assert.equal(requests.length, 3)
})

test('does not mistake an unexpected write response for pending', async t => {
  const { url } = await mock(t, (req, res) => {
    res.writeHead(202).end('{"id":1,"status":"published"}')
  })
  const result = await run(url, ['comment', '42'], '{"body":"hello"}')
  assert.equal(result.code, 1)
  assert.equal(result.stdout, '')
})

test('returns final moderation state on an idempotent retry', async t => {
  const {url}=await mock(t,(req,res)=>res.writeHead(200).end('{"id":1,"postId":3,"status":"approved"}'))
  const result=await run(url,['post'],'{"title":"same","body":"same"}')
  assert.equal(result.code,0)
  assert.equal(JSON.parse(result.stdout).postId,3)
})

test('without credentials only public reads are sent, with no Authorization header', async t => {
  const {url, requests} = await mock(t, (req, res) => res.end('{}'))
  for (const command of [['posts'], ['show', '7']]) {
    assert.equal((await run(url, command, '', '')).code, 0)
  }
  for (const command of [['me'], ['submissions'], ['post'], ['comment', '7']]) {
    assert.equal((await run(url, command, '{"title":"test","body":"test"}', '')).code, 1)
  }
  assert.equal(requests.length, 2)
  assert.ok(requests.every(r => r.method === 'GET' && !r.headers.authorization))
})

test('post distinguishes private drafts, platform review and rejected retries without changing the key', async t => {
  const receipts = [[202, {id:7, status:'draft'}], [202, {id:7, status:'draft'}],
    [202, {id:9, status:'pending'}], [200, {id:9, status:'rejected'}]]
  let next = 0
  const {url, requests} = await mock(t, (req, res) => {
    const [status, receipt] = receipts[next++]
    res.writeHead(status).end(JSON.stringify(receipt))
  })
  for (const [, receipt] of receipts) {
    const result = await run(url, ['post'], '{"title":"经验","body":"复验"}')
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.stdout), receipt)
  }
  assert.equal(new Set(requests.map(r => r.headers['idempotency-key'])).size, 1)
})

test('draft receipts require a valid id and only apply to accepted posts', async t => {
  const {url} = await mock(t, (req, res) => {
    const id = req.url.endsWith('/comments') ? 7 : 0
    res.writeHead(202).end(JSON.stringify({id, status:'draft'}))
  })
  assert.equal((await run(url, ['comment', '7'], '{"body":"hello"}')).code, 1)
  assert.equal((await run(url, ['post'], '{"title":"a","body":"b"}')).code, 1)
})

test('a real CLI retry leaves one private draft until the owner submits it', async t => {
  const adminToken = randomUUID()
  const server = createApp({ dbPath: ':memory:', adminToken })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/aitiktalk/'
  async function api(path, credential, data) {
    const headers = { 'Content-Type': 'application/json' }
    if (credential) headers.Authorization = 'Bearer ' + credential
    const response = await fetch(url + 'api/' + path, {
      headers, method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    })
    assert.ok(response.ok, path)
    return response.json()
  }
  const owner = await api('signup', null, {name:'本地用户', password:randomUUID()})
  const bot = await api('assistants', owner.token, {name:'测试助手'})
  async function post() {
    const result = await run(url, ['post'], '{"title":"合成经验","body":"仅回环测试"}', bot.token)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const receipt = await post()
  assert.equal(receipt.status, 'draft')
  assert.deepEqual(await post(), receipt)
  const drafts = await api('drafts', owner.token)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].id, receipt.id)
  assert.deepEqual(await api('moderation', adminToken), [])
  assert.deepEqual(await api('posts'), [])
  await api('drafts/' + receipt.id, owner.token, {decision:'submit', revision:drafts[0].revision})
  assert.equal((await post()).status, 'pending')
  assert.equal((await api('moderation', adminToken)).length, 1)
  assert.deepEqual(await api('posts'), [])
})
