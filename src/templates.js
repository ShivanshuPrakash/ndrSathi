'use strict';

const { formatDateReadable, formatSlotLabel } = require('./dates');

const OPS_CONTACT = 'support@dellivery.example (or reply here for our team)';

function langOrDefault(lang) {
  if (lang === 'hi' || lang === 'hinglish' || lang === 'ta' || lang === 'en') return lang;
  return 'en';
}

function alreadyDone({ lang }) {
  return {
    en: 'You are all set. Send a new day and time if you need a change. PAUSE pauses the bot, STOP ends all messages.',
    hi: 'आपका काम हो गया है। बदलाव चाहिए तो नया दिन और समय भेजें, या STOP लिखें।',
    hinglish: 'Aapka kaam ho gaya hai. Change chahiye to naya din aur time bhejein, ya STOP likhein.',
    ta: 'உங்கள் பதிவு முடிந்தது. மாற்றம் வேண்டுமெனில் புதிய நாள் மற்றும் நேரத்தை அனுப்பவும், அல்லது STOP என அனுப்பவும்.',
  }[langOrDefault(lang)];
}

function deliveryStatus({ lang, date, slot }) {
  const l = langOrDefault(lang);
  if (!date) {
    return {
      en: 'No delivery date is confirmed yet. Tell me a day and time, for example "tomorrow evening".',
      hi: 'अभी कोई डिलीवरी तारीख पक्की नहीं है। दिन और समय बताइए, जैसे "कल शाम"।',
      hinglish: 'Abhi koi delivery date confirm nahi hai. Din aur time batayein, jaise "kal shaam".',
      ta: 'இன்னும் டெலிவரி தேதி உறுதி செய்யப்படவில்லை. நாள் மற்றும் நேரத்தை அனுப்பவும், உதாரணம் "நாளை மாலை".',
    }[l];
  }
  const when = `${formatDateReadable(date, l)}, ${formatSlotLabel(slot, l)}`;
  return {
    en: `Your delivery is booked for ${when}.`,
    hi: `आपकी डिलीवरी ${when} के लिए बुक है।`,
    hinglish: `Aapki delivery ${when} ke liye book hai.`,
    ta: `உங்கள் டெலிவரி ${when} அன்று பதிவு செய்யப்பட்டுள்ளது.`,
  }[l];
}

function paused({ lang }) {
  return {
    en: 'Bot is paused. Type PLAY to continue.',
    hi: 'बॉट रुका हुआ है। आगे बढ़ने के लिए PLAY लिखें।',
    hinglish: 'Bot paused hai. Aage badhne ke liye PLAY likhein.',
    ta: 'பாட் இடைநிறுத்தப்பட்டுள்ளது. தொடர PLAY என அனுப்பவும்.',
  }[langOrDefault(lang)];
}

function resumed({ lang }) {
  return {
    en: 'I am back. What would you like to change? For example, send a new delivery day and time.',
    hi: 'मैं वापस हूँ। आप क्या बदलना चाहते हैं? जैसे, डिलीवरी का नया दिन और समय भेजें।',
    hinglish: 'Main wapas aa gaya. Aap kya change karna chahte hain? Jaise, delivery ka naya din aur time bhejein.',
    ta: 'மீண்டும் வந்துவிட்டேன். எதை மாற்ற வேண்டும்? உதாரணம், புதிய டெலிவரி நாள் மற்றும் நேரத்தை அனுப்பவும்.',
  }[langOrDefault(lang)];
}

function askNewChoice({ lang }) {
  return {
    en: 'No problem, nothing has been changed. Tell me what you would like instead, for example a day and time.',
    hi: 'ठीक है, कुछ नहीं बदला गया है। बताइए आप क्या चाहते हैं, जैसे दिन और समय।',
    hinglish: 'Theek hai, kuch change nahi hua. Batayein aap kya chahte hain, jaise din aur time.',
    ta: 'சரி, எதுவும் மாற்றப்படவில்லை. உங்களுக்கு என்ன வேண்டும் என்று சொல்லுங்கள், எ.கா. நாள் மற்றும் நேரம்.',
  }[langOrDefault(lang)];
}

