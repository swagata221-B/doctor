const EN_DIGITS = {
  '০': '0', '১': '1', '২': '2', '৩': '3', '৪': '4',
  '৫': '5', '৬': '6', '৭': '7', '৮': '8', '৯': '9',
};

export function toEnDigits(text) {
  return text.replace(/[০-৯]/g, (ch) => EN_DIGITS[ch]);
}

const NUMBERS = {
  'শূন্য': 0, 'এক': 1, 'দুই': 2, 'তিন': 3, 'চার': 4, 'পাঁচ': 5, 'ছয়': 6,
  'ছয়': 6, 'সাত': 7, 'আট': 8, 'নয়': 9, 'নয়': 9, 'দশ': 10, 'এগারো': 11,
  'এগার': 11, 'বারো': 12, 'তেরো': 13, 'চৌদ্দ': 14, 'পনেরো': 15, 'ষোল': 16,
  'ষোলো': 16, 'সতেরো': 17, 'আঠারো': 18, 'বিশ': 20, 'চব্বিশ': 24,
};

export function ageMonths(rawText) {
  let text = toEnDigits(rawText).toLowerCase();
  for (const [phrase, count] of [['দেড়', '1.5'], ['দেড়', '1.5'], ['আড়াই', '2.5'], ['আড়াই', '2.5']]) {
    text = text.replaceAll(phrase, count);
  }
  const parseNum = (value) => {
    if (/^\d{1,3}(?:\.5)?$/.test(value)) return Number.parseFloat(value);
    return Object.hasOwn(NUMBERS, value) ? NUMBERS[value] : null;
  };
  let total = 0;
  let found = false;
  const re = /(\S+?)\s*(বছর|মাস|years?|months?)(?=\s|$|[।,.])/g;
  for (const match of text.matchAll(re)) {
    const amount = parseNum(match[1]);
    if (amount === null) return null;
    found = true;
    const isYear = match[2].startsWith('বছর') || match[2].startsWith('year');
    total += amount * (isYear ? 12 : 1);
  }
  if (found) {
    return Number.isInteger(total) ? total : null;
  }
  const stripped = text.replace(/^[ ।,.]+|[ ।,.]+$/g, '');
  const value = parseNum(stripped);
  return value !== null ? Math.trunc(value * 12) : null;
}

const YES = '(?:হ্যাঁ|হ্যা|হাঁ|হা|জি|জ্বি|জী|জ্বী|yes|yep|yeah|yup|hae|ha+a+n?|han|hya|hy[aá]n|ji|jii|jee|jwi)';
const AGREEMENT =
  '(?:(?:সব(?:ই|গুলো)? |একদম )?(?:ঠিক(?:ই)?(?: আছে)?|সঠিক(?: আছে)?)' +
  '|কোনো ভুল নেই|কোন ভুল নেই|কোনো সমস্যা নেই|ওটাই ঠিক|সব মিলে গেছে' +
  '|(?:shob |sob |ekdom )?(?:thik(?: (?:ache|ase|achhe))?|tik(?: (?:ache|ase))?)' +
  '|ok(?:ay)?|alright|correct|all correct|everything is correct|all good|no problem)';
const ACKNOWLEDGEMENT = '(?:শুনেছি|শুনছি|বুঝেছি|শুনতে পেরেছি|বুঝতে পেরেছি|বুঝতে পারছি|শুনতে পাচ্ছি|পারছি|পেরেছি|পাইছি|got it|understood)';
const PROCEED = '(?:আগেরটাই রাখুন|সিরিয়াল দিন|বুক করে দিন|বুকিং করুন|book it|go ahead)';

const NO = /(?:^|\s)(?:না|নাহ|নাঃ|না গো|না ভাই|না আপু|no|nope|nah|na|naa+|ভুল(?: হয়েছে| আছে)?|ঠিক নেই|ঠিক না|ঠিক হয়নি|ঠিক নাই|সঠিক না|not correct|not right|incorrect|not okay|not ok|(?:thik|tik) (?:na|nai|nei|hoyni)|bhul(?: hoise| hoyeche)?|vul(?: hoise| hoyeche)?)(?=$|\s)/;
const DOUBT = /(?:^|\s)(?:কিন্তু|তবে|হয়তো|মনে হয়|নিশ্চিত না|নিশ্চিত নই|হতে পারে|দেখি|একটু দাঁড়ান|but|maybe|probably|not sure|i think|wait|kintu|tobe|hoyto|mone hoy|sure na)(?=$|\s)/;
const FIELD = /(?:^|\s)(?:(?<name>নাম(?:টা|টি)?|name|naam|nam)|(?<age>বয়স(?:টা|টি)?|বয়স(?:টা|টি)?|age|boyos|boyosh|boyesh)|(?<address>ঠিকানা(?:টা|টি)?|address|thikana|thikanaa|tikana))(?=$|\s)/g;
const EDIT = /ভুল|বদল|ঠিক কর|সংশোধন|সঠিক করা|বলেছিলাম|হবে|(?:^|\s)(?:wrong|change|correct|fix|update|correction|bhul|vul|bodlao|bodlan|shodhon|hobe)(?=$|\s)/;
const REPEAT = /কী বললেন|কি বললেন|কত বললেন|আরেকবার বল|আবার বল|বুঝিনি|শুনিনি|শুনতে পাইনি|শুনতে পাচ্ছি না|শোনা যায়নি|শোনা যায়নি|say that again|repeat|didn.?t hear|abar bol|arekbar bol|bujhini|shunini/;

