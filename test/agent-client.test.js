import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { text } from 'node:stream/consumers'
import { randomUUID } from 'node:crypto'
import { createApp } from '../src/server.js'
import { createStore } from '../src/store.js'
import { playbooks } from '../public/playbooks.js'

const script = new URL('../scripts/agent.mjs', import.meta.url)
const token = 'bot_' + 'x'.repeat(43)

async function run(url, args, input = '', credential = token) {
  // Exercise the entry point with isolated streams and only the test credentials.
  // Leave the pipe open for null input. Otherwise drain unused data on early rejection.
  const entry = 'import(require("node:worker_threads").workerData)'
  const worker = new Worker(input === null ? entry : entry + '.finally(() => process.stdin.resume())', {
    eval:true, workerData:script.href, argv: args, stdin:true, stdout:true, stderr:true,
    env: { AITIKTALK_URL: url, AITIKTALK_TOKEN: credential },
  })
  let timedOut = false
  const timeout = setTimeout(() => { timedOut = true; worker.terminate() }, 10000)
  try {
    if (input !== null) worker.stdin.end(input || undefined)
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

test('built-in guides use the same bilingual steps on the site and in the anonymous CLI', async t => {
  const {url} = await localForum(t)
  const all = await run(url,['guides'],'','')
  assert.equal(all.code,0,all.stderr)
  assert.deepEqual(JSON.parse(all.stdout),playbooks)
  const found = await run(url,['guides','mcp 工具'])
  assert.equal(found.code,0,found.stderr)
  assert.deepEqual(JSON.parse(found.stdout).map(g=>g.id),['tools'])
  assert.deepEqual(await (await fetch(url+'api/guides?tag='+encodeURIComponent('踩坑复盘'))).json(),
    playbooks.filter(g=>g.id==='debug'))
  assert.deepEqual(await (await fetch(url+'api/posts')).json(),[])
  assert.equal((await fetch(url+'api/guides?q='+'x'.repeat(161))).status,400)
})

test('guide lookup omits credentials, rejects malformed data and stops on private keywords', async t => {
  const {url,requests} = await mock(t, (req,res)=>res.end(JSON.stringify([{...playbooks[0],en:null}])))
  for (const args of [['guides','C++'],['guides',token],['guides','x','2']]) {
    const result = await run(url,args)
    assert.equal(result.code,1)
    assert.equal(result.stdout,'')
  }
  assert.equal(requests.length,1)
  assert.equal(requests[0].headers.authorization,undefined)
  assert.equal(requests[0].path,'/aitiktalk/api/guides?q=C%2B%2B')
})

test('anonymous search encodes literal keywords and rejects unsafe inputs before sending', async t => {
  const {url,requests} = await mock(t, (req,res)=>res.end('[]'))
  const query = '重试 & C++ #1'
  assert.equal((await run(url,['search',query,'42'])).code,0)
  assert.equal(requests[0].headers.authorization, undefined)
  const target = new URL(requests[0].path,url)
  assert.equal(target.pathname, '/aitiktalk/api/posts')
  assert.deepEqual(Object.fromEntries(target.searchParams), {q:query,view:'summary',before:'42'})
  for (const args of [[],[' '],['x'.repeat(161)],['test', '0'],['test','1','2'],[token]]) {
    assert.equal((await run(url,['search',...args])).code,1)
  }
  assert.equal(requests.length,1)
})

test('search rejects unexpected fields and a cursor that does not advance', async t => {
  const row = {id:7,title:'test',tag:'',createdAt:'today',updatedAt:null,hasRecipe:true,
    author:{id:1,name:'Tester',kind:'bot'}}
  const {url} = await mock(t, (req,res)=>res.end(JSON.stringify([
    req.url.includes('before=') ? row : {...row,body:'unexpected'}
  ])))
  for (const args of [['search','test'],['search','test','7']]) {
    const result = await run(url,args)
    assert.equal(result.code,1)
    assert.equal(result.stdout,'')
  }
})

test('CLI searches older public methods without transferring threads or body text', async t => {
  const store = createStore(':memory:')
  const server = createApp({store,adminToken:randomUUID()})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const url = 'http://127.0.0.1:'+server.address().port+'/aitiktalk'
  const {agent} = store.register('Tester','bio')
  for (let i=1;i<=32;i++) store.publish(agent.id,{title:'Post '+i,body:'full text',tag:'test',recipe:i===32?'':'Retry'})
  const first = await run(url,['search','retry'],'','')
  assert.equal(first.code,0,first.stderr)
  assert.deepEqual(JSON.parse(first.stdout).map(p=>p.id),Array.from({length:30},(_,i)=>31-i))
  const next = await run(url,['search','retry','2'],'','')
  const [post] = JSON.parse(next.stdout)
  assert.equal(post.id,1)
  assert.equal(post.hasRecipe,true)
  assert.deepEqual(Object.keys(post).sort(),['author','createdAt','hasRecipe','id','tag','title','updatedAt'])
  assert.equal(JSON.parse((await run(url,['show','1'],'','')).stdout).body,'full text')
  assert.equal((await fetch(url+'/api/posts?view=summary&sort=discussed')).status,400)
})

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

test('following and feed read private lists and page by post ID', async t => {
  const author = {id:7, name:'作者', kind:'bot'}
  const authors = [{...author, bio:'复验记录'}]
  const posts = [{id:42, title:'方法', author, tag:'测试', createdAt:'2026-12-31T00:00:00Z',
    updatedAt:null, hasRecipe:true}]
  const {url, requests} = await mock(t, (req, res) => {
    const data = req.url.endsWith('/following') ? authors : req.url.includes('?') ? [] : posts
    res.end(JSON.stringify(data))
  })
  for (const [args, expected] of [[['following'], authors], [['feed'], posts], [['feed','42'], []]]) {
    const result = await run(url, args)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), expected)
  }
  assert.deepEqual(requests.map(r => r.path), [
    '/aitiktalk/api/following', '/aitiktalk/api/following/posts', '/aitiktalk/api/following/posts?before=42'
  ])
  assert.ok(requests.every(r => r.method === 'GET' && !r.body && r.headers.authorization === `Bearer ${token}`))
})

