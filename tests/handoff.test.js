'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeDb } = require('../src/db');
const { createOrchestrator } = require('../src/orchestrator');
const { parseCustomerTurn } = require('../src/nlu');

const now = new Date('2026-12-27T05:30:00Z');
let n = 0;
function chat() {
  const writes = [];
  const db = makeDb(':memory:');
  const write = async () => { writes.push(1); return { data: {} }; };
  const orch = createOrchestrator({ db, geminiApiKey: '', nowFn: () => now, tmsClient: { scheduleReattempt: write, confirmRto: write, switchToPrepaid: write, updateAddress: write } });
  n++;
  const { conversation } = orch.ingestNdrEvent({ ndr_id: `H${n}`, awb: `A${n}`, brand: 'Plum', reason_code: 'CUSTOMER_NOT_REACHABLE', attempted_at: now.toISOString(), payment_mode: 'COD', cod_amount: 399, customer: { name: 'X', phone: `98765432${10 + n}` }, address: { line1: '1 Main', city: 'Pune', pincode: '411001' }, items: [{ name: 'Kurta' }] }, 'eval', {});
  const id = conversation.conversation_id;
  return {
    writes,
    say: async (t) => (await orch.handleCustomerMessage(id, t)).messages.map((m) => m.text).join(' '),
    conv: () => db.getConversationById(id),
  };
}

test('requests the bot cannot handle go to a person at once', async () => {
  for (const t of ['can you change the size to XL', 'I want an invoice with GST', 'where is my parcel right now?', 'wrong item last time, cancel this']) {
    const c = chat();
    await c.say(t);
    assert.strictEqual(c.conv().state, 'HANDOFF_OPS', t);
    assert.ok(c.conv().ticket_no, t);
    await c.say('yes');
    assert.strictEqual(c.writes.length, 0, t);
  }
});
test('an old return question cannot be confirmed after a change of topic', async () => {
  const c = chat();
  await c.say('cancel it');
  await c.say('my neighbour has a very loud dog');
  await c.say('yes');
  assert.strictEqual(c.writes.length, 0);
});
test('two messages without progress reach a person', async () => {
  const c = chat();
  await c.say('blah blah something');
  await c.say('can you change it somehow');
  assert.strictEqual(c.conv().state, 'HANDOFF_OPS');
});
test('delivery date question is answered', async () => {
  const c = chat();
  assert.match(await c.say('when my delivery date'), /No delivery date is confirmed/);
  await c.say('tomorrow evening');
  await c.say('yes');
  assert.match(await c.say('when my delivery date'), /booked for Mon, 28 Dec/);
});
test('typos in "I will pay cash tomorrow" still book a day', () => {
  for (const t of ['cash nahi hai aaj, kal de dung', 'cash nahi hai aaj, kal de duga']) assert.strictEqual(parseCustomerTurn(t, { now }).intent, 'reattempt', t);
});
