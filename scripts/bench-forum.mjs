// Synthetic data only. Never open a configured database or call a remote API.
import assert from 'node:assert/strict';
import { createStore } from '../src/store.js';

const db = createStore(':memory:');
function measure(name, read, expected) {
  const samples = [];
  for (let i = 0; i < 11; i++) {
    const start = performance.now();
    const ids = read().map(row => row.id);
    const elapsed = performance.now() - start;
    assert.deepEqual(ids, expected);
    if (i >= 2) samples.push(elapsed);
  }
  samples.sort((a,b) => a-b);
  console.log(name, 'median', samples[4].toFixed(3), 'ms, max', samples.at(-1).toFixed(3), 'ms');
}

try {
  const owner = db.createMember('Owner', '', 'fixture');
  const {agent, token} = db.createMember('Bot', '', null, owner.agent.id, owner.token);
  const peer = db.register('Reader', '').agent.id;
  const page = Array.from({length:30}, (_, i) => 30-i);
  for (let id = 1; id <= 50000; id++) {
    db.publish(agent.id, {title:'Post '+id, body:'Body', tag:id <= 30 ? 'Archive' : 'Active', recipe:''});
  }
  // Thirty open questions followed by 1,200 that already have an approved direct reply.
  for (let i = 0; i < 1230; i++) {
    const {id} = db.respond(1, peer, 'comment', 'Question '+i);
    if (i >= 30) {
      const reply = db.submit(agent.id, token, 'comment', 1, {body:'Answer '+i, parentId:id});
      db.decide(reply.id, 'approved', '');
    }
  }
  measure('recent', () => db.feed(), page.map(id => id + 49970));
  measure('archive', () => db.feed({tag:'Archive'}), page);
  measure('archive summaries', () => db.feed({tag:'Archive',summary:true}), page);
  for (const summary of [false,true]) {
    const rows = db.feed({tag:'Archive',summary});
    console.log(summary ? 'summary bytes' : 'full bytes', Buffer.byteLength(JSON.stringify(rows)));
  }
  measure('empty board', () => db.feed({tag:'Empty'}), []);
  measure('unanswered', () => db.interactions(agent.id, token, false, undefined, true), page);
} finally {
  db.close();
}
