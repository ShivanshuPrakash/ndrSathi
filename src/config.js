'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(process.cwd(), '.env'));

function boolEnv(name, fallback = false) {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function intEnv(name, fallback) {
  const v = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(v) ? v : fallback;
}

function floatEnv(name, fallback) {
  const v = Number.parseFloat(process.env[name] || '');
  return Number.isFinite(v) ? v : fallback;
}

const config = {
  port: intEnv('PORT', 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  dbPath: process.env.DB_PATH || path.join(process.cwd(), 'data', 'ndr_saathi.db'),
  tmsBaseUrl: (process.env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/+$/, ''),
  tmsApiKey: process.env.TMS_API_KEY || '',
  tmsPollIntervalMs: intEnv('TMS_POLL_INTERVAL_MS', 60000),
  tmsRateLimitPerMin: intEnv('TMS_RATE_LIMIT_PER_MIN', 30),
  enableBackgroundPolling: boolEnv('ENABLE_BACKGROUND_POLLING', true),
  webhookSecret: process.env.WEBHOOK_SECRET || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  // gemini-2.0 models are retired; an old .env value must not silently disable the fallback.
  geminiModel: !process.env.GEMINI_MODEL || process.env.GEMINI_MODEL.startsWith('gemini-2.0') ? 'gemini-3.8-flash' : process.env.GEMINI_MODEL,
  geminiTtsModel: process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts',
  geminiTtsVoice: process.env.GEMINI_TTS_VOICE || 'Kore',
  tmsPollMaxPages: intEnv('TMS_POLL_MAX_PAGES', 40),
  opsUsername: process.env.OPS_USERNAME || 'admin',
  opsPassword: process.env.OPS_PASSWORD || '',
  opsSessionSecret: process.env.OPS_SESSION_SECRET || require('node:crypto').randomBytes(32).toString('hex'),
  enableEvalHooks: boolEnv('ENABLE_EVAL_HOOKS', false),
  // For demos and video recording: seconds of silence before each follow-up step. 0 = use brand settings.
  noReplyDelaySeconds: intEnv('NO_REPLY_DELAY_SECONDS', 0),
  callRingSeconds: intEnv('CALL_RING_SECONDS', 60),
  // A flagged chat waiting longer than this is shown as overdue
  replyTargetMinutes: intEnv('REPLY_TARGET_MINUTES', 30),
  quietHoursStart: intEnv('QUIET_HOURS_START', 21),
  quietHoursEnd: intEnv('QUIET_HOURS_END', 9),
  costPerChatInr: floatEnv('COST_PER_CHAT_INR', 1.5),
  costPerReminderInr: floatEnv('COST_PER_REMINDER_INR', 0.5),
  costPerVoiceCallInr: floatEnv('COST_PER_VOICE_CALL_INR', 3.0),
};

module.exports = { config, loadEnvFile };
