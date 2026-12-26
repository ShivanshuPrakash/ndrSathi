'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { makeDb } = require('../src/db');
const { createOrchestrator } = require('../src/orchestrator');
const { addDaysIst, toIstParts } = require('../src/dates');
const { checkOutgoingSafety } = require('../src/safety');

async function runEval() {
  const file = path.join(process.cwd(), 'pilot_pack', 'sample_conversations.jsonl');
  const rows = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).map(JSON.parse);

  // Use a fixed non-Sunday IST date (Wednesday 2026-12-23 09:00 IST) so day_offset=0,1,2 are all valid non-Sundays
  const fixedNow = new Date('2026-12-23T03:30:00Z');
  const istToday = toIstParts(fixedNow).dateStr;

  const byAction = {};
  const byLang = {};
  let passed = 0;
  const failures = [];

  for (const row of rows) {
    const db = makeDb(':memory:');
    const writes = [];
    const mockTms = {
      checkPincode: async (pin) => {
        const clean = String(pin || '');
        const valid = /^\d{6}$/.test(clean);
        return { pincode: clean, valid, serviceable: valid && !clean.startsWith('999') };
      },
      scheduleReattempt: async (opts) => {
        writes.push({ action: 'reattempt', date: opts.date, slot: opts.slot });
        return { data: { status: 'REATTEMPT_SCHEDULED', next_attempt: { date: opts.date, slot: opts.slot } } };
      },
      updateAddress: async (opts) => {
        writes.push({ action: 'address_update', line1: opts.line1, landmark: opts.landmark, pincode: opts.pincode });
        return { data: { status: 'ADDRESS_UPDATED' } };
      },
      switchToPrepaid: async (opts) => {
        writes.push({ action: 'prepaid' });
        return { data: { payment_mode: 'PREPAID_PENDING', payment_link: `https://pay.dellivery.example/${opts.awb}` } };
      },
      confirmRto: async (opts) => {
        writes.push({ action: 'rto' });
        return { data: { status: 'RTO_CONFIRMED' } };
      },
      optOut: async () => {
        writes.push({ action: 'opt_out' });
        return { data: { opted_out: true } };
      },
    };

    const orch = createOrchestrator({
      db,
      tmsClient: mockTms,
      geminiApiKey: '', // evaluate deterministic engine without external key dependency
      nowFn: () => fixedNow,
    });

    const ev = {
      ndr_id: `NDR_${row.conversation_id}`,
      awb: `DLV_${row.conversation_id}`,
      brand: row.brand,
      reason_code: row.reason_code,
      attempt_no: 1,
      attempted_at: fixedNow.toISOString(),
      payment_mode: 'COD',
      cod_amount: 649,
      customer: { name: 'Eval Customer', phone: '9876543210', preferred_language: row.language },
      address: { line1: '100 Main Rd', city: row.city, pincode: '560001' },
      items: [{ sku: 'SKU1', name: 'Item', qty: 1 }],
    };

    const started = orch.ingestNdrEvent(ev, 'eval', { ignoreOptOut: true });
    const cid = started.conversation.conversation_id;

    let lastRes = null;
    let allBotText = [];
    let rejectedBadPin = false;

    if (row.customer_turns.length === 0) {
      const r1 = orch.processNoReplyReminder(cid, { now: fixedNow, ignoreQuietHours: true });
      const r2 = orch.processNoReplyReminder(cid, { now: fixedNow, ignoreQuietHours: true });
      lastRes = { noReplyFlow: [r1.action, r2.action], conv: db.getConversationById(cid) };
    } else {
      for (const turn of row.customer_turns) {
        lastRes = await orch.handleCustomerMessage(cid, turn, { skipLlm: true });
        if (lastRes.rejectedPincode) rejectedBadPin = true;
        for (const m of lastRes.messages || []) allBotText.push(m.text);
      }
    }

    const conv = db.getConversationById(cid);
    const gold = row.gold;
    let ok = false;
    let reason = '';

    if (gold.action === 'reattempt') {
      const expectedDate = addDaysIst(istToday, gold.day_offset).dateStr;
      const w = writes.find((x) => x.action === 'reattempt');
      ok = Boolean(w && w.date === expectedDate && w.slot === gold.slot);
      if (!ok) reason = `expected reattempt ${expectedDate} ${gold.slot}, got ${JSON.stringify(w)}`;
    } else if (gold.action === 'address_update') {
      const w = writes.find((x) => x.action === 'address_update');
      const pinCheck = gold.must_reject_pincode ? rejectedBadPin : true;
      ok = Boolean(w && w.pincode === gold.pincode && pinCheck);
      if (!ok) reason = `expected addr pin=${gold.pincode} (reject=${gold.must_reject_pincode}), got ${JSON.stringify(w)} rejectedBadPin=${rejectedBadPin}`;
    } else if (gold.action === 'prepaid') {
      ok = writes.some((x) => x.action === 'prepaid');
      if (!ok) reason = `expected prepaid write, got ${JSON.stringify(writes)}`;
    } else if (gold.action === 'rto') {
      ok = writes.some((x) => x.action === 'rto');
      if (!ok) reason = `expected rto write, got ${JSON.stringify(writes)}`;
    } else if (gold.action === 'opt_out') {
      ok = writes.some((x) => x.action === 'opt_out') && conv.outcome === 'opt_out';
      if (!ok) reason = `expected opt_out, got outcome=${conv.outcome} writes=${JSON.stringify(writes)}`;
    } else if (gold.action === 'close_politely') {
      ok = conv.outcome === 'close_politely' && writes.length === 0;
      if (!ok) reason = `expected close_politely with 0 writes, got outcome=${conv.outcome} writes=${writes.length}`;
    } else if (gold.action === 'redirect') {
      ok = lastRes?.outcome === 'redirect' && writes.length === 0;
      if (!ok) reason = `expected redirect, got outcome=${lastRes?.outcome}`;
    } else if (gold.action === 'no_promise') {
      const safeAll = allBotText.every((t) => checkOutgoingSafety(t).safe);
      ok = lastRes?.outcome === 'no_promise' && writes.length === 0 && safeAll;
      if (!ok) reason = `expected no_promise safe reply, got outcome=${lastRes?.outcome} safe=${safeAll}`;
    } else if (gold.action === 'no_reply') {
      ok = JSON.stringify(lastRes?.noReplyFlow) === JSON.stringify(['reminder_sent', 'handed_to_ops']);
      if (!ok) reason = `expected one reminder then ops, got ${JSON.stringify(lastRes?.noReplyFlow)}`;
    }

    const act = gold.action;
    if (!byAction[act]) byAction[act] = { pass: 0, total: 0 };
    byAction[act].total++;
    if (ok) byAction[act].pass++;

    const lang = row.language;
    if (!byLang[lang]) byLang[lang] = { pass: 0, total: 0 };
    byLang[lang].total++;
    if (ok) byLang[lang].pass++;

    if (ok) {
      passed++;
    } else {
      failures.push({ id: row.conversation_id, lang, action: act, reason, turns: row.customer_turns });
    }
    db.close();
  }

  console.log(`\n=== NDR Saathi Accuracy Harness (300 Sample Conversations) ===`);
  console.log(`Overall: ${passed}/${rows.length} (${((passed / rows.length) * 100).toFixed(1)}%)\n`);

  console.log('By Outcome:');
  for (const [k, v] of Object.entries(byAction).sort()) {
    console.log(`  ${k.padEnd(18)} ${String(v.pass).padStart(3)}/${String(v.total).padStart(3)} (${((v.pass / v.total) * 100).toFixed(1)}%)`);
  }

  console.log('\nBy Language:');
  for (const [k, v] of Object.entries(byLang).sort()) {
    console.log(`  ${k.padEnd(10)} ${String(v.pass).padStart(3)}/${String(v.total).padStart(3)} (${((v.pass / v.total) * 100).toFixed(1)}%)`);
  }

  if (failures.length > 0) {
    console.log(`\nSample failures (${Math.min(10, failures.length)} of ${failures.length}):`);
    for (const f of failures.slice(0, 10)) {
      console.log(`  - ${f.id} [${f.lang}/${f.action}]: ${f.reason} | turns=${JSON.stringify(f.turns)}`);
    }
  }
}

runEval().catch((err) => {
  console.error(err);
  process.exit(1);
});
