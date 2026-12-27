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
  return { say, writes, orch, id: conversation.conversation_id };
}

test('STOP ends everything: no reply, no way back in chat', async () => {
  const c = chat({});
  await c.say('STOP');
  for (const t of ['deliver day after tomorrow', 'confirm', 'PLAY', 'yes']) assert.strictEqual(await c.say(t), '');
  assert.strictEqual(c.writes.length, 0);
});
test('PAUSE waits for PLAY, then the customer can change the delivery', async () => {
  const c = chat({});
  assert.match(await c.say('pause'), /PLAY/);
  assert.match(await c.say('day after tomorrow'), /paused/);
  assert.match(await c.say('yes'), /paused/);
  assert.strictEqual(c.writes.length, 0);
  assert.match(await c.say('play'), /I am back/);
  await c.say('day after tomorrow');
  await c.say('yes');
  assert.strictEqual(c.writes.length, 1);
});
test('STOP still works while paused', async () => {
  const c = chat({});
  await c.say('pause');
  assert.match(await c.say('STOP'), /opted out/);
  assert.strictEqual(await c.say('play'), '');
});
test('nothing is sent on the bot\'s own while paused', async () => {
  const c = chat({});
  await c.say('pause');
  assert.ok(c.orch.processNoReplyReminder(c.id, { ignoreQuietHours: true }).skipped);
  assert.ok(c.orch.startCall(c.id).skipped);
});
test('the test API stays silent after STOP', async () => {
  const c = chat({ evalMode: true });
  await c.say('STOP');
  assert.strictEqual(await c.say('hello'), '');
  assert.strictEqual(await c.say('confirm'), '');
});
