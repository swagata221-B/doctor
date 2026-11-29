import re
import secrets
import sqlite3
import unicodedata
from contextlib import contextmanager
from datetime import datetime, time, timedelta, timezone

DHAKA = timezone(timedelta(hours=6), 'Asia/Dhaka')
CAPACITY = 60
CANCELLED = 'দুঃখিত, এই সপ্তাহে ডাক্তার বসছেন না, সিরিয়াল এখন বন্ধ।'
DIRECT = 'কলটি ডাক্তারের ফোনে যাচ্ছে।'
BN_DIGITS = str.maketrans('0123456789', '০১২৩৪৫৬৭৮৯')
EN_DIGITS = str.maketrans('০১২৩৪৫৬৭৮৯', '0123456789')

SCHEMA = """
CREATE TABLE IF NOT EXISTS control (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL,
    generation INTEGER NOT NULL
);
INSERT OR IGNORE INTO control VALUES (1, 0, 0);
CREATE TABLE IF NOT EXISTS cancelled (clinic TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS appointments (
    clinic TEXT NOT NULL, serial INTEGER NOT NULL CHECK (serial BETWEEN 1 AND 60),
    phone TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
    age INTEGER NOT NULL, address TEXT NOT NULL,
    PRIMARY KEY (clinic, serial), UNIQUE (clinic, phone, name_key, age)
);
CREATE TABLE IF NOT EXISTS calls (
    id TEXT PRIMARY KEY, clinic TEXT NOT NULL, phone TEXT NOT NULL,
    generation INTEGER NOT NULL, stage TEXT NOT NULL, name TEXT, age INTEGER,
    address TEXT, serial INTEGER, ended INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_caller ON calls (clinic, phone);
"""


def clinic_date(now):
    now = now.astimezone(DHAKA)
    friday = now.date() + timedelta(days=(4 - now.weekday()) % 7)
    return friday


def phone_key(value):
    if not isinstance(value, str):
        raise ValueError('সঠিক কলার নম্বর দিন।')
    normalized = re.sub(r'[ ()-]', '', value.translate(EN_DIGITS))
    if re.fullmatch(r'01[3-9][0-9]{8}', normalized):
        return '+88' + normalized
    if normalized.startswith('00'):
        normalized = '+' + normalized[2:]
    if re.fullmatch(r'8801[3-9][0-9]{8}', normalized):
        normalized = '+' + normalized
    if not re.fullmatch(r'\+[1-9][0-9]{7,14}', normalized):
        raise ValueError('সঠিক কলার নম্বর দিন।')
    return normalized