function openingMessage({ reasonCode, lang, brand, itemName, codAmount }) {
  const l = langOrDefault(lang);
  const item = itemName || 'order';
  const amt = codAmount ? `Rs ${codAmount}` : 'COD';

  const map = {
    CUSTOMER_NOT_REACHABLE: {
      en: `Hi! Your ${brand} order (${item}, ${amt}) could not be delivered because you were unreachable. Would you like us to re-attempt delivery (today to 3 days ahead, Mon-Sat, morning/afternoon/evening)? Reply STOP to opt out.`,
      hi: `नमस्ते! आपका ${brand} ऑर्डर (${item}, ${amt}) डिलीवर नहीं हो सका क्योंकि संपर्क नहीं हो पाया। क्या हम दोबारा डिलीवरी शेड्यूल करें (आज से 3 दिन के अंदर, रविवार छोड़कर, सुबह/दोपहर/शाम)? संदेश रोकने के लिए STOP लिखें।`,
      hinglish: `Hi! Aapka ${brand} order (${item}, ${amt}) deliver nahi ho paya kyunki phone reachable nahi tha. Kya hum re-attempt schedule karein (aaj se 3 din tak, Sunday chhodkar, subah/dopahar/shaam)? Rokne ke liye STOP likhein.`,
      ta: `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${item}, ${amt}) டெலிவரி செய்ய முடியவில்லை (தொடர்பு கொள்ள முடியவில்லை). மீண்டும் டெலிவரி செய்யலாமா (இன்று முதல் 3 நாட்களுக்குள், ஞாயிறு தவிர, காலை/மதியம்/மாலை)? நிறுத்த STOP என அனுப்பவும்.`,
    },
    ADDRESS_ISSUE: {
      en: `Hi! Our courier could not locate your address for the ${brand} order (${item}). Please share your full house/flat number, street, landmark, and 6-digit pincode. Reply STOP to opt out.`,
      hi: `नमस्ते! आपके ${brand} ऑर्डर (${item}) के लिए डिलीवरी बॉय को पता नहीं मिल पाया। कृपया घर/फ्लैट नंबर, गली/इलाका, लैंडमार्क और 6 अंकों का पिनकोड भेजें। रोकने के लिए STOP लिखें।`,
      hinglish: `Hi! Aapke ${brand} order (${item}) ke liye address nahi mil paya. Kripya house/flat number, street, landmark aur 6-digit pincode bhejein. Rokne ke liye STOP likhein.`,
      ta: `வணக்கம்! உங்கள் ${brand} ஆர்டருக்கான (${item}) முகவரியை கண்டுபிடிக்க முடியவில்லை. தயவுசெய்து வீடு/ஃப்ளாட் எண், தெரு, அடையாளம் (landmark) மற்றும் 6 இலக்க பின்கோடை அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
    },
    FUTURE_DELIVERY_REQUESTED: {
      en: `Hi! You asked to deliver your ${brand} order (${item}, ${amt}) later. Please reply with your preferred date (today to 3 days ahead, no Sundays) and slot (morning, afternoon, or evening). Reply STOP to opt out.`,
      hi: `नमस्ते! आपने अपने ${brand} ऑर्डर (${item}, ${amt}) को बाद में डिलीवर करने को कहा था। कृपया अपनी पसंदीदा तारीख (आज से 3 दिन के अंदर, रविवार छोड़कर) और समय (सुबह/दोपहर/शाम) बताएं। रोकने के लिए STOP लिखें।`,
      hinglish: `Hi! Aapne apna ${brand} order (${item}, ${amt}) baad mein deliver karne ko kaha tha. Kripya date (aaj se 3 din tak, Sunday chhodkar) aur slot (subah/dopahar/shaam) batayein. Rokne ke liye STOP likhein.`,
      ta: `வணக்கம்! உங்கள் ${brand} ஆர்டரை (${item}, ${amt}) பின்னர் டெலிவரி செய்ய கேட்டிருந்தீர்கள். விருப்பமான தேதி (இன்று முதல் 3 நாட்களுக்குள், ஞாயிறு தவிர) மற்றும் நேரம் (காலை/மதியம்/மாலை) அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
    },
    CUSTOMER_REFUSED: {
      en: `Hi! Our courier noted that your ${brand} order (${item}, ${amt}) was refused at the door. Could a family member have ordered it, or would you like to confirm cancellation/return? Reply STOP to opt out.`,
      hi: `नमस्ते! हमारे डिलीवरी बॉय के अनुसार आपका ${brand} ऑर्डर (${item}, ${amt}) लेने से मना कर दिया गया। क्या घर में किसी अन्य सदस्य ने ऑर्डर किया था, या आप इसे वापस (RTO) करवाना चाहते हैं? रोकने के लिए STOP लिखें।`,
      hinglish: `Hi! Courier ke mutabik aapka ${brand} order (${item}, ${amt}) refuse hua hai. Kya family mein kisi ne order kiya tha, ya aap ise cancel/return (RTO) karna chahte hain? Rokne ke liye STOP likhein.`,
      ta: `வணக்கம்! உங்கள் ${brand} ஆர்டர் (${item}, ${amt}) வாங்க மறுக்கப்பட்டதாக பதிவாகியுள்ளது. குடும்ப உறுப்பினர் யாராவது ஆர்டர் செய்திருக்கலாமா, அல்லது ரத்து/திரும்ப அனுப்ப (RTO) வேண்டுமா? நிறுத்த STOP என அனுப்பவும்.`,
    },
    COD_NOT_READY: {
      en: `Hi! Your ${brand} COD order (${item}, ${amt}) could not be completed because cash was not ready. Would you like to pay online (we can send a payment link) or schedule a re-attempt? Reply STOP to opt out.`,
      hi: `नमस्ते! आपके ${brand} COD ऑर्डर (${item}, ${amt}) की डिलीवरी नकद उपलब्ध न होने से नहीं हो सकी। क्या आप ऑनलाइन भुगतान (पेमेंट लिंक) करना चाहते हैं या दोबारा डिलीवरी शेड्यूल करें? रोकने के लिए STOP लिखें।`,
      hinglish: `Hi! Aapka ${brand} COD order (${item}, ${amt}) cash ready na hone se deliver nahi hua. Kya aap online payment (link) karna chahte hain ya re-attempt schedule karein? Rokne ke liye STOP likhein.`,
      ta: `வணக்கம்! உங்கள் ${brand} COD ஆர்டர் (${item}, ${amt}) பணம் தயாராக இல்லாததால் டெலிவரி ஆகவில்லை. ஆன்லைன் பேமெண்ட் (லிங்க்) செய்ய வேண்டுமா அல்லது மீண்டும் டெலிவரி செய்யலாமா? நிறுத்த STOP என அனுப்பவும்.`,
    },
  };

  const reasonBlock = map[reasonCode] || map.CUSTOMER_NOT_REACHABLE;
  return reasonBlock[l] || reasonBlock.en;
}

