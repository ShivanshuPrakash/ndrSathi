'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function nowIso() {
  return new Date().toISOString();
}

function makeDb(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS ndr_events (
      ndr_id TEXT PRIMARY KEY,
      awb TEXT NOT NULL,
      brand TEXT,
      reason_code TEXT NOT NULL,
      courier_remark TEXT,
      attempt_no INTEGER DEFAULT 1,
      attempted_at TEXT,
      payment_mode TEXT DEFAULT 'COD',
      cod_amount REAL DEFAULT 0,
      customer_name TEXT,
      customer_phone TEXT,
      preferred_language TEXT,
      address_line1 TEXT,
      address_landmark TEXT,
      address_city TEXT,
      address_pincode TEXT,
      items_json TEXT,
      tms_status TEXT DEFAULT 'NDR',
      tms_next_attempt_date TEXT,
      tms_next_attempt_slot TEXT,
      tms_payment_link TEXT,
      opted_out INTEGER DEFAULT 0,
      source TEXT DEFAULT 'poll',
      raw_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ndr_awb ON ndr_events(awb);
    CREATE INDEX IF NOT EXISTS idx_ndr_brand ON ndr_events(brand);
    CREATE INDEX IF NOT EXISTS idx_ndr_reason ON ndr_events(reason_code);

    CREATE TABLE IF NOT EXISTS conversations (
      conversation_id TEXT PRIMARY KEY,
      ndr_id TEXT UNIQUE NOT NULL,
      awb TEXT NOT NULL,
      customer_phone TEXT,
      customer_token TEXT NOT NULL,
      brand TEXT,
      reason_code TEXT,
      language TEXT,
      state TEXT NOT NULL DEFAULT 'OPEN',
      status TEXT NOT NULL DEFAULT 'active',
      outcome TEXT,
      needs_attention INTEGER DEFAULT 0,
      attention_reason TEXT,
      human_takeover INTEGER DEFAULT 0,
      taken_over_by TEXT,
      reminder_count INTEGER DEFAULT 0,
      last_reminder_at TEXT,
      unclear_count INTEGER DEFAULT 0,
      refusal_checked INTEGER DEFAULT 0,
      pending_action_json TEXT,
      confirmed_action_json TEXT,
      backup_preferences_json TEXT,
      location_json TEXT,
      prepaid_priority INTEGER DEFAULT 0,
      delivery_day_reminder_sent INTEGER DEFAULT 0,
      delivery_day_response TEXT,
      voice_call_simulated INTEGER DEFAULT 0,
      eval_mode INTEGER DEFAULT 0,
      eval_tms_key TEXT,
      first_message_at TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (ndr_id) REFERENCES ndr_events(ndr_id)
    );

    CREATE INDEX IF NOT EXISTS idx_conv_awb ON conversations(awb);
    CREATE INDEX IF NOT EXISTS idx_conv_status ON conversations(status);
    CREATE INDEX IF NOT EXISTS idx_conv_needs_attn ON conversations(needs_attention);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT NOT NULL,
      sender TEXT NOT NULL,
      text TEXT NOT NULL,
      masked_text TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(conversation_id)
    );

    CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id);

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idempotency_key TEXT PRIMARY KEY,
      ndr_id TEXT NOT NULL,
      awb TEXT NOT NULL,
      action TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      response_json TEXT,
      attempts INTEGER DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timeline_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ndr_id TEXT,
      awb TEXT NOT NULL,
      conversation_id TEXT,
      event_type TEXT NOT NULL,
      detail TEXT,
      sent_to_courier INTEGER DEFAULT 1,
      meta_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tl_awb ON timeline_events(awb);
    CREATE INDEX IF NOT EXISTS idx_tl_conv ON timeline_events(conversation_id);

    CREATE TABLE IF NOT EXISTS opt_outs (
      phone TEXT PRIMARY KEY,
      awb TEXT,
      source_ndr_id TEXT,
      reason TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS brand_settings (
      brand TEXT PRIMARY KEY,
      tone TEXT DEFAULT 'friendly',
      allowed_actions_json TEXT,
      languages_json TEXT,
      max_reminders INTEGER DEFAULT 1,
      reminder_delay_minutes INTEGER DEFAULT 30,
      change_cutoff_hour INTEGER DEFAULT 20,
      prepaid_priority INTEGER DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS wrong_reschedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id TEXT,
      awb TEXT NOT NULL,
      customer_said TEXT,
      agent_understood TEXT,
      written_to_tms TEXT,
      reviewer_note TEXT,
      created_at TEXT NOT NULL
    );
  `);

  // Columns added after the first release, so an existing database keeps working.
  for (const column of ['call_status TEXT', 'call_started_at TEXT', 'call_purpose TEXT', 'attention_message TEXT', 'reminder_offer TEXT', 'reminder_due_at TEXT', 'ticket_no INTEGER', 'flagged_at TEXT', 'ticket_closed_at TEXT']) {
    try { db.exec(`ALTER TABLE conversations ADD COLUMN ${column}`); } catch {}
  }

  function addTimeline({ ndrId = null, awb, conversationId = null, eventType, detail = '', sentToCourier = true, meta = null }) {
    db.prepare(`
      INSERT INTO timeline_events (ndr_id, awb, conversation_id, event_type, detail, sent_to_courier, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ndrId,
      awb,
      conversationId,
      eventType,
      detail,
      sentToCourier ? 1 : 0,
      meta ? JSON.stringify(meta) : null,
      nowIso()
    );
  }

  function upsertNdrEvent(ev, source = 'poll') {
    const now = nowIso();
    const existing = db.prepare('SELECT ndr_id FROM ndr_events WHERE ndr_id = ?').get(ev.ndr_id);
    const items = Array.isArray(ev.items) ? ev.items : [];
    const cust = ev.customer || {};
    const addr = ev.address || {};

    if (!existing) {
      db.prepare(`
        INSERT INTO ndr_events (
          ndr_id, awb, brand, reason_code, courier_remark, attempt_no, attempted_at,
          payment_mode, cod_amount, customer_name, customer_phone, preferred_language,
          address_line1, address_landmark, address_city, address_pincode, items_json,
          source, raw_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ev.ndr_id,
        ev.awb,
        ev.brand || 'Unknown',
        ev.reason_code || 'CUSTOMER_NOT_REACHABLE',
        ev.courier_remark || '',
        ev.attempt_no || 1,
        ev.attempted_at || now,
        ev.payment_mode || 'COD',
        ev.cod_amount || 0,
        cust.name || 'Customer',
        cust.phone || '',
        cust.preferred_language || null,
        addr.line1 || '',
        addr.landmark || '',
        addr.city || '',
        addr.pincode || '',
        JSON.stringify(items),
        source,
        JSON.stringify(ev),
        now,
        now
      );
      addTimeline({
        ndrId: ev.ndr_id,
        awb: ev.awb,
        eventType: 'NDR_RECEIVED',
        detail: `${ev.reason_code} via ${source}`,
        sentToCourier: true,
        meta: { attempt_no: ev.attempt_no || 1, source },
      });
      return { inserted: true, ndr_id: ev.ndr_id };
    }

    return { inserted: false, ndr_id: ev.ndr_id };
  }

  function updateShipmentSnapshot(awb, snap) {
    const now = nowIso();
    const next = snap.next_attempt || null;
    const addr = snap.address || null;
    db.prepare(`
      UPDATE ndr_events
      SET tms_status = COALESCE(?, tms_status),
          payment_mode = COALESCE(?, payment_mode),
          tms_next_attempt_date = COALESCE(?, tms_next_attempt_date),
          tms_next_attempt_slot = COALESCE(?, tms_next_attempt_slot),
          tms_payment_link = COALESCE(?, tms_payment_link),
          address_line1 = COALESCE(?, address_line1),
          address_landmark = COALESCE(?, address_landmark),
          address_city = COALESCE(?, address_city),
          address_pincode = COALESCE(?, address_pincode),
          opted_out = COALESCE(?, opted_out),
          updated_at = ?
      WHERE awb = ?
    `).run(
      snap.status ?? null,
      snap.payment_mode ?? null,
      next ? (next.date ?? null) : null,
      next ? (next.slot ?? null) : null,
      snap.payment_link ?? null,
      addr ? (addr.line1 ?? null) : null,
      addr ? (addr.landmark ?? null) : null,
      addr ? (addr.city ?? null) : null,
      addr ? (addr.pincode ?? null) : null,
      typeof snap.opted_out === 'boolean' ? (snap.opted_out ? 1 : 0) : null,
      now,
      awb
    );
  }

  // Eval chats are scoped to their sandbox key: each key is a separate copy of the same customers.
  function optOutId(phone, scope) {
    const normalized = normalizePhone(phone);
    if (!scope || !normalized) return normalized;
    return `${crypto.createHash('sha256').update(scope).digest('hex').slice(0, 8)}:${normalized}`;
  }

  function isOptedOut(phone, scope = null) {
    if (!phone) return false;
    const normalized = optOutId(phone, scope);
    const row = db.prepare('SELECT phone FROM opt_outs WHERE phone = ?').get(normalized);
    return Boolean(row);
  }

  function recordOptOut(phone, awb, sourceNdrId, reason = 'customer_stop', scope = null) {
    const normalized = optOutId(phone, scope);
    if (!normalized) return;
    db.prepare(`
      INSERT OR IGNORE INTO opt_outs (phone, awb, source_ndr_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(normalized, awb || null, sourceNdrId || null, reason, nowIso());
  }

  // Only used when the customer types CONFIRM to start messages again
  function removeOptOut(phone, scope = null) {
    const normalized = optOutId(phone, scope);
    if (normalized) db.prepare('DELETE FROM opt_outs WHERE phone = ?').run(normalized);
  }

  function normalizePhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (digits.length > 10 && digits.startsWith('91')) return digits.slice(-10);
    return digits;
  }

  function getOrCreateBrandSettings(brand) {
    const b = brand || 'DEFAULT';
    const existing = db.prepare('SELECT * FROM brand_settings WHERE brand = ?').get(b);
    if (existing) return deserializeBrandSettings(existing);
    const def = {
      brand: b,
      tone: 'friendly',
      allowed_actions: ['reattempt', 'address_update', 'prepaid', 'rto', 'opt_out'],
      languages: ['en', 'hi', 'hinglish', 'ta'],
      max_reminders: 1,
      reminder_delay_minutes: 30,
      change_cutoff_hour: 20,
      prepaid_priority: 0,
      updated_at: nowIso(),
    };
    db.prepare(`
      INSERT OR IGNORE INTO brand_settings (
        brand, tone, allowed_actions_json, languages_json,
        max_reminders, reminder_delay_minutes, change_cutoff_hour, prepaid_priority, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      def.brand,
      def.tone,
      JSON.stringify(def.allowed_actions),
      JSON.stringify(def.languages),
      def.max_reminders,
      def.reminder_delay_minutes,
      def.change_cutoff_hour,
      def.prepaid_priority,
      def.updated_at
    );
    return def;
  }

  function deserializeBrandSettings(row) {
    return {
      brand: row.brand,
      tone: row.tone,
      allowed_actions: JSON.parse(row.allowed_actions_json || '["reattempt","address_update","prepaid","rto","opt_out"]'),
      languages: JSON.parse(row.languages_json || '["en","hi","hinglish","ta"]'),
      max_reminders: row.max_reminders,
      reminder_delay_minutes: row.reminder_delay_minutes,
      change_cutoff_hour: row.change_cutoff_hour,
      prepaid_priority: Boolean(row.prepaid_priority),
      updated_at: row.updated_at,
    };
  }

  function saveBrandSettings(brand, patch) {
    const cur = getOrCreateBrandSettings(brand);
    const next = {
      tone: patch.tone || cur.tone,
      allowed_actions: Array.isArray(patch.allowed_actions) ? patch.allowed_actions : cur.allowed_actions,
      languages: Array.isArray(patch.languages) ? patch.languages : cur.languages,
      max_reminders: Number.isFinite(Number(patch.max_reminders)) ? Number(patch.max_reminders) : cur.max_reminders,
      reminder_delay_minutes: Number.isFinite(Number(patch.reminder_delay_minutes)) ? Number(patch.reminder_delay_minutes) : cur.reminder_delay_minutes,
      change_cutoff_hour: Number.isFinite(Number(patch.change_cutoff_hour)) ? Number(patch.change_cutoff_hour) : cur.change_cutoff_hour,
      prepaid_priority: typeof patch.prepaid_priority === 'boolean' ? (patch.prepaid_priority ? 1 : 0) : (cur.prepaid_priority ? 1 : 0),
    };
    db.prepare(`
      UPDATE brand_settings
      SET tone = ?, allowed_actions_json = ?, languages_json = ?,
          max_reminders = ?, reminder_delay_minutes = ?, change_cutoff_hour = ?,
          prepaid_priority = ?, updated_at = ?
      WHERE brand = ?
    `).run(
      next.tone,
      JSON.stringify(next.allowed_actions),
      JSON.stringify(next.languages),
      next.max_reminders,
      next.reminder_delay_minutes,
      next.change_cutoff_hour,
      next.prepaid_priority,
      nowIso(),
      brand
    );
    return getOrCreateBrandSettings(brand);
  }

  // A retry reuses its key. Going back to an earlier choice (A -> B -> A) is a NEW write:
  // count how many times a different value succeeded before the latest run of this value.
  function revisionFor(ndrId, action, payload) {
    const rows = db.prepare("SELECT payload_json FROM idempotency_keys WHERE ndr_id = ? AND action = ? AND status = 'succeeded' ORDER BY rowid").all(ndrId, action);
    const mine = JSON.stringify(payload);
    let changes = 0;
    let last = null;
    for (const r of rows) {
      if (r.payload_json !== last) changes++;
      last = r.payload_json;
    }
    return last === null || last === mine ? Math.max(0, changes - 1) : changes;
  }

  function createIdempotencyKey({ ndrId, awb, action, payload }) {
    const hash = crypto
      .createHash('sha256')
      .update(JSON.stringify({ ndrId, action, payload, revision: revisionFor(ndrId, action, payload) }))
      .digest('hex')
      .slice(0, 16);
    const key = `${ndrId}:${action}:${hash}`;
    const existing = db.prepare('SELECT * FROM idempotency_keys WHERE idempotency_key = ?').get(key);
    if (!existing) {
      const now = nowIso();
      db.prepare(`
        INSERT INTO idempotency_keys (idempotency_key, ndr_id, awb, action, payload_json, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
      `).run(key, ndrId, awb, action, JSON.stringify(payload), now, now);
    }
    return key;
  }

  function getIdempotencyRecord(key) {
    return db.prepare('SELECT * FROM idempotency_keys WHERE idempotency_key = ?').get(key);
  }

  function markIdempotencyAttempt(key) {
    db.prepare(`
      UPDATE idempotency_keys
      SET attempts = attempts + 1, updated_at = ?
      WHERE idempotency_key = ?
    `).run(nowIso(), key);
  }

  function completeIdempotencyKey(key, responseObj) {
    db.prepare(`
      UPDATE idempotency_keys
      SET status = 'succeeded', response_json = ?, last_error = NULL, updated_at = ?
      WHERE idempotency_key = ?
    `).run(JSON.stringify(responseObj), nowIso(), key);
  }

  function failIdempotencyKey(key, errMsg) {
    db.prepare(`
      UPDATE idempotency_keys
      SET status = 'failed', last_error = ?, updated_at = ?
      WHERE idempotency_key = ?
    `).run(String(errMsg || ''), nowIso(), key);
  }

  function getOrCreateConversation(ndrRow, opts = {}) {
    const existing = db.prepare('SELECT * FROM conversations WHERE ndr_id = ?').get(ndrRow.ndr_id);
    if (existing) {
      if (opts.evalTmsKey && existing.eval_tms_key !== opts.evalTmsKey) {
        db.prepare('UPDATE conversations SET eval_tms_key = ?, eval_mode = 1, updated_at = ? WHERE conversation_id = ?')
          .run(opts.evalTmsKey, nowIso(), existing.conversation_id);
        return db.prepare('SELECT * FROM conversations WHERE conversation_id = ?').get(existing.conversation_id);
      }
      return existing;
    }

    const convId = opts.conversationId || `c_${crypto.randomBytes(6).toString('hex')}`;
    const token = crypto.randomBytes(16).toString('hex');
    const now = nowIso();
    db.prepare(`
      INSERT INTO conversations (
        conversation_id, ndr_id, awb, customer_phone, customer_token,
        brand, reason_code, language, state, status, eval_mode, eval_tms_key,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', 'active', ?, ?, ?, ?)
    `).run(
      convId,
      ndrRow.ndr_id,
      ndrRow.awb,
      ndrRow.customer_phone || '',
      token,
      ndrRow.brand || 'Unknown',
      ndrRow.reason_code || 'CUSTOMER_NOT_REACHABLE',
      ndrRow.preferred_language || null,
      opts.evalMode ? 1 : 0,
      opts.evalTmsKey || null,
      now,
      now
    );
    return db.prepare('SELECT * FROM conversations WHERE conversation_id = ?').get(convId);
  }

  function addMessage(conversationId, sender, text, maskedText = null, meta = null) {
    const now = nowIso();
    const res = db.prepare(`
      INSERT INTO messages (conversation_id, sender, text, masked_text, meta_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      conversationId,
      sender,
      text,
      maskedText || text,
      meta ? JSON.stringify(meta) : null,
      now
    );
    if (sender === 'bot') {
      db.prepare(`
        UPDATE conversations
        SET first_message_at = COALESCE(first_message_at, ?), updated_at = ?
        WHERE conversation_id = ?
      `).run(now, now, conversationId);
    } else {
      db.prepare('UPDATE conversations SET updated_at = ? WHERE conversation_id = ?').run(now, conversationId);
    }
    return Number(res.lastInsertRowid);
  }

  function getMessages(conversationId) {
    return db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC').all(conversationId);
  }

  function getConversationById(conversationId) {
    return db.prepare('SELECT * FROM conversations WHERE conversation_id = ?').get(conversationId);
  }

  function getConversationByNdr(ndrId) {
    return db.prepare('SELECT * FROM conversations WHERE ndr_id = ?').get(ndrId);
  }

  function getNdrById(ndrId) {
    return db.prepare('SELECT * FROM ndr_events WHERE ndr_id = ?').get(ndrId);
  }

  function getNdrByAwb(awb) {
    return db.prepare('SELECT * FROM ndr_events WHERE awb = ? ORDER BY created_at DESC LIMIT 1').get(awb);
  }

  function updateConversation(conversationId, fields) {
    // flagged_at is when the wait for a person started
    if (fields.needs_attention === 1 && !('flagged_at' in fields) && !getConversationById(conversationId)?.flagged_at) {
      fields = { ...fields, flagged_at: nowIso() };
    } else if (fields.needs_attention === 0) {
      fields = { ...fields, flagged_at: null };
    }
    const keys = Object.keys(fields);
    if (!keys.length) return getConversationById(conversationId);
    const sets = keys.map((k) => `${k} = ?`);
    const vals = keys.map((k) => fields[k]);
    sets.push('updated_at = ?');
    vals.push(nowIso(), conversationId);
    db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE conversation_id = ?`).run(...vals);
    return getConversationById(conversationId);
  }

  function getTimelineByAwb(awb) {
    return db.prepare('SELECT * FROM timeline_events WHERE awb = ? ORDER BY id ASC').all(awb);
  }

  function getTimelineByConversation(conversationId) {
    return db.prepare('SELECT * FROM timeline_events WHERE conversation_id = ? ORDER BY id ASC').all(conversationId);
  }

  function recordWrongReschedule({ conversationId, awb, customerSaid, agentUnderstood, writtenToTms, reviewerNote = '' }) {
    db.prepare(`
      INSERT INTO wrong_reschedules (conversation_id, awb, customer_said, agent_understood, written_to_tms, reviewer_note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(conversationId, awb, customerSaid, agentUnderstood, writtenToTms, reviewerNote, nowIso());
  }

  function close() {
    db.close();
  }

  return {
    db,
    nowIso,
    normalizePhone,
    addTimeline,
    upsertNdrEvent,
    updateShipmentSnapshot,
    isOptedOut,
    recordOptOut,
    removeOptOut,
    getOrCreateBrandSettings,
    saveBrandSettings,
    createIdempotencyKey,
    getIdempotencyRecord,
    markIdempotencyAttempt,
    completeIdempotencyKey,
    failIdempotencyKey,
    getOrCreateConversation,
    addMessage,
    getMessages,
    getConversationById,
    getConversationByNdr,
    getNdrById,
    getNdrByAwb,
    updateConversation,
    getTimelineByAwb,
    getTimelineByConversation,
    recordWrongReschedule,
    close,
  };
}

module.exports = { makeDb };
