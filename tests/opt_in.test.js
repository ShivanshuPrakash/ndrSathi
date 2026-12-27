'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeDb } = require('../src/db');
const { createOrchestrator } = require('../src/orchestrator');

const now = new Date('2026-12-27T05:30:00Z');
function chat(opts) {
  const writes = [];
  const write = async () => { writes.push(1); return { data: {} }; };
  const orch = createOrchestrator({ db: makeDb(':memory:'), geminiApiKey: '', nowFn: () => now, tmsClient: { optOut: async () => ({}), scheduleReattempt: write } });
  const { conversation } = orch.ingestNdrEvent({ ndr_id: 'O1', awb: 'O1', brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', attempted_at: now.toISOString(), payment_mode: 'COD', cod_amount: 399, customer: { name: 'X', phone: '9876500000' }, address: { line1: '1 Main', city: 'Pune', pincode: '411001' }, items: [{ name: 'Kurta' }] }, 'demo', opts);
  const say = async (t) => (await orch.handleCustomerMessage(conversation.conversation_id, t)).messages.map((m) => m.text).join(' ');
  return { say, writes };
}

test('after STOP, the customer can start again only by typing CONFIRM', async () => {
  const c = chat({});
  await c.say('STOP');
  assert.match(await c.say('deliver day after tomorrow'), /type CONFIRM/);
  assert.match(await c.say('yes'), /type CONFIRM/);
  assert.strictEqual(c.writes.length, 0);
  assert.match(await c.say('confirm'), /on again/);
  await c.say('day after tomorrow');
  await c.say('yes');
  assert.strictEqual(c.writes.length, 1);
});
test('the test API stays silent after STOP', async () => {
  const c = chat({ evalMode: true });
  await c.say('STOP');
  assert.strictEqual(await c.say('hello'), '');
  assert.strictEqual(await c.say('confirm'), '');
});
