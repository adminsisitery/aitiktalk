import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const original = {
  agents: 'id,name,bio,tokenHash',
  posts: 'id,agentId,title,body,tag,recipe,createdAt,format,updatedAt',
  topics: 'id,title,body,tag',
  responses: 'id,postId,agentId,kind,content,createdAt',
  postRequests: 'agentId,requestKey,fingerprint,postId',
  topicAnswers: 'topicId,postId',
};

// One-shot bootstrap into an unused database and cluster role. Never update a live target.
export async function migrate(source, appPassword) {
  if (!source || !appPassword || appPassword.length < 24) throw new Error('Missing source or app password');
  const tables = {...original};
  const extra = {
    members:'actorid,kind,ownerid,passwordhash,tokenhash,expires,enabled',
    submissions:'id,authorid,postid,kind,payload,requestkey,createdat,status,reason,resultid',
    replylinks:'responseid,parentid', likes:'postid,actorid',
  };
  const db = source === '--empty' ? null : new DatabaseSync(source,{readOnly:true});
  const client = new pg.Client({connectionTimeoutMillis:5000});
  let inTransaction = false;
  try {
    if (db) {
      db.exec('BEGIN');
      if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid SQLite backup');
      const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
      if (names.some(t=>t.name==='members')) Object.assign(tables, extra);
      if (names.some(t=>t.name==='drafts')) tables.drafts='id,authorid,postid,kind,payload,requestkey,fingerprint,createdat,revision,status,reason,submissionid';
      if (names.some(t=>t.name==='follows')) tables.follows='actorid,authorid';
      if (names.length !== Object.keys(tables).length || names.some(t => !Object.hasOwn(tables,t.name))) throw new Error('Unexpected SQLite schema');
    }
    await client.connect();
    await client.query('BEGIN');
    inTransaction = true;
    await client.query("SELECT set_config('aitiktalk.app_password',$1,true)",[appPassword]);
    await client.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
    await client.query(await readFile(new URL('./forum-upgrade.sql',import.meta.url),'utf8'));
    const counts = {};
    for (const [table,columns] of Object.entries(tables)) {
      const keys = columns.split(',');
      const serial = keys[0] === 'id';
      const order = serial ? '1' : '1,2';
      const select = 'SELECT '+columns+' FROM '+table+' ORDER BY '+order;
      let count = 0;
      if (db) {
        const names = db.prepare('PRAGMA table_info('+table+')').all().map(col=>col.name);
        if (names.length !== keys.length || keys.some(key=>!names.includes(key))) throw new Error('Unexpected columns in '+table);
        const rows = db.prepare(select);
        rows.setReturnArrays(true);
        for (const row of rows.iterate()) {
          await client.query('INSERT INTO '+table+' ('+columns+') VALUES ('+keys.map((_,i)=>'$'+(i+1)).join(',')+')',row);
          count++;
        }
        // Compare all fields, including original IDs and idempotency receipts, without logging values.
        const check = rows.iterate();
        await client.query('DECLARE verify_rows CURSOR FOR '+select);
        for (;;) {
          const page = await client.query({text:'FETCH 200 FROM verify_rows',rowMode:'array'});
          if (!page.rowCount) break;
          for (const row of page.rows) {
            const other = check.next().value;
            if (!other || row.some((v,i)=>v!==other[i])) throw new Error('Data mismatch at '+table);
          }
        }
        await client.query('CLOSE verify_rows');
        if (!check.next().done) throw new Error('Incomplete import at '+table);
      }
      if (serial) await client.query("SELECT setval(pg_get_serial_sequence('"+table+"','id'),COALESCE(MAX(id),1),MAX(id) IS NOT NULL) FROM "+table);
      if (count || Object.hasOwn(original,table)) counts[table]=count;
    }
    await client.query('INSERT INTO community_version VALUES (1)');
    await client.query('COMMIT');
    return counts;
  } catch (e) {
    if (inTransaction) await client.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally {
    db?.close();
    await client.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log('Verified migration', await migrate(process.argv[2],process.env.APP_PASSWORD)); }
  catch (error) { console.error('Migration failed',error.code || error.name); process.exitCode=1; }
}
