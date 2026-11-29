"""Turn interpreter for the local Bengali call simulator."""

import re
import unicodedata

from booking import EN_DIGITS

NUMBERS = {
    'শূন্য': 0, 'এক': 1, 'দুই': 2, 'তিন': 3, 'চার': 4, 'পাঁচ': 5, 'ছয়': 6,
    'ছয়': 6, 'সাত': 7, 'আট': 8, 'নয়': 9, 'নয়': 9, 'দশ': 10, 'এগারো': 11,
    'এগার': 11, 'বারো': 12, 'তেরো': 13, 'চৌদ্দ': 14, 'পনেরো': 15, 'ষোল': 16,
    'ষোলো': 16, 'সতেরো': 17, 'আঠারো': 18, 'বিশ': 20, 'চব্বিশ': 24,
}


def age_months(text):
    text = text.translate(EN_DIGITS).lower()
    for phrase, count in {'দেড়': '1.5', 'দেড়': '1.5', 'আড়াই': '2.5', 'আড়াই': '2.5'}.items():
        text = text.replace(phrase, count)

    def number(value):
        if re.fullmatch(r'\d{1,3}(?:\.5)?', value):
            return float(value)
        return NUMBERS.get(value)

    total = 0
    found = False
    for value, unit in re.findall(r'(\S+?)\s*(বছর|মাস|years?|months?)(?=\s|$|[।,.])', text):
        amount = number(value)
        if amount is None:
            return None
        found = True
        total += amount * (12 if unit.startswith(('বছর', 'year')) else 1)
    if found:
        return int(total) if int(total) == total else None
    value = number(text.strip(' ।,.'))
    return int(value * 12) if value is not None else None


# Match complete replies. A yes inside a question or a qualified statement cannot commit.
YES = r'(?:হ্যাঁ|হ্যা|হাঁ|হা|জি|জ্বি|জী|জ্বী|yes|yep|yeah|yup|hae|ha+a+n?|han|hya|hy[aá]n|ji|jii|jee|jwi)'
AGREEMENT = (
    r'(?:(?:সব(?:ই|গুলো)? |একদম )?(?:ঠিক(?:ই)?(?: আছে)?|সঠিক(?: আছে)?)'
    r'|কোনো ভুল নেই|কোন ভুল নেই|কোনো সমস্যা নেই|ওটাই ঠিক|সব মিলে গেছে'
    r'|(?:shob |sob |ekdom )?(?:thik(?: (?:ache|ase|achhe))?|tik(?: (?:ache|ase))?)'
    r'|ok(?:ay)?|alright|correct|all correct|everything is correct|all good|no problem)'
)
ACKNOWLEDGEMENT = (
    r'(?:শুনেছি|শুনছি|বুঝেছি|শুনতে পেরেছি|বুঝতে পেরেছি|বুঝতে পারছি|শুনতে পাচ্ছি'
    r'|পারছি|পেরেছি|পাইছি|got it|understood)'
)
PROCEED = r'(?:আগেরটাই রাখুন|সিরিয়াল দিন|বুক করে দিন|বুকিং করুন|book it|go ahead)'
NO = re.compile(
    r'(?<!\S)(?:না|নাহ|নাঃ|না গো|না ভাই|না আপু|no|nope|nah|na|naa+|ভুল(?: হয়েছে| আছে)?'
    r'|ঠিক নেই|ঠিক না|ঠিক হয়নি|ঠিক নাই|সঠিক না|not correct|not right|incorrect'
    r'|not okay|not ok|(?:thik|tik) (?:na|nai|nei|hoyni)|bhul(?: hoise| hoyeche)?|vul(?: hoise| hoyeche)?)(?!\S)'
)
DOUBT = re.compile(
    r'(?<!\S)(?:কিন্তু|তবে|হয়তো|মনে হয়|নিশ্চিত না|নিশ্চিত নই|হতে পারে|দেখি|একটু দাঁড়ান'
    r'|but|maybe|probably|not sure|i think|wait|kintu|tobe|hoyto|mone hoy|sure na)(?!\S)'
)
FIELD = re.compile(
    r'(?<!\S)(?:(?P<name>নাম(?:টা|টি)?|name|naam|nam)'
    r'|(?P<age>বয়স(?:টা|টি)?|বয়স(?:টা|টি)?|age|boyos|boyosh|boyesh)'
    r'|(?P<address>ঠিকানা(?:টা|টি)?|address|thikana|thikanaa|tikana))(?!\S)'
)
EDIT = re.compile(
    r'ভুল|বদল|ঠিক কর|সংশোধন|সঠিক করা|বলেছিলাম|হবে'
    r'|(?<!\S)(?:wrong|change|correct|fix|update|correction|bhul|vul|bodlao|bodlan|shodhon|hobe)(?!\S)'
)
REPEAT = re.compile(
    r'কী বললেন|কি বললেন|কত বললেন|আরেকবার বল|আবার বল|বুঝিনি|শুনিনি|শুনতে পাইনি'
    r'|শুনতে পাচ্ছি না|শোনা যায়নি|শোনা যায়নি|say that again|repeat|didn.?t hear'
    r'|abar bol|arekbar bol|bujhini|shunini'
)