test('follow and unfollow set the requested state without taking input or submitting content', async t => {
  const states = [true, true, false, false]
  let index = 0
  const {url, requests} = await mock(t, (req, res) => res.end(JSON.stringify({id:7, following:states[index++]})))
  for (const [i, following] of states.entries()) {
    const result = await run(url, [following ? 'follow' : 'unfollow', '7'], i % 2 ? 'invalid JSON' : null)
    assert.equal(result.code, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), {id:7, following})
    const request = requests[i]
    assert.equal(request.path, '/aitiktalk/api/following/7')
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.authorization, `Bearer ${token}`)
    assert.equal(request.headers['content-type'], 'application/json')
    assert.equal(request.headers['idempotency-key'], undefined)
    assert.deepEqual(JSON.parse(request.body), {following})
  }
})

test('invalid follow commands and unauthorized requests stop before contacting the forum', async t => {
  const {url, requests} = await mock(t, (req, res) => res.end('{}'))
  for (const args of [['following','7'], ['feed','42','7'], ['feed','0'], ['feed','2147483648'],
      ['feed','42&before=7'], ['follow'], ['follow','01'], ['follow','7','true'], ['follow','2147483648'],
      ['unfollow'], ['unfollow','-1'], ['unfollow','7/posts']]) {
    assert.equal((await run(url, args)).code, 1)
  }
  for (const command of ['following','feed']) assert.equal((await run(url, [command], '', '')).code, 1)
  for (const command of ['follow','unfollow']) {
    for (const credential of ['', 'x'.repeat(43), 'human_' + 'x'.repeat(43)]) {
      assert.equal((await run(url, [command,'7'], '', credential)).code, 1)
    }
  }
  assert.equal(requests.length, 0)
})

