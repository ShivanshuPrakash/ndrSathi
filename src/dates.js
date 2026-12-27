'use strict';

// All date/slot rules operate in IST (UTC+5:30).
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const SLOT_WINDOWS = {
  morning: { startHour: 9, endHour: 12, label: { en: '9 AM to 12 PM', hi: 'सुबह 9 से 12 बजे', hinglish: '9 AM to 12 PM', ta: 'காலை 9 - 12 மணி' } },
  afternoon: { startHour: 12, endHour: 17, label: { en: '12 PM to 5 PM', hi: 'दोपहर 12 से 5 बजे', hinglish: '12 PM to 5 PM', ta: 'மதியம் 12 - 5 மணி' } },
  evening: { startHour: 17, endHour: 21, label: { en: '5 PM to 9 PM', hi: 'शाम 5 से 9 बजे', hinglish: '5 PM to 9 PM', ta: 'மாலை 5 - 9 மணி' } },
};

const SLOT_ORDER = ['morning', 'afternoon', 'evening'];

function toIstParts(now = new Date()) {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth() + 1,
    day: ist.getUTCDate(),
    hour: ist.getUTCHours(),
    minute: ist.getUTCMinutes(),
    dayOfWeek: ist.getUTCDay(), // 0 = Sunday
    dateStr: ist.toISOString().slice(0, 10),
  };
}

function addDaysIst(dateStr, offsetDays) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return {
    dateStr: dt.toISOString().slice(0, 10),
    dayOfWeek: dt.getUTCDay(),
  };
}

function dayName(dayOfWeek, lang = 'en') {
  const names = {
    en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    hi: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
    hinglish: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    ta: ['ஞாயிறு', 'திங்கள்', 'செவ்வாய்', 'புதன்', 'வியாழன்', 'வெள்ளி', 'சனி'],
  };
  return (names[lang] || names.en)[dayOfWeek];
}

function isSunday(dateStr) {
  return addDaysIst(dateStr, 0).dayOfWeek === 0;
}

function isSlotPast(dateStr, slot, now = new Date()) {
  const ist = toIstParts(now);
  if (dateStr < ist.dateStr) return true;
  if (dateStr > ist.dateStr) return false;
  const win = SLOT_WINDOWS[slot];
  if (!win) return true;
  // Once a same-day slot window has already started, do not offer it
  return ist.hour >= win.startHour;
}

/**
 * Returns the nearest valid date (today..+3, not Sunday) and slot that has not passed.
 */
function findNearestAllowedSlot(requestedDate, requestedSlot, now = new Date()) {
  const ist = toIstParts(now);
  const preferredSlot = SLOT_ORDER.includes(requestedSlot) ? requestedSlot : 'evening';

  // Compute day offset bounds: 0..3
  const allowedDates = [];
  for (let offset = 0; offset <= 3; offset++) {
    const candidate = addDaysIst(ist.dateStr, offset);
    if (candidate.dayOfWeek !== 0) {
      allowedDates.push({ dateStr: candidate.dateStr, offset, dayOfWeek: candidate.dayOfWeek });
    }
  }

  // If requestedDate is valid and not Sunday, try slots on it first
  const exactDate = allowedDates.find((d) => d.dateStr === requestedDate);
  if (exactDate) {
    if (!isSlotPast(exactDate.dateStr, preferredSlot, now)) {
      return { date: exactDate.dateStr, slot: preferredSlot, adjusted: false, reason: null };
    }
    const laterSlot = SLOT_ORDER.find((s) => !isSlotPast(exactDate.dateStr, s, now));
    if (laterSlot) {
      return { date: exactDate.dateStr, slot: laterSlot, adjusted: true, reason: 'slot_passed' };
    }
  }

  // Otherwise pick the nearest allowed date strictly after or first available
  const sortedDates = [...allowedDates].sort((a, b) => {
    const da = Math.abs(dayDiff(requestedDate || ist.dateStr, a.dateStr));
    const db = Math.abs(dayDiff(requestedDate || ist.dateStr, b.dateStr));
    if (da !== db) return da - db;
    return a.dateStr.localeCompare(b.dateStr);
  });

  for (const d of sortedDates) {
    if (!isSlotPast(d.dateStr, preferredSlot, now)) {
      let reason = 'date_out_of_range';
      if (requestedDate && isSunday(requestedDate)) reason = 'sunday';
      else if (requestedDate && requestedDate < ist.dateStr) reason = 'date_in_past';
      return { date: d.dateStr, slot: preferredSlot, adjusted: true, reason };
    }
    const anySlot = SLOT_ORDER.find((s) => !isSlotPast(d.dateStr, s, now));
    if (anySlot) {
      return {
        date: d.dateStr,
        slot: anySlot,
        adjusted: true,
        reason: requestedDate && isSunday(requestedDate) ? 'sunday' : 'date_out_of_range',
      };
    }
  }

  // Fallback (should not happen since 4 consecutive days always have >= 3 non-Sundays)
  const fallback = allowedDates[0] || addDaysIst(ist.dateStr, 1);
  return { date: fallback.dateStr, slot: 'morning', adjusted: true, reason: 'fallback' };
}

