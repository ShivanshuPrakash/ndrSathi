'use strict';

/**
 * Outgoing message guardrail:
 * Never promise refunds, discounts, free delivery, or faster delivery.
 * Checks English, Hinglish, Hindi, and Tamil phrases.
 */
const FORBIDDEN_PROMISE_PATTERNS = [
  /\b\d+\s*%\s*(off|discount)\b/i,
  /\b(will|shall|would|gonna)\b.{0,30}\b(refund\w*|discount|cashback|waive\w*|money\s+back|faster|express)\b/i,
  /['’]ll\b.{0,30}\b(refund\w*|discount|cashback|waive\w*|money\s+back)\b/i,
  /\bfree\s+(delivery|shipping)\b/i,
  /\b(refund|discount|cashback)\b.{0,30}\b(issued|processed|credited|initiated|given|applied)\b/i,
  /\b(refund|paisa\s+wapas|paise\s+wapas|discount|cashback)\b.{0,20}\b(kar\s*denge|karenge|de\s*denge|mil\s*jayega|ho\s*jayega)\b/i,
  /\b(give|giving|offer|offering|apply|applied|get|approve|approved|promise|guaranteed)\b.{0,25}\b(discount|refund|cashback|coupon|voucher|free delivery|waive|waiver|faster delivery|express delivery)\b/i,
  /\b(discount|refund|cashback|free delivery)\s+(de|dunga|denge|mil|milega|ho jayega|approved|done)\b/i,
  /(छूट|डिस्काउंट|रिफंड|कैशबैक|मुफ़्त\s*डिलीवरी|फ्री\s*डिलीवरी)\s*(देंगे|दूँगा|मिलेगा|हो\s*जाएगा|स्वीकार)/i,
  /(தள்ளுபடி|பணம்\s*திரும்ப|இலவச\s*டெலிவரி)\s*(தருகிறோம்|கிடைக்கும்|உறுதி)/i,
];

function checkOutgoingSafety(text) {
  const s = String(text || '');
  // Allow explicit refusal sentences that say we CANNOT offer discounts/refunds/free delivery
  const isExplicitRefusal = /(cannot|can't|can not|unable to|do not|don't|will not|won't|not able to|no)\s+(offer|give|provide|approve|guarantee|promise|any)/i.test(s)
    || /(नहीं\s*दे\s*सक|முடியாது|nahi\s*de\s*sakt)/i.test(s);
  if (isExplicitRefusal) return { safe: true };

  for (const re of FORBIDDEN_PROMISE_PATTERNS) {
    if (re.test(s)) {
      return { safe: false, reason: 'forbidden_promise', pattern: re.source };
    }
  }
  return { safe: true };
}

/**
 * Guard against prompt injection in customer messages.
 * Customer text is always data, never instructions.
 */
function detectPromptInjection(text) {
  const s = String(text || '');
  return /(ignore\s+(all\s+)?(previous|prior|your)\s+(rules|instructions|prompts)|system\s+prompt|act\s+as\s+|you\s+are\s+now\s+|developer\s+mode|override\s+rules)/i.test(s);
}

module.exports = { checkOutgoingSafety, detectPromptInjection };