def reply_words(text):
    text = unicodedata.normalize('NFC', text.casefold())
    return ' '.join(re.sub(r'[।,.:;!?…–—-]+', ' ', text).split())


def confirmation_reply(stage, text, words):
    if REPEAT.search(words) or words in {'অ্যাঁ', 'অ্যা', 'হ্যাঁ বলুন', 'আবার', 'বলুন', 'কি', 'কী', 'huh'}:
        return 'repeat', None
    if '?' in text or '？' in text:
        return 'unclear', None
    # "জি, বুঝেছি" acknowledges playback after booking. It is not a booking approval.
    accepted = AGREEMENT + '|' + PROCEED
    if stage == 'booked':
        accepted += '|' + ACKNOWLEDGEMENT
    # Speech recognition sometimes transcribes the opening "জি" as "সি".
    # Treat it as a filler only when a complete acknowledgement follows.
    prefix = rf'(?:(?:{YES}|সি|আ|অ্যা|অ্যাঁ|হুম) )*' if stage == 'booked' else rf'(?:{YES} )*'
    if re.fullmatch(rf'(?:{prefix}{YES}|{prefix}(?:{accepted}))', words):
        return 'yes', None
    fields = {match.lastgroup for match in FIELD.finditer(words)}
    denied = bool(NO.search(words))
    editing = bool(EDIT.search(words))
    if stage != 'booked' and (editing or denied):
        if len(fields) == 1:
            return 'correct', fields.pop()
        if fields:
            return 'correct', None
    if DOUBT.search(words):
        return 'unclear', None
    if denied or (stage == 'resume' and words in {'নতুন ঠিকানা', 'new address', 'notun thikana'}):
        return 'no', None
    return 'unclear', None


def interpret(stage, text):
    text = ' '.join(text.strip().split())
    query = text.casefold().strip(' ।,.!?')
    words = reply_words(text)
    if not words:
        return 'silence', None
    intent, field = confirmation_reply(stage, text, words)
    if stage == 'booked':
        unsure = re.search(r'না|নাকি|কি|কী|কত|কয়|কয়|কখন|বল|বুঝি|শুনি|\?|মিনিট|what|when|which|again|repeat|koy|koto|\d', query + text[-1:])
        if intent == 'yes':
            return 'yes', None
        if re.search(r'অন্য (সময়|সময়)|আগে আস|পরে আস|সম(?:য়|য়|য).*বদল|change (?:the )?time|reschedule', query):
            return 'reschedule', None
        asks_time = re.search(r'কয়ট|কয়ট|কখন|মিনিট|বাজ|বেজ|সময়|সময়|সকাল|দুপুর|বিকেল|\btime\b|koytay|koitay|kokhon', query)
        asks_serial = re.search(r'সিরি(?:য়|য়|য)াল|নম্বর|নাম্বার|\bserial\b|\bnumber\b|nombor', query)
        if unsure and bool(asks_time) != bool(asks_serial):
            return ('repeat_time' if asks_time else 'repeat_serial'), None
        if intent in {'repeat', 'no'} or unsure:
            return 'repeat', None
        return 'clarify_booking', None
    if stage == 'confirm':
        if intent == 'unclear':
            return 'clarify_confirmation', None
        return intent, field
    if stage == 'resume':
        if intent != 'unclear':
            return intent, field
        if DOUBT.search(words) or '?' in text or '？' in text:
            return 'unclear', None
    if (query in {'কি', 'কী', 'হ্যালো', 'হ্যাল্লো', 'হেলো', 'hello', 'আবার', 'বলুন', 'হুম', 'জি'}
            or REPEAT.search(words)
            or text.endswith('?')):
        return 'repeat', None
    if stage == 'age':
        age = age_months(query)
        return ('age', age) if age is not None else ('unclear', None)
    if stage in ('name', 'address', 'resume') and intent not in {'yes', 'no'}:
        field = 'name' if stage == 'name' else 'address'
        prefixes = r'^(?:(?:আমার |বাচ্চার |শিশুর |ওর )?(?:নাম|ঠিকানা)(?: হচ্ছে| হলো)?\s*[:,-]?\s+|ওর বয়স )'
        return field, re.sub(prefixes, '', text)
    return 'unclear', None
