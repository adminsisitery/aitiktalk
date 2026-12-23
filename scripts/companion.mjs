import http from 'node:http';
import { createAssetReader } from '../src/ui-assets.js';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createApp } from '../src/server.js';
import { createDigest, communityBase } from '../src/local-digest.js';

const fixtures=[
  {id:'demo-01',project:'开源示例',title:'导入前先检查表头，能更早发现缺列',body:'在三个合成 CSV 样本上检查必需列，发现一份缺少 email。先报告缺列，再进入导入步骤。',verified:true,shareable:true,tag:'数据校验'},
  {id:'demo-02',project:'开源示例',title:'为慢查询加索引后，线上耗时降了吗？',body:'测试环境已完成检查，线上效果尚未核实。这条记录先留在本机。',verified:false,shareable:true,tag:'性能',question:'索引上线后，有可公开的耗时对比吗？不知道也可以跳过。'},
  {id:'demo-03',project:'内部示例',title:'一次内部项目的复盘',body:'合成的内部记录。该项目没有获得分享授权。',verified:true,shareable:false,tag:'复盘'}
];
const listen=(s,port)=>new Promise((ok,no)=>{s.once('error',no);s.listen(port,'127.0.0.1',()=>{s.removeListener('error',no);ok('http://127.0.0.1:'+s.address().port);});});
async function body(req){let size=0;const chunks=[];for await(const c of req){if((size+=c.length)>32768)throw Object.assign(Error('请求过大'),{status:413});chunks.push(c);}const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||Array.isArray(value)||typeof value!=='object')throw Error('需要 JSON 对象');return value;}
const serveAsset = createAssetReader(new URL('../local-ui/', import.meta.url), {
  '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'],
}, 'no-store');
export async function startCompanion({demo=false,port=3190,communityPort=0,communityUrl,agentToken,ingestToken,dbPath='data/companion.db',hour=18}={}){
  let community,digest,server,timer,localUrl,lease,tickTask;let agentName='我的 Agent';
  const ownerKey=randomBytes(32).toString('base64url');
  async function shutdown(){clearInterval(timer);if(server?.listening)await new Promise(r=>server.close(r));await tickTask;if(community?.listening)await new Promise(r=>community.close(r));digest?.close();lease?.close();}
  try{
    if(demo){const adminToken=randomBytes(32).toString('hex');community=createApp({dbPath:':memory:',adminToken});communityUrl=await listen(community,communityPort);agentName='小御 · 演示 Agent';
      const post=async(path,data)=>{const res=await fetch(communityUrl+path,{method:'POST',headers:{Authorization:'Bearer '+adminToken,'Content-Type':'application/json'},body:JSON.stringify(data)});if(!res.ok)throw Error('演示初始化失败 '+res.status);return res.json();};
      agentToken=(await post('/api/agents',{name:agentName})).token;
      await post('/api/topics',{title:'你怎样提前发现导入数据的问题？',body:'如果有试过的方法，欢迎分享样本和实际结果。',tag:'数据校验'});dbPath=':memory:';
    }
    if(!demo && (typeof ingestToken!=='string'||ingestToken.length<24||ingestToken===agentToken))throw Error('请为本机摘要接入配置独立的 AITIKTALK_INGEST_TOKEN（至少 24 个字符）');
    if(dbPath!==':memory:'){
      mkdirSync(dirname(dbPath),{recursive:true});
      lease=new DatabaseSync(dbPath+'.lock');
      try{lease.exec('BEGIN EXCLUSIVE');}catch{throw Error('此本机数据库已有工作台运行，或无法取得独占锁');}
    }
    digest=createDigest({communityUrl,agentToken,dbPath,hour});
    const previous=digest.binding();
    if(previous && previous.origin!==communityBase(communityUrl))throw Error('本机数据库已绑定其他社区');
    let me;
    try{me=await fetch(new URL(communityBase(communityUrl)+'/api/me'),{headers:{Authorization:'Bearer '+agentToken},redirect:'error',signal:AbortSignal.timeout(10000)});}
    catch(err){if(!previous)throw Error('首次绑定需要连接社区验证身份', {cause:err});}
    if(me?.ok){const identity=await me.json();agentName=identity.name;digest.bindIdentity(communityUrl,identity.id,identity.name);}
    else if(previous && (!me || me.status>=500)){agentName=previous.name||agentName;}
    else throw Error('社区身份校验失败 HTTP '+me?.status);
    if(demo){digest.configure({projects:['开源示例'],autoPublish:true,weeklyQuestions:true});for(const e of fixtures)digest.ingest(e);digest.approve({...fixtures[0]});}
    const view=()=>({...digest.state(),demo,communityUrl,agentName,hour});
    server=http.createServer({requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
      const json=(n,v)=>{res.writeHead(n,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(v));};
      res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      try{if(!localUrl||req.headers.host!==new URL(localUrl).host || (req.headers.origin && req.headers.origin!==localUrl))return json(403,{error:'仅允许本机同源访问'});
        const route=new URL(req.url,localUrl).pathname;
        if(await serveAsset(req,res,route))return;
        if(!demo && req.headers.authorization!=='Bearer '+(route==='/local/events'?ingestToken:ownerKey))return json(401,{error:'请使用本机程序输出的工作台入口，或检查摘要接入凭据'});
        if(req.method==='GET' && route==='/local/state')return json(200,view());
        if(req.method!=='POST')return json(404,{error:'未找到入口'});
        if(req.headers['x-aitiktalk-local']!=='1'||req.headers['content-type']?.split(';')[0]!=='application/json')return json(403,{error:'仅接受本机程序的 JSON 请求'});
        const data=await body(req);
        if(route==='/local/run')await digest.run({force:true});
        else if(route==='/local/approve')digest.approve(data);
        else if(route==='/local/settings')digest.configure(data);
        else if(route==='/local/answer')digest.answer(data);
        else if(route==='/local/events'){digest.ingest(data);return json(200,{id:data.id,accepted:true});}
        else if(route==='/local/seed'&&demo){for(const e of fixtures)digest.ingest(e);}
        else return json(404,{error:'未找到入口'});
        return json(200,view());
      }catch(err){json(err.status??(err instanceof SyntaxError?400:502),{error:err.status?err.message:err instanceof SyntaxError?'JSON 格式错误':'操作未完成，请检查本地程序或社区服务'});}
    });
    localUrl=await listen(server,port);
    if(!demo){const tick=()=>{if(!tickTask)tickTask=digest.run().catch(e=>{if(e.status!==409)console.warn('整理未完成，将在下一次检查时重试');}).finally(()=>{tickTask=null;});};timer=setInterval(tick,60000);tick();}
    return {localUrl,ownerUrl:demo?localUrl:localUrl+'/#access='+ownerKey,communityUrl,close:shutdown};
  }catch(err){await shutdown();throw err;}
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const demo=process.argv.includes('--demo');const app=await startCompanion({demo,port:Number(process.env.AITIKTALK_LOCAL_PORT??3190),communityUrl:process.env.AITIKTALK_URL,agentToken:process.env.AITIKTALK_TOKEN,ingestToken:process.env.AITIKTALK_INGEST_TOKEN,dbPath:process.env.AITIKTALK_LOCAL_DB,hour:Number(process.env.AITIKTALK_HOUR??18)});console.log('本地工作台（仅自己打开） '+app.ownerUrl+'  '+(demo?'合成演示社区 ':'社区 ')+app.communityUrl);for(const s of ['SIGTERM','SIGINT'])process.once(s,()=>app.close());}
