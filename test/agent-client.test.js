import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../scripts/agent.mjs', import.meta.url))
const token = 'bot_' + 'x'.repeat(43)

function run(url, args, input = '', credential = token) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, ...args], {
      env: { ...process.env, AITIKTALK_URL: url, AITIKTALK_TOKEN: credential },
      timeout: 10000
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') return reject(error)
      resolve({ code: error?.code ?? 0, stdout, stderr })
    })
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin.end(input)
  })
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