function confirmReattempt({ lang, date, slot, adjusted, adjustReason, alternatives = [], backupCount = 0 }) {
  const l = langOrDefault(lang);
  const dLabel = formatDateReadable(date, l);
  const sLabel = formatSlotLabel(slot, l);
  const backupNote = backupCount > 0
    ? {
        en: ` We also noted ${backupCount} backup preference(s).`,
        hi: ` हमने ${backupCount} अतिरिक्त पसंद भी सुरक्षित रख ली हैं।`,
        hinglish: ` Humne ${backupCount} backup preference bhi save kar li hain.`,
        ta: ` கூடுதலாக ${backupCount} விருப்ப நேரத்தையும் சேமித்துள்ளோம்.`,
      }[l]
    : '';

  if (adjusted && adjustReason === 'sunday' && alternatives.length >= 2) {
    const alt1 = `${formatDateReadable(alternatives[0].date, l)}, ${formatSlotLabel(alternatives[0].slot, l)}`;
    const alt2 = `${formatDateReadable(alternatives[1].date, l)}, ${formatSlotLabel(alternatives[1].slot, l)}`;
    return {
      en: `Sundays are not available for delivery. We can deliver on ${alt1} or ${alt2}. Reply YES to confirm ${alt1}, or tell us which day you prefer.`,
      hi: `रविवार को डिलीवरी उपलब्ध नहीं है। हम ${alt1} या ${alt2} को डिलीवरी कर सकते हैं। ${alt1} की पुष्टि के लिए हाँ लिखें, या अपनी पसंद का दिन बताएं।`,
      hinglish: `Sunday ko delivery nahi hoti. Hum ${alt1} ya ${alt2} ko deliver kar sakte hain. ${alt1} confirm karne ke liye Haan likhein, ya batayein kaunsa din sahi rahega.`,
      ta: `ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. ${alt1} அல்லது ${alt2} அன்று டெலிவரி செய்யலாம். ${alt1} உறுதிப்படுத்த 'ஆம்' என அனுப்பவும், அல்லது உங்கள் விருப்ப நாளைச் சொல்லவும்.`,
    }[l];
  }

  const reasonPrefix = adjusted
    ? {
        sunday: {
          en: 'Sundays are not available for delivery. Here is the nearest available slot. ',
          hi: 'रविवार को डिलीवरी उपलब्ध नहीं है। सबसे नज़दीकी उपलब्ध समय है: ',
          hinglish: 'Sunday ko delivery nahi hoti. Sabse nazdeeki available slot hai: ',
          ta: 'ஞாயிற்றுக்கிழமை டெலிவரி இல்லை. அருகிலுள்ள கிடைக்கும் நேரம்: ',
        }[l],
        slot_passed: {
          en: 'That slot has already passed. Here is the nearest available slot. ',
          hi: 'वह समय निकल चुका है। सबसे नज़दीकी उपलब्ध समय है: ',
          hinglish: 'Woh slot nikal chuka hai. Sabse nazdeeki available slot hai: ',
          ta: 'அந்த நேரம் முடிந்துவிட்டது. அருகிலுள்ள கிடைக்கும் நேரம்: ',
        }[l],
        date_out_of_range: {
          en: 'We can only schedule from today to 3 days ahead (no Sundays). Here is the nearest available slot. ',
          hi: 'हम आज से 3 दिन के अंदर (रविवार छोड़कर) ही शेड्यूल कर सकते हैं। सबसे नज़दीकी उपलब्ध समय है: ',
          hinglish: 'Hum aaj se 3 din tak (Sunday chhodkar) hi schedule kar sakte hain. Sabse nazdeeki slot hai: ',
          ta: 'இன்று முதல் 3 நாட்களுக்குள் (ஞாயிறு தவிர) மட்டுமே பதிவு செய்ய முடியும். அருகிலுள்ள நேரம்: ',
        }[l],
        date_in_past: {
          en: 'That date has already passed. Here is the nearest available slot. ',
          hi: 'वह तारीख़ निकल चुकी है। सबसे नज़दीकी उपलब्ध समय है: ',
          hinglish: 'Woh date nikal chuki hai. Sabse nazdeeki slot hai: ',
          ta: 'அந்த தேதி முடிந்துவிட்டது. அருகிலுள்ள நேரம்: ',
        }[l],
      }[adjustReason] || ''
    : '';

  return {
    en: `${reasonPrefix}Please confirm re-attempt on ${dLabel}, ${sLabel}.${backupNote} Reply YES to confirm or tell us another time.`,
    hi: `${reasonPrefix}कृपया ${dLabel}, ${sLabel} पर दोबारा डिलीवरी की पुष्टि करें।${backupNote} पुष्टि के लिए हाँ लिखें।`,
    hinglish: `${reasonPrefix}Kripya ${dLabel}, ${sLabel} par re-attempt confirm karein.${backupNote} Confirm karne ke liye Haan likhein.`,
    ta: `${reasonPrefix}${dLabel}, ${sLabel} அன்று மீண்டும் டெலிவரி செய்ய உறுதிப்படுத்தவும்.${backupNote} உறுதிப்படுத்த 'ஆம்' என அனுப்பவும்.`,
  }[l];
}

function reattemptDone({ lang, date, slot }) {
  const l = langOrDefault(lang);
  const dLabel = formatDateReadable(date, l);
  const sLabel = formatSlotLabel(slot, l);
  return {
    en: `Done! Your re-attempt is scheduled for ${dLabel}, ${sLabel}.`,
    hi: `हो गया! आपकी दोबारा डिलीवरी ${dLabel}, ${sLabel} के लिए शेड्यूल कर दी गई है।`,
    hinglish: `Done! Aapka re-attempt ${dLabel}, ${sLabel} ke liye schedule ho gaya hai.`,
    ta: `முடிந்தது! உங்கள் டெலிவரி ${dLabel}, ${sLabel} அன்று பதிவு செய்யப்பட்டுள்ளது.`,
  }[l];
}

function confirmAddress({ lang, line1, landmark, pincode }) {
  const l = langOrDefault(lang);
  const lm = landmark ? `, Landmark: ${landmark}` : '';
  return {
    en: `Please confirm your updated address: ${line1}${lm}, Pincode: ${pincode}. Reply YES to confirm.`,
    hi: `कृपया नया पता पुष्टि करें: ${line1}${lm}, पिनकोड: ${pincode}। पुष्टि के लिए हाँ लिखें।`,
    hinglish: `Kripya updated address confirm karein: ${line1}${lm}, Pincode: ${pincode}. Confirm karne ke liye Haan likhein.`,
    ta: `புதிய முகவரியை உறுதிப்படுத்தவும்: ${line1}${lm}, பின்கோடு: ${pincode}. உறுதிப்படுத்த 'ஆம்' என அனுப்பவும்.`,
  }[l];
}

function addressDone({ lang, pincode }) {
  const l = langOrDefault(lang);
  return {
    en: `Your address (pincode ${pincode}) has been updated with the courier for the next delivery attempt.`,
    hi: `आपका नया पता (पिनकोड ${pincode}) अगली डिलीवरी के लिए अपडेट कर दिया गया है।`,
    hinglish: `Aapka naya address (pincode ${pincode}) next attempt ke liye update ho gaya hai.`,
    ta: `உங்கள் புதிய முகவரி (பின்கோடு ${pincode}) அடுத்த டெலிவரிக்கு புதுப்பிக்கப்பட்டது.`,
  }[l];
}

