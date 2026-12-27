'use strict';

// Buttons shown under the chat: only what makes sense at this step, in the chat's language.
// "text" is what gets sent, so it must be something the parser understands.
const { toIstParts, addDaysIst, dayName, formatSlotLabel, validateReattemptChoice } = require('./dates');

const WORDS = {
  en: { yes: ['Yes, confirm', 'Yes'], no: ['Change it', 'No'], online: ['Pay online', 'Pay online'], ret: ['Return the order', 'Cancel the order'], morning: 'morning', evening: 'evening' },
  hinglish: { yes: ['Haan, confirm', 'Haan'], no: ['Badalna hai', 'Nahi'], online: ['Online pay karein', 'Online pay karna hai'], ret: ['Order wapas karein', 'Nahi chahiye'], morning: 'subah', evening: 'shaam' },
  hi: { yes: ['हाँ, पक्का करें', 'हाँ'], no: ['बदलना है', 'नहीं'], online: ['ऑनलाइन भुगतान', 'ऑनलाइन भुगतान'], ret: ['ऑर्डर वापस करें', 'नहीं चाहिए'], morning: 'सुबह', evening: 'शाम' },
  ta: { yes: ['ஆம், உறுதி', 'ஆம்'], no: ['மாற்ற வேண்டும்', 'இல்லை'], online: ['ஆன்லைன் பேமெண்ட்', 'ஆன்லைன் பேமெண்ட்'], ret: ['திரும்ப அனுப்பு', 'வேண்டாம்'], morning: 'காலை', evening: 'மாலை' },
};

function dayButton(date, slot, lang) {
  const dow = addDaysIst(date, 0).dayOfWeek;
  const w = WORDS[lang];
  const slotWord = slot === 'afternoon' ? formatSlotLabel(slot, lang) : w[slot];
  const sendSlot = slot === 'afternoon' ? { en: 'afternoon', hinglish: 'dopahar', hi: 'दोपहर', ta: 'மதியம்' }[lang] : w[slot];
  return { label: `${dayName(dow, lang)} ${slotWord}`, text: `${dayName(dow, lang)} ${sendSlot}` };
}

const REMINDER = {
  en: [['Message me', 'message'], ['Call me', 'call'], ['No', 'no']],
  hinglish: [['Message karein', 'message'], ['Call karein', 'call'], ['Nahi', 'nahi']],
  hi: [['मैसेज करें', 'मैसेज'], ['कॉल करें', 'कॉल'], ['नहीं', 'नहीं']],
  ta: [['மெசேஜ்', 'மெசேஜ்'], ['கால்', 'கால்'], ['வேண்டாம்', 'வேண்டாம்']],
};

function suggestionsFor(conv, now = new Date()) {
  if (conv && conv.state === 'OPTED_OUT') return [];
  if (conv && conv.paused && !conv.human_takeover) return [{ label: '▶ PLAY', text: 'PLAY' }];
  if (conv && conv.state === 'RESOLVED' && conv.reminder_offer === 'asked' && !conv.human_takeover) {
    return (REMINDER[conv.language] || REMINDER.en).map(([label, text]) => ({ label, text }));
  }
  if (!conv || conv.human_takeover || ['OPTED_OUT', 'CLOSED_ABUSE', 'RESOLVED'].includes(conv.state)) return [];
  const lang = WORDS[conv.language] ? conv.language : 'en';
  const w = WORDS[lang];
  const btn = ([label, text]) => ({ label, text });
  const pending = conv.pending_action_json ? JSON.parse(conv.pending_action_json) : null;

  if (conv.state === 'AWAITING_CONFIRM' && pending) {
    if (pending.alternatives && pending.alternatives.length >= 2) {
      return pending.alternatives.map((a) => dayButton(a.date, a.slot, lang));
    }
    return [btn(w.yes), btn(w.no)];
  }
  if (conv.state === 'AWAITING_PINCODE' || conv.reason_code === 'ADDRESS_ISSUE') return [];

  const today = toIstParts(now).dateStr;
  const slots = [];
  for (let offset = 1; offset <= 3 && slots.length < 2; offset++) {
    const check = validateReattemptChoice(offset, 'evening', now);
    if (check.valid && check.date !== today) slots.push(dayButton(check.date, 'evening', lang));
  }
  if (conv.reason_code === 'COD_NOT_READY') return [btn(w.online), ...slots];
  if (conv.reason_code === 'CUSTOMER_REFUSED') return [...slots, btn(w.ret)];
  return slots;
}

module.exports = { suggestionsFor };