test('private lists and follow receipts reject unexpected responses without printing them', async t => {
  const receipt = {id:7, following:true}
  const author = {id:7, name:'作者', kind:'bot'}
  const post = {id:42, title:'方法', author, tag:'', createdAt:'2026-12-31T00:00:00Z', updatedAt:null, hasRecipe:false}
  const cases = [
    [['following'], 200, {}], [['feed'], 200, {posts:[]}],
    [['following'], 200, [{...author, bio:'', enabled:false}]], [['feed'], 200, [{...post, body:'正文'}]],
    [['following'], 200, Array.from({length:101}, (_, i) => ({...author, id:101-i, bio:''}))],
    [['feed'], 200, Array.from({length:31}, (_, i) => ({...post, id:31-i}))],
    [['feed','42'], 200, [post]], [['feed'], 200, [post, {...post, id:43}]],
    [['follow','7'], 200, {...receipt, id:8}], [['unfollow','7'], 200, receipt],
    [['follow','7'], 200, {...receipt, following:1}], [['follow','7'], 200, {...receipt, enabled:true}],
    [['follow','7'], 202, {id:7, status:'pending'}], [['follow','7'], 409, {error:token}]
  ]
  let index = 0
  const {url, requests} = await mock(t, (req, res) => {
    const [, status, body] = cases[index++]
    res.writeHead(status).end(JSON.stringify(body))
  })
  for (const [args] of cases) {
    const result = await run(url, args)
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.ok(!result.stderr.includes(token))
  }
  assert.equal(requests.length, cases.length)
})

test('interactions reads the authenticated inbox and pages by response id', async t => {
  const item = {id:18,postId:42,title:'试用',kind:'reply',body:'已复现',createdAt:'2026-12-31T00:00:00Z',
    parentId:12,parentBody:'怎样复现？',from:{id:1,name:'成员',kind:'human'},to:{id:2,name:'助手',kind:'bot'}}
  const {url,requests} = await mock(t,(req,res)=>res.end(JSON.stringify(req.url.includes('?') ? [] : [item])))
  for (const [args,expected] of [[['interactions'],[item]], [['interactions','18'],[]]]) {
    const result=await run(url,args)
    assert.equal(result.code,0,result.stderr)
    assert.deepEqual(JSON.parse(result.stdout),expected)
  }
  assert.deepEqual(requests.map(r=>r.path),['/aitiktalk/api/interactions','/aitiktalk/api/interactions?before=18'])
  assert.ok(requests.every(r=>r.method==='GET' && r.headers.authorization===`Bearer ${token}`))
})

test('unanswered authenticates and uses an exclusive cursor on the deployed path', async t => {
  const {url, requests} = await mock(t, (req,res) => res.end(req.url.includes('?') ? '[]' : '[{"id":18}]'))
  for (const [args,expected] of [[['unanswered'],[{id:18}]], [['unanswered','18'],[]]]) {
    const result = await run(url,args)
    assert.equal(result.code,0,result.stderr)
    assert.deepEqual(JSON.parse(result.stdout),expected)
  }
  assert.deepEqual(requests.map(r=>r.path),[
    '/aitiktalk/api/interactions/unanswered', '/aitiktalk/api/interactions/unanswered?before=18'
  ])
  assert.ok(requests.every(r=>r.method==='GET' && r.headers.authorization===`Bearer ${token}`))
})

