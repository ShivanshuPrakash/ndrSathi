'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseCustomerTurn: p, isConfirmYes } = require('../src/nlu');
const { maskPii, extractAddressLocally } = require('../src/pii');

const now = new Date('2026-12-27T05:30:00Z'); // Sunday 11:00 IST
const run = (t) => p(t, { now });
const pref = (t, dayOffset, slot) => {
  const r = run(t);
  assert.strictEqual(r.intent, 'reattempt', `${t} -> ${r.intent}`);
  assert.strictEqual(r.preferences[0].dayOffset, dayOffset, t);
  if (slot) assert.strictEqual(r.preferences[0].slot, slot, t);
};

test('a mistaken refusal is not a return', () => {
  pref('sorry I refused by mistake, please send again tomorrow', 1);
  pref('galti se mana kar diya, kal bhej do', 1);
});
test('real cancellations stay cancellations', () => {
  for (const t of ["I don't want this anymore, cancel it", "don't deliver tomorrow, cancel it", 'cancel karo, mat bhejo kal', 'cancel it and send it back'])
    assert.strictEqual(run(t).intent, 'rto', t);
});
test('cancel plus deliver is asked again, not guessed', () => {
  assert.strictEqual(run('cancel it or send it tomorrow').intent, 'unclear');
});
test('days and slots', () => {
  pref('day after, anytime after 6', 2, 'evening');
  pref('can you bring it on Tuesday before noon', 2, 'morning');
  pref('cash nahi hai aaj, kal de dunga', 1);
  pref('naalaiku kaalai anuppunga', 1, 'morning');
});
test('online payment requests still switch to prepaid', () => {
  for (const t of ['cash nahi hai, link bhej do', 'no cash, I will pay online tomorrow']) assert.strictEqual(run(t).intent, 'prepaid', t);
});
test('Tamil and romanised Tamil yes', () => {
  assert.ok(isConfirmYes('ஆமா'));
  assert.ok(isConfirmYes('aama'));
});
test('pincode-only message keeps the street', () => {
  assert.strictEqual(extractAddressLocally('correct pincode is 400076').line1, '');
});
test('rupee discount demand is refused', () => {
  assert.strictEqual(run("give me 100 rupees less and I'll take it").intent, 'no_promise');
});
test('phone numbers and addresses are masked', () => {
  for (const t of ['call me on 98765 43210', 'my number is +91-98765-43210']) assert.doesNotMatch(maskPii(t), /43210/);
  for (const t of ['12 MG Layout, Indiranagar', 'B 204 Green Heights, Andheri West']) assert.strictEqual(maskPii(t), '[ADDRESS_MESSAGE]');
});
test('"do not send it tomorrow" is not a STOP', () => {
  assert.notStrictEqual(run('kal mat bhejo, parso bhej do').intent, 'opt_out');
  for (const t of ['STOP', 'message mat bhejo', 'mat bhejo']) assert.strictEqual(run(t).intent, 'opt_out', t);
});
test('"send it back" in Tamil, Hindi and Hinglish is a return', () => {
  for (const t of ['இனி வேண்டாம், திருப்பி அனுப்புங்கள்.', 'नहीं चाहिए, वापस भेज दो', 'nahi chahiye, wapas bhej do']) assert.strictEqual(run(t).intent, 'rto', t);
});
