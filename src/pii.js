'use strict';

/**
 * PII masking BEFORE any LLM call and before logging.
 * Real values stay only in SQLite.
 * Address extraction happens locally via deterministic regexes (never sent to LLM).
 */

const PHONE_REGEX = /(?:\+?91[\s\-]?)?\b[6-9]\d{4}[\s\-]?\d{5}\b/g;
const EMAIL_REGEX = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
const PINCODE_REGEX = /\b[1-9]\d{4,6}\b/g;

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function maskPii(text, ctx = {}) {
  let out = String(text || '');

  // Replace known customer phone/name/address first if provided
  if (ctx.phone) {
    const digits = String(ctx.phone).replace(/\D/g, '');
    if (digits.length >= 10) {
      out = out.replace(new RegExp(escapeRegex(digits.slice(-10)), 'g'), '[PHONE]');
    }
  }
  if (ctx.name && ctx.name.trim().length >= 3) {
    out = out.replace(new RegExp(escapeRegex(ctx.name.trim()), 'gi'), '[NAME]');
    for (const part of ctx.name.trim().split(/\s+/)) {
      if (part.length >= 3) {
        out = out.replace(new RegExp(`\\b${escapeRegex(part)}\\b`, 'gi'), '[NAME]');
      }
    }
  }
  if (ctx.addressLine1 && ctx.addressLine1.trim().length >= 5) {
    out = out.replace(new RegExp(escapeRegex(ctx.addressLine1.trim()), 'gi'), '[ADDRESS]');
  }

  // Generic PII patterns
  out = out.replace(PHONE_REGEX, '[PHONE]');
  out = out.replace(EMAIL_REGEX, '[EMAIL]');

  // Legal: no addresses in third-party AI logs. Partial regex masking misses Indian address styles,
  // so an address-like message is withheld entirely (addresses are parsed locally anyway).
  if (/\b[1-9]\d{5}\b|\b(flat|house|plot|apartments?|sector|nagar|colony|road|lane|street|gali|marg|vihar|puram|layout|residency|heights|towers?|enclave|society|phase|villa|complex|chowk|near|opposite|behind|ke paas)\b|घर|फ्लैट|मकान|गली|नगर|रोड|मार्ग|के पास|வீடு|தெரு|நகர்|சாலை|அருகில்|எதிரில்/i.test(out)) {
    return '[ADDRESS_MESSAGE]';
  }

  // If text looks like it contains a house/flat/plot address snippet, redact it before LLM calls
  if (/(flat|house|h\.?\s*no|plot|apt|apartment|sector|cross|nagar|colony|road|lane|street|building|floor|block)/i.test(out)) {
    out = out.replace(/\b(flat|house|h\.?\s*no|plot|b-\d+|d-\d+|no\.?\s*\d+)[^.\n;]{4,80}/gi, '[ADDRESS]');
  }

  return out;
}

// A city counts only where a city is written: before a comma, the pincode or the end ("Delhi Road" is a street)
const CITY = /(?:^|[,\s])(new delhi|delhi|mumbai|pune|bengaluru|bangalore|chennai|hyderabad|kolkata|ahmedabad|surat|jaipur|lucknow|kanpur|nagpur|indore|bhopal|patna|gurugram|gurgaon|noida|ghaziabad|faridabad|chandigarh|coimbatore|kochi|thane|nashik|vadodara|agra|varanasi|meerut|दिल्ली|मुंबई|पुणे|சென்னை)(?=\s*(?:$|[,.।\-]|\d{6}))/i;

// True when the text names a house or street, not only a pincode
const hasStreet = (line) => {
  // "sorry, it is" is politeness around a pincode, not an address
  const rest = String(line || '').replace(/\b(sorry|oh|ok|okay|yes|no|please|pls|sir|madam|bhai|ji|actually|use|this|one|wala|galti|maaf)\b/gi, '');
  return /\d|flat|house|plot|apt|apartment|sector|cross|nagar|colony|road|lane|street|floor|block|villa|society|gali|marg|घर|फ्लैट|मकान|गली|नगर|रोड|வீடு|நகர்|சாலை|தெரு/i.test(rest)
    || /\p{L}{3,}[^,]*,\s*[^,]*\p{L}{3,}/u.test(rest);
};

/**
 * Local deterministic address extractor — never calls an LLM.
 * Extracts { line1, landmark, pincode, city? } from English, Hinglish, Hindi, Tamil text.
 */
