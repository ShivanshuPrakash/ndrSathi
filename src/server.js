'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const { config } = require('./config');
const logger = require('./logger');
const { makeDb } = require('./db');
const { TmsClient } = require('./tmsClient');
const { createOrchestrator } = require('./orchestrator');
const { suggestionsFor } = require('./suggestions');
const { createTts } = require('./tts');
const { speakable, teamReplies } = require('./templates');
const { checkOutgoingSafety } = require('./safety');
const { maskPii } = require('./pii');

const PUBLIC_DIR = path.join(process.cwd(), 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

function signSession(username) {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ u: username, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', config.opsSessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySession(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', config.opsSessionSecret).update(payload).digest('base64url');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Date.now()) return null;
    return data.u;
  } catch {
    return null;
  }
}

function getOpsUser(req) {
  const cookies = parseCookies(req);
  const user = verifySession(cookies.saathi_ops);
  if (user) return user;

  // Allow Authorization: Bearer or Basic for CLI/API convenience
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep !== -1) {
      const u = decoded.slice(0, sep);
      const p = decoded.slice(sep + 1);
      if (config.opsPassword && u === config.opsUsername && p === config.opsPassword) return u;
    }
  }
  return null;
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('Not found');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

function createApp(overrides = {}) {
  const db = overrides.db || makeDb(overrides.dbPath || config.dbPath);
  const tmsClient =
    overrides.tmsClient ||
    new TmsClient({
      baseUrl: config.tmsBaseUrl,
      apiKey: config.tmsApiKey,
      db,
      rateLimitPerMin: config.tmsRateLimitPerMin,
    });
  const geminiKey = overrides.geminiApiKey !== undefined ? overrides.geminiApiKey : config.geminiApiKey;
  const tts = overrides.tts || createTts({ apiKey: geminiKey, model: config.geminiTtsModel, voice: config.geminiTtsVoice });
  // Client rule: no addresses or phone numbers in third-party AI logs
  const safeForVoice = (text) => maskPii(text) === text;
  const orchestrator =
    overrides.orchestrator ||
    createOrchestrator({
      db,
      tmsClient,
      geminiApiKey: overrides.geminiApiKey !== undefined ? overrides.geminiApiKey : config.geminiApiKey,
      geminiModel: config.geminiModel,
      onCallScript: (text) => { if (safeForVoice(text)) tts.speak(text); },
    });
  // Messages sent from the chat page are answered in the background, one at a time per chat
  const queues = new Map(); // conversation_id -> { tail, size }
  function queueMessage(convId, text, meta) {
    const q = queues.get(convId) || { tail: Promise.resolve(), size: 0 };
    queues.set(convId, q);
    q.size++;
    q.tail = q.tail
      .then(() => orchestrator.handleCustomerMessage(convId, text, { meta }))
      .catch((err) => logger.error('Queued message failed', { err: err.message }))
      .finally(() => { if (--q.size === 0) queues.delete(convId); });
  }
  const enableEvalHooks = overrides.enableEvalHooks !== undefined ? overrides.enableEvalHooks : config.enableEvalHooks;

  function sanitizeConversation(conv) {
    if (!conv) return null;
    return {
      conversation_id: conv.conversation_id,
      ndr_id: conv.ndr_id,
      awb: conv.awb,
      brand: conv.brand,
      reason_code: conv.reason_code,
      language: conv.language,
      state: conv.state,
      status: conv.status,
      outcome: conv.outcome,
      needs_attention: Boolean(conv.needs_attention),
      attention_reason: conv.attention_reason,
      human_takeover: Boolean(conv.human_takeover),
      taken_over_by: conv.taken_over_by,
      reminder_count: conv.reminder_count,
      unclear_count: conv.unclear_count,
      pending_action: conv.pending_action_json ? JSON.parse(conv.pending_action_json) : null,
      confirmed_action: conv.confirmed_action_json ? JSON.parse(conv.confirmed_action_json) : null,
      backup_preferences: conv.backup_preferences_json ? JSON.parse(conv.backup_preferences_json) : [],
      location: conv.location_json ? JSON.parse(conv.location_json) : null,
      prepaid_priority: Boolean(conv.prepaid_priority),
      attention_message: conv.attention_message || null,
      ticket_no: conv.ticket_no || null,
      waiting_minutes: conv.needs_attention ? Math.max(0, Math.floor((Date.now() - Date.parse(conv.flagged_at || conv.updated_at)) / 60000)) : null,
      overdue: Boolean(conv.needs_attention) && Date.now() - Date.parse(conv.flagged_at || conv.updated_at) >= config.replyTargetMinutes * 60000,
      reminder_offer: conv.reminder_offer || null,
      delivery_day_reminder_sent: Boolean(conv.delivery_day_reminder_sent),
      voice_call_simulated: Boolean(conv.voice_call_simulated),
      first_message_at: conv.first_message_at,
      resolved_at: conv.resolved_at,
      created_at: conv.created_at,
      updated_at: conv.updated_at,
      last_message_sender: conv.last_message_sender || null,
      last_message_id: conv.last_message_id || 0,
      // Explicitly omit eval_tms_key & raw customer_phone from API list payloads
    };
  }

  function computeMetrics() {
    const convs = db.db.prepare('SELECT * FROM conversations').all();
    const total = convs.length;
    const contacted = convs.filter((c) => Boolean(c.first_message_at)).length;
    const savedAwaiting = convs.filter((c) => c.status === 'saved_awaiting_delivery').length;
    const closedRto = convs.filter((c) => c.status === 'closed_rto').length;
    const optedOut = convs.filter((c) => c.outcome === 'opt_out').length;
    const needsAttention = convs.filter((c) => c.needs_attention === 1).length;
    const resolved = convs.filter((c) => Boolean(c.resolved_at)).length;

    const rescuePct = contacted > 0 ? Math.round((savedAwaiting / contacted) * 1000) / 10 : 0;

    // Median time to resolve in minutes
    const durationsMin = convs
      .filter((c) => c.first_message_at && c.resolved_at)
      .map((c) => Math.max(0, (new Date(c.resolved_at).getTime() - new Date(c.first_message_at).getTime()) / 60000))
      .sort((a, b) => a - b);

    let medianResolveMin = null;
    if (durationsMin.length > 0) {
      const mid = Math.floor(durationsMin.length / 2);
      medianResolveMin =
        durationsMin.length % 2 === 0
          ? Math.round(((durationsMin[mid - 1] + durationsMin[mid]) / 2) * 10) / 10
          : Math.round(durationsMin[mid] * 10) / 10;
    }

    const totalReminders = convs.reduce((acc, c) => acc + (c.reminder_count || 0), 0);
    const totalVoiceSim = convs.reduce((acc, c) => acc + (c.voice_call_simulated || 0), 0);
    const totalCostInr =
      contacted * config.costPerChatInr +
      totalReminders * config.costPerReminderInr +
      totalVoiceSim * config.costPerVoiceCallInr;
    const costPerRescuedInr = savedAwaiting > 0 ? Math.round((totalCostInr / savedAwaiting) * 100) / 100 : null;

    return {
      total_conversations: total,
      contacted,
      resolved,
      saved_awaiting_delivery: savedAwaiting,
      closed_rto: closedRto,
      opted_out: optedOut,
      needs_attention: needsAttention,
      rescued_pct: rescuePct,
      median_time_to_resolve_min: medianResolveMin,
      total_cost_inr: Math.round(totalCostInr * 100) / 100,
      cost_per_rescued_inr: costPerRescuedInr,
      definitions: {
        contacted: 'Unique NDR conversations where the agent sent the opening message.',
        resolved: 'Conversations that reached a terminal outcome (re-attempt, address update, prepaid link, RTO, opt-out, or polite abuse close).',
        saved_awaiting_delivery: 'Re-attempt, address update, or prepaid payment link confirmed & written to TMS. NOT counted as delivered yet.',
        rescued_pct: '(saved_awaiting_delivery / contacted) × 100.',
        median_time_to_resolve_min: 'Median minutes from first bot message to resolution timestamp.',
        cost_per_rescued_inr: `Estimated total automation cost (Rs ${config.costPerChatInr}/chat + Rs ${config.costPerReminderInr}/reminder + Rs ${config.costPerVoiceCallInr}/sim call) divided by saved_awaiting_delivery.`,
      },
    };
  }

  let pollInFlight = false;
  async function runPollCycle(apiKey = null, maxPages = config.tmsPollMaxPages) {
    if (pollInFlight) return { skipped: true, reason: 'already_polling' };
    if (!apiKey && !config.tmsApiKey) return { skipped: true, reason: 'no_api_key' };
    pollInFlight = true;
    let ingested = 0;
    let created = 0;
    try {
      await tmsClient.pollAllOpenNdrs({
        apiKey: apiKey || config.tmsApiKey,
        maxPages,
        onPage: async (items) => {
          for (const ev of items) {
            ingested++;
            const out = orchestrator.ingestNdrEvent(ev, 'poll');
            if (out && out.created) created++;
          }
        },
      });
      return { ingested, created };
    } catch (err) {
      logger.error('TMS polling cycle failed', { err: err.message });
      return { error: err.message, ingested, created };
    } finally {
      pollInFlight = false;
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;
      const method = req.method || 'GET';

      // Health check
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          service: 'ndr-saathi',
          eval_hooks: enableEvalHooks,
          time: new Date().toISOString(),
        });
      }

      // ---- TMS Webhook Receiver ----
      if (method === 'POST' && pathname === '/api/webhooks/ndr') {
        if (config.webhookSecret && (parsedUrl.searchParams.get('secret') || req.headers['x-webhook-secret']) !== config.webhookSecret) {
          return sendJson(res, 401, { error: 'Invalid webhook secret' });
        }
        const body = await readJsonBody(req);
        const ev = body.data || body.ndr || body;
        if (!ev || !ev.ndr_id || !ev.awb) {
          return sendJson(res, 400, { error: 'Missing ndr_id or awb' });
        }
        const out = orchestrator.ingestNdrEvent(ev, 'webhook');
        return sendJson(res, 200, {
          ok: true,
          ndr_id: ev.ndr_id,
          duplicate: Boolean(out?.duplicate),
          suppressed: Boolean(out?.suppressed),
          conversation_id: out?.conversation?.conversation_id || null,
        });
      }

      // ---- EXACT Eval Test Hooks (only enabled when ENABLE_EVAL_HOOKS=true) ----
      if (pathname === '/api/eval/conversations' && method === 'POST') {
        if (!enableEvalHooks) {
          return sendJson(res, 404, { error: 'Eval hooks disabled' });
        }
        const body = await readJsonBody(req);
        const { awb, tms_api_key } = body;
        if (!awb || !tms_api_key) {
          return sendJson(res, 400, { error: 'awb and tms_api_key are required' });
        }
        const ndrEv = await tmsClient.getNdrByAwb(awb, { apiKey: tms_api_key, priority: 'high' });
        if (!ndrEv) {
          return sendJson(res, 404, { error: `NDR not found for awb ${awb}` });
        }
        const out = orchestrator.ingestNdrEvent(ndrEv, 'eval', {
          evalMode: true,
          evalTmsKey: tms_api_key,
        });
        const conv = out.conversation;
        if (!conv) {
          return sendJson(res, 409, { error: 'Customer has opted out; no conversation started' });
        }
        const msgs = db.getMessages(conv.conversation_id).filter((m) => m.sender === 'bot');
        return sendJson(res, 200, {
          conversation_id: conv.conversation_id,
          messages: msgs.map((m) => ({ text: m.text })),
        });
      }

      const evalMsgMatch = pathname.match(/^\/api\/eval\/conversations\/([^/]+)\/messages$/);
      if (evalMsgMatch && method === 'POST') {
        if (!enableEvalHooks) {
          return sendJson(res, 404, { error: 'Eval hooks disabled' });
        }
        const convId = decodeURIComponent(evalMsgMatch[1]);
        const body = await readJsonBody(req);
        if (typeof body.text !== 'string') {
          return sendJson(res, 400, { error: 'text string is required' });
        }
        const conv = db.getConversationById(convId);
        if (!conv) {
          return sendJson(res, 404, { error: 'Conversation not found' });
        }
        const result = await orchestrator.handleCustomerMessage(convId, body.text, {
          tmsApiKey: conv.eval_tms_key || undefined,
        });
        return sendJson(res, 200, {
          messages: (result.messages || []).map((m) => ({ text: m.text })),
        });
      }

      // ---- Customer Web Chat API (token-scoped: customer can ONLY see their own chat) ----
      const chatMatch = pathname.match(/^\/api\/chat\/([^/]+)(?:\/(messages|location|voice|call|speech))?$/);
      if (chatMatch) {
        const convId = decodeURIComponent(chatMatch[1]);
        const sub = chatMatch[2] || '';
        const token = parsedUrl.searchParams.get('token') || req.headers['x-chat-token'] || '';
        const conv = db.getConversationById(convId);
        if (!conv) return sendJson(res, 404, { error: 'Conversation not found' });
        if (!token || conv.customer_token !== token) {
          return sendJson(res, 403, { error: 'Forbidden: invalid chat token' });
        }
        const ndr = db.getNdrById(conv.ndr_id);

        if (!sub && method === 'GET') {
          const msgs = db.getMessages(convId).map((m) => ({
            id: m.id,
            sender: m.sender,
            text: m.text,
            created_at: m.created_at,
            client_id: m.meta_json ? JSON.parse(m.meta_json)?.client_id : undefined,
          }));
          return sendJson(res, 200, {
            conversation_id: conv.conversation_id,
            awb: conv.awb,
            brand: conv.brand,
            reason_code: conv.reason_code,
            language: conv.language || 'en',
            state: conv.state,
            status: conv.status,
            cod_amount: ndr ? ndr.cod_amount : 0,
            payment_mode: ndr ? ndr.payment_mode : 'COD',
            payment_link: ndr ? ndr.tms_payment_link : null,
            next_attempt: ndr && ndr.tms_next_attempt_date ? { date: ndr.tms_next_attempt_date, slot: ndr.tms_next_attempt_slot } : null,
            human_takeover: Boolean(conv.human_takeover),
            paused: Boolean(conv.paused),
            stopped: conv.state === 'OPTED_OUT' || Boolean(ndr?.customer_phone && db.isOptedOut(ndr.customer_phone, conv.eval_tms_key)),
            suggestions: suggestionsFor(conv),
            location: conv.location_json ? JSON.parse(conv.location_json) : null,
            call: conv.call_status === 'ringing' && !conv.human_takeover ? { status: 'ringing', started_at: conv.call_started_at } : null,
            messages: msgs,
            typing: queues.has(convId) && !conv.human_takeover,
          });
        }

        if (sub === 'messages' && method === 'POST') {
          const body = await readJsonBody(req);
          if (!body.text || !String(body.text).trim()) {
            return sendJson(res, 400, { error: 'text is required' });
          }
          if (body.async) {
            queueMessage(convId, String(body.text).trim(), { client_id: String(body.client_id || '').slice(0, 40) });
            return sendJson(res, 202, { queued: true });
          }
          const result = await orchestrator.handleCustomerMessage(convId, String(body.text).trim());
          return sendJson(res, 200, {
            messages: (result.messages || []).map((m) => ({ text: m.text })),
            state: result.conversation?.state || conv.state,
            status: result.conversation?.status || conv.status,
          });
        }

        if (sub === 'call' && method === 'POST') {
          const body = await readJsonBody(req);
          if (body.action === 'decline') {
            return sendJson(res, 200, { ok: orchestrator.endRinging(convId, 'declined') });
          }
          const out = orchestrator.answerCall(convId);
          if (out.skipped) return sendJson(res, 409, { error: 'No call is ringing' });
          return sendJson(res, 200, { ok: true, text: out.text, message_id: out.id });
        }

        // Audio for bot lines of this chat only; no free text is accepted
        if (sub === 'speech' && method === 'POST') {
          const body = await readJsonBody(req);
          const ids = Array.isArray(body.message_ids) ? body.message_ids.slice(0, 4) : [];
          const wanted = db.getMessages(convId).filter((m) => m.sender === 'bot' && ids.includes(m.id));
          let lang = conv.language || 'en';
          const lines = wanted.map((m) => {
            const meta = JSON.parse(m.meta_json || '{}');
            if (meta.spoken) { lang = meta.spoken_lang; return { text: meta.spoken, private: false }; }
            return { text: speakable(m.text, lang), private: /address|pincode/.test(meta.action || '') };
          });
          const text = lines.map((l) => l.text).join(' ');
          const isPrivate = lines.some((l) => l.private) || !safeForVoice(text) || (ndr?.address_line1 && text.includes(ndr.address_line1));
          const audio = isPrivate ? null : await tts.speak(text);
          return sendJson(res, 200, { audio, text, lang });
        }

        if (sub === 'location' && method === 'DELETE') {
          db.updateConversation(convId, { location_json: null });
          db.addTimeline({ ndrId: conv.ndr_id, awb: conv.awb, conversationId: convId, eventType: 'LOCATION_REMOVED', detail: 'Customer removed the location pin', sentToCourier: false });
          return sendJson(res, 200, { ok: true });
        }

        if (sub === 'location' && method === 'POST') {
          const body = await readJsonBody(req);
          const lat = Number(body.lat);
          const lng = Number(body.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            return sendJson(res, 400, { error: 'Valid lat and lng are required' });
          }
          const loc = { lat, lng, shared_at: new Date().toISOString(), sent_to_courier: false };
          db.updateConversation(convId, { location_json: JSON.stringify(loc) });
          db.addTimeline({
            ndrId: conv.ndr_id,
            awb: conv.awb,
            conversationId: convId,
            eventType: 'LOCATION_SHARED',
            detail: `GPS pin (${lat.toFixed(5)}, ${lng.toFixed(5)}) saved (not sent to courier)`,
            sentToCourier: false,
            meta: loc,
          });
          const note = {
            en: ['📍 Location sent', 'Location received. Please also type your house number, landmark and 6-digit pincode.'],
            hi: ['📍 लोकेशन भेजी', 'लोकेशन मिल गई। कृपया घर नंबर, लैंडमार्क और 6 अंकों का पिनकोड भी लिखें।'],
            hinglish: ['📍 Location bheji', 'Location mil gayi. Kripya house number, landmark aur 6-digit pincode bhi likhein.'],
            ta: ['📍 இருப்பிடம் அனுப்பப்பட்டது', 'இருப்பிடம் கிடைத்தது. வீடு எண், அடையாளம் மற்றும் 6 இலக்க பின்கோடையும் அனுப்பவும்.'],
          }[conv.language || 'en'];
          db.addMessage(convId, 'customer', note[0]);
          const stopped = conv.state === 'OPTED_OUT' || (ndr?.customer_phone && db.isOptedOut(ndr.customer_phone, conv.eval_tms_key));
          if (!conv.human_takeover && !conv.paused && !stopped) db.addMessage(convId, 'bot', note[1]);
          return sendJson(res, 200, { ok: true, location: loc });
        }

        if (sub === 'voice' && method === 'POST') {
          const body = await readJsonBody(req);
          const transcript = String(body.transcript || '').trim();
          if (!transcript) {
            return sendJson(res, 400, { error: 'transcript is required' });
          }
          db.addTimeline({
            ndrId: conv.ndr_id,
            awb: conv.awb,
            conversationId: convId,
            eventType: 'VOICE_TRANSCRIBED',
            detail: 'Customer voice note transcribed locally before confirmation',
            sentToCourier: false,
          });
          if (body.async) {
            queueMessage(convId, transcript, { source: 'voice_transcript', client_id: String(body.client_id || '').slice(0, 40) });
            return sendJson(res, 202, { queued: true });
          }
          const result = await orchestrator.handleCustomerMessage(convId, transcript, {
            meta: { source: 'voice_transcript' },
          });
          return sendJson(res, 200, {
            ok: true,
            understood_text: transcript,
            messages: (result.messages || []).map((m) => ({ text: m.text })),
          });
        }
      }

      // ---- Ops Console Auth ----
      if (method === 'POST' && pathname === '/api/ops/login') {
        if (!config.opsPassword) {
          return sendJson(res, 500, { error: 'OPS_PASSWORD environment variable is required' });
        }
        const body = await readJsonBody(req);
        if (body.username === config.opsUsername && body.password === config.opsPassword) {
          const token = signSession(body.username);
          return sendJson(
            res,
            200,
            { ok: true, username: body.username },
            { 'Set-Cookie': `saathi_ops=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}` }
          );
        }
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }

      if (method === 'POST' && pathname === '/api/ops/logout') {
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': 'saathi_ops=; HttpOnly; Path=/; Max-Age=0' }
        );
      }

      if (pathname.startsWith('/api/ops/')) {
        const opsUser = getOpsUser(req);
        if (!opsUser) {
          return sendJson(res, 401, { error: 'Ops authentication required' });
        }

        if (method === 'GET' && pathname === '/api/ops/me') {
          return sendJson(res, 200, { username: opsUser });
        }

        if (method === 'GET' && pathname === '/api/ops/metrics') {
          return sendJson(res, 200, computeMetrics());
        }

        if (method === 'GET' && pathname === '/api/ops/conversations') {
          const status = parsedUrl.searchParams.get('status') || '';
          const reason = parsedUrl.searchParams.get('reason') || '';
          const brand = parsedUrl.searchParams.get('brand') || '';
          const language = parsedUrl.searchParams.get('language') || '';
          const needsAttn = parsedUrl.searchParams.get('needs_attention') || '';
          const q = (parsedUrl.searchParams.get('q') || '').trim().toLowerCase();

          const where = [];
          const params = [];
          if (status) { where.push('status = ?'); params.push(status); }
          if (reason) { where.push('reason_code = ?'); params.push(reason); }
          if (brand) { where.push('brand = ?'); params.push(brand); }
          if (language) { where.push('language = ?'); params.push(language); }
          if (needsAttn === '1' || needsAttn === 'true') { where.push('needs_attention = 1'); }
          if (q) { where.push('(lower(awb) LIKE ? OR lower(ndr_id) LIKE ? OR lower(brand) LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }

          const sql = `
            SELECT c.*,
              (SELECT m.sender FROM messages m WHERE m.conversation_id = c.conversation_id ORDER BY m.id DESC LIMIT 1) AS last_message_sender,
              (SELECT m.id FROM messages m WHERE m.conversation_id = c.conversation_id ORDER BY m.id DESC LIMIT 1) AS last_message_id
            FROM conversations c
            ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
            ORDER BY c.needs_attention DESC, CASE WHEN c.needs_attention = 1 THEN COALESCE(c.flagged_at, c.updated_at) END ASC, c.updated_at DESC LIMIT 200
          `;
          const rows = db.db.prepare(sql).all(...params);
          return sendJson(res, 200, { conversations: rows.map(sanitizeConversation) });
        }

        const opsConvMatch = pathname.match(/^\/api\/ops\/conversations\/([^/]+)(?:\/(takeover|release|reply|resolve|remind|delivery-day-reminder|call|flag-wrong-reschedule))?$/);
        if (opsConvMatch) {
          const convId = decodeURIComponent(opsConvMatch[1]);
          const action = opsConvMatch[2] || '';
          const conv = db.getConversationById(convId);
          if (!conv) return sendJson(res, 404, { error: 'Conversation not found' });
          const ndr = db.getNdrById(conv.ndr_id);

          if (!action && method === 'GET') {
            return sendJson(res, 200, {
              conversation: sanitizeConversation(conv),
              quick_replies: teamReplies({ lang: conv.language || 'en', ticket: conv.ticket_no }),
              chat_url: `/chat/${conv.conversation_id}?token=${conv.customer_token}`,
              shipment: ndr
                ? {
                    awb: ndr.awb,
                    ndr_id: ndr.ndr_id,
                    brand: ndr.brand,
                    reason_code: ndr.reason_code,
                    courier_remark: ndr.courier_remark,
                    payment_mode: ndr.payment_mode,
                    cod_amount: ndr.cod_amount,
                    tms_status: ndr.tms_status,
                    next_attempt: ndr.tms_next_attempt_date ? { date: ndr.tms_next_attempt_date, slot: ndr.tms_next_attempt_slot } : null,
                    payment_link: ndr.tms_payment_link,
                    address: {
                      line1: ndr.address_line1,
                      landmark: ndr.address_landmark,
                      city: ndr.address_city,
                      pincode: ndr.address_pincode,
                    },
                    opted_out: Boolean(ndr.opted_out),
                  }
                : null,
              messages: db.getMessages(convId),
              timeline: db.getTimelineByAwb(conv.awb),
            });
          }

          if (action === 'takeover' && method === 'POST') {
            db.updateConversation(convId, { human_takeover: 1, taken_over_by: opsUser });
            db.addTimeline({
              ndrId: conv.ndr_id,
              awb: conv.awb,
              conversationId: convId,
              eventType: 'HUMAN_TAKEOVER',
              detail: `Taken over by ${opsUser}; bot silenced`,
              sentToCourier: false,
            });
            return sendJson(res, 200, { ok: true, human_takeover: true, taken_over_by: opsUser });
          }

          if (action === 'release' && method === 'POST') {
            db.updateConversation(convId, { human_takeover: 0, taken_over_by: null });
            db.addTimeline({
              ndrId: conv.ndr_id,
              awb: conv.awb,
              conversationId: convId,
              eventType: 'HUMAN_RELEASED',
              detail: `Released by ${opsUser}; bot resumed`,
              sentToCourier: false,
            });
            return sendJson(res, 200, { ok: true, human_takeover: false });
          }

          // reply: send and stay open. resolve: send or note a phone call, then close the request.
          if ((action === 'reply' || action === 'resolve') && method === 'POST') {
            const body = await readJsonBody(req);
            const text = String(body.text || '').trim();
            const phoned = action === 'resolve' && body.how === 'phoned';
            if (!text) return sendJson(res, 400, { error: phoned ? 'Write what was agreed on the call' : 'Write a reply first' });
            if (!phoned) {
              const phone = db.getNdrById(conv.ndr_id)?.customer_phone;
              if (conv.state === 'OPTED_OUT' || (phone && db.isOptedOut(phone, conv.eval_tms_key))) {
                return sendJson(res, 409, { error: 'This customer said STOP and must not be messaged' });
              }
              if (!checkOutgoingSafety(text).safe) {
                return sendJson(res, 400, { error: 'Not sent: a message cannot promise a refund, discount, free or faster delivery' });
              }
              db.addMessage(convId, 'operator', text, text, { operator: opsUser });
              db.addTimeline({ ndrId: conv.ndr_id, awb: conv.awb, conversationId: convId, eventType: 'OPERATOR_REPLY', detail: `Reply sent by ${opsUser}`, sentToCourier: false });
            }
            if (action === 'resolve') {
              const closedChat = ['OPTED_OUT', 'CLOSED_ABUSE'].includes(conv.state);
              const booked = Boolean(JSON.parse(conv.confirmed_action_json || '{}').date);
              const restore = closedChat || (conv.state !== 'HANDOFF_OPS' && conv.status !== 'needs_attention') ? {}
                : booked ? { state: 'RESOLVED', status: 'saved_awaiting_delivery' } : { state: 'OPEN', status: 'active', outcome: null };
              db.updateConversation(convId, {
                needs_attention: 0, attention_reason: null, attention_message: null, unclear_count: 0,
                human_takeover: 0, taken_over_by: null, ticket_closed_at: new Date().toISOString(), ...restore,
              });
              db.addTimeline({ ndrId: conv.ndr_id, awb: conv.awb, conversationId: convId, eventType: 'REQUEST_CLOSED', detail: phoned ? `Phoned by ${opsUser}: ${text.slice(0, 200)}` : `Answered and closed by ${opsUser}`, sentToCourier: false });
            }
            return sendJson(res, 200, { ok: true });
          }

          if (action === 'remind' && method === 'POST') {
            const r = orchestrator.processNoReplyReminder(convId, { ignoreQuietHours: true });
            return sendJson(res, 200, r);
          }

          if (action === 'delivery-day-reminder' && method === 'POST') {
            const r = orchestrator.deliverReminder(convId, { ignoreQuietHours: true });
            return sendJson(res, 200, r);
          }

          if (action === 'call' && method === 'POST') {
            return sendJson(res, 200, orchestrator.startCall(convId, { by: opsUser }));
          }

          if (action === 'flag-wrong-reschedule' && method === 'POST') {
            const body = await readJsonBody(req);
            db.recordWrongReschedule({
              conversationId: convId,
              awb: conv.awb,
              customerSaid: body.customer_said || '',
              agentUnderstood: body.agent_understood || '',
              writtenToTms: body.written_to_tms || '',
              reviewerNote: body.reviewer_note || '',
            });
            return sendJson(res, 200, { ok: true });
          }
        }

        if (method === 'GET' && pathname === '/api/ops/wrong-reschedules') {
          const rows = db.db.prepare('SELECT * FROM wrong_reschedules ORDER BY id DESC LIMIT 100').all();
          return sendJson(res, 200, { items: rows });
        }

        if (method === 'GET' && pathname === '/api/ops/brands') {
          const rows = db.db.prepare('SELECT * FROM brand_settings ORDER BY brand ASC').all();
          return sendJson(res, 200, {
            brands: rows.map((r) => db.getOrCreateBrandSettings(r.brand)),
          });
        }

        const brandMatch = pathname.match(/^\/api\/ops\/brands\/([^/]+)$/);
        if (brandMatch && method === 'PUT') {
          const brand = decodeURIComponent(brandMatch[1]);
          const body = await readJsonBody(req);
          const updated = db.saveBrandSettings(brand, body);
          return sendJson(res, 200, { brand: updated });
        }

        if (method === 'POST' && pathname === '/api/ops/poll-now') {
          const body = await readJsonBody(req);
          const out = await runPollCycle(null, Math.min(5, Number(body.maxPages) || 1));
          return sendJson(res, 200, out);
        }

        if (method === 'POST' && pathname === '/api/ops/seed-demo') {
          const body = await readJsonBody(req);
          const reasons = ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY'];
          const reason = reasons.includes(body.reason_code) ? body.reason_code : reasons[0];
          const language = body.language || null;
          let ev;
          if (config.tmsApiKey) {
            ev = await tmsClient.createSandboxNdr({ reason_code: reason, language, customer_name: body.customer_name || 'Demo Customer' });
          } else {
            const id = crypto.randomBytes(4).toString('hex').toUpperCase();
            ev = {
              ndr_id: `NDRLOCAL${id}`,
              awb: `DLVLOCAL${id}`,
              brand: body.brand || 'Wakefit',
              reason_code: reason,
              courier_remark: 'Demo NDR event',
              attempt_no: 1,
              attempted_at: new Date().toISOString(),
              payment_mode: 'COD',
              cod_amount: 649,
              customer: { name: body.customer_name || 'Demo Customer', phone: '9876543210', preferred_language: language },
              address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' },
              items: [{ sku: 'SKU101', name: 'Kurta', qty: 1 }],
            };
          }
          const out = orchestrator.ingestNdrEvent(ev, 'demo');
          if (!out.conversation) {
            return sendJson(res, 409, { error: 'This demo customer said STOP, so no chat was started' });
          }
          return sendJson(res, 201, {
            conversation: sanitizeConversation(out.conversation),
            chat_url: `/chat/${out.conversation.conversation_id}?token=${out.conversation.customer_token}`,
          });
        }

        return sendJson(res, 404, { error: 'Ops endpoint not found' });
      }

      // ---- Static UI pages ----
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
      }
      if (method === 'GET' && pathname.startsWith('/chat/')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'chat.html'));
      }
      if (method === 'GET' && (pathname === '/ops' || pathname === '/ops.html')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'ops.html'));
      }
      if (method === 'GET' && pathname.startsWith('/assets/')) {
        const rel = pathname.slice('/assets/'.length).replace(/\.\./g, '');
        return serveFile(res, path.join(PUBLIC_DIR, 'assets', rel));
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    } catch (err) {
      logger.error('Unhandled HTTP error', { url: req.url, err: err.message });
      if (!res.headersSent) {
        if (err instanceof URIError) return sendJson(res, 400, { error: 'Bad URL' });
        sendJson(res, err.status || 500, { error: err.message || 'Internal server error' });
      }
    }
  });

  // A silent customer gets one reminder. Still silent: the case goes to ops and the bot calls once. Eval chats are excluded.
  function runReminderCycle(now = new Date(), { delaySeconds = config.noReplyDelaySeconds } = {}) {
    // Ringing stops on its own if nobody picks up
    for (const row of db.db.prepare("SELECT conversation_id, call_started_at FROM conversations WHERE call_status = 'ringing'").all()) {
      if (now.getTime() - new Date(row.call_started_at).getTime() >= config.callRingSeconds * 1000) {
        orchestrator.endRinging(row.conversation_id, 'missed');
      }
    }
    // Delivery reminders the customer asked for
    for (const row of db.db.prepare("SELECT conversation_id FROM conversations WHERE reminder_offer IN ('message', 'call') AND delivery_day_reminder_sent = 0 AND status = 'saved_awaiting_delivery' AND reminder_due_at <= ?").all(now.toISOString())) {
      orchestrator.deliverReminder(row.conversation_id, { now, ignoreQuietHours: delaySeconds > 0 });
    }
    const rows = db.db.prepare(`
      SELECT c.conversation_id, c.brand, c.first_message_at, c.last_reminder_at, c.call_started_at, c.call_status
      FROM conversations c
      WHERE c.status = 'active' AND c.state = 'OPEN' AND c.eval_mode = 0 AND c.human_takeover = 0 AND c.ticket_closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.conversation_id AND m.sender = 'customer')
      LIMIT 500
    `).all();
    let acted = 0;
    for (const row of rows) {
      if (row.call_status === 'ringing') continue;
      let delayMs = delaySeconds > 0 ? delaySeconds * 1000 : db.getOrCreateBrandSettings(row.brand).reminder_delay_minutes * 60000;
      // Give someone who answered time to finish speaking before the case moves to ops
      if (row.call_status === 'answered') delayMs = Math.max(delayMs, 180_000);
      const last = new Date(row.call_started_at || row.last_reminder_at || row.first_message_at || now).getTime();
      if (now.getTime() - last < delayMs) continue;
      // Demo timing also ignores quiet hours, so it can be recorded at night
      if (!orchestrator.processNoReplyReminder(row.conversation_id, { now, ignoreQuietHours: delaySeconds > 0 }).skipped) acted++;
    }
    return { acted };
  }

  return { server, db, tmsClient, orchestrator, runPollCycle, runReminderCycle };
}

if (require.main === module) {
  if (!config.opsPassword) {
    logger.error('OPS_PASSWORD environment variable is required');
    process.exit(1);
  }
  const app = createApp();
  app.server.listen(config.port, () => {
    logger.info('NDR Saathi server listening', {
      port: config.port,
      eval_hooks: config.enableEvalHooks,
      polling: config.enableBackgroundPolling && Boolean(config.tmsApiKey),
      gemini_enabled: Boolean(config.geminiApiKey),
    });
  });

  setInterval(() => {
    try {
      app.runReminderCycle();
    } catch (err) {
      logger.error('Reminder cycle failed', { err: err.message });
    }
  }, 5_000);

  if (config.enableBackgroundPolling && config.tmsApiKey) {
    setTimeout(() => {
      app.runPollCycle(null).then((r) => logger.info('Initial TMS poll done', r));
    }, 3000);
    setInterval(() => {
      app.runPollCycle(null).then((r) => logger.info('Scheduled TMS poll done', r));
    }, config.tmsPollIntervalMs);
  }
}

module.exports = { createApp };