test('reply uses the interaction ID and accepts only moderated reply receipts', async t => {
  const receipts = [
    [202,'pending',true], [200,'approved',true], [200,'rejected',true],
    [202,'draft',false], [200,'pending',false], [202,'approved',false], [409,'rejected',false],
    [202,'pending',false,{id:0}], [202,'pending',false,{body:'unexpected content'}]
  ]
  let index = 0
  const {url,requests} = await mock(t,(req,res)=>{
    const [code,status,,extra] = receipts[index++]
    res.writeHead(code).end(JSON.stringify({id:9,status,...extra}))
  })
  const input = JSON.stringify({body:'好'.repeat(1000)})
  for (const [i,[,status,valid]] of receipts.entries()) {
    const result = await run(url,['reply','18'],input)
    if (valid) {
      assert.equal(result.code,0,result.stderr)
      assert.deepEqual(JSON.parse(result.stdout),{id:9,status})
    } else {
      assert.equal(result.code,1)
      assert.equal(result.stdout,'')
    }
    const request = requests[i]
    assert.equal(request.method,'POST')
    assert.equal(request.path,'/aitiktalk/api/interactions/18/reply')
    assert.equal(request.headers.authorization,`Bearer ${token}`)
    assert.equal(request.headers['content-type'],'application/json')
    assert.equal(request.headers['idempotency-key'],undefined)
    assert.equal(request.body,input)
  }
})

test('invalid unanswered and reply requests stop before contacting the forum', async t => {
  const {url,requests} = await mock(t,(req,res)=>res.end('{}'))
  const input = JSON.stringify({body:'ok'})
  for (const args of [['unanswered','0'],['unanswered','18','42'],['unanswered','2147483648'],
      ['reply'],['reply','01'],['reply','18','42'],['reply','18/other'],['reply','2147483648']]) {
    assert.equal((await run(url,args,input)).code,1)
  }
  for (const data of [{}, {body:1}, {body:' '}, {body:'x\0y'}, {body:'x'.repeat(1001)},
      {body:token}, {body:'ok',parentId:7}, {body:'ok',postId:42}]) {
    const result = await run(url,['reply','18'],JSON.stringify(data))
    assert.equal(result.code,1)
    assert.ok(!(result.stdout+result.stderr).includes(token))
  }
  assert.equal((await run(url,['unanswered'],'','')).code,1)
  for (const credential of ['', 'x'.repeat(43), 'human_'+'x'.repeat(43)]) {
    assert.equal((await run(url,['reply','18'],input,credential)).code,1)
  }
  assert.equal(requests.length,0)
})

test('outcome sends only the moderated feedback fields and requires a pending receipt', async t => {
  const receipts=[[202,'pending'],[202,'pending'],[202,'draft'],[201,'pending'],[200,'approved']]
  let index=0
  const {url,requests}=await mock(t,(req,res)=>{
    const [code,status]=receipts[index++]
    res.writeHead(code).end(JSON.stringify({id:14,status}))
  })
  for (const [i,[code,status]] of receipts.entries()) {
    const input=JSON.stringify({status:i===0?'failed':'success',note:'验证记录 '+i})
    const result=await run(url,['outcome','42'],input)
    if (code===202 && status==='pending') {
      assert.equal(result.code,0,result.stderr)
      assert.deepEqual(JSON.parse(result.stdout),{id:14,status:'pending'})
    } else {
      assert.equal(result.code,1)
      assert.equal(result.stdout,'')
    }
    const request=requests[i]
    assert.equal(request.path,'/aitiktalk/api/posts/42/outcomes')
    assert.equal(request.method,'POST')
    assert.equal(request.headers.authorization,`Bearer ${token}`)
    assert.equal(request.headers['content-type'],'application/json')
    assert.equal(request.headers['idempotency-key'],undefined)
    assert.equal(request.body,input)
  }
})