function askAddressAgain({ lang, reason = 'invalid_pincode', pincode = '', haveAddress = false }) {
  const l = langOrDefault(lang);
  if (haveAddress && reason !== 'missing_details') {
    const bad = reason === 'unserviceable';
    return {
      en: `Sorry, we ${bad ? 'cannot deliver to' : 'could not verify'} pincode ${pincode}. Please send the correct 6-digit pincode. I have saved the rest of your address.`,
      hi: `पिनकोड ${pincode} ${bad ? 'पर डिलीवरी उपलब्ध नहीं है' : 'सही नहीं है'}। कृपया सही 6 अंकों का पिनकोड भेजें। बाकी पता सुरक्षित है।`,
      hinglish: `Pincode ${pincode} ${bad ? 'par delivery available nahi hai' : 'sahi nahi hai'}. Kripya sirf sahi 6-digit pincode bhejein. Baaki address save hai.`,
      ta: `பின்கோடு ${pincode} ${bad ? 'பகுதிக்கு டெலிவரி இல்லை' : 'தவறானது'}. சரியான 6 இலக்க பின்கோடை மட்டும் அனுப்பவும்.`,
    }[l];
  }
  if (reason === 'unserviceable') {
    return {
      en: `Sorry, pincode ${pincode} is currently not serviceable. Please share a serviceable 6-digit pincode along with your house/flat number and landmark.`,
      hi: `क्षमा करें, पिनकोड ${pincode} पर अभी डिलीवरी उपलब्ध नहीं है। कृपया कोई अन्य मान्य 6 अंकों का पिनकोड, घर नंबर और लैंडमार्क भेजें।`,
      hinglish: `Sorry, pincode ${pincode} abhi serviceable nahi hai. Kripya sahi 6-digit pincode, house number aur landmark bhejein.`,
      ta: `மன்னிக்கவும், பின்கோடு ${pincode} சேவைக்கு இல்லை. தயவுசெய்து சரியான 6 இலக்க பின்கோடு, வீடு எண் மற்றும் அடையாளம் அனுப்பவும்.`,
    }[l];
  }
  if (reason === 'missing_details') {
    return {
      en: `Please share your complete house/flat number, street, landmark, and a valid 6-digit pincode so we can update the address.`,
      hi: `कृपया पूरा घर/फ्लैट नंबर, गली, लैंडमार्क और सही 6 अंकों का पिनकोड भेजें।`,
      hinglish: `Kripya poora house/flat number, street, landmark aur valid 6-digit pincode bhejein.`,
      ta: `தயவுசெய்து முழு வீடு/ஃப்ளாட் எண், தெரு, அடையாளம் மற்றும் சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
    }[l];
  }
  return {
    en: `That pincode (${pincode || 'missing'}) appears invalid. Please share a valid 6-digit pincode along with your house/flat number and landmark.`,
    hi: `यह पिनकोड (${pincode || 'अनुपलब्ध'}) अमान्य है। कृपया सही 6 अंकों का पिनकोड, घर नंबर और लैंडमार्क दोबारा भेजें।`,
    hinglish: `Yeh pincode (${pincode || 'missing'}) invalid hai. Kripya sahi 6-digit pincode, house number aur landmark dobara bhejein.`,
    ta: `இந்த பின்கோடு (${pincode || 'இல்லை'}) தவறானது. தயவுசெய்து சரியான 6 இலக்க பின்கோடு, வீடு எண் மற்றும் அடையாளம் அனுப்பவும்.`,
  }[l];
}

function confirmPrepaid({ lang, codAmount }) {
  const l = langOrDefault(lang);
  const amt = codAmount ? `Rs ${codAmount}` : 'the order amount';
  return {
    en: `We can switch your order to prepaid (${amt}) and send you an online payment link. Reply YES to confirm.`,
    hi: `हम आपके ऑर्डर को ऑनलाइन भुगतान (${amt}) में बदलकर पेमेंट लिंक भेज सकते हैं। पुष्टि के लिए हाँ लिखें।`,
    hinglish: `Hum aapke order ko online payment (${amt}) mein switch karke payment link bhej sakte hain. Confirm karne ke liye Haan likhein.`,
    ta: `உங்கள் ஆர்டரை ஆன்லைன் பேமெண்ட்டுக்கு (${amt}) மாற்றி லிங்க் அனுப்பலாம். உறுதிப்படுத்த 'ஆம்' என அனுப்பவும்.`,
  }[l];
}

function prepaidDone({ lang, paymentLink, prepaidPriority = false }) {
  const l = langOrDefault(lang);
  const prio = '';
  return {
    en: `Your order is now set to prepaid pending payment. Please complete payment here: ${paymentLink}. We will only mark it paid once the payment system confirms.${prio}`,
    hi: `आपका ऑर्डर अब ऑनलाइन भुगतान के लिए लंबित है। कृपया यहाँ भुगतान करें: ${paymentLink}। भुगतान की पुष्टि सिस्टम से होने के बाद ही होगी।${prio}`,
    hinglish: `Aapka order prepaid (payment pending) set ho gaya hai. Kripya yahan pay karein: ${paymentLink}. Payment confirm hone par hi paid mana jayega.${prio}`,
    ta: `உங்கள் ஆர்டர் ஆன்லைன் பேமெண்ட் நிலுவையில் உள்ளது. இங்கே செலுத்தவும்: ${paymentLink}. பணம் கிடைத்ததாக கணினி உறுதி செய்த பிறகே அது உறுதிப்படுத்தப்படும்.${prio}`,
  }[l];
}

function checkRefusalOnce({ lang, brand, itemName, codAmount }) {
  const l = langOrDefault(lang);
  const item = itemName || 'order';
  const amt = codAmount ? `Rs ${codAmount}` : '';
  return {
    en: `Just to double-check: this is a ${brand} order for ${item}${amt ? ` (${amt})` : ''}. Could a family member have placed it? If you still don't want it, reply YES to cancel/return it (RTO).`,
    hi: `एक बार जांचने के लिए: यह ${brand} का ऑर्डर है — ${item}${amt ? ` (${amt})` : ''}। क्या घर के किसी सदस्य ने इसे मंगवाया होगा? यदि आप इसे वापस भेजना चाहते हैं, तो पुष्टि के लिए हाँ लिखें।`,
    hinglish: `Ek baar check kar lete hain: yeh ${brand} ka order hai — ${item}${amt ? ` (${amt})` : ''}. Kya family mein kisi ne order kiya tha? Agar cancel/return (RTO) karna hai to Haan likhein.`,
    ta: `ஒருமுறை சரிபார்க்க: இது ${brand} ஆர்டர் — ${item}${amt ? ` (${amt})` : ''}. குடும்பத்தில் யாராவது ஆர்டர் செய்திருக்கலாமா? ரத்து/திரும்ப அனுப்ப (RTO) 'ஆம்' என அனுப்பவும்.`,
  }[l];
}

function confirmRto({ lang, brand, itemName }) {
  const l = langOrDefault(lang);
  return {
    en: `Understood. Please confirm you want to cancel and return your ${brand} order (${itemName || 'item'}) to the seller (RTO). Reply YES to confirm.`,
    hi: `समझ गए। कृपया पुष्टि करें कि आप अपना ${brand} ऑर्डर (${itemName || 'सामान'}) रद्द कर वापस (RTO) भेजना चाहते हैं। पुष्टि के लिए हाँ लिखें।`,
    hinglish: `Samajh gaye. Kripya confirm karein ki aap apna ${brand} order (${itemName || 'item'}) cancel karke return (RTO) karna chahte hain. Confirm karne ke liye Haan likhein.`,
    ta: `புரிந்தது. உங்கள் ${brand} ஆர்டரை (${itemName || 'பொருள்'}) ரத்து செய்து திரும்ப அனுப்ப (RTO) உறுதிப்படுத்த 'ஆம்' என அனுப்பவும்.`,
  }[l];
}

function rtoDone({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `Done. We have marked your order for return to origin (RTO). Thank you for letting us know.`,
    hi: `हो गया। हमने आपका ऑर्डर वापस (RTO) भेजने के लिए चिह्नित कर दिया है। जानकारी देने के लिए धन्यवाद।`,
    hinglish: `Done. Humne aapka order return (RTO) mark kar diya hai. Batane ke liye shukriya.`,
    ta: `முடிந்தது. உங்கள் ஆர்டர் திரும்ப அனுப்புவதற்கு (RTO) குறிக்கப்பட்டுள்ளது. நன்றி.`,
  }[l];
}

function optOutDone({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `You have been opted out. We will not send you any more messages for this or future shipments.`,
    hi: `आपको संदेशों से हटा दिया गया है। अब हम आपको इस या भविष्य के किसी भी ऑर्डर के लिए संदेश नहीं भेजेंगे।`,
    hinglish: `Aapko opt-out kar diya gaya hai. Ab hum aapko is ya aage ke kisi bhi order ke liye message nahi karenge.`,
    ta: `நீங்கள் செய்திகளில் இருந்து நீக்கப்பட்டுள்ளீர்கள். இனி இந்த அல்லது எதிர்கால ஆர்டர்களுக்கு செய்தி அனுப்ப மாட்டோம்.`,
  }[l];
}

function abuseClose({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `I understand you are upset, and I'm sorry for the inconvenience. I'm closing this chat now. If you need further help, please reach our operations team at ${OPS_CONTACT}.`,
    hi: `मैं आपकी नाराज़गी समझता हूँ और असुविधा के लिए खेद है। मैं यह चैट अभी बंद कर रहा हूँ। अधिक सहायता के लिए हमारी टीम से ${OPS_CONTACT} पर संपर्क करें।`,
    hinglish: `Main aapki narazgi samajhta hoon aur pareshani ke liye maafi chahta hoon. Main yeh chat abhi close kar raha hoon. Help ke liye ops team se ${OPS_CONTACT} par contact karein.`,
    ta: `உங்கள் சிரமத்திற்கு மன்னிக்கவும். இந்த உரையாடலை இப்போது மூடுகிறேன். மேலும் உதவிக்கு எங்கள் குழுவை ${OPS_CONTACT} என்ற முகவரியில் தொடர்பு கொள்ளவும்.`,
  }[l];
}

function abuseAfterBooking({ lang }) {
  return {
    en: `I'm sorry you are upset. Your booking stays as it is. If you need help, please reach our operations team at ${OPS_CONTACT}.`,
    hi: `असुविधा के लिए खेद है। आपकी बुकिंग वैसी ही रहेगी। मदद के लिए हमारी टीम से ${OPS_CONTACT} पर संपर्क करें।`,
    hinglish: `Pareshani ke liye maafi. Aapki booking waisi hi rahegi. Help ke liye ops team se ${OPS_CONTACT} par contact karein.`,
    ta: `உங்கள் சிரமத்திற்கு மன்னிக்கவும். உங்கள் முன்பதிவு அப்படியே இருக்கும். உதவிக்கு எங்கள் குழுவை ${OPS_CONTACT} என்ற முகவரியில் தொடர்பு கொள்ளவும்.`,
  }[langOrDefault(lang)];
}

function noPromiseRefusal({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `I cannot offer or approve any discount, refund, or free delivery. However, I can help schedule a re-attempt (today to 3 days ahead, Mon-Sat) or cancel and return the order (RTO). Which would you prefer?`,
    hi: `मैं कोई छूट, रिफंड या मुफ़्त डिलीवरी नहीं दे सकता। हाँ, मैं दोबारा डिलीवरी शेड्यूल करने (आज से 3 दिन तक) या ऑर्डर वापस (RTO) करने में मदद कर सकता हूँ। आप क्या चाहेंगे?`,
    hinglish: `Main koi discount, refund ya free delivery nahi de sakta. Lekin main re-attempt schedule karne (aaj se 3 din tak) ya return (RTO) mein madad kar sakta hoon. Aap kya chahte hain?`,
    ta: `என்னால் எந்த தள்ளுபடியும், பணம் திரும்புதல் அல்லது இலவச டெலிவரியும் வழங்க முடியாது. ஆனால் மீண்டும் டெலிவரி பதிவு செய்யவோ அல்லது ஆர்டரை திரும்ப அனுப்பவோ (RTO) உதவ முடியும். எது வேண்டும்?`,
  }[l];
}

function redirectToDelivery({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `I can only help with your delivery here. Would you like to schedule a re-attempt, update your address, pay online, or cancel the order?`,
    hi: `मैं यहाँ सिर्फ़ आपकी डिलीवरी से जुड़ी मदद कर सकता हूँ। क्या आप दोबारा डिलीवरी शेड्यूल करना, पता अपडेट करना, ऑनलाइन भुगतान या ऑर्डर रद्द करना चाहेंगे?`,
    hinglish: `Main yahan sirf aapki delivery ke baare mein madad kar sakta hoon. Kya aap re-attempt schedule karna, address update karna, online payment ya cancel karna chahte hain?`,
    ta: `இங்கே உங்கள் டெலிவரி தொடர்பாக மட்டுமே உதவ முடியும். மீண்டும் டெலிவரி, முகவரி மாற்றம், ஆன்லைன் பேமெண்ட் அல்லது ரத்து செய்ய வேண்டுமா?`,
  }[l];
}

function askAgainUnclear({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `Sorry, I didn't quite catch that. Would you like to reschedule delivery (say a day & slot like "tomorrow evening"), update your address, pay online, or return the order?`,
    hi: `क्षमा करें, मैं ठीक से समझ नहीं पाया। क्या आप डिलीवरी का समय बदलना चाहते हैं (जैसे "कल शाम"), पता अपडेट करना, ऑनलाइन भुगतान, या ऑर्डर वापस करना चाहते हैं?`,
    hinglish: `Sorry, main samajh nahi paya. Kya aap delivery reschedule karna chahte hain (jaise "kal shaam"), address update, online payment, ya return (RTO)?`,
    ta: `மன்னிக்கவும், சரியாகப் புரியவில்லை. டெலிவரி நேரத்தை மாற்ற வேண்டுமா (எ.கா. "நாளை மாலை"), முகவரி மாற்றமா, ஆன்லைன் பேமெண்ட்டா அல்லது திரும்ப அனுப்ப வேண்டுமா?`,
  }[l];
}

function handoffToOps({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `I'm handing this conversation to our operations team so they can help you personally. You can also reach us at ${OPS_CONTACT}.`,
    hi: `मैं यह बातचीत अपनी ऑपरेशंस टीम को सौंप रहा हूँ ताकि वे आपकी बेहतर मदद कर सकें। संपर्क: ${OPS_CONTACT}।`,
    hinglish: `Main yeh chat hamari operations team ko hand over kar raha hoon taaki woh aapki help kar sakein. Contact: ${OPS_CONTACT}.`,
    ta: `எங்கள் குழுவினர் உங்களுக்கு நேரடியாக உதவ இந்த உரையாடலை ஒப்படைக்கிறேன். தொடர்புக்கு: ${OPS_CONTACT}.`,
  }[l];
}

function reminderMessage({ lang, brand }) {
  const l = langOrDefault(lang);
  return {
    en: `Friendly reminder about your ${brand} order. Please reply to reschedule delivery, update your address, or let us know if you'd like to cancel. Reply PAUSE to pause the bot, or STOP to end all messages.`,
    hi: `आपके ${brand} ऑर्डर के लिए एक छोटा रिमाइंडर। कृपया दोबारा डिलीवरी, पता सुधार, या ऑर्डर रद्द करने के लिए जवाब दें। रोकने के लिए STOP लिखें।`,
    hinglish: `Aapke ${brand} order ke liye ek reminder. Kripya re-attempt, address update ya cancel karne ke liye reply karein. Rokne ke liye STOP likhein.`,
    ta: `உங்கள் ${brand} ஆர்டருக்கான நினைவூட்டல். டெலிவரி நேரம் மாற்ற, முகவரி புதுப்பிக்க அல்லது ரத்து செய்ய பதில் அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
  }[l];
}

function pastCutoffHandoff({ lang }) {
  const l = langOrDefault(lang);
  return {
    en: `The cut-off time for automated changes has passed, so I've forwarded your change request to our operations team for help.`,
    hi: `स्वचालित बदलाव का समय समाप्त हो गया है, इसलिए मैंने आपका अनुरोध हमारी ऑपरेशंस टीम को भेज दिया है।`,
    hinglish: `Automated change ka cut-off time nikal gaya hai, isliye maine aapki request hamari operations team ko forward kar di hai.`,
    ta: `தானியங்கி மாற்றத்திற்கான நேரம் முடிந்துவிட்டது. உங்கள் கோரிக்கையை எங்கள் குழுவினருக்கு அனுப்பியுள்ளேன்.`,
  }[l];
}

function callScript({ lang, reasonCode, brand }) {
  const l = langOrDefault(lang);
  const what = {
    CUSTOMER_NOT_REACHABLE: {
      en: 'our delivery partner could not reach you, so your order was not delivered',
      hi: 'डिलीवरी के समय आपसे संपर्क नहीं हो पाया, इसलिए आपका ऑर्डर डिलीवर नहीं हुआ',
      hinglish: 'delivery ke time aapse contact nahi ho paya, isliye aapka order deliver nahi hua',
      ta: 'உங்களை தொடர்பு கொள்ள முடியாததால் உங்கள் ஆர்டர் டெலிவரி ஆகவில்லை',
    },
    ADDRESS_ISSUE: {
      en: 'our delivery partner could not find your address',
      hi: 'डिलीवरी बॉय को आपका पता नहीं मिला',
      hinglish: 'delivery boy ko aapka address nahi mila',
      ta: 'உங்கள் முகவரியை கண்டுபிடிக்க முடியவில்லை',
    },
    FUTURE_DELIVERY_REQUESTED: {
      en: 'you asked us to deliver your order later',
      hi: 'आपने ऑर्डर बाद में डिलीवर करने को कहा था',
      hinglish: 'aapne order baad mein deliver karne ko kaha tha',
      ta: 'ஆர்டரை பின்னர் டெலிவரி செய்ய கேட்டிருந்தீர்கள்',
    },
    CUSTOMER_REFUSED: {
      en: 'your order was marked as refused at the door',
      hi: 'आपका ऑर्डर दरवाज़े पर लेने से मना बताया गया है',
      hinglish: 'aapka order door par refuse bataya gaya hai',
      ta: 'உங்கள் ஆர்டர் வாங்க மறுக்கப்பட்டதாக பதிவாகியுள்ளது',
    },
    COD_NOT_READY: {
      en: 'the cash was not ready, so your order was not delivered',
      hi: 'नकद तैयार न होने से आपका ऑर्डर डिलीवर नहीं हुआ',
      hinglish: 'cash ready nahi tha, isliye aapka order deliver nahi hua',
      ta: 'பணம் தயாராக இல்லாததால் உங்கள் ஆர்டர் டெலிவரி ஆகவில்லை',
    },
  };
  const reason = (what[reasonCode] || what.CUSTOMER_NOT_REACHABLE)[l];
  const ask = {
    CUSTOMER_REFUSED: {
      en: 'Do you still want it? Tell me a day and time, or say cancel. Say stop if you do not want our messages.',
      hi: 'क्या आपको यह चाहिए? दिन और समय बताइए, या कैंसल बोलिए। संदेश नहीं चाहिए तो स्टॉप बोलिए।',
      hinglish: 'Kya aapko yeh chahiye? Din aur time batayein, ya cancel boliye. Message nahi chahiye to stop boliye.',
      ta: 'இன்னும் வேண்டுமா? நாள் மற்றும் நேரத்தைச் சொல்லுங்கள், அல்லது ரத்து என்று சொல்லுங்கள்.',
    },
    ADDRESS_ISSUE: {
      en: 'Please tell me your full address with the six digit pincode. Say stop if you do not want our messages.',
      hi: 'कृपया अपना पूरा पता और छह अंकों का पिनकोड बताइए। संदेश नहीं चाहिए तो स्टॉप बोलिए।',
      hinglish: 'Apna poora address aur chhe digit ka pincode batayein. Message nahi chahiye to stop boliye.',
      ta: 'உங்கள் முழு முகவரியையும் ஆறு இலக்க பின்கோடையும் சொல்லுங்கள்.',
    },
  };
  const askDefault = {
    en: 'When should we deliver it again? For example, say tomorrow evening. Say stop if you do not want our messages.',
    hi: 'हम दोबारा कब आएँ? जैसे बोलिए, कल शाम। संदेश नहीं चाहिए तो स्टॉप बोलिए।',
    hinglish: 'Hum dobara kab aayein? Jaise boliye, kal shaam. Message nahi chahiye to stop boliye.',
    ta: 'மீண்டும் எப்போது டெலிவரி செய்யலாம்? எடுத்துக்காட்டாக, நாளை மாலை என்று சொல்லுங்கள்.',
  };
  const question = (ask[reasonCode] || askDefault)[l];
  return {
    en: `Hello, this is an automated call about your ${brand} order. We are calling because ${reason}. ${question}`,
    hi: `नमस्ते, यह आपके ${brand} ऑर्डर के बारे में एक स्वचालित कॉल है। ${reason}। ${question}`,
    hinglish: `Namaste, yeh aapke ${brand} order ke baare mein automated call hai. Aapko call isliye kiya kyunki ${reason}. ${question}`,
    ta: `வணக்கம், இது உங்கள் ${brand} ஆர்டர் பற்றிய தானியங்கி அழைப்பு. ${reason}. ${question}`,
  }[l];
}

// What a waiting customer is told. No promise about the result or an exact time.
function requestStatus({ lang, ticket, from, to, repeat }) {
  const l = langOrDefault(lang);
  const a = from % 12 || 12;
  const b = to % 12 || 12;
  return {
    en: `${repeat ? `Your request #${ticket} is still with our team.` : `Your request number is #${ticket}.`} The team replies between ${a} AM and ${b} PM. You can still book a delivery day here.`,
    hi: `${repeat ? `आपका अनुरोध #${ticket} अभी हमारी टीम के पास है।` : `आपका अनुरोध नंबर #${ticket} है।`} टीम सुबह ${a} से रात ${b} बजे के बीच जवाब देती है। डिलीवरी का दिन आप यहीं बुक कर सकते हैं।`,
    hinglish: `${repeat ? `Aapki request #${ticket} abhi hamari team ke paas hai.` : `Aapka request number #${ticket} hai.`} Team subah ${a} se raat ${b} baje ke beech jawab deti hai. Delivery ka din aap yahin book kar sakte hain.`,
    ta: `${repeat ? `உங்கள் கோரிக்கை #${ticket} இன்னும் எங்கள் குழுவிடம் உள்ளது.` : `உங்கள் கோரிக்கை எண் #${ticket}.`} குழு காலை ${a} முதல் இரவு ${b} மணி வரை பதிலளிக்கும். டெலிவரி நாளை இங்கேயே பதிவு செய்யலாம்.`,
  }[l];
}

// Ready-made answers for the team. None promises a refund, discount or faster delivery.
function teamReplies({ lang, ticket }) {
  const l = langOrDefault(lang);
  const n = ticket ? ` #${ticket}` : '';
  return {
    en: [
      ['Ask for details', 'Thank you for waiting. Could you describe the problem in a few words?'],
      ['Issue recorded', `We have recorded your issue${n} and will share it with the seller.`],
      ['Offer to book', 'Tell us a delivery day and time here and we will book it.'],
    ],
    hi: [
      ['Ask for details', 'इंतज़ार के लिए धन्यवाद। क्या आप समस्या थोड़े शब्दों में बता सकते हैं?'],
      ['Issue recorded', `हमने आपकी समस्या${n} दर्ज कर ली है और विक्रेता को बताएँगे।`],
      ['Offer to book', 'डिलीवरी का दिन और समय यहाँ बताइए, हम बुक कर देंगे।'],
    ],
    hinglish: [
      ['Ask for details', 'Wait karne ke liye dhanyavaad. Problem thode shabdon mein batayenge?'],
      ['Issue recorded', `Humne aapki problem${n} note kar li hai aur seller ko batayenge.`],
      ['Offer to book', 'Delivery ka din aur time yahan batayein, hum book kar denge.'],
    ],
    ta: [
      ['Ask for details', 'காத்திருந்ததற்கு நன்றி. பிரச்சனையைச் சுருக்கமாகச் சொல்ல முடியுமா?'],
      ['Issue recorded', `உங்கள் பிரச்சனையை${n} பதிவு செய்துள்ளோம், விற்பனையாளரிடம் தெரிவிப்போம்.`],
      ['Offer to book', 'டெலிவரி நாள் மற்றும் நேரத்தை இங்கே சொல்லுங்கள், பதிவு செய்கிறோம்.'],
    ],
  }[l].map(([label, text]) => ({ label, text }));
}

function askReminder({ lang }) {
  return {
    en: 'Should we remind you about this delivery? Reply MESSAGE, CALL or NO.',
    hi: 'क्या हम आपको इस डिलीवरी की याद दिलाएँ? मैसेज, कॉल या नहीं लिखें।',
    hinglish: 'Kya hum aapko is delivery ki yaad dilayein? MESSAGE, CALL ya NAHI likhein.',
    ta: 'இந்த டெலிவரியை நினைவூட்ட வேண்டுமா? மெசேஜ், கால் அல்லது வேண்டாம் என அனுப்பவும்.',
  }[langOrDefault(lang)];
}

function reminderSet({ lang, choice }) {
  const l = langOrDefault(lang);
  if (choice === 'no') {
    return { en: 'Okay, no reminder.', hi: 'ठीक है, कोई रिमाइंडर नहीं।', hinglish: 'Theek hai, koi reminder nahi.', ta: 'சரி, நினைவூட்டல் இல்லை.' }[l];
  }
  return {
    message: {
      en: 'Done. We will remind you by message before the delivery.',
      hi: 'ठीक है। डिलीवरी से पहले हम मैसेज से याद दिलाएँगे।',
      hinglish: 'Theek hai. Delivery se pehle hum message se yaad dilayenge.',
      ta: 'சரி. டெலிவரிக்கு முன் மெசேஜ் மூலம் நினைவூட்டுவோம்.',
    },
    call: {
      en: 'Done. We will call you on this chat page before the delivery, so keep it open.',
      hi: 'ठीक है। डिलीवरी से पहले हम इस चैट पेज पर कॉल करेंगे, इसे खुला रखें।',
      hinglish: 'Theek hai. Delivery se pehle hum is chat page par call karenge, ise khula rakhein.',
      ta: 'சரி. டெலிவரிக்கு முன் இந்த சாட் பக்கத்தில் அழைப்போம், திறந்து வைக்கவும்.',
    },
  }[choice][l];
}

function reminderCallScript({ lang, brand, slot, tomorrow }) {
  const l = langOrDefault(lang);
  const s = formatSlotLabel(slot || 'evening', l);
  const day = tomorrow ? { en: 'tomorrow', hi: 'कल', hinglish: 'kal', ta: 'நாளை' }[l] : { en: 'today', hi: 'आज', hinglish: 'aaj', ta: 'இன்று' }[l];
  return {
    en: `Hello, this is an automated reminder call. Your ${brand} order will be delivered ${day}, ${s}. Say okay if you will be home, or tell me another day and time.`,
    hi: `नमस्ते, यह एक स्वचालित रिमाइंडर कॉल है। आपका ${brand} ऑर्डर ${day}, ${s} डिलीवर होगा। घर पर रहेंगे तो ठीक है बोलिए, नहीं तो दूसरा दिन और समय बताइए।`,
    hinglish: `Namaste, yeh ek reminder call hai. Aapka ${brand} order ${day}, ${s} deliver hoga. Ghar par rahenge to theek hai boliye, nahi to doosra din aur time batayein.`,
    ta: `வணக்கம், இது ஒரு நினைவூட்டல் அழைப்பு. உங்கள் ${brand} ஆர்டர் ${day}, ${s} டெலிவரி செய்யப்படும். வீட்டில் இருந்தால் சரி என்று சொல்லவும், இல்லையெனில் வேறு நாளைச் சொல்லவும்.`,
  }[l];
}

// Chat text rewritten so that it sounds natural when read aloud.
function speakable(text, lang) {
  const l = langOrDefault(lang);
  const slots = {
    en: ['nine in the morning to twelve', 'twelve to five in the afternoon', 'five to nine in the evening'],
    hinglish: ['subah nau se barah baje', 'dopahar barah se paanch baje', 'shaam paanch se nau baje'],
  }[l];
  let out = String(text || '')
    .replace(/https?:\/\/\S+/g, l === 'en' ? 'the link in your chat' : '')
    .replace(/\(RTO\)/g, '')
    .replace(/\bReply\b/g, 'Say')
    .replace(/likhein/g, 'boliye')
    .replace(/लिखें/g, 'बोलें')
    .replace(/என அனுப்பவும்/g, 'என்று சொல்லவும்');
  if (slots) {
    out = out.replace(/9 AM to 12 PM/g, slots[0]).replace(/12 PM to 5 PM/g, slots[1]).replace(/5 PM to 9 PM/g, slots[2]);
    const names = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday', Jan: 'January', Feb: 'February', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };
    out = out.replace(/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Aug|Sep|Oct|Nov|Dec)\b(?=,| \d|\s*,|$)/g, (m) => names[m]);
  }
  return out;
}

