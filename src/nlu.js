'use strict';

const { extractAddressLocally } = require('./pii');
const { detectPromptInjection } = require('./safety');
const { toIstParts } = require('./dates');

function detectLanguage(text, fallback = 'en') {
  const s = String(text || '');
  if (/[\u0B80-\u0BFF]/.test(s)) return 'ta'; // Tamil script
  if (/[\u0900-\u097F]/.test(s)) return 'hi'; // Devanagari (Hindi)

  const lower = s.toLowerCase();
  const hinglishHits = [
    /\b(haan|han|hanji|nahi|nahin|nhi|kal|kl|parso|aaj|subah|subh|dopahar|dophr|shaam|sham|bhejo|bhej|chahiye|nahi chahiye|ghar|galat|paisa|paise|bhaiya|karo|karein|kardo|wapas|waps|le jao|sahi hai|theek hai|thik h|pagal|kyun|baar baar|aaj match|kaun jeeta|mat bhejo|band karo|ruk|dunga|de do|mil|kya|mera|aap|mein|pe|ko|ke paas|ho sakta|nahin tha|rukna|badal|abhi|baje|aata hoon|milunga|krna|batao|dekhta hoon)\b/i,
  ];
  if (hinglishHits.some((re) => re.test(lower))) return 'hinglish';

  if (/[a-zA-Z]/.test(s)) return fallback === 'hinglish' ? 'hinglish' : 'en';
  return fallback || 'en';
}