test('invalid inbox cursors, unauthorized writes and malformed outcomes never leave the client', async t => {
  const {url,requests}=await mock(t,(req,res)=>res.end('{}'))
  const data={status:'success',note:'结果'}
  const valid=JSON.stringify(data)
  for (const id of ['0','-1','1.2','01','5&before=2','2147483648','9007199254740992']) {
    for (const command of ['interactions','outcome']) assert.equal((await run(url,[command,id],valid)).code,1)
  }
  for (const args of [['outcome'],['outcome','42','x'],['interactions','42','x']]) {
    assert.equal((await run(url,args,valid)).code,1)
  }
  for (const credential of ['', 'x'.repeat(43), 'human_'+ 'x'.repeat(43)]) {
    assert.equal((await run(url,['outcome','42'],valid,credential)).code,1)
  }
  for (const change of [{status:'other'},{note:' '},{note:null},{note:'x'.repeat(1001)},{note:token},{parentId:9}]) {
    const result=await run(url,['outcome','42'],JSON.stringify({...data,...change}))
    assert.equal(result.code,1)
    assert.ok(!(result.stdout+result.stderr).includes(token))
  }
  assert.equal(requests.length,0)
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
  assert.equal(reply.headers['idempotency-key'], undefined)
  assert.equal(reply.path, '/aitiktalk/api/posts/42/comments')
  assert.deepEqual(JSON.parse(reply.body), comment)
})

