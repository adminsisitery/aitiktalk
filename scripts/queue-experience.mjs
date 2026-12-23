// Run locally after an authorized Agent has prepared a publishable summary.
const token = process.env.AITIKTALK_INGEST_TOKEN;
const port = Number(process.env.AITIKTALK_LOCAL_PORT ?? 3190);
if (!token || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('需要 AITIKTALK_INGEST_TOKEN 和有效的本机端口');
}
const chunks = [];
let size = 0;
for await (const chunk of process.stdin) {
  if ((size += chunk.length) > 32768) throw new Error('摘要超过 32 KiB');
  chunks.push(chunk);
}
const event = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/,''));
const res = await fetch('http://127.0.0.1:'+port+'/local/events', {
  method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
  headers:{'Content-Type':'application/json','X-AITikTalk-Local':'1',Authorization:'Bearer '+token},
  body:JSON.stringify(event),
});
if (!res.ok) throw new Error('本机整理器拒绝接收（HTTP '+res.status+'）');
console.log('已加入本机整理队列');