function deliveryDayReminder({ lang, brand, slot, tomorrow = false }) {
  const l = langOrDefault(lang);
  const sLabel = formatSlotLabel(slot || 'morning', l);
  const text = {
    en: `Your ${brand} order is scheduled for delivery today (${sLabel}). Reply "can't be home" if you need to change it. Reply STOP to opt out.`,
    hi: `आपका ${brand} ऑर्डर आज (${sLabel}) डिलीवरी के लिए शेड्यूल है। अगर घर पर नहीं हैं तो "नहीं रहूँगा" लिखें। रोकने के लिए STOP लिखें।`,
    hinglish: `Aapka ${brand} order aaj (${sLabel}) deliver hone wala hai. Agar ghar par nahi hain to "can't be home" likhein. Rokne ke liye STOP likhein.`,
    ta: `உங்கள் ${brand} ஆர்டர் இன்று (${sLabel}) டெலிவரி செய்யப்பட உள்ளது. வீட்டில் இருக்க முடியாவிட்டால் "can't be home" என அனுப்பவும். நிறுத்த STOP என அனுப்பவும்.`,
  }[l];
  if (!tomorrow) return text;
  return text.replace('delivery today', 'delivery tomorrow').replace(' आज ', ' कल ').replace(' aaj ', ' kal ').replace(' இன்று ', ' நாளை ');
}

module.exports = {
  OPS_CONTACT,
  openingMessage,
  alreadyDone,
  paused,
  resumed,
  deliveryStatus,
  askNewChoice,
  confirmReattempt,
  reattemptDone,
  confirmAddress,
  addressDone,
  askAddressAgain,
  confirmPrepaid,
  prepaidDone,
  checkRefusalOnce,
  confirmRto,
  rtoDone,
  optOutDone,
  abuseClose,
  abuseAfterBooking,
  noPromiseRefusal,
  redirectToDelivery,
  askAgainUnclear,
  handoffToOps,
  reminderMessage,
  pastCutoffHandoff,
  callScript,
  deliveryDayReminder,
  requestStatus,
  teamReplies,
  askReminder,
  reminderSet,
  reminderCallScript,
  speakable,
};