def name_key(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def slot(serial):
    minutes = 9 * 60 + 30 + (serial - 1) * 7
    hours, minute = divmod(minutes, 60)
    period = 'সকাল' if hours < 12 else 'দুপুর' if hours < 15 else 'বিকেল'
    return f'{period} {hours % 12 or 12}:{minute:02}'.translate(BN_DIGITS)


def confirmation(serial):
    period, clock = slot(serial).split()
    hour, minute = clock.split(':')
    minute_text = f' বেজে {minute.lstrip("০")} মিনিটে' if minute != '০০' else 'টায়'
    number = str(serial).translate(BN_DIGITS)
    return f'আপনার সিরিয়াল {number} নম্বর। শুক্রবার {period} {hour}{minute_text} আসবেন।'


def age_label(months):
    years, remainder = divmod(months, 12)
    if years and remainder:
        return f'{years} বছর {remainder} মাস'.translate(BN_DIGITS)
    unit = 'বছর' if years else 'মাস'
    return f'{years or remainder} {unit}'.translate(BN_DIGITS)


class Booking:
    def __init__(self, path):
        self.path = path
        with self.transaction() as db:
            db.executescript(SCHEMA)

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()

    def state(self, db, now, clinic=None):
        clinic = clinic or clinic_date(now).isoformat()
        control = db.execute('SELECT enabled, generation FROM control').fetchone()
        cancelled = bool(db.execute(
            'SELECT 1 FROM cancelled WHERE clinic = ?', (clinic,)
        ).fetchone())
        count = db.execute(
            'SELECT COUNT(*) FROM appointments WHERE clinic = ?', (clinic,)
        ).fetchone()[0]
        friday = datetime.strptime(clinic, '%Y-%m-%d').date()
        start = datetime.combine(friday - timedelta(days=1), time(19), DHAKA)
        finish = datetime.combine(friday, time(9, 30), DHAKA)
        if not control['enabled']:
            mode = 'off'
        elif not start <= now < finish:
            mode = 'scheduled'
        elif cancelled:
            mode = 'cancelled'
        elif count >= CAPACITY:
            mode = 'full'
        else:
            mode = 'open'
        return dict(clinic=clinic, enabled=bool(control['enabled']), cancelled=cancelled,
                    generation=control['generation'], count=count, capacity=CAPACITY, mode=mode)

    def dashboard(self, now, change=None):
        with self.transaction() as db:
            clinic = clinic_date(now).isoformat()
            if change in ('enable', 'disable'):
                enabled = int(change == 'enable')
                db.execute(
                    'UPDATE control SET enabled = ?, generation = generation + 1 WHERE enabled != ?',
                    (enabled, enabled),
                )
            elif change == 'cancel':
                db.execute('INSERT OR IGNORE INTO cancelled VALUES (?)', (clinic,))
                db.execute(
                    'UPDATE calls SET ended = 1 WHERE clinic = ? AND ended = 0',
                    (clinic,),
                )
            elif change == 'restore':
                db.execute('DELETE FROM cancelled WHERE clinic = ?', (clinic,))
            elif change is not None:
                raise ValueError('অজানা পরিবর্তন।')
            state = self.state(db, now, clinic)
            rows = db.execute(
                'SELECT serial, phone, name, age, address FROM appointments '
                'WHERE clinic = ? ORDER BY serial', (clinic,)
            )
            state['appointments'] = [
                dict(row, time=slot(row['serial']), age_text=age_label(row['age'])) for row in rows
            ]
            return state

    @staticmethod
    def routed(mode):
        if mode == 'cancelled':
            return dict(route='announcement', message=CANCELLED, ended=True)
        return dict(route='doctor', reason=mode, message=DIRECT, ended=True)

    def start(self, now, phone):
        phone = phone_key(phone)
        with self.transaction() as db:
            state = self.state(db, now)
            if state['mode'] != 'open':
                return self.routed(state['mode'])
            previous = db.execute(
                'SELECT 1 FROM calls WHERE clinic = ? AND phone = ? LIMIT 1',
                (state['clinic'], phone),
            ).fetchone()
            call_id = secrets.token_urlsafe(24)
            db.execute(
                'INSERT INTO calls (id, clinic, phone, generation, stage) VALUES (?, ?, ?, ?, ?)',
                (call_id, state['clinic'], phone, state['generation'], 'name'),
            )
            intro = (
                'হ্যালো। আপনি প্রফেসর ডাঃ প্রণব কান্তি মল্লিকের চেম্বারে সিরিয়ালের জন্য কল করেছেন। '
                + ('এই নম্বর থেকে আগে কল এসেছিল। ' if previous else '')
            )
            return dict(call_id=call_id, route='agent', stage='name',
                        message=intro + 'যার জন্য সিরিয়াল নেবেন, তার পুরো নাম বলুন।')

    @staticmethod
    def prompt(call):
        stage = call['stage']
        if stage == 'name':
            return 'শিশুর পুরো নাম বলবেন?'
        if stage == 'age':
            return 'বাচ্চার বয়স কত বছর বা কত মাস?'
        if stage == 'address':
            return 'বাচ্চার ঠিকানাটা বলবেন?'
        if stage == 'resume':
            return 'আগের কলের ঠিকানাটা রেখে বুকিং শেষ করব? চাইলে নতুন ঠিকানাও বলতে পারেন।'
        if stage == 'confirm':
            label = age_label(call['age'])
            return f"নাম {call['name']}। বয়স {label}। ঠিকানা {call['address']}। তথ্যগুলো ঠিক আছে?"
        return confirmation(call['serial']) + ' সিরিয়াল আর সময় ঠিকমতো শুনতে পেরেছেন?'

    def turn(self, now, call_id, action, value=None, interpreter=None):
        with self.transaction() as db:
            call = db.execute('SELECT * FROM calls WHERE id = ?', (call_id,)).fetchone()
            if not call:
                raise ValueError('কলটি পাওয়া যায়নি।')
            call = dict(call)
            state = self.state(db, now, call['clinic'])
            if (not state['enabled'] or call['generation'] != state['generation']
                    or state['mode'] == 'scheduled'):
                return self.routed('off' if state['mode'] != 'scheduled' else 'scheduled')
            if state['cancelled']:
                return self.routed('cancelled')
            if call['ended']:
                return dict(route='ended', ended=True, message='কল শেষ হয়েছে।')
            if action == 'hangup':
                db.execute('UPDATE calls SET ended = 1 WHERE id = ?', (call_id,))
                return dict(route='ended', ended=True, message='কল শেষ হয়েছে।')
            if state['mode'] == 'full' and call['stage'] != 'booked':
                return self.routed('full')

            if interpreter is not None:
                action, value = interpreter(call['stage'], value)
            response = self.advance(db, call, action, value)
            db.execute(
                'UPDATE calls SET stage = ?, name = ?, age = ?, address = ?, serial = ?, ended = ? '
                'WHERE id = ?',
                tuple(call[key] for key in ('stage', 'name', 'age', 'address', 'serial', 'ended'))
                + (call_id,),
            )
            return dict(route='agent', stage=call['stage'], ended=bool(call['ended']),
                        message=response or self.prompt(call),
                        **(dict(serial=call['serial'], time=slot(call['serial']))
                           if call['serial'] else {}))

    def advance(self, db, call, action, value):
        stage = call['stage']
        if action == 'silence':
            return 'আপনি কি শুনতে পাচ্ছেন? ' + self.prompt(call)
        if stage == 'booked':
            return self.after_booking(call, action)
        if action == 'clarify_confirmation' and stage == 'confirm':
            return 'তথ্যগুলো ঠিক হলে বলুন বুক করে দিন। কোনোটা ভুল হলে বলুন কোনটা বদলাব।'
        if action == 'unclear':
            return 'কথাটা ঠিক বুঝতে পারিনি। ' + self.prompt(call)
        if action == 'repeat':
            return None
        if action == 'correct' and stage in ('confirm', 'resume'):
            if value not in ('name', 'age', 'address'):
                return 'কোনটা ঠিক করে বলবেন? নাম, বয়স, নাকি ঠিকানা?'
            call['stage'] = value
            return None
        if action == 'name' and stage == 'name':
            call.update(name=clean_field(value, 100), stage='age')
        elif action == 'age' and stage == 'age':
            if type(value) is not int or not 0 <= value <= 216:
                return 'বয়সটা মাস বা বছরে আরেকবার বলবেন?'
            call['age'] = value
            self.check_identity(db, call)
        elif action == 'address' and stage in ('address', 'resume'):
            call.update(address=clean_field(value, 250), stage='confirm')
        elif action == 'yes' and stage == 'resume':
            call['stage'] = 'confirm'
        elif action == 'no' and stage == 'resume':
            call.update(address=None, stage='address')
        elif action == 'yes' and stage == 'confirm':
            self.book(db, call)
        elif action == 'no' and stage == 'confirm':
            return 'কোনটা ঠিক করে বলবেন? নাম, বয়স, নাকি ঠিকানা?'
        else:
            return 'কথাটা ঠিক বুঝতে পারিনি। ' + self.prompt(call)
        return None

    @staticmethod
    def after_booking(call, action):
        serial = call['serial']
        if action == 'yes':
            call['ended'] = 1
            return 'ধন্যবাদ। ভালো থাকবেন।'
        if action == 'clarify_booking':
            return 'সিরিয়াল বা সময় আবার বলব? শুনতে পেলে বলুন, শুনেছি।'
        if action == 'repeat_serial':
            return f'আপনার সিরিয়াল {str(serial).translate(BN_DIGITS)} নম্বর।'
        if action == 'repeat_time':
            return confirmation(serial).split('। ', 1)[1]
        if action == 'reschedule':
            return confirmation(serial) + ' সময় বদলানোর জন্য ডাক্তারের সঙ্গে কথা বলবেন।'
        return confirmation(serial) + ' সিরিয়াল আর সময় ঠিকমতো শুনতে পেরেছেন?'

    @staticmethod
    def check_identity(db, call):
        identity = (call['clinic'], call['phone'], name_key(call['name']), call['age'])
        existing = db.execute(
            'SELECT serial FROM appointments WHERE clinic = ? AND phone = ? '
            'AND name_key = ? AND age = ?', identity,
        ).fetchone()
        if existing:
            call.update(stage='booked', serial=existing['serial'])
            return
        # A corrected age can keep the address already given on this call.
        if call['address']:
            call['stage'] = 'confirm'
            return
        # Compare Unicode names in Python so case folding is identical to booking lookup.
        draft = db.execute(
            'SELECT name, address FROM calls WHERE clinic = ? AND phone = ? AND age = ? '
            'AND generation = ? AND address IS NOT NULL AND serial IS NULL '
            'AND stage = ? AND id != ? ORDER BY rowid DESC',
            (call['clinic'], call['phone'], call['age'], call['generation'], 'confirm', call['id']),
        )
        address = next((row['address'] for row in draft if name_key(row['name']) == identity[2]), None)
        call.update(stage='resume' if address else 'address', address=address)

    @staticmethod
    def book(db, call):
        identity = (call['clinic'], call['phone'], name_key(call['name']), call['age'])
        existing = db.execute(
            'SELECT serial FROM appointments WHERE clinic = ? AND phone = ? '
            'AND name_key = ? AND age = ?', identity,
        ).fetchone()
        if existing:
            call.update(stage='booked', serial=existing['serial'])
            return
        serial = db.execute(
            'SELECT COALESCE(MAX(serial), 0) + 1 FROM appointments WHERE clinic = ?',
            (call['clinic'],),
        ).fetchone()[0]
        db.execute(
            'INSERT INTO appointments (clinic, serial, phone, name, name_key, age, address) '
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
            (call['clinic'], serial, call['phone'], call['name'], identity[2], call['age'], call['address']),
        )
        call.update(stage='booked', serial=serial)


def clean_field(value, limit):
    if not isinstance(value, str):
        raise ValueError('তথ্যটা আরেকবার বলবেন?')
    value = ' '.join(value.split())
    if not 1 <= len(value) <= limit or not any(character.isalpha() for character in value):
        raise ValueError('তথ্যটা আরেকবার বলবেন?')
    return value