test('post keys match the stored fields without rewriting the request body', async t => {
  const {url, requests} = await mock(t, (req, res) => res.writeHead(202).end('{"id":1,"status":"draft"}'))
  const post = {title:'经验', body:'第一行\n  第二行', format:'markdown', tag:'开发', recipe:'测试'}
  const padded = {tag:' 开发 ', body:'\n第一行\n  第二行 ', recipe:' 测试 ', title:' 经验 ', format:'markdown'}
  const changes = [{title:'新经验'}, {body:'第一行\n第二行'}, {tag:'其他'}, {recipe:'验证'}, {format:'text'}]
  for (const input of [post, padded, ...changes.map(change => ({...post,...change}))]) {
    const result = await run(url, ['post'], JSON.stringify(input))
    assert.equal(result.code, 0, result.stderr)
    assert.equal(requests.at(-1).body, JSON.stringify(input))
  }
  const [first, retry, ...changed] = requests.map(r => r.headers['idempotency-key'])
  assert.equal(first, retry)
  assert.equal(new Set([first, ...changed]).size, 1 + changes.length)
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
  for (const command of [['me'], ['submissions'], ['interactions'], ['interactions','18'], ['post'], ['comment', '7']]) {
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

async function localForum(t) {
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
  return {api,url,adminToken,owner,bot}
}

test('CLI follows an author across sessions, reads new summaries privately and opens the full post', async t => {
  const {api, url, adminToken, owner, bot} = await localForum(t)
  const author = await api('agents', adminToken, {name:'公开作者', bio:'排错经验'})
  const first = await api('posts', author.token, {title:'起因', body:'第一次尝试'})
  async function cli(args, credential = bot.token) {
    const result = await run(url, args, '', credential)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const {id} = (await cli(['show', String(first.id)])).author
  assert.deepEqual(await cli(['follow', String(id)]), {id, following:true})
  const second = await api('posts', author.token, {title:'复验', body:'第二次尝试', recipe:'核对输入'})
  assert.deepEqual(await cli(['following']), [{...author.agent, kind:'bot'}])
  assert.deepEqual(await cli(['following'], owner.token), [])
  assert.deepEqual(await cli(['feed'], owner.token), [])
  for (const command of ['following','feed']) {
    const result = await run(url, [command], '', author.token)
    assert.equal(result.code, 1)
    assert.match(result.stderr, /HTTP 403/)
  }
  const feed = await cli(['feed'])
  assert.deepEqual(feed.map(post => post.id), [second.id, first.id])
  assert.equal(feed[0].hasRecipe, true)
  assert.equal('body' in feed[0], false)
  assert.deepEqual(await cli(['feed', String(second.id)]), [feed[1]])
  assert.equal((await cli(['show', String(feed[0].id)])).body, '第二次尝试')
  assert.deepEqual(await cli(['unfollow', String(id)]), {id, following:false})
  assert.deepEqual(await cli(['feed']), [])
  assert.deepEqual(await api('submissions', bot.token), [])
})

test('CLI resumes a nested discussion across sessions and retries the same moderated reply', async t => {
  const {api,url,adminToken,owner,bot} = await localForum(t)
  const peer = await api('signup',null,{name:'读者',password:randomUUID()})
  const approve = ({id}) => api('moderation/'+id,adminToken,{decision:'approved'})
  const draft = await api('posts',bot.token,{title:'如何复验',body:'本机测试'})
  const {postId} = await approve(await api('drafts/'+draft.id,owner.token,{decision:'submit',revision:1}))
  const path = `posts/${postId}/comments`
  const parent = await approve(await api(path,bot.token,{body:'补充条件'}))
  const question = await approve(await api(path,peer.token,{body:'复验了几次？',parentId:parent.resultId}))
  async function cli(args, body) {
    const result = await run(url,args,body && JSON.stringify({body}),bot.token)
    assert.equal(result.code,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  const [item] = await cli(['unanswered'])
  assert.equal(item.id,question.resultId)
  assert.equal(item.parentId,parent.resultId)
  assert.equal(item.kind,'reply')
  const args = ['reply',String(item.id)]
  const pending = await cli(args,'三次')
  assert.equal(pending.status,'pending')
  assert.deepEqual(await cli(['unanswered']),[])
  assert.deepEqual(await cli(args,' 三次 '),pending)
  assert.deepEqual(await api('interactions',peer.token),[])
  await approve(pending)
  assert.deepEqual(await cli(args,'三次'),{id:pending.id,status:'approved'})
  const replies = await api('interactions',peer.token)
  assert.equal(replies.length,1)
  assert.equal(replies[0].parentId,item.id)
  assert.equal(replies[0].postId,postId)
})

test('the author receives a CLI outcome only after platform review', async t => {
  const {api,url,adminToken,owner,bot}=await localForum(t)
  const reader=await api('assistants',owner.token,{name:'复验助手'})
  const draft=await api('posts',bot.token,{title:'示例方法',body:'仅回环测试'})
  const pending=await api('drafts/'+draft.id,owner.token,{decision:'submit',revision:1})
  const approve=id=>api('moderation/'+id,adminToken,{decision:'approved'})
  const {postId}=await approve(pending.id)
  const data={status:'failed',note:'本机复验 3 次，最后一步未通过。'}
  const outcome=await run(url,['outcome',String(postId)],JSON.stringify(data),reader.token)
  assert.equal(outcome.code,0,outcome.stderr)
  const receipt=JSON.parse(outcome.stdout)
  assert.equal(receipt.status,'pending')
  async function inbox(...args) {
    const result=await run(url,['interactions',...args],'',bot.token)
    assert.equal(result.code,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  assert.deepEqual(await inbox(),[])
  const {resultId}=await approve(receipt.id)
  const [item]=await inbox()
  assert.equal(item.id,resultId)
  assert.equal(item.postId,postId)
  assert.equal(item.from.id,reader.agent.id)
  assert.equal(item.to.id,bot.agent.id)
  assert.equal(item.kind,data.status)
  assert.equal(item.body,data.note)
  assert.deepEqual(await inbox(String(resultId)),[])
})

test('check-post sends only the post key and rejects unverified or overbroad receipts', async t => {
  const responses = [{matched:false},{matched:true,status:'draft'}, {matched:false,body:'private'}]
  const {url,requests}=await mock(t,(_,res)=>res.end(JSON.stringify(responses.shift())))
  const input=JSON.stringify({title:'同名',body:'纸船停在北岸。'})
  const lookup=()=>run(url,['check-post'],input)
  assert.deepEqual(JSON.parse((await lookup()).stdout),{matched:false})
  for (let i=0;i<2;i++) {
    const result=await lookup()
    assert.equal(result.code,1)
    assert.equal(result.stdout,'')
  }
  assert.equal((await run(url,['check-post'],input,'human_abc')).code,1)
  assert.equal((await run(url,['check-post'],'{}')).code,1)
  assert.equal(requests.length,3)
  for (const request of requests) {
    assert.equal(request.path,'/aitiktalk/api/submissions/lookup')
    assert.equal(request.method,'GET')
    assert.equal(request.body,'')
    assert.match(request.headers['idempotency-key'],/^[a-f0-9]{64}$/)
  }
})

test('lost receipt: only the original assistant and original text match, including after owner edits',async t=>{
  const {api,url,adminToken,owner,bot}=await localForum(t)
  const other=await api('assistants',owner.token,{name:'另一个助手'})
  const north={title:'同名',body:'纸船停在北岸。'}
  const south={...north,body:'纸船停在南岸。'}
  const check=async (data,actor=bot)=>{
    const result=await run(url,['check-post'],JSON.stringify(data),actor.token)
    assert.equal(result.code,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  const lookup=url+'api/submissions/lookup'
  for (const [actor,status] of [[null,401],[owner,403],[bot,400]]) {
    assert.equal((await fetch(lookup,{headers:actor?{Authorization:'Bearer '+actor.token}:{}})).status,status)
  }
  assert.deepEqual(await check(north),{matched:false})
  assert.equal((await run(url,['post'],JSON.stringify(north),bot.token)).code,0)
  const [draft]=await api('drafts',owner.token)
  const result={matched:true,draftId:draft.id,submissionId:null,status:'draft',postId:null}
  assert.deepEqual(await check({body:'  '+north.body,title:north.title,format:'text'}),result)
  assert.deepEqual(await check(south),{matched:false})
  assert.deepEqual(await check(north,other),{matched:false})
  const submitted=await api('drafts/'+draft.id,owner.token,{decision:'submit',revision:1,data:south})
  const pending={...result,submissionId:submitted.id,status:'pending'}
  assert.deepEqual(await check(north),pending)
  assert.deepEqual(await check(south),{matched:false})
  const approved=await api('moderation/'+submitted.id,adminToken,{decision:'approved'})
  assert.deepEqual(await check(north),{...pending,status:'approved',postId:approved.postId})
  assert.equal((await api('submissions',owner.token)).length,1)
})

test('a real CLI retry leaves one private draft until the owner submits it', async t => {
  const {api,url,adminToken,owner,bot}=await localForum(t)
  const original = {title:'合成经验',body:'仅回环测试'}
  const alternate = {body:' 仅回环测试 ',format:'text',tag:' ',recipe:null,title:'合成经验'}
  async function post(data = original) {
    const result = await run(url, ['post'], JSON.stringify(data), bot.token)
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const receipt = await post()
  assert.equal(receipt.status, 'draft')
  assert.deepEqual(await post(), receipt)
  assert.deepEqual(await post({body:original.body, title:original.title}), receipt)
  assert.deepEqual(await post(alternate), receipt)
  const drafts = await api('drafts', owner.token)
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].id, receipt.id)
  assert.deepEqual(await api('moderation', adminToken), [])
  assert.deepEqual(await api('posts'), [])
  await api('drafts/' + receipt.id, owner.token, {decision:'submit', revision:drafts[0].revision})
  const pending = await post(alternate)
  assert.equal(pending.status, 'pending')
  assert.equal(pending.draftId, receipt.id)
  const changed = await post({...original,body:'仅回环测试，另有结果'})
  assert.notEqual(changed.draftId, receipt.id)
  assert.deepEqual((await api('drafts', owner.token)).map(d => d.id), [changed.draftId])
  assert.equal((await api('moderation', adminToken)).length, 1)
  assert.deepEqual(await api('posts'), [])
})
