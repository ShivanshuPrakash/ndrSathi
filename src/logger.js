'use strict';

// Masks secrets, API keys, phones, emails, and known PII before emitting any log line.
const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._\-]+/gi,
  /(api[_-]?key["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-]+/gi,
  /(tms_api_key["']?\s*[:=]\s*["']?)[A-Za-z0-9._\-]+/gi,
  /(AIza[0-9A-Za-z_\-]{20,})/g,
];

const PHONE_REGEX = /(?:\+?91[\s\-]?)?[6-9]\d{9}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

function sanitizeString(input) {
  let out = String(input);
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, p1) => (p1 && m.startsWith(p1) ? `${p1}[REDACTED]` : '[REDACTED_KEY]'));
  }
  out = out.replace(PHONE_REGEX, '[PHONE]');
  out = out.replace(EMAIL_REGEX, '[EMAIL]');
  return out;
}

function sanitizeValue(value, depth = 0) {
  if (depth > 5) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return { name: value.name, message: sanitizeString(value.message) };
  }
  if (Array.isArray(value)) return value.map((v) => sanitizeValue(v, depth + 1));
  if (typeof value === 'object') {
    const clean = {};
    for (const [k, v] of Object.entries(value)) {
      const lk = k.toLowerCase();
      if (['authorization', 'api_key', 'tms_api_key', 'password', 'token', 'secret'].includes(lk)) {
        clean[k] = '[REDACTED]';
      } else if (['phone', 'mobile', 'customer_phone'].includes(lk)) {
        clean[k] = '[PHONE]';
      } else if (['name', 'customer_name', 'address', 'line1', 'landmark'].includes(lk)) {
        clean[k] = '[PII_REDACTED]';
      } else {
        clean[k] = sanitizeValue(v, depth + 1);
      }
    }
    return clean;
  }
  return String(value);
}

function log(level, message, meta) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg: sanitizeString(message),
  };
  if (meta !== undefined) {
    entry.meta = sanitizeValue(meta);
  }
  const line = JSON.stringify(entry);
  if (level === 'error') {
    process.stderr.write(line + '\n');
  } else {
    process.stdout.write(line + '\n');
  }
}

module.exports = {
  info: (msg, meta) => log('info', msg, meta),
  warn: (msg, meta) => log('warn', msg, meta),
  error: (msg, meta) => log('error', msg, meta),
  sanitizeString,
  sanitizeValue,
};
