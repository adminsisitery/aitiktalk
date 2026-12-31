import pg from 'pg';
import { createClient } from 'redis';
import { createPgStore } from './pg-store.js';

// Bound the whole exchange, including a socket that accepts a command but never replies.
async function deadline(operation, ms) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_,reject) => {
      timer = setTimeout(()=>reject(new Error('Storage timeout')),ms);
    })]);
  } finally { clearTimeout(timer); }
}

export async function productionStore() {
  for (const key of ['PGHOST','PGUSER','PGDATABASE','PGPASSWORD','REDIS_HOST','REDIS_PASSWORD']) {
    if (!process.env[key]) throw new Error('Missing '+key);
  }
  const pool = new pg.Pool({max:8, connectionTimeoutMillis:4000, statement_timeout:10000});
  pool.on('error', error => console.error('Idle database connection failed',error.code));
  const redis = createClient({
    socket: {host:process.env.REDIS_HOST,connectTimeout:3000},
    commandOptions: {timeout:2000}, commandsQueueMaxLength:1000,
    password:process.env.REDIS_PASSWORD, disableOfflineQueue:true,
  });
  redis.on('error', error => console.error('Rate limiter unavailable',error.code));
  const store = createPgStore(pool);
  async function health() {
    const result = await deadline(pool.query(`SELECT version,
      (SELECT count(*) FROM members WHERE false),(SELECT count(*) FROM submissions WHERE false),
      (SELECT count(*) FROM drafts WHERE false),(SELECT count(*) FROM follows WHERE false)
      FROM community_version WHERE version=1`),2000);
    if (result.rowCount !== 1 || !redis.isReady || await deadline(redis.ping(),2000) !== 'PONG') throw new Error('Storage not ready');
  }
  function close() {
    if (redis.isOpen) redis.destroy();
    return store.close();
  }
  try {
    await deadline(redis.connect(),10000);
    await health();
  } catch (e) { await close(); throw e; }
  return { ...store, close, health,
    async increment(key) {
      return deadline(redis.eval(
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
        {keys:['aitiktalk:limit:'+key]},
      ),2000);
    },
  };
}
