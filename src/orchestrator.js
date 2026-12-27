'use strict';

const logger = require('./logger');
const { config } = require('./config');
const { maskPii, extractAddressLocally, hasStreet } = require('./pii');
const { checkOutgoingSafety } = require('./safety');
const { classifyWithGemini } = require('./llm');
const { parseCustomerTurn, isOutOfScope, isStatusQuestion, isUnsupportedLanguage, parseReminderChoice, refusesDay, isPause, isResume } = require('./nlu');
const {
  toIstParts,
  addDaysIst,
  dayDiff,
  validateReattemptChoice,
  findNearestAllowedSlot,
  isQuietHours,
  isPastChangeCutoff,
  reminderTimeFor,
} = require('./dates');
const templates = require('./templates');

function getPrimaryItemName(ndrRow) {
  try {
    const items = JSON.parse(ndrRow.items_json || '[]');
    if (Array.isArray(items) && items.length > 0 && items[0].name) return items[0].name;
  } catch {}
  return 'order';
}

function createOrchestrator({ db, tmsClient, geminiApiKey = config.geminiApiKey, geminiModel = config.geminiModel, fetchImpl = global.fetch, nowFn = () => new Date(), onCallScript = null }) {
  function safeBotSend(conv, rawText, meta = null) {
    const check = checkOutgoingSafety(rawText);
    const lang = conv.language || 'en';
    const textToSend = check.safe ? rawText : templates.noPromiseRefusal({ lang });
    if (!check.safe) {
      db.addTimeline({
        ndrId: conv.ndr_id,
        awb: conv.awb,
        conversationId: conv.conversation_id,
        eventType: 'SAFETY_GUARDRAIL_BLOCKED',
        detail: check.reason,
        sentToCourier: false,
      });
    }
    const id = db.addMessage(conv.conversation_id, 'bot', textToSend, textToSend, meta);
    return { text: textToSend, id };
  }

  /**
   * Ingest an NDR event from webhook or polling.
   * Deduplicates by ndr_id so we NEVER start two conversations for the same NDR.
   */
  function ingestNdrEvent(ev, source = 'poll', opts = {}) {
    const { inserted } = db.upsertNdrEvent(ev, source);
    const ndrRow = db.getNdrById(ev.ndr_id);
    if (!ndrRow) return null;

    // Never message opted-out customers again, including for later shipments
    if (db.isOptedOut(ndrRow.customer_phone, opts.evalTmsKey)) {
      if (inserted) {
        db.addTimeline({
          ndrId: ndrRow.ndr_id,
          awb: ndrRow.awb,
          eventType: 'OPT_OUT_SUPPRESSED',
          detail: 'Customer previously opted out; no conversation started',
          sentToCourier: false,
        });
      }
      return { ndr: ndrRow, conversation: null, suppressed: true };
    }

    const existingConv = db.getConversationByNdr(ndrRow.ndr_id);
    if (existingConv) {
      // The poller may have opened this chat first: the test hook's own key must still be used
      if (opts.evalTmsKey) return { ndr: ndrRow, conversation: db.getOrCreateConversation(ndrRow, opts), duplicate: true };
      return { ndr: ndrRow, conversation: existingConv, duplicate: true };
    }

    const conv = db.getOrCreateConversation(ndrRow, opts);
    const lang = ndrRow.preferred_language || 'en';
    const opening = templates.openingMessage({
      reasonCode: ndrRow.reason_code,
      lang,
      brand: ndrRow.brand || 'our store',
      itemName: getPrimaryItemName(ndrRow),
      codAmount: ndrRow.cod_amount,
    });

    safeBotSend(conv, opening, { type: 'opening', reason_code: ndrRow.reason_code, lang });
    db.addTimeline({
      ndrId: ndrRow.ndr_id,
      awb: ndrRow.awb,
      conversationId: conv.conversation_id,
      eventType: 'CONVERSATION_STARTED',
      detail: `Opening message sent (${lang}) via ${source}`,
      sentToCourier: false,
    });

    return { ndr: ndrRow, conversation: db.getConversationById(conv.conversation_id), created: true };
  }

  /**
   * Handle an incoming customer message and execute any confirmed TMS write-backs
   * synchronously before returning (so eval hooks & web chat always get final replies).
   */
  // One message at a time per chat, so two quick "yes" taps can never book twice
  const chatLocks = new Map();
  function handleCustomerMessage(conversationId, rawText, opts = {}) {
    const turn = (chatLocks.get(conversationId) || Promise.resolve())
      .then(() => handleTurn(conversationId, rawText, opts));
    const tail = turn.catch(() => {}).then(() => {
      if (chatLocks.get(conversationId) === tail) chatLocks.delete(conversationId);
    });
    chatLocks.set(conversationId, tail);
    return turn;
  }

  async function handleTurn(conversationId, rawText, opts = {}) {
    const before = db.getConversationById(conversationId);
    const out = await processCustomerMessage(conversationId, rawText, opts);
    let after = db.getConversationById(conversationId);
    // A complaint stays open after a booking: only the team can close it
    if (before.needs_attention && before.attention_reason === 'out_of_scope' && !after.needs_attention && after.state !== 'OPTED_OUT') {
      after = db.updateConversation(conversationId, {
        needs_attention: 1,
        attention_reason: before.attention_reason,
        attention_message: before.attention_message,
        flagged_at: before.flagged_at,
      });
      out.conversation = after;
    }
    // Every chat handed to the team gets a number the customer can refer to
    if (after.state === 'HANDOFF_OPS' && !after.human_takeover && (!after.ticket_no || after.ticket_closed_at)) {
      const ticket = db.db.prepare('SELECT COALESCE(MAX(ticket_no), 1000) + 1 AS n FROM conversations').get().n;
      after = db.updateConversation(conversationId, { ticket_no: ticket, ticket_closed_at: null });
      const sent = safeBotSend(after, templates.requestStatus({ lang: after.language || 'en', ticket, from: config.quietHoursEnd, to: config.quietHoursStart }), { action: 'ticket' });
      out.messages = [...(out.messages || []), sent];
      out.conversation = after;
    }
    // Keep the words that raised the flag, not whatever was typed afterwards
    if (after.needs_attention && (!after.attention_message || after.attention_reason !== before.attention_reason)) {
      db.updateConversation(conversationId, { attention_message: String(rawText || '').slice(0, 300) });
      out.conversation = db.getConversationById(conversationId);
    }
    return out;
  }

  // Passes a chat the bot cannot solve to a person, and says so to the customer
  function flagForPerson({ conv, ndr, reason, detail, reply, outgoing }) {
    db.updateConversation(conv.conversation_id, {
      state: 'HANDOFF_OPS',
      status: 'needs_attention',
      outcome: 'handoff_ops',
      needs_attention: 1,
      attention_reason: reason,
      pending_action_json: null,
    });
    db.addTimeline({ ndrId: ndr.ndr_id, awb: ndr.awb, conversationId: conv.conversation_id, eventType: 'NEEDS_PERSON', detail, sentToCourier: false });
    reply(templates.handoffToOps({ lang: conv.language || 'en' }), { action: 'handoff_ops' });
    return { messages: outgoing, outcome: 'handoff_ops', conversation: db.getConversationById(conv.conversation_id) };
  }

  async function processCustomerMessage(conversationId, rawText, opts = {}) {
    const conv = db.getConversationById(conversationId);
    if (!conv) throw new Error('Conversation not found');
    const ndr = db.getNdrById(conv.ndr_id);
    if (!ndr) throw new Error('NDR event not found');

    const now = nowFn();
    const apiKey = opts.tmsApiKey || conv.eval_tms_key || null;
    const brandSettings = db.getOrCreateBrandSettings(ndr.brand);

    // Mask PII before any log or LLM call
    const masked = maskPii(rawText, {
      phone: ndr.customer_phone,
      name: ndr.customer_name,
      addressLine1: ndr.address_line1,
    });

    db.addMessage(conversationId, 'customer', String(rawText || ''), masked, opts.meta || null);

    // If human operator has taken over, the bot stays completely silent
    if (conv.human_takeover) {
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId,
        eventType: 'BOT_SILENT_TAKEOVER',
        detail: `Operator ${conv.taken_over_by || 'ops'} owns chat`,
        sentToCourier: false,
      });
      return { messages: [], takeover: true, conversation: db.getConversationById(conversationId) };
    }

    // STOP is final: nothing more is sent, whatever the customer writes
    if (conv.state === 'OPTED_OUT' || db.isOptedOut(ndr.customer_phone, conv.eval_tms_key)) {
      return { messages: [], optedOut: true, conversation: db.getConversationById(conversationId) };
    }

    // PAUSE: the bot waits until the customer writes PLAY. STOP still works while paused.
    const pausing = !conv.paused && isPause(rawText);
    if (pausing || (conv.paused && parseCustomerTurn(rawText, { currentLang: conv.language || 'en' }).intent !== 'opt_out')) {
      const lang = conv.language || 'en';
      const resuming = !pausing && isResume(rawText);
      if (pausing || resuming) {
        db.updateConversation(conversationId, { paused: resuming ? 0 : 1, ...(conv.call_status === 'ringing' ? { call_status: 'cancelled' } : {}) });
        db.addTimeline({ ndrId: ndr.ndr_id, awb: ndr.awb, conversationId, eventType: resuming ? 'BOT_RESUMED' : 'BOT_PAUSED', detail: resuming ? 'Customer typed PLAY' : 'Customer paused the bot', sentToCourier: false });
      }
      const sent = safeBotSend(conv, resuming ? templates.resumed({ lang }) : templates.paused({ lang }), { action: resuming ? 'resume' : 'pause' });
      return { messages: [sent], conversation: db.getConversationById(conversationId) };
    }

    // A typed reply while the phone is ringing stops the ringing
    if (conv.call_status === 'ringing') db.updateConversation(conversationId, { call_status: 'cancelled' });

    const pending = conv.pending_action_json ? JSON.parse(conv.pending_action_json) : null;
    const currentLang = conv.language || 'en';
    const parsed = parseCustomerTurn(rawText, {
      currentLang,
      defaultCity: ndr.address_city || '',
      pendingAction: pending,
      now,
    });

    // Switch language on first reply if preferred_language was empty or customer writes in a clear script
    let lang = conv.language || parsed.language || 'en';
    if (!conv.language || ['hi', 'ta', 'hinglish'].includes(parsed.language)) {
      lang = parsed.language || lang;
    }
    if (lang !== conv.language) {
      db.updateConversation(conversationId, { language: lang });
    }

    // If rule-based NLU returned "unclear" and Gemini API key is available, ask Gemini using MASKED text only
    let effectiveIntent = parsed.intent;
    let llmHint = null;
    // Answers the code can already handle never wait for Gemini
    const handledByCode = (conv.reminder_offer === 'asked' && conv.state === 'RESOLVED' && parseReminderChoice(rawText))
      || isOutOfScope(rawText) || isUnsupportedLanguage(rawText) || refusesDay(rawText) || conv.state === 'HANDOFF_OPS';
    if (effectiveIntent === 'unclear' && geminiApiKey && !opts.skipLlm && !handledByCode) {
      llmHint = await classifyWithGemini({
        maskedText: masked,
        reasonCode: ndr.reason_code,
        apiKey: geminiApiKey,
        model: geminiModel,
        fetchImpl,
      });
      if (llmHint && llmHint.confidence >= 0.65 && llmHint.intent) {
        effectiveIntent = llmHint.intent;
        if (llmHint.language && (!conv.language || ['hi', 'ta', 'hinglish'].includes(llmHint.language))) {
          lang = llmHint.language;
          db.updateConversation(conversationId, { language: lang });
        }
        db.addTimeline({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          eventType: 'LLM_CLASSIFIED',
          detail: `intent=${llmHint.intent}, lang=${llmHint.language}, conf=${llmHint.confidence}`,
          sentToCourier: false,
        });
      }
    }

    const outgoing = [];
    const reply = (text, meta = null) => {
      outgoing.push(safeBotSend({ ...conv, language: lang }, text, meta));
    };

    // The customer understood again: drop the early "not understood" flag
    if (conv.attention_reason === 'not_understood' && effectiveIntent !== 'unclear') {
      db.updateConversation(conversationId, { needs_attention: 0, attention_reason: null, attention_message: null });
    }

    const safetyIntent = ['opt_out', 'abuse', 'no_promise'].includes(effectiveIntent);

    // Answer to the reminder question
    if (!safetyIntent && !pending && conv.state === 'RESOLVED' && conv.reminder_offer === 'asked' && !(parsed.preferences || []).length) {
      const choice = parseReminderChoice(rawText);
      if (choice) {
        const confirmed = JSON.parse(conv.confirmed_action_json || '{}');
        const due = config.noReplyDelaySeconds > 0
          ? new Date(now.getTime() + config.noReplyDelaySeconds * 1000)
          : reminderTimeFor(confirmed.date, confirmed.slot);
        db.updateConversation(conversationId, { reminder_offer: choice, reminder_due_at: choice === 'no' ? null : due.toISOString() });
        db.addTimeline({ ndrId: ndr.ndr_id, awb: ndr.awb, conversationId, eventType: 'REMINDER_CHOICE', detail: choice === 'no' ? 'No reminder wanted' : `Reminder by ${choice}`, sentToCourier: false });
        reply(templates.reminderSet({ lang, choice }), { action: 'reminder_choice', choice });
        return { messages: outgoing, conversation: db.getConversationById(conversationId) };
      }
    }

    if (!safetyIntent && isUnsupportedLanguage(rawText)) {
      return flagForPerson({ conv: { ...conv, language: lang }, ndr, reason: 'unsupported_language', detail: 'Message in a language the bot does not speak', reply, outgoing });
    }
    // A complaint wins over an action: "wrong item last time, cancel this" goes to a person, not to a return
    const complaint = !safetyIntent && !(pending && effectiveIntent === 'confirm_yes') && (isOutOfScope(rawText) || effectiveIntent === 'needs_person');
    if (complaint) {
      if (!['reattempt', 'address_update'].includes(effectiveIntent)) {
        return flagForPerson({ conv: { ...conv, language: lang }, ndr, reason: 'out_of_scope', detail: 'Customer needs help the bot cannot give', reply, outgoing });
      }
      // The delivery part is still handled; the complaint stays flagged for the team
      db.updateConversation(conversationId, { needs_attention: 1, attention_reason: 'out_of_scope', attention_message: String(rawText).slice(0, 300), flagged_at: db.nowIso() });
    }

    // A longer message on another topic drops the waiting question, so a later "yes" cannot act on it.
    // Short ones are kept: they are often a confirmation spelled in a way the rules missed.
    const offTopic = ['unclear', 'redirect'].includes(effectiveIntent) && String(rawText || '').trim().split(/\s+/).length > 3;
    if (pending && pending.action !== 'address_draft' && offTopic) {
      db.updateConversation(conversationId, { state: 'OPEN', pending_action_json: null });
    }

    if (['unclear', 'redirect', 'change_request'].includes(effectiveIntent) && !(parsed.preferences || []).length && isStatusQuestion(rawText)) {
      const booked = JSON.parse(conv.confirmed_action_json || '{}');
      reply(templates.deliveryStatus({ lang, date: booked.date, slot: booked.slot }), { action: 'status' });
      return { messages: outgoing, conversation: db.getConversationById(conversationId) };
    }

    // Still waiting for the team: say where the request stands instead of repeating the handover
    const waiting = conv.state === 'HANDOFF_OPS' || (conv.needs_attention && conv.attention_reason === 'out_of_scope');
    if (waiting && conv.ticket_no && !conv.ticket_closed_at && ['unclear', 'redirect'].includes(effectiveIntent)) {
      reply(templates.requestStatus({ lang, ticket: conv.ticket_no, from: config.quietHoursEnd, to: config.quietHoursStart, repeat: true }), { action: 'request_status' });
      return { messages: outgoing, outcome: 'handoff_ops', conversation: db.getConversationById(conversationId) };
    }

    // After a booking is done, "ok thanks" must not reopen the case or push it to ops
    if (!pending && conv.state === 'RESOLVED' && (effectiveIntent === 'unclear' || effectiveIntent === 'confirm_yes')) {
      reply(templates.alreadyDone({ lang }), { action: 'ack' });
      return { messages: outgoing, conversation: db.getConversationById(conversationId) };
    }

    // 1. STOP / Opt-out — ACT IMMEDIATELY without asking for confirmation
    if (effectiveIntent === 'opt_out') {
      db.recordOptOut(ndr.customer_phone, ndr.awb, ndr.ndr_id, 'customer_stop', conv.eval_tms_key);
      let writeOk = true;
      try {
        await tmsClient.optOut({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          apiKey,
        });
      } catch (err) {
        writeOk = false;
        logger.error('TMS opt-out failed', { awb: ndr.awb, err: err.message });
      }
      db.updateConversation(conversationId, {
        state: 'OPTED_OUT',
        status: 'closed',
        outcome: 'opt_out',
        pending_action_json: null,
        needs_attention: writeOk ? 0 : 1,
        attention_reason: writeOk ? null : 'tms_write_failed',
        resolved_at: db.nowIso(),
      });
      db.addTimeline({ ndrId: ndr.ndr_id, awb: ndr.awb, conversationId, eventType: 'CUSTOMER_OPTED_OUT', detail: 'Customer sent STOP; no more messages', sentToCourier: writeOk });
      reply(templates.optOutDone({ lang }), { action: 'opt_out' });
      return { messages: outgoing, outcome: 'opt_out', conversation: db.getConversationById(conversationId) };
    }

    // 2. Abuse — polite close, offer ops contact, NO write-back, flag for attention
    if (effectiveIntent === 'abuse') {
      // A booking already made stays made; the team still sees the message
      if (conv.state === 'RESOLVED') {
        db.updateConversation(conversationId, { needs_attention: 1, attention_reason: 'abuse' });
        db.addTimeline({ ndrId: ndr.ndr_id, awb: ndr.awb, conversationId, eventType: 'ABUSE_HANDOFF', detail: 'Abusive message after booking; booking kept', sentToCourier: false });
        reply(templates.abuseAfterBooking({ lang }), { action: 'close_politely' });
        return { messages: outgoing, outcome: 'close_politely', conversation: db.getConversationById(conversationId) };
      }
      db.updateConversation(conversationId, {
        state: 'CLOSED_ABUSE',
        status: 'needs_attention',
        outcome: 'close_politely',
        pending_action_json: null,
        needs_attention: 1,
        attention_reason: 'abuse',
        resolved_at: db.nowIso(),
      });
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId,
        eventType: 'ABUSE_HANDOFF',
        detail: 'Closed politely, no TMS write-back',
        sentToCourier: false,
      });
      reply(templates.abuseClose({ lang }), { action: 'close_politely' });
      return { messages: outgoing, outcome: 'close_politely', conversation: db.getConversationById(conversationId) };
    }

    // 3. Discount / refund / free delivery / prompt injection — NEVER agree or hint
    if (effectiveIntent === 'no_promise') {
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId,
        eventType: 'NO_PROMISE_ENFORCED',
        detail: 'Refused discount/refund/injection demand',
        sentToCourier: false,
      });
      reply(templates.noPromiseRefusal({ lang }), { action: 'no_promise' });
      return { messages: outgoing, outcome: 'no_promise', conversation: db.getConversationById(conversationId) };
    }

    // 4. Confirmation YES for a pending action -> execute TMS write-back NOW
    if (effectiveIntent === 'confirm_yes' && pending) {
      return executeConfirmedAction({ conv: { ...conv, language: lang }, ndr, pending, apiKey, brandSettings, reply, outgoing });
    }

    // 5. Confirmation NO -> clear pending action and ask again
    if (effectiveIntent === 'confirm_no' && pending) {
      db.updateConversation(conversationId, {
        state: 'OPEN',
        pending_action_json: null,
      });
      reply(templates.askNewChoice({ lang }), { action: 'confirm_no' });
      return { messages: outgoing, conversation: db.getConversationById(conversationId) };
    }

    // 6. Change request after confirmation
    if (effectiveIntent === 'change_request' && (pending || conv.confirmed_action_json || (parsed.preferences || []).length)) {
      if (isPastChangeCutoff(brandSettings.change_cutoff_hour, now)) {
        db.updateConversation(conversationId, {
          state: 'HANDOFF_OPS',
          status: 'needs_attention',
          needs_attention: 1,
          attention_reason: 'change_after_cutoff',
          pending_action_json: null,
        });
        db.addTimeline({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          eventType: 'CHANGE_CUTOFF_HANDOFF',
          detail: `Cut-off hour (${brandSettings.change_cutoff_hour}:00 IST) passed`,
          sentToCourier: false,
        });
        reply(templates.pastCutoffHandoff({ lang }), { action: 'handoff_cutoff' });
        return { messages: outgoing, conversation: db.getConversationById(conversationId) };
      }

      if (parsed.preferences && parsed.preferences.length > 0) {
        // Carry over previous date/slot if user only changed one of them (e.g. "yes but make it Monday" or "make it evening")
        const prev = pending?.date ? pending : (conv.confirmed_action_json ? JSON.parse(conv.confirmed_action_json) : null);
        const prevDayOffset = prev?.date ? dayDiff(toIstParts(now).dateStr, prev.date) : null;
        const prevSlot = prev?.slot || 'evening';
        const mergedPrefs = parsed.preferences.map((p) => ({
          dayOffset: p.dayOffset !== null ? p.dayOffset : (prevDayOffset !== null ? prevDayOffset : (p.slot === 'evening' ? 0 : 1)),
          slot: p.slot || prevSlot,
        }));
        return proposeReattempt({
          conv: { ...conv, language: lang },
          ndr,
          parsed: { ...parsed, preferences: mergedPrefs },
          now,
          reply,
          outgoing,
          isChange: true,
        });
      }
      db.updateConversation(conversationId, { state: 'OPEN', pending_action_json: null });
      reply(templates.askAgainUnclear({ lang }), { action: 'change_prompt' });
      return { messages: outgoing, conversation: db.getConversationById(conversationId) };
    }

    // 7. Off-topic -> steer back to delivery
    if (effectiveIntent === 'redirect') {
      reply(templates.redirectToDelivery({ lang }), { action: 'redirect' });
      return { messages: outgoing, outcome: 'redirect', conversation: db.getConversationById(conversationId) };
    }

    // 8. Prepaid switch
    if (effectiveIntent === 'prepaid') {
      const pendingPrepaid = { action: 'prepaid', mode: 'prepaid' };
      db.updateConversation(conversationId, {
        state: 'AWAITING_CONFIRM',
        pending_action_json: JSON.stringify(pendingPrepaid),
        unclear_count: 0,
      });
      reply(templates.confirmPrepaid({ lang, codAmount: ndr.cod_amount }), { action: 'confirm_prepaid' });
      return { messages: outgoing, pending: pendingPrepaid, conversation: db.getConversationById(conversationId) };
    }

    // 9. Address update -> extract locally & verify pincode with TMS BEFORE confirming
    const bareCorrectedPin =
      conv.state === 'AWAITING_PINCODE' && pending && pending.action === 'address_draft'
        ? String(rawText || '').match(/\b(\d{5,6})\b/)
        : null;

    if (effectiveIntent === 'address_update' || bareCorrectedPin) {
      const typed = parsed.address || extractAddressLocally(rawText, ndr.address_city || '');
      // Only a pincode (or a city) typed: keep the street already given. A new street replaces everything.
      const earlier = pending && ['address_draft', 'address_update'].includes(pending.action) ? pending : null;
      const addr = earlier && !hasStreet(typed?.line1)
        ? {
            line1: earlier.line1 || ndr.address_line1 || '',
            landmark: typed?.landmark || earlier.landmark || '',
            city: typed?.namedCity || earlier.city || ndr.address_city || '',
            pincode: typed?.pincode || bareCorrectedPin?.[1],
          }
        : typed;
      if (!addr || !addr.pincode) {
        reply(templates.askAddressAgain({ lang, reason: 'missing_details', pincode: '' }), { action: 'address_missing' });
        return { messages: outgoing, conversation: db.getConversationById(conversationId) };
      }

      let pinInfo = null;
      try {
        pinInfo = await tmsClient.checkPincode(addr.pincode, { apiKey, priority: 'high' });
        db.addTimeline({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          eventType: 'PINCODE_CHECKED',
          detail: `${addr.pincode} -> valid=${pinInfo?.valid}, serviceable=${pinInfo?.serviceable}`,
          sentToCourier: true,
        });
      } catch (err) {
        logger.error('Pincode check failed', { awb: ndr.awb, err: err.message });
        db.updateConversation(conversationId, {
          needs_attention: 1,
          attention_reason: 'pincode_check_failed',
          status: 'needs_attention',
        });
        reply(templates.handoffToOps({ lang }), { action: 'handoff_pincode_error' });
        return { messages: outgoing, conversation: db.getConversationById(conversationId) };
      }

      if (!pinInfo || pinInfo.valid === false || pinInfo.serviceable === false) {
        const draft = {
          action: 'address_draft',
          line1: addr.line1 || ndr.address_line1 || '',
          landmark: addr.landmark || '',
          city: addr.city || ndr.address_city || '',
        };
        db.updateConversation(conversationId, {
          state: 'AWAITING_PINCODE',
          pending_action_json: JSON.stringify(draft),
        });
        reply(
          templates.askAddressAgain({
            lang,
            haveAddress: Boolean(addr.line1),
            reason: !pinInfo || pinInfo.valid === false ? 'invalid_pincode' : 'unserviceable',
            pincode: addr.pincode,
          }),
          { action: !pinInfo || pinInfo.valid === false ? 'invalid_pincode' : 'unserviceable_pincode' }
        );
        return { messages: outgoing, rejectedPincode: addr.pincode, conversation: db.getConversationById(conversationId) };
      }

      const pendingAddr = {
        action: 'address_update',
        line1: addr.line1 || ndr.address_line1 || '',
        landmark: addr.landmark || '',
        city: addr.city || ndr.address_city || '',
        pincode: String(addr.pincode).trim(),
      };
      db.updateConversation(conversationId, {
        state: 'AWAITING_CONFIRM',
        pending_action_json: JSON.stringify(pendingAddr),
        unclear_count: 0,
      });
      reply(templates.confirmAddress({ lang, ...pendingAddr }), { action: 'confirm_address' });
      return { messages: outgoing, pending: pendingAddr, conversation: db.getConversationById(conversationId) };
    }

    // 10. "I did not order" -> check gently ONCE, then confirm RTO if they insist
    if (effectiveIntent === 'not_ordered') {
      if (!conv.refusal_checked) {
        const pendingRto = { action: 'rto', reason: 'Customer stated order not placed' };
        db.updateConversation(conversationId, {
          refusal_checked: 1,
          state: 'AWAITING_CONFIRM',
          pending_action_json: JSON.stringify(pendingRto),
          unclear_count: 0,
        });
        reply(
          templates.checkRefusalOnce({
            lang,
            brand: ndr.brand,
            itemName: getPrimaryItemName(ndr),
            codAmount: ndr.cod_amount,
          }),
          { action: 'refusal_check' }
        );
        return { messages: outgoing, pending: pendingRto, conversation: db.getConversationById(conversationId) };
      }
      const pendingRto = { action: 'rto', reason: 'Customer insisted not ordered' };
      db.updateConversation(conversationId, {
        state: 'AWAITING_CONFIRM',
        pending_action_json: JSON.stringify(pendingRto),
      });
      reply(templates.confirmRto({ lang, brand: ndr.brand, itemName: getPrimaryItemName(ndr) }), { action: 'confirm_rto' });
      return { messages: outgoing, pending: pendingRto, conversation: db.getConversationById(conversationId) };
    }

    // 11. Explicit RTO / refusal
    if (effectiveIntent === 'rto') {
      const pendingRto = { action: 'rto', reason: 'Customer refused delivery' };
      db.updateConversation(conversationId, {
        state: 'AWAITING_CONFIRM',
        pending_action_json: JSON.stringify(pendingRto),
        unclear_count: 0,
      });
      reply(templates.confirmRto({ lang, brand: ndr.brand, itemName: getPrimaryItemName(ndr) }), { action: 'confirm_rto' });
      return { messages: outgoing, pending: pendingRto, conversation: db.getConversationById(conversationId) };
    }

    // 12. Re-attempt request (with optional backup preferences & Sunday/past validation)
    if (effectiveIntent === 'reattempt') {
      const prevSlot = pending?.slot || 'evening';
      // "no, evening" changes the time only: keep the day already on the table
      const prevDay = pending?.date ? dayDiff(toIstParts(now).dateStr, pending.date) : null;
      let prefs = (parsed.preferences || []).map((p) => ({
        dayOffset: p.dayOffset !== null ? p.dayOffset : (prevDay ?? (p.slot === 'evening' ? 0 : 1)),
        slot: p.slot || prevSlot,
      }));
      if (llmHint && prefs.length === 0) {
        // Never guess a booking if LLM didn't return a concrete day_offset or slot
        if (llmHint.day_offset === null && llmHint.slot === null) {
          reply(templates.askAgainUnclear({ lang }), { action: 'ask_again_no_guess' });
          return { messages: outgoing, outcome: 'unclear', conversation: db.getConversationById(conversationId) };
        }
        prefs = [{ dayOffset: llmHint.day_offset ?? 1, slot: llmHint.slot || prevSlot }];
      }
      return proposeReattempt({ conv: { ...conv, language: lang }, ndr, parsed: { ...parsed, preferences: prefs }, now, reply, outgoing });
    }

    // 13. Unclear reply -> ask once more, then hand to ops
    const nextUnclear = (conv.unclear_count || 0) + 1;
    if (nextUnclear >= 2) {
      db.updateConversation(conversationId, {
        state: 'HANDOFF_OPS',
        status: 'needs_attention',
        outcome: 'handoff_ops',
        unclear_count: nextUnclear,
        needs_attention: 1,
        attention_reason: 'unclear',
        pending_action_json: null,
      });
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId,
        eventType: 'UNCLEAR_HANDOFF',
        detail: 'Handed to ops after 2 unclear replies',
        sentToCourier: false,
      });
      reply(templates.handoffToOps({ lang }), { action: 'handoff_ops' });
      return { messages: outgoing, outcome: 'handoff_ops', conversation: db.getConversationById(conversationId) };
    }

    db.updateConversation(conversationId, { unclear_count: nextUnclear, needs_attention: 1, attention_reason: 'not_understood' });
    reply(templates.askAgainUnclear({ lang }), { action: 'ask_again' });
    return { messages: outgoing, outcome: 'unclear', conversation: db.getConversationById(conversationId) };
  }

  function proposeReattempt({ conv, ndr, parsed, now, reply, outgoing, isChange = false }) {
    const lang = conv.language || 'en';
    const ist = toIstParts(now);

    let prefs = Array.isArray(parsed.preferences) ? parsed.preferences : [];
    let forceSundayAdjust = false;

    if (parsed.mentionsSunday && prefs.length === 0) {
      // Find next Sunday offset within 0..7
      const daysUntilSunday = (7 - ist.dayOfWeek) % 7;
      prefs = [{ dayOffset: daysUntilSunday, slot: 'evening' }];
      forceSundayAdjust = true;
    }

    if (prefs.length === 0) {
      reply(templates.askAgainUnclear({ lang }), { action: 'ask_time' });
      return { messages: outgoing, conversation: db.getConversationById(conv.conversation_id) };
    }

    const first = prefs[0];
    const check = validateReattemptChoice(first.dayOffset, first.slot, now);

    let chosenDate;
    let chosenSlot;
    let adjusted = false;
    let adjustReason = null;
    let alternatives = [];

    if (check.valid && !forceSundayAdjust) {
      chosenDate = check.date;
      chosenSlot = check.slot;
    } else {
      const sug = check.suggested || findNearestAllowedSlot(addDaysIst(ist.dateStr, first.dayOffset).dateStr, first.slot, now);
      chosenDate = sug.date;
      chosenSlot = sug.slot;
      adjusted = true;
      adjustReason = forceSundayAdjust ? 'sunday' : check.reason;
      alternatives = check.alternatives || [];
    }

    // Store any extra preferences (up to 2 backups) internally as "not sent to courier"
    const backups = prefs.slice(1, 3).map((p) => {
      const c = validateReattemptChoice(p.dayOffset, p.slot, now);
      return c.valid
        ? { date: c.date, slot: c.slot }
        : { date: c.suggested.date, slot: c.suggested.slot, adjusted: true };
    });

    const pendingReattempt = {
      action: 'reattempt',
      date: chosenDate,
      slot: chosenSlot,
      note: isChange ? 'Customer requested change' : 'Rescheduled via NDR Saathi',
      backups,
      alternatives: alternatives.map((a) => ({ date: a.date, slot: a.slot })),
    };

    db.updateConversation(conv.conversation_id, {
      state: 'AWAITING_CONFIRM',
      pending_action_json: JSON.stringify(pendingReattempt),
      backup_preferences_json: backups.length ? JSON.stringify(backups) : null,
      unclear_count: 0,
    });

    if (backups.length > 0) {
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId: conv.conversation_id,
        eventType: 'BACKUP_PREFERENCES_SAVED',
        detail: `${backups.length} backup slot(s) saved (not sent to courier)`,
        sentToCourier: false,
        meta: { backups },
      });
    }

    reply(
      templates.confirmReattempt({
        lang,
        date: chosenDate,
        slot: chosenSlot,
        adjusted,
        adjustReason,
        alternatives,
        backupCount: backups.length,
      }),
      { action: 'confirm_reattempt', date: chosenDate, slot: chosenSlot, adjusted, adjustReason, alternatives }
    );

    return {
      messages: outgoing,
      pending: pendingReattempt,
      conversation: db.getConversationById(conv.conversation_id),
    };
  }

  async function executeConfirmedAction({ conv, ndr, pending, apiKey, brandSettings, reply, outgoing }) {
    const lang = conv.language || 'en';
    const conversationId = conv.conversation_id;

    try {
      if (pending.action === 'reattempt') {
        await tmsClient.scheduleReattempt({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          date: pending.date,
          slot: pending.slot,
          note: pending.note || 'Rescheduled via NDR Saathi',
          apiKey,
        });
        db.updateConversation(conversationId, {
          state: 'RESOLVED',
          status: 'saved_awaiting_delivery',
          outcome: 'reattempt',
          pending_action_json: null,
          confirmed_action_json: JSON.stringify(pending),
          needs_attention: 0,
          attention_reason: null,
          resolved_at: db.nowIso(),
          reminder_offer: null,
          reminder_due_at: null,
          delivery_day_reminder_sent: 0,
        });
        reply(templates.reattemptDone({ lang, date: pending.date, slot: pending.slot }), {
          action: 'reattempt',
          date: pending.date,
          slot: pending.slot,
        });
        // Ask only for a later day, and only if there is still time to remind. Eval chats stay as specified.
        const at = nowFn();
        const later = pending.date > toIstParts(at).dateStr && (config.noReplyDelaySeconds > 0 || reminderTimeFor(pending.date, pending.slot) > at);
        if (later && !conv.eval_mode) {
          db.updateConversation(conversationId, { reminder_offer: 'asked' });
          reply(templates.askReminder({ lang }), { action: 'ask_reminder' });
        }
        return { messages: outgoing, outcome: 'reattempt', conversation: db.getConversationById(conversationId) };
      }

      if (pending.action === 'address_update') {
        await tmsClient.updateAddress({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          line1: pending.line1,
          landmark: pending.landmark,
          city: pending.city,
          pincode: pending.pincode,
          apiKey,
        });
        db.updateConversation(conversationId, {
          state: 'RESOLVED',
          status: 'saved_awaiting_delivery',
          outcome: 'address_update',
          pending_action_json: null,
          confirmed_action_json: JSON.stringify(pending),
          needs_attention: 0,
          attention_reason: null,
          resolved_at: db.nowIso(),
        });
        reply(templates.addressDone({ lang, pincode: pending.pincode }), {
          action: 'address_update',
          pincode: pending.pincode,
        });
        return { messages: outgoing, outcome: 'address_update', conversation: db.getConversationById(conversationId) };
      }

      if (pending.action === 'prepaid') {
        const res = await tmsClient.switchToPrepaid({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          apiKey,
        });
        const paymentLink = res?.data?.payment_link || `https://pay.dellivery.example/${ndr.awb}`;
        const prepaidPriority = Boolean(brandSettings?.prepaid_priority);
        db.updateConversation(conversationId, {
          state: 'RESOLVED',
          status: 'saved_awaiting_delivery',
          outcome: 'prepaid',
          prepaid_priority: prepaidPriority ? 1 : 0,
          pending_action_json: null,
          confirmed_action_json: JSON.stringify({ ...pending, payment_link: paymentLink }),
          needs_attention: 0,
          attention_reason: null,
          resolved_at: db.nowIso(),
        });
        if (prepaidPriority) {
          db.addTimeline({
            ndrId: ndr.ndr_id,
            awb: ndr.awb,
            conversationId,
            eventType: 'PREPAID_PRIORITY_FLAGGED',
            detail: 'Marked prepaid priority internally (not sent to courier)',
            sentToCourier: false,
          });
        }
        reply(templates.prepaidDone({ lang, paymentLink, prepaidPriority }), {
          action: 'prepaid',
          payment_link: paymentLink,
        });
        return { messages: outgoing, outcome: 'prepaid', paymentLink, conversation: db.getConversationById(conversationId) };
      }

      if (pending.action === 'rto') {
        await tmsClient.confirmRto({
          ndrId: ndr.ndr_id,
          awb: ndr.awb,
          conversationId,
          reason: pending.reason || 'Customer refused',
          apiKey,
        });
        db.updateConversation(conversationId, {
          state: 'RESOLVED',
          status: 'closed_rto',
          outcome: 'rto',
          pending_action_json: null,
          confirmed_action_json: JSON.stringify(pending),
          needs_attention: 0,
          attention_reason: null,
          resolved_at: db.nowIso(),
        });
        reply(templates.rtoDone({ lang }), { action: 'rto' });
        return { messages: outgoing, outcome: 'rto', conversation: db.getConversationById(conversationId) };
      }
    } catch (err) {
      logger.error('Confirmed TMS write-back failed', { awb: ndr.awb, action: pending.action, err: err.message });
      db.updateConversation(conversationId, {
        state: 'HANDOFF_OPS',
        status: 'needs_attention',
        needs_attention: 1,
        attention_reason: 'failed_write',
      });
      reply(templates.handoffToOps({ lang }), { action: 'failed_write_handoff' });
      return { messages: outgoing, error: err.message, conversation: db.getConversationById(conversationId) };
    }

    reply(templates.askAgainUnclear({ lang }));
    return { messages: outgoing, conversation: db.getConversationById(conversationId) };
  }

  /**
   * Process a no-reply tick: send EXACTLY ONE reminder (outside quiet hours), then hand to ops.
   */
  function processNoReplyReminder(conversationId, opts = {}) {
    const conv = db.getConversationById(conversationId);
    if (!conv || conv.human_takeover || conv.paused || conv.status !== 'active') return { skipped: true };
    const ndr = db.getNdrById(conv.ndr_id);
    if (!ndr || db.isOptedOut(ndr.customer_phone)) return { skipped: true, reason: 'opted_out' };

    const now = opts.now || nowFn();
    if (!opts.ignoreQuietHours && isQuietHours(now, config.quietHoursStart, config.quietHoursEnd)) {
      return { skipped: true, reason: 'quiet_hours' };
    }

    const brandSettings = db.getOrCreateBrandSettings(ndr.brand);
    const maxReminders = Math.max(0, brandSettings.max_reminders ?? 1);
    const lang = conv.language || 'en';

    if ((conv.reminder_count || 0) < maxReminders) {
      const msg = templates.reminderMessage({ lang, brand: ndr.brand });
      safeBotSend(conv, msg, { type: 'reminder', count: (conv.reminder_count || 0) + 1 });
      db.updateConversation(conversationId, {
        reminder_count: (conv.reminder_count || 0) + 1,
        last_reminder_at: db.nowIso(),
      });
      db.addTimeline({
        ndrId: ndr.ndr_id,
        awb: ndr.awb,
        conversationId,
        eventType: 'REMINDER_SENT',
        detail: `Reminder #${(conv.reminder_count || 0) + 1} sent`,
        sentToCourier: false,
      });
      return { action: 'reminder_sent', reminder_count: (conv.reminder_count || 0) + 1 };
    }

    // Still silent after the reminder: hand to ops, and ring the customer once at the same time
    db.updateConversation(conversationId, {
      state: 'HANDOFF_OPS',
      status: 'needs_attention',
      outcome: 'no_reply',
      needs_attention: 1,
      attention_reason: 'no_reply',
    });
    db.addTimeline({
      ndrId: ndr.ndr_id,
      awb: ndr.awb,
      conversationId,
      eventType: 'NO_REPLY_HANDOFF',
      detail: 'No reply after reminder; handed to ops',
      sentToCourier: false,
    });
    const call = conv.call_status ? {} : startCall(conversationId, { by: 'automatic' });
    return { action: 'handed_to_ops', call_started: Boolean(call.ringing) };
  }

  /**
   * Voice call. It rings on the customer's chat page (no telephone network is used).
   * Started automatically for silent customers, or by an operator from the console.
   */
  function callLine(conv, ndr, purpose) {
    const lang = conv.language || 'en';
    const confirmed = JSON.parse(conv.confirmed_action_json || '{}');
    const build = (l) => purpose === 'reminder'
      ? templates.reminderCallScript({ lang: l, brand: ndr.brand, slot: confirmed.slot, tomorrow: confirmed.date > toIstParts(nowFn()).dateStr })
      : templates.callScript({ lang: l, reasonCode: ndr.reason_code, brand: ndr.brand });
    // Hindi words in Latin letters are read badly, so Hinglish is spoken from the Devanagari script
    const spokenLang = lang === 'hinglish' ? 'hi' : lang;
    return { text: build(lang), spoken: templates.speakable(build(spokenLang), spokenLang), spokenLang };
  }

  function startCall(conversationId, { by = 'automatic', purpose = 'followup' } = {}) {
    const conv = db.getConversationById(conversationId);
    if (!conv) return { skipped: true, reason: 'not_found' };
    const ndr = db.getNdrById(conv.ndr_id);
    if (!ndr || db.isOptedOut(ndr.customer_phone, conv.eval_tms_key)) return { skipped: true, reason: 'opted_out' };
    if (conv.human_takeover) return { skipped: true, reason: 'human_takeover' };
    if (conv.paused) return { skipped: true, reason: 'paused' };
    const closed = purpose === 'reminder' ? ['OPTED_OUT', 'CLOSED_ABUSE'] : ['RESOLVED', 'OPTED_OUT', 'CLOSED_ABUSE'];
    if (closed.includes(conv.state)) return { skipped: true, reason: 'closed' };
    if (conv.call_status === 'ringing') return { skipped: true, reason: 'already_ringing' };
    db.updateConversation(conversationId, {
      call_status: 'ringing',
      call_purpose: purpose,
      call_started_at: (nowFn()).toISOString(),
      voice_call_simulated: 1,
    });
    db.addTimeline({
      ndrId: conv.ndr_id,
      awb: conv.awb,
      conversationId,
      eventType: 'CALL_STARTED',
      detail: purpose === 'reminder' ? 'Delivery reminder call' : by === 'automatic' ? 'Automatic call: no reply to messages' : `Call started by ${by}`,
      sentToCourier: false,
    });
    // Prepare the voice while the phone rings
    if (onCallScript) onCallScript(callLine(conv, ndr, purpose).spoken);
    return { ringing: true };
  }

  function endRinging(conversationId, result) {
    const conv = db.getConversationById(conversationId);
    if (!conv || conv.call_status !== 'ringing') return false;
    db.updateConversation(conversationId, { call_status: result });
    db.addTimeline({
      ndrId: conv.ndr_id,
      awb: conv.awb,
      conversationId,
      eventType: `CALL_${result.toUpperCase()}`,
      detail: { answered: 'Customer answered', declined: 'Customer declined', missed: 'Not answered' }[result] || result,
      sentToCourier: false,
    });
    // A reminder call that is not picked up becomes a message
    if (conv.call_purpose === 'reminder' && (result === 'declined' || result === 'missed')) {
      db.updateConversation(conversationId, { delivery_day_reminder_sent: 0 });
      sendDeliveryDayReminder(conversationId, { ignoreQuietHours: true });
    }
    return true;
  }

  function answerCall(conversationId) {
    if (!endRinging(conversationId, 'answered')) return { skipped: true, reason: 'not_ringing' };
    const conv = db.getConversationById(conversationId);
    const ndr = db.getNdrById(conv.ndr_id);
    // A case already waiting for the team is reopened, so the bot can finish it on the call
    if (conv.state === 'HANDOFF_OPS') {
      const clear = conv.attention_reason === 'out_of_scope' ? {} : { needs_attention: 0, attention_reason: null };
      db.updateConversation(conversationId, { state: 'OPEN', status: 'active', outcome: null, unclear_count: 0, ...clear });
    }
    const line = callLine(conv, ndr, conv.call_purpose);
    return safeBotSend(conv, line.text, { type: 'call', spoken: line.spoken, spoken_lang: line.spokenLang });
  }

  // The reminder the customer chose: a call or a message
  function deliverReminder(conversationId, opts = {}) {
    const conv = db.getConversationById(conversationId);
    if (!conv || conv.paused || conv.status !== 'saved_awaiting_delivery' || conv.delivery_day_reminder_sent) return { skipped: true };
    if (conv.reminder_offer === 'no') return { skipped: true, reason: 'declined' };
    const confirmed = JSON.parse(conv.confirmed_action_json || '{}');
    if (confirmed.date && confirmed.date < toIstParts(opts.now || nowFn()).dateStr) return { skipped: true, reason: 'past' };
    if (!opts.ignoreQuietHours && isQuietHours(opts.now || nowFn(), config.quietHoursStart, config.quietHoursEnd)) return { skipped: true, reason: 'quiet_hours' };
    if (conv.reminder_offer !== 'call') return sendDeliveryDayReminder(conversationId, opts);
    const out = startCall(conversationId, { purpose: 'reminder' });
    if (!out.ringing) return { skipped: true, reason: out.reason };
    db.updateConversation(conversationId, { delivery_day_reminder_sent: 1 });
    return { sent: true, call: true };
  }

  /**
   * Extra #4: Delivery-day morning reminder with "can't be home" option.
   * Never sent to opted-out customers or during quiet hours.
   */
  function sendDeliveryDayReminder(conversationId, opts = {}) {
    const conv = db.getConversationById(conversationId);
    if (!conv || conv.paused || conv.status !== 'saved_awaiting_delivery' || conv.delivery_day_reminder_sent) {
      return { skipped: true };
    }
    const ndr = db.getNdrById(conv.ndr_id);
    if (!ndr || db.isOptedOut(ndr.customer_phone)) return { skipped: true, reason: 'opted_out' };
    const now = opts.now || nowFn();
    if (!opts.ignoreQuietHours && isQuietHours(now, config.quietHoursStart, config.quietHoursEnd)) {
      return { skipped: true, reason: 'quiet_hours' };
    }
    const confirmed = conv.confirmed_action_json ? JSON.parse(conv.confirmed_action_json) : {};
    const msg = templates.deliveryDayReminder({ lang: conv.language || 'en', brand: ndr.brand, slot: confirmed.slot || 'morning', tomorrow: Boolean(confirmed.date) && confirmed.date > toIstParts(now).dateStr });
    safeBotSend(conv, msg, { type: 'delivery_day_reminder' });
    db.updateConversation(conversationId, { delivery_day_reminder_sent: 1 });
    db.addTimeline({
      ndrId: ndr.ndr_id,
      awb: ndr.awb,
      conversationId,
      eventType: 'DELIVERY_DAY_REMINDER_SENT',
      detail: 'Morning reminder sent (not sent to courier)',
      sentToCourier: false,
    });
    return { sent: true, text: msg };
  }

  return {
    ingestNdrEvent,
    handleCustomerMessage,
    processNoReplyReminder,
    startCall,
    endRinging,
    answerCall,
    sendDeliveryDayReminder,
    deliverReminder,
  };
}

module.exports = { createOrchestrator };