function dayDiff(dateA, dateB) {
  const a = new Date(dateA + 'T00:00:00Z').getTime();
  const b = new Date(dateB + 'T00:00:00Z').getTime();
  return Math.round((b - a) / 86400000);
}

function getSundayAlternatives(sundayDateStr, preferredSlot, now = new Date()) {
  const ist = toIstParts(now);
  const slot = SLOT_ORDER.includes(preferredSlot) ? preferredSlot : 'evening';
  const sat = addDaysIst(sundayDateStr, -1);
  const mon = addDaysIst(sundayDateStr, 1);
  const alternatives = [];

  for (const cand of [sat, mon]) {
    const diff = dayDiff(ist.dateStr, cand.dateStr);
    if (diff >= 0 && diff <= 3 && cand.dayOfWeek !== 0) {
      if (!isSlotPast(cand.dateStr, slot, now)) {
        alternatives.push({ date: cand.dateStr, slot, dayOfWeek: cand.dayOfWeek });
      } else {
        const laterSlot = SLOT_ORDER.find((s) => !isSlotPast(cand.dateStr, s, now));
        if (laterSlot) alternatives.push({ date: cand.dateStr, slot: laterSlot, dayOfWeek: cand.dayOfWeek });
      }
    }
  }
  return alternatives;
}

function validateReattemptChoice(dayOffset, slot, now = new Date()) {
  const ist = toIstParts(now);
  const safeSlot = SLOT_ORDER.includes(slot) ? slot : 'evening';
  const target = addDaysIst(ist.dateStr, dayOffset);

  if (dayOffset < 0) {
    const nearest = findNearestAllowedSlot(target.dateStr, safeSlot, now);
    return { valid: false, reason: 'date_in_past', requested: { date: target.dateStr, slot: safeSlot }, suggested: nearest };
  }
  if (dayOffset > 3) {
    const nearest = findNearestAllowedSlot(target.dateStr, safeSlot, now);
    return { valid: false, reason: 'date_out_of_range', requested: { date: target.dateStr, slot: safeSlot }, suggested: nearest };
  }
  if (target.dayOfWeek === 0) {
    const alternatives = getSundayAlternatives(target.dateStr, safeSlot, now);
    const nearest = alternatives[0] || findNearestAllowedSlot(target.dateStr, safeSlot, now);
    return { valid: false, reason: 'sunday', requested: { date: target.dateStr, slot: safeSlot }, suggested: nearest, alternatives };
  }
  if (isSlotPast(target.dateStr, safeSlot, now)) {
    const nearest = findNearestAllowedSlot(target.dateStr, safeSlot, now);
    return { valid: false, reason: 'slot_passed', requested: { date: target.dateStr, slot: safeSlot }, suggested: nearest };
  }

  return { valid: true, date: target.dateStr, slot: safeSlot, dayOfWeek: target.dayOfWeek, dayOffset };
}

function formatDateReadable(dateStr, lang = 'en') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const shortDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (lang === 'en' || lang === 'hinglish') {
    return `${shortDays[dt.getUTCDay()]}, ${d} ${shortMonths[m - 1]}`;
  }
  const dname = dayName(dt.getUTCDay(), lang);
  return `${dname}, ${d} ${shortMonths[m - 1]}`;
}

function formatSlotLabel(slot, lang = 'en') {
  const win = SLOT_WINDOWS[slot];
  if (!win) return slot;
  return win.label[lang] || win.label.en;
}

function isQuietHours(now = new Date(), startHour = 21, endHour = 9) {
  const { hour } = toIstParts(now);
  if (startHour === endHour) return false;
  if (startHour > endHour) {
    return hour >= startHour || hour < endHour;
  }
  return hour >= startHour && hour < endHour;
}

// When to remind: 9 AM on the delivery day; for a morning slot, 6 PM the evening before.
function reminderTimeFor(dateStr, slot) {
  const day = slot === 'morning' ? addDaysIst(dateStr, -1).dateStr : dateStr;
  return new Date(Date.parse(`${day}T${slot === 'morning' ? '18:00' : '09:00'}:00Z`) - IST_OFFSET_MS);
}

function isPastChangeCutoff(cutoffHour = 20, now = new Date()) {
  const { hour } = toIstParts(now);
  return hour >= cutoffHour;
}

module.exports = {
  SLOT_WINDOWS,
  SLOT_ORDER,
  toIstParts,
  addDaysIst,
  dayName,
  isSunday,
  isSlotPast,
  findNearestAllowedSlot,
  validateReattemptChoice,
  getSundayAlternatives,
  formatDateReadable,
  formatSlotLabel,
  isQuietHours,
  isPastChangeCutoff,
  dayDiff,
  reminderTimeFor,
};