function extractAddressLocally(rawText, defaultCity = '') {
  const text = String(rawText || '').trim();
  if (!text) return null;

  // Find pincode (explicitly labeled first, else any 5-7 digit numeric candidate so TMS rejects invalid 5-digit pins!)
  let pincode = null;
  const labeledPin = text.match(/(?:pincode|pin\s*code|pin|पिन\s*कोड|पिन|பின்\s*கோடு|பின்)\s*[:\-]?\s*(\d{4,7})/i);
  if (labeledPin) {
    pincode = labeledPin[1];
  } else {
    const barePin = text.match(/\b(\d{5,6})\b/);
    if (barePin) pincode = barePin[1];
  }

  // Extract landmark in English / Hinglish / Hindi / Tamil
  let landmark = '';
  const lmPatterns = [
    /(?:landmark|near|opp(?:osite)?|behind|next to|beside)\s*[:\-]?\s*([^,.\n]+?)(?=,|\s+(?:pin|pincode|पिन|பின்)\b|$)/i,
    /([^,.\n]+?)\s+(?:ke\s+paas|ke\s+samne|ke\s+piche|के\s+पास|के\s+सामने|के\s+पीछे|அருகில்|எதிரில்)/i,
    /(?:அடையாளம்|குறியீடு)\s*[:\-]?\s*([^,.\n]+?)(?=,|\s+(?:pin|pincode|பின்)\b|$)/i,
  ];
  for (const re of lmPatterns) {
    const m = text.match(re);
    if (m && m[1]) {
      landmark = m[1]
        .replace(/^(?:it is|address is|new address is|is)\s+/i, '')
        .trim();
      break;
    }
  }

  // Extract house/flat/street line1 by stripping prefix, landmark clause, and pincode clause
  let cleaned = text
    // Strip common lead-ins
    .replace(/^(?:the\s+address\s+is\s+wrong\.?\s*it\s+is|address\s+(?:is\s+wrong|galat\s+hai|badal\s+do|update)\.?|ghar\s+ka\s+number\s+missing\s+tha\.?|my\s+(?:new\s+)?address\s+is|correct\s+address\s*[:\-]?|new\s+address\s*[:\-]?|address\s*[:\-]?|पता\s+गलत\s+है[।.]?|नया\s+पता\s*[:\-]?|முகவரி\s+தவறு[।.]?|புதிய\s+முகவரி\s*[:\-]?)\s*/i, '')
    // Strip pincode tail
    .replace(/,?\s*(?:pincode|pin\s*code|pin|पिन\s*कोड|पिन|பின்\s*கோடு|பின்)\s*[:\-]?\s*\d{4,7}\s*[।.]?$/i, '')
    // Strip landmark clause
    .replace(/,?\s*(?:landmark|near|opp(?:osite)?|behind|next to|beside)\s*[:\-]?\s*[^,.\n]+/i, '')
    .replace(/,?\s*[^,.\n]+?\s+(?:ke\s+paas|ke\s+samne|ke\s+piche|के\s+पास|के\s+सामने|के\s+पीछे|அருகில்|எதிரில்)/i, '')
    .replace(/[,\s।.]+$/, '')
    .replace(/^[,\s]+/, '')
    .trim();

  // Also strip standalone trailing pincode if still present
  if (pincode) {
    cleaned = cleaned.replace(new RegExp(`[,\\s]*${escapeRegex(pincode)}\\s*$`), '').trim();
  }

  // "correct pincode is 400076" carries no street: keep the one on the order
  cleaned = cleaned.replace(/^(?:it'?s|it is)\s+/i, '');
  const filler = /\b(the|my|correct|right|new|actual|pin\s*code|pincode|pin|is|it'?s|it|should|be|sahi|hai|mera)\b|सही|पिन\s*कोड|पिनकोड|है|मेरा|சரியான|பின்கோடு|\d+|[\s,.:\-।]+/gi;
  if (!cleaned.replace(filler, '')) cleaned = '';

  const hasAddressHint =
    Boolean(pincode) ||
    Boolean(landmark) ||
    /(flat|house|h\.?\s*no|plot|apt|apartment|sector|cross|nagar|colony|road|lane|street|floor|block|b-\d+|घर|फ्लैट|मकान|नगर|வீடு|நகர்|சாலை|தெரு)/i.test(text);

  if (!hasAddressHint) return null;

  // A city the customer wrote replaces the one on the order
  const named = text.match(CITY);
  const city = named ? named[1].replace(/^\w/, (c) => c.toUpperCase()) : '';
  if (city) cleaned = cleaned.replace(new RegExp(`[,\\s]*${escapeRegex(named[1])}\\s*$`, 'i'), '').trim();

  return {
    line1: cleaned,
    landmark,
    pincode,
    city: city || defaultCity || '',
    namedCity: city,
  };
}

module.exports = { maskPii, extractAddressLocally, hasStreet, PINCODE_REGEX };