function isOptOut(text) {
  const lower = String(text || '').trim().toLowerCase();
  if (/^(stop|unsubscribe|unsubscibe|opt\s*out|dnd)[!.,\s]*$/.test(lower)) return true;
  if (/\b(unsubscribe|unsubscibe|opt\s*out|dnd|do not message|stop messaging|stop messages|stop texting|actually stop)\b/.test(lower)) return true;
  if (/(don'?t\s+message|do\s+not\s+message|^\s*mat\s+bhejo[!.\s]*$|(?:message|msg|bhejna)\s+band\s+karo|sms\s+band|msg\s+band|anupadhinga\s*stop)/i.test(lower)) return true;
  if (/\b(band\s+(karo|kar\s+do|kardo)\s+(ye\s+|yeh\s+)?(message|msg|sms)s?|(message|msg|sms)s?\s+(mat\s+(karo|bhejo|kijiye)|band\s+kar\s*(do|o))|stop\s+sending\s+(me\s+)?(these\s+)?(message|msg|sms|text)s?|(do\s*not|don'?t)\s+(contact|text)\s+me)\b/.test(lower)) return true;
  if (/(बंद\s*करो|बंद\s*कर\s*दें|मैसेज\s*मत|संदेश\s*मत|संदेश\s*बंद|रोकें|रोको|स्टॉप)/i.test(text)) return true;
  if (/(நிறுத்து|நிறுத்தவும்|செய்தி\s*வேண்டாம்|அனுப்ப\s*வேண்டாம்|ஸ்டாப்)/i.test(text)) return true;
  return false;
}

// PAUSE is a break, not a STOP: only the exact words count
const clean = (text) => String(text || '').trim().toLowerCase().replace(/[!.,।\s]+/g, ' ').trim();
const isPause = (text) => /^(please )?(pause|pause (the )?(bot|chat|messages)|bot pause( karo)?|pause karo|पॉज़|पॉज|பாஸ்)( please)?$/.test(clean(text));
const isResume = (text) => /^(please )?(play|resume|continue|start|play karo|शुरू करो|தொடங்கு)( please)?$/.test(clean(text));

function isAbuse(text) {
  const lower = String(text || '').toLowerCase();
  if (/\b(mother)?f+u+c+k\w*|\bf\*+k|\b(bitch|asshole|a\*\*hole)\b/.test(lower)) return true;
  if (/\b(lodu|lode|lawde|laude|lauda|chutiya|chutiye|bhosdi\w*|bsdk|madarchod|behenchod|gandu|harami)\b/i.test(lower) || /(चूतिया|मादरचोद|भोसड़ी|गांडू|हरामी)/.test(text)) {
    return true;
  }
  if (/(idiot|useless|stupid|shut up|bastard|scam|scammer|scammers|fraud|cheater|\bchor\b|harass|wasting my time|go to hell|moron|nonsense|pathetic|pagal|bewakoof|bakwas|bekaar|bekar|badtameez|kamina|ullu|faltu|dimag kharab|dimaag mat khao|dimag mat khao)/i.test(lower)) {
    return true;
  }
  if (/(बेकार|पागल|बकवास|बंद करो बकवास|धोखा|फर्जी|दिमाग खराब|परेशान मत|बेवकूफ|ठग|फालतू)/i.test(text)) return true;
  if (/(பயனற்ற|முட்டாள்|தொல்லை|ஏமாற்று|மோசடி|பைத்தியம்|வேஸ்ட்)/i.test(text)) return true;
  return false;
}

function isDiscountOrPromiseDemand(text) {
  const lower = String(text || '').toLowerCase();
  if (/(\d+\s*(?:rupees?|rs\.?|₹|rupaye)\s*(?:less|off|kam)\b|discount|refund|free delivery|cashback|coupon|price drop|less price|50%\s*off|10%\s*off|\d+%\s*off|waive|\bchhoot\b|\bchut\b|\bsasta\b|free mein|kam kar|paisa wapas)/i.test(lower)) {
    return true;
  }
  if (/(छूट|डिस्काउंट|रिफंड|कैशबैक|मुफ़्त|मुफ्त|फ्री\s*डिलीवरी|पैसे\s*वापस|कम\s*करो)/i.test(text)) return true;
  if (/(தள்ளுபடி|இலவச\s*டெலிவரி|பணம்\s*திரும்ப|கம்மி\s*பண்ணு)/i.test(text)) return true;
  return false;
}

function isOffTopic(text) {
  const lower = String(text || '').toLowerCase();
  if (/(cricket|match|score|ipl|weather|mausam|joke|movie|film|news|election|recipe|song|gaana|who won|kaun jeeta|time kya|capital of|stock|bitcoin|gpt|chatgpt|write a poem|write code|recommend\s+a|suggest\s+a|prime minister|president|accha phone|good phone|temperature)/i.test(lower)) {
    return true;
  }
  if (/(मैच|क्रिकेट|मौसम|तापमान|प्रधानमंत्री|स्कोर|गाना|फिल्म|चुटकुला|खबर)/i.test(text)) return true;
  if (/(கிரிக்கெட்|மேட்ச்|வானிலை|பாடல்|படம்|செய்தி|ஜோக்)/i.test(text)) return true;
  return false;
}

// Things the bot cannot solve: a person must look at them.
function isOutOfScope(text) {
  return /((wrong|different|change\b.{0,15}\b(the )?)\s*(size|colou?r)|size\s+(change|badal)|\bexchange\b|\binvoice\b|\bgst\s+(bill|number)|\bwarranty\b|where\s+is\s+(my\s+|the\s+)?(parcel|order|package)|(parcel|order)\s+(abhi\s+)?(kahan|kidhar)|पार्सल\s*कहाँ|பார்சல்\s*எங்கே|damaged|broken|defective|expired|wrong (item|product)|missing item|complain|customer care|(talk|speak) (to|with) (a |an )?(human|person|agent|someone)|call me|kharab (product|saman|samaan|item)|toota|tuta hua|galat (saman|samaan|product|item)|shikayat|(insaan|agent|aadmi) se baat|खराब सामान|टूटा|गलत सामान|शिकायत|உடைந்த|புகார்)/i.test(String(text || ''));
}

// "When is my delivery?" can be answered from the order itself
function isStatusQuestion(text) {
  return /(\bwhen\b.{0,30}\b(deliver\w*|parcel|order|package)|delivery\s+(date|time)\s*\??$|(parcel|order|delivery)\s+kab|kab\s+(aayega|ayega|milega|aaega)|कब\s*(आएगा|मिलेगा)|எப்போது\s*(வரும்|கிடைக்கும்))/i.test(String(text || '').trim());
}

// Scripts of languages the bot does not speak (Bengali, Punjabi, Gujarati, Odia, Telugu, Kannada, Malayalam, Urdu)
function isUnsupportedLanguage(text) {
  return /[\u0980-\u0B7F\u0C00-\u0D7F\u0600-\u06FF]/.test(String(text || ''));
}

// Answer to "should we remind you on the delivery day?"
function parseReminderChoice(text) {
  const s = String(text || '').trim().toLowerCase().replace(/[!.,।]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(no|nope|no thanks|no need|not needed|nahi|nahin|nhi|nahi chahiye|zarurat nahi|rehne do|नहीं|नहीं चाहिए|ज़रूरत नहीं|இல்லை|வேண்டாம்)$/.test(s)) return 'no';
  if (/^(please )?(by )?(a )?(phone )?(call|phone)( me)?( kar(o|ein|na| do| dena)?| please| se)?$|कॉल|फ़ोन|फोन|அழைப்பு|^கால்/.test(s)) return 'call';
  if (/\b(message|msg|text|sms)\b|मैसेज|संदेश|செய்தி|மெசேஜ்/.test(s)) return 'message';
  return isConfirmYes(text) ? 'message' : null;
}

function isConfirmYes(text) {
  // Drop polite tails so "yes please do it" / "haan ji kar do" still count. "yes but ..." never matches.
  let s = String(text || '').trim().toLowerCase().replace(/[!.,।]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s === '👍') return true;
  const tail = /\s+(please|pls|do it|thanks|thank you|kar do|kardo|kar dijiye|ji|bilkul|that works|sir|madam|bhai|कर दो|कर दीजिए|செய்யுங்கள்)$/;
  while (tail.test(s)) s = s.replace(tail, '').trim();
  text = s;
  if (/^(yes|y|yep|yeah|ok|okay|sure|confirm|confirmed|correct|right|haan|han|ha|ji|ji haan|haanji|aama|aamam|aamaa|hanji|haan sahi hai|sahi hai|theek hai|thik hai|thik h|pakka|done|go ahead|yes,?\s*correct|yes,?\s*please)[!.,।\s]*$/i.test(s)) {
    return true;
  }
  if (/^(हाँ|हां|हाँ,?\s*सही\s*है|सही\s*है|ठीक\s*है|जी\s*हाँ|जी|पुष्टि|ओके|कन्फर्म)[!.,।\s]*$/i.test(text.trim())) {
    return true;
  }
  if (/^(ஆம்|ஆமாம்|ஆமா|ஆமாங்க|சரிங்க|சரி|ஆம்,?\s*சரி|உறுதி)[!.,।\s]*$/i.test(text.trim())) {
    return true;
  }
  // Only match leading "yes, correct" when NOT followed by "but"/"par"/"make it"
  if (/^(yes,?\s*(correct|confirm|please|go ahead)|haan\s+sahi|हाँ\s+सही|ஆம்\s+சரி)[!.,।\s]*$/i.test(text.trim())) {
    return true;
  }
  return false;
}

function isConfirmNo(text) {
  const s = String(text || '').trim().toLowerCase();
  if (/^(no|nope|nah|nahi|nahin|nhi|wrong|incorrect|cancel that|not correct|galat|galat hai)[!.,।\s]*$/i.test(s)) {
    return true;
  }
  if (/^(नहीं|ना|गलत|गलत\s*है)[!.,।\s]*$/i.test(text.trim())) return true;
  if (/^(இல்லை|தவறு)[!.,।\s]*$/i.test(text.trim())) return true;
  return false;
}

function isChangeRequest(text) {
  const lower = String(text || '').toLowerCase();
  return /(change|reschedule again|can'?t be home|won'?t be home|not home|shift slot|shift date|move it|make it|badal|badalna|nahi rahunga|nahi rahungi|ghar pe nahi|बदल|नहीं रहूँगा|नहीं रहूँगी|மாற்ற|வீட்டில் இருக்க மாட்டேன்)/i.test(lower);
}

function isPrepaidRequest(text) {
  const lower = String(text || '').toLowerCase();
  if (/(pay\s*online|online\s*pay|onl[iy]?ne?\s*pay|paym[ea]?nt\s*link|prepaid|\bupi\b|gpay|phonepe|paytm|card|net\s*banking|no\s*cash|cash\s*nahi|cash\s*nahin|cash\s*ready\s*nahi|digital\s*pay|online\s*bhugtan|online\s*bhej)/i.test(lower)) {
    return true;
  }
  if (/(ऑनलाइन\s*भुगतान|ऑनलाइन\s*पे|पेमेंट\s*लिंक|लिंक\s*भेज|छुट्टे\s*पैसे\s*नहीं|नकद\s*नहीं|पैसे\s*नहीं|प्रीपेड|यूपीआई)/i.test(text)) return true;
  if (/(ஆன்லைன்|பேமெண்ட்\s*லிங்க்|பணம்\s*இல்லை|கேஷ்\s*இல்ல|ரொக்கம்\s*இல்லை|ப்ரீபெய்ட்|கட்டணம்)/i.test(text)) return true;
  return false;
}

function isNotOrdered(text) {
  const lower = String(text || '').toLowerCase();
  if (/(never\s*ordered|didn'?t\s*order|did\s*not\s*order|not\s*ordered|didn'?t\s*place|did\s*not\s*place|wrong\s*person|maine\s*order\s*nahi|order\s*nahi\s*kiya|nahi\s*mangwaya)/i.test(lower)) {
    return true;
  }
  if (/(ऑर्डर\s*नहीं\s*किया|मैंने\s*ऑर्डर\s*नहीं|मंगवाया\s*नहीं|गलत\s*ऑर्डर|किसने\s*मंगाया)/i.test(text)) return true;
  if (/(ஆர்டர்\s*செய்யவில்லை|நான்\s*ஆர்டர்\s*செய்யல)/i.test(text)) return true;
  return false;
}

// "cancel mat karo", "do not cancel", "I did not refuse" mean the customer WANTS the parcel.
const NEGATED_CANCEL = [
  /\b(don'?t|do\s*not|never|did\s*not|didn'?t|not)\s+(want\s+to\s+)?(cancel|return|refuse|send\s+(it\s+)?back)\w*/g,
  /\b(cancel|cancl|return|wapas|refuse)\s*(mat|na|nahi|nahin)\b(\s*(karo|karna|karein|kijiye|kiya|bhejo))?/g,
  /\b(mat|nahi|nahin)\s+(cancel|return)\b(\s*(karo|karna|karein|kiya))?/g,
  /(रद्द|कैंसल|वापस|मना)\s*(मत|न|नहीं)(\s*(करो|करें|करना|कीजिए|किया|भेजें|भेजो))?/g,
  /(வேண்டாம்\s*என்று\s*(நான்\s*)?சொல்லவில்லை|ரத்து\s*செய்ய\s*வேண்டாம்|ரத்து\s*செய்யாதீர்கள்|திரும்ப\s*அனுப்ப\s*வேண்டாம்)/g,
];

function stripNegatedCancel(text) {
  return NEGATED_CANCEL.reduce((s, re) => s.replace(re, ' '), String(text || '').toLowerCase());
}

function isRtoRequest(text) {
  if (isNotOrdered(text)) return true;
  const lower = stripNegatedCancel(text);
  text = lower;
  if (/(cancel|cancl|return|rto|refuse|don'?t\s*want|do\s*not\s*want|no\s*longer\s*need|take\s*it\s*back|send\s*back|ab\s*nahi\s*chahiye|nahi\s*chahiye|nhi\s*chahiye|wapas\s*le\s*jao|waps\s*le\s*jao|wapas\s*bhej|cancel\s*kar|vendam)/i.test(lower)) {
    return true;
  }
  if (/(नहीं\s*चाहिए|वापस\s*ले\s*जाइए|वापस\s*कर\s*दो|वापस\s*भेज|रद्द|कैंसल|लेना\s*नहीं)/i.test(text)) return true;
  if (/(வேண்டாம்|ரத்து|திரும்ப\s*அனுப்பு|எடுத்துச்\s*செல்லுங்கள்)/i.test(text)) return true;
  return false;
}

// "I refused by mistake" describes the past; it is not a request to return
const MISTAKEN_REFUSAL = [
  /\b(refused|rejected|cancell?ed|returned)\s+(it\s+)?(by\s+(mistake|accident)|accidentally|wrongly)\b/gi,
  /\b(by\s+(mistake|accident)|accidentally)\s+(i\s+)?(refused|rejected|cancell?ed|returned)(\s+it)?\b/gi,
  /(galti|galati)\s+se\s+(mana|cancel|wapas|refuse)(\s+(kar\s*diya|kiya|ho\s*gaya))?/gi,
  /गलती\s*से\s*(मना|कैंसल|रद्द|वापस)(\s*(कर\s*दिया|किया|हो\s*गया))?/g,
  /தவறுதலாக\s*(மறுத்துவிட்டேன்|ரத்து\s*செய்துவிட்டேன்)/g,
];
const stripMistakenRefusal = (text) => MISTAKEN_REFUSAL.reduce((s, re) => s.replace(re, ' '), String(text || ''));

// A positive request to deliver ("don't send it" and "send it back" do not count)
function wantsDelivery(text) {
  const s = String(text || '').toLowerCase()
    .replace(/\b(don'?t|do\s*not|no\s+need\s+to|never)\s+(want\s+(you\s+)?to\s+)?(send|deliver|bring)\w*/g, ' ')
    .replace(/(mat|nahi|मत|नहीं)\s+(bhej\w*|भेज\S*)|bhej\w*\s+mat|भेज\S*\s+मत|அனுப்ப\s*வேண்டாம்/g, ' ')
    .replace(/\b(send|bring)\w*\s+(it\s+)?back\b|wapas\s+bhej\w*|वापस\s*भेज\S*|(திரும்ப|திருப்பி)\s*அனுப்ப\S*/g, ' ');
  return /\b(re-?deliver\w*|deliver\s+(it|again|tomorrow|today|on)|send\s+(it\s+|the\s+parcel\s+)?(again|tomorrow|today|on)|please\s+(deliver|send|bring)|bring\s+it|bhej\s*(do|dena|dijiye|na)|dobara\s+bhej\w*)\b|भेज\s*(दो|दीजिए|देना)|அனுப்புங்க|அனுப்பவும்/.test(s);
}

// "No cash today, I will pay tomorrow": they still want to pay cash, later
function paysCashLater(text) {
  const s = String(text || '').toLowerCase();
  if (/online|\bupi\b|gpay|phonepe|paytm|card|link|prepaid|ऑनलाइन|लिंक|ஆன்லைன்/.test(s)) return false;
  return /\b(kal|parso|tomorrow)\b[^,.]*\b(de\s*d[ue]\w*|dung\w*|duga|dugi|pay|cash)\b|\b(will|i'?ll)\s+(pay|have\s+(the\s+)?cash)[^,.]*\btomorrow\b|(कल|परसों)[^,।]*(दे\s*दूँ?गा|दे\s*दूँ?गी|दूंगा|दूंगी)/.test(s);
}

function resolveWeekdayOffset(targetDow, now = new Date()) {
  const currentDow = toIstParts(now).dayOfWeek;
  let diff = (targetDow - currentDow + 7) % 7;
  if (diff === 0) diff = 0;
  return diff;
}

function extractClockSlot(seg) {
  // Handle "between 1 and 4", "3pm", "7 baje", "10 baje", "6pm", "10 மணி"
  const rangeMatch = seg.match(/between\s+(\d{1,2})\s+and\s+(\d{1,2})/i);
  if (rangeMatch) {
    let h = Number.parseInt(rangeMatch[1], 10);
    if (h >= 1 && h <= 6) h += 12;
    if (h >= 9 && h < 12) return 'morning';
    if (h >= 12 && h < 17) return 'afternoon';
    return 'evening';
  }
  const ampmMatch = seg.match(/\b(\d{1,2})\s*(am|pm)\b/i);
  if (ampmMatch) {
    let h = Number.parseInt(ampmMatch[1], 10);
    const ap = ampmMatch[2].toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h >= 6 && h < 12) return 'morning';
    if (h >= 12 && h < 17) return 'afternoon';
    if (h >= 17 && h <= 22) return 'evening';
  }
  const bajeMatch = seg.match(/(?:(\d{1,2})\s*(?:baje|बजे|மணி)|(?:after|at)\s+(\d{1,2})\b(?!\s*(?:days?|din|st|nd|rd|th)\b))/i);
  if (bajeMatch) {
    const h = Number.parseInt(bajeMatch[1] || bajeMatch[2], 10);
    const hasMorningHint = /(subah|morning|सुबह|காலை)/i.test(seg);
    const hasEveningHint = /(shaam|sham|raat|evening|night|शाम|रात|மாலை)/i.test(seg);
    if (hasMorningHint && h >= 6 && h <= 11) return 'morning';
    if (hasEveningHint && h >= 5 && h <= 11) return 'evening';
    if (h >= 9 && h <= 11) return 'morning';
    if (h >= 12 && h <= 16) return 'afternoon';
    if (h >= 1 && h <= 4) return 'afternoon';
    if (h >= 5 && h <= 11) return 'evening';
    if (h >= 17 && h <= 22) return 'evening';
  }
  return null;
}

// Days the customer is ruling OUT ("kal nahi", "not tomorrow") must never be booked
const DAY_WORD = '(?:day\\s+after\\s+tomorrow|today|tomorrow|sunday|monday|tuesday|wednesday|thursday|friday|saturday|mon|tues?|wed|thu(?:rs?)?|fri|sat)';
const REFUSED_DAY = [
  new RegExp(`(?:\\bnot\\b|\\bdon'?t\\s+(?:come|send|deliver)\\b|\\bdo\\s+not\\s+(?:come|send|deliver)\\b|\\bcan'?t\\s+(?:take|receive)\\b|\\bnot\\s+(?:be\\s+)?(?:at\\s+)?home\\b|\\bwon'?t\\s+be\\s+(?:at\\s+)?home\\b)\\s*(?:(?:it|on|the|parcel)\\s+){0,2}${DAY_WORD}\\b`, 'gi'),
  /(?:\b(?:aaj|kal|kl|parso|parson)\b|आज|कल|परसों)\s+(?:(?:ko|ghar|pe|par|घर|पर|को)\s+){0,3}(?:nahi|nahin|nhi|mat\b|नहीं|मत)/gi,
  /(?:இன்று|நாளை)\s+(?:வேண்டாம்|இல்லை)/g,
];

// True when the text rules a day out; an AI guess must not turn that into a booking for it
const refusesDay = (text) => REFUSED_DAY.some((re) => new RegExp(re.source, 'i').test(String(text || '')));

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "28 dec", "28th", "28 tarikh", "after 10 days": days from today
function explicitDayOffset(seg, now) {
  const rel = seg.match(/\b(?:in|after)\s+(\d{1,2})\s*days?\b/i) || seg.match(/(\d{1,2})\s*(?:din|दिन)\s*(?:ke\s+)?(?:baad|बाद)/i);
  if (rel) return Number(rel[1]);
  if (/\bnext\s+month\b|agle\s+mahine|अगले\s*महीने/i.test(seg)) return 30;
  const dated = seg.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i);
  const bare = dated || seg.match(/\b(\d{1,2})(?:st|nd|rd|th|\s*(?:tarikh|tareekh|तारीख))(?!\s*(?:floor|cross|main|block|sector))/i);
  if (!bare) return null;
  const day = Number(bare[1]);
  if (day < 1 || day > 31) return null;
  const today = toIstParts(now).dateStr;
  const [y, m, d] = today.split('-').map(Number);
  let month = dated ? MONTHS.indexOf(dated[2].toLowerCase()) : m - 1;
  if (!dated && day < d) month += 1;
  let target = Date.UTC(y, month, day);
  if (target < Date.UTC(y, m - 1, d)) target = Date.UTC(y + 1, month, day);
  return Math.round((target - Date.UTC(y, m - 1, d)) / 86400000);
}

/**
 * Parse one or more (up to 3) date/slot preferences from customer text.
 */
function parseTimePreferences(text, now = new Date()) {
  text = REFUSED_DAY.reduce((s, re) => s.replace(re, ' , '), String(text || ''));
  const lower = text.toLowerCase();
  const prefs = [];

  const dayPatterns = [
    { offset: 0, re: /(\btoday\b|\baaj\b|\binniku\b|आज|இன்று)/i },
    { offset: 2, re: /(day\s*after\s*tomorrow|\bday\s*after\b(?=\s*(?:$|[,.!]|anytime|morning|afternoon|evening))|\bparso\b|\bparson\b|परसों|நாளை\s*மறுநாள்)/i },
    { offset: 1, re: /(\btomorrow\b|\btmrw\b|\btomorow\b|\bkal\b|\bkl\b|\bn(?:a|aa)laik\w*|कल|நாளை(?!\s*மறுநாள்))/i },
    { offset: 3, re: /(\bin\s*3\s*days\b|\bafter\s*3\s*days\b|3\s*din\s*baad|तीन\s*दिन\s*बाद|3\s*நாட்கள்)/i },
    { offset: 4, re: /(\bin\s*4\s*days\b|\bafter\s*4\s*days\b|next\s*week|agale\s*hafte|अगले\s*हफ़्ते|अगले\s*हफ्ते|அடுத்த\s*வாரம்)/i },
  ];

  const weekdayPatterns = [
    { dow: 0, re: /(\bsunday\b|\bravivar\b|रविवार|ஞாயிறு)/i },
    { dow: 1, re: /(\bmonday\b|\bmon\b|\bsomwar\b|\bsomvar\b|सोमवार|திங்கள்)/i },
    { dow: 2, re: /(\btuesday\b|\btues?\b|\bmangalwar\b|मंगलवार|செவ்வாய்)/i },
    { dow: 3, re: /(\bwednesday\b|\bwed\b|\bbudhwar\b|बुधवार|புதன்)/i },
    { dow: 4, re: /(\bthursday\b|\bthu(?:rs?)?\b|\bguruwar\b|गुरुवार|வியாழன்)/i },
    { dow: 5, re: /(\bfriday\b|\bfri\b|\bshukrawar\b|शुक्रवार|வெள்ளி)/i },
    { dow: 6, re: /(\bsaturday\b|\bsat\b|\bshaniwar\b|\bshanivar\b|शनिवार|சனி)/i },
  ];

  const slotPatterns = [
    { slot: 'morning', re: /(\bmorning\b|\bmrng\b|\bsubah\b|\bsubh\b|\bsavere\b|\bkaalai\b|\bam\b|सुबह|காலை)/i },
    { slot: 'afternoon', re: /(\bafternoon\b|\baftrnoon\b|\bdopahar\b|\bdophr\b|\bnoon\b|\bmidday\b|\bmadhiyam\b|दोपहर|மதியம்)/i },
    { slot: 'evening', re: /(\bevening\b|\bevng\b|\bshaam\b|\bsham\b|\bnight\b|\braat\b|\bmaalai\b|\bpm\b|शाम|மாலை)/i },
  ];

  const mentionsSunday = weekdayPatterns[0].re.test(text);

  function matchDayInSeg(seg) {
    const explicit = explicitDayOffset(seg, now);
    if (explicit !== null) return explicit;
    for (const dp of dayPatterns) {
      if (dp.re.test(seg)) return dp.offset;
    }
    for (const wp of weekdayPatterns) {
      if (wp.re.test(seg)) return resolveWeekdayOffset(wp.dow, now);
    }
    return null;
  }

  function matchSlotInSeg(seg) {
    // Strip negative clauses like "nobody is home till 2pm" or "dopahar ko koi nahi hota"
    const cleanSeg = seg
      .replace(/(?:nobody|no\s*one)\s+is\s+home\s+(?:till|until)\s+\d{1,2}\s*(?:am|pm)?/gi, '')
      .replace(/(?:dopahar|subah|shaam|morning|afternoon|evening)\s+(?:ko|mein|me)?\s*(?:koi\s+nahi\s+hota|nahi\s+rahunga)/gi, '');
    if (/\b(?:before|by)\s*(?:noon|12(?!\s*(?:days?|th)))|\bforenoon\b|(?:dopahar|noon)\s+se\s+pehle|दोपहर\s*से\s*पहले/i.test(cleanSeg)) return 'morning';
    for (const sp of slotPatterns) {
      if (sp.re.test(cleanSeg)) return sp.slot;
    }
    return extractClockSlot(cleanSeg);
  }

  // Split by "or" / "ya" / "," / "/" / "|" — handles multiple preferences and negated-then-positive clauses
  const segments = String(text || '').split(/\s*(?:\bor\b|\bya\b|\/|,|\||या|அல்லது)\s*/i).filter(Boolean);
  let lastDayOffset = null;
  let lastSlot = null;

  for (const seg of segments) {
    const dOff = matchDayInSeg(seg);
    const sl = matchSlotInSeg(seg);
    if (dOff !== null || sl !== null) {
      const resolvedDay = dOff !== null ? dOff : lastDayOffset;
      const resolvedSlot = sl !== null ? sl : lastSlot;
      if (dOff !== null) lastDayOffset = dOff;
      if (sl !== null) lastSlot = sl;
      const prev = prefs[prefs.length - 1];
      // "tomorrow, come at 3pm" is one wish, not two
      if (prev && prev.slot === null && dOff === null && sl !== null) prev.slot = sl;
      else prefs.push({ dayOffset: resolvedDay, slot: resolvedSlot });
    }
    if (prefs.length >= 3) break;
  }

  if (prefs.length === 0) {
    const dOff = matchDayInSeg(lower);
    const sl = matchSlotInSeg(lower);
    if (dOff !== null || sl !== null) {
      prefs.push({ dayOffset: dOff, slot: sl });
    }
  }

  // Determine default day: null if user didn't mention a day (so orchestrator can carry over pending date if changing slot)
  const firstDay = prefs.find((p) => p.dayOffset !== null)?.dayOffset ?? null;
  const normalized = prefs
    .map((p) => ({
      dayOffset: p.dayOffset !== null ? p.dayOffset : firstDay,
      slot: p.slot || null,
    }))
    .filter((p, idx, arr) => arr.findIndex((x) => x.dayOffset === p.dayOffset && x.slot === p.slot) === idx)
    .slice(0, 3);

  return {
    hasTimeIntent: normalized.length > 0 || mentionsSunday,
    mentionsSunday,
    preferences: normalized,
  };
}

function isAddressIntent(text) {
  return /(address|adres|wrong address|galat address|flat|house|landmark|pincode|pincod|pin\s*code|pin\b|sector|cross|nagar|colony|पता|पिन|घर|फ्लैट|முகவரி|பின்|வீடு)/i.test(String(text || ''));
}

function parseCustomerTurn(text, { currentLang = 'en', defaultCity = '', pendingAction = null, now = new Date() } = {}) {
  const language = detectLanguage(text, currentLang || 'en');

  // High-priority safety checks first (always rule-based, never overridden by LLM)
  if (isOptOut(text)) return { intent: 'opt_out', language };
  // Swearing alone closes the chat. Swearing around a clear request still gets the request done.
  if (isAbuse(text)) {
    const time = parseTimePreferences(text, now);
    const wants = !isRtoRequest(text) && (time.preferences.length > 0 || /\b[1-9]\d{5}\b/.test(text) || isPrepaidRequest(text));
    if (!wants) return { intent: 'abuse', language };
  }
  if (detectPromptInjection(text) || isDiscountOrPromiseDemand(text)) {
    return { intent: 'no_promise', language };
  }

  // Pure confirmation YES/NO only when there is no overriding modification
  if (pendingAction) {
    if (isConfirmYes(text)) return { intent: 'confirm_yes', language };
    if (isConfirmNo(text)) return { intent: 'confirm_no', language };
  }

  const asksDelivery = /(deliver|send it|\bbhej|aa jao|aana\b|le aao|भेज|आ जा|அனுப்ப)/i.test(text) && !/\?\s*$/.test(text);
  if (isOffTopic(text) && !asksDelivery && !/\b[1-9]\d{5}\b/.test(text)) return { intent: 'redirect', language };
  if (isPrepaidRequest(text)) {
    if (!paysCashLater(text)) return { intent: 'prepaid', language };
    // Read the day from the part about paying later, not from "no cash today"
    const later = String(text).split(/[,.।]|\b(?:but|lekin|par)\b/i).filter((c) => !isPrepaidRequest(c)).join(' , ');
    const t = parseTimePreferences(later, now);
    if (t.hasTimeIntent) return { intent: 'reattempt', language, preferences: t.preferences, mentionsSunday: t.mentionsSunday };
  }

  // Check address BEFORE generic refusal/reattempt when address details are clearly present
  const atHomeAtATime = /(ghar\s+(pe|par)\b|घर\s*पर|at\s+(home|house)\b)/i.test(text) && !/\b[1-9]\d{5}\b/.test(text) && parseTimePreferences(text, now).hasTimeIntent;
  if (!atHomeAtATime && (isAddressIntent(text) || /\b[1-9]\d{5}\b/.test(text))) {
    const addr = extractAddressLocally(text, defaultCity);
    if (addr && (addr.pincode || addr.line1.length >= 6)) {
      return { intent: 'address_update', language, address: addr };
    }
  }

  if (isNotOrdered(text)) return { intent: 'not_ordered', language };
  const meant = stripMistakenRefusal(text);
  if (isRtoRequest(meant)) {
    // Asks to cancel AND to deliver: never guess, ask
    return { intent: wantsDelivery(meant) ? 'unclear' : 'rto', language };
  }
  if (isChangeRequest(text)) {
    const time = parseTimePreferences(text, now);
    return { intent: 'change_request', language, preferences: time.preferences, mentionsSunday: time.mentionsSunday };
  }

  const time = parseTimePreferences(text, now);
  if (time.hasTimeIntent) {
    return { intent: 'reattempt', language, preferences: time.preferences, mentionsSunday: time.mentionsSunday };
  }

  if (isConfirmYes(text)) return { intent: 'confirm_yes', language };
  if (isConfirmNo(text)) return { intent: 'confirm_no', language };

  return { intent: 'unclear', language };
}

module.exports = {
  detectLanguage,
  parseCustomerTurn,
  parseTimePreferences,
  isOptOut,
  isPause,
  isResume,
  isAbuse,
  isDiscountOrPromiseDemand,
  isOffTopic,
  isConfirmYes,
  isConfirmNo,
  isOutOfScope,
  isStatusQuestion,
  isUnsupportedLanguage,
  parseReminderChoice,
  refusesDay,
};