function replyWords(text) {
  const normalized = text.toLowerCase().normalize('NFC');
  return normalized.replace(/[।,.:;!?…–—-]+/g, ' ').trim().split(/\s+/).filter(Boolean).join(' ');
}

function confirmationReply(stage, text, words) {
  if (REPEAT.test(words) || ['অ্যাঁ', 'অ্যা', 'হ্যাঁ বলুন', 'আবার', 'বলুন', 'কি', 'কী', 'huh'].includes(words)) {
    return ['repeat', null];
  }
  if (text.includes('?') || text.includes('？')) return ['unclear', null];

  const accepted = stage === 'booked'
    ? `${AGREEMENT}|${PROCEED}|${ACKNOWLEDGEMENT}`
    : `${AGREEMENT}|${PROCEED}`;
  // Only allow speech-recognition fillers when a complete acknowledgement follows.
  const prefix = stage === 'booked' ? `(?:(?:${YES}|সি|আ|অ্যা|অ্যাঁ|হুম) )*` : `(?:${YES} )*`;
  const fullYesRe = new RegExp(`^(?:${prefix}${YES}|${prefix}(?:${accepted}))$`);
  if (fullYesRe.test(words)) return ['yes', null];

  const fields = new Set();
  for (const match of words.matchAll(FIELD)) {
    if (match.groups?.name) fields.add('name');
    else if (match.groups?.age) fields.add('age');
    else if (match.groups?.address) fields.add('address');
  }
  const denied = NO.test(words);
  const editing = EDIT.test(words);
  if (stage !== 'booked' && (editing || denied)) {
    if (fields.size === 1) return ['correct', fields.values().next().value];
    if (fields.size > 1) return ['correct', null];
  }
  if (DOUBT.test(words)) return ['unclear', null];
  if (denied || (stage === 'resume' && new Set(['নতুন ঠিকানা', 'new address', 'notun thikana']).has(words))) {
    return ['no', null];
  }
  return ['unclear', null];
}

export function interpret(stage, rawText) {
  const text = String(rawText ?? '').trim().split(/\s+/).filter(Boolean).join(' ');
  const query = text.toLowerCase().replace(/^[ ।,.!?]+|[ ।,.!?]+$/g, '');
  const words = replyWords(text);
  if (!words) return ['silence', null];

  const [intent, field] = confirmationReply(stage, text, words);
  if (stage === 'booked') {
    const unsure = /না|নাকি|কি|কী|কত|কয়|কয়|কখন|বল|বুঝি|শুনি|\?|মিনিট|what|when|which|again|repeat|koy|koto|\d/.test(query + text.slice(-1));
    if (intent === 'yes') return ['yes', null];
    if (/অন্য (সময়|সময়)|আগে আস|পরে আস|সম(?:য়|য়|য).*বদল|change (?:the )?time|reschedule/.test(query)) {
      return ['reschedule', null];
    }
    const asksTime = /কয়ট|কয়ট|কখন|মিনিট|বাজ|বেজ|সময়|সময়|সকাল|দুপুর|বিকেল|\btime\b|koytay|koitay|kokhon/.test(query);
    const asksSerial = /সিরি(?:য়|য়|য)াল|নম্বর|নাম্বার|\bserial\b|\bnumber\b|nombor/.test(query);
    if (unsure && Boolean(asksTime) !== Boolean(asksSerial)) {
      return [asksTime ? 'repeat_time' : 'repeat_serial', null];
    }
    if (intent === 'repeat' || intent === 'no' || unsure) return ['repeat', null];
    return ['clarify_booking', null];
  }

  if (stage === 'confirm') {
    if (intent === 'unclear') return ['clarify_confirmation', null];
    return [intent, field];
  }

  if (stage === 'resume') {
    if (intent !== 'unclear') return [intent, field];
    if (DOUBT.test(words) || text.includes('?') || text.includes('？')) {
      return ['unclear', null];
    }
  }

  if (
    new Set(['কি', 'কী', 'হ্যালো', 'হ্যাল্লো', 'হেলো', 'hello', 'আবার', 'বলুন', 'হুম', 'জি']).has(query) ||
    REPEAT.test(words) ||
    text.endsWith('?')
  ) {
    return ['repeat', null];
  }

  if (stage === 'age') {
    const age = ageMonths(query);
    return age !== null ? ['age', age] : ['unclear', null];
  }

  if ((stage === 'name' || stage === 'address' || stage === 'resume') && intent !== 'yes' && intent !== 'no') {
    const outField = stage === 'name' ? 'name' : 'address';
    const stripped = text.replace(
      /^(?:(?:আমার |বাচ্চার |শিশুর |ওর )?(?:নাম|ঠিকানা)(?: হচ্ছে| হলো)?\s*[:,-]?\s+|ওর বয়স )/,
      '',
    );
    return [outField, stripped];
  }

  return ['unclear', null];
}
