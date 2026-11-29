import { toEnDigits } from './dialogue.js';

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const CAPACITY = 60;
const CANCELLED = 'দুঃখিত, এই সপ্তাহে ডাক্তার বসছেন না, সিরিয়াল এখন বন্ধ।';
const DIRECT = 'কলটি ডাক্তারের ফোনে যাচ্ছে।';

const BN_DIGITS = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

export function toBnDigits(value) {
  return String(value).replace(/\d/g, (d) => BN_DIGITS[Number(d)]);
}

export function clinicDate(nowMs) {
  const dhaka = new Date(nowMs + DHAKA_OFFSET_MS);
  const daysUntilFriday = (5 - dhaka.getUTCDay() + 7) % 7;
  const friday = new Date(Date.UTC(
    dhaka.getUTCFullYear(),
    dhaka.getUTCMonth(),
    dhaka.getUTCDate() + daysUntilFriday,
  ));
  return friday.toISOString().slice(0, 10);
}

export function parseDemoTime(raw) {
  if (!raw || typeof raw !== 'string') return Date.now();
  const hasZone = /[Zz]|[+-]\d{2}:\d{2}$/.test(raw);
  const parsed = Date.parse(hasZone ? raw : `${raw}+06:00`);
  if (Number.isNaN(parsed)) throw new Error('অনুরোধের তথ্য ঠিক নেই।');
  return parsed;
}

export function phoneKey(value) {
  if (typeof value !== 'string') throw new Error('সঠিক কলার নম্বর দিন।');
  let normalized = toEnDigits(value).replace(/[ ()-]/g, '');
  if (/^01[3-9]\d{8}$/.test(normalized)) return '+88' + normalized;
  if (normalized.startsWith('00')) normalized = '+' + normalized.slice(2);
  if (/^8801[3-9]\d{8}$/.test(normalized)) normalized = '+' + normalized;
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) throw new Error('সঠিক কলার নম্বর দিন।');
  return normalized;
}

export function nameKey(value) {
  return value.normalize('NFKC').toLowerCase().trim().split(/\s+/).join(' ');
}

export function slot(serial) {
  const minutes = 9 * 60 + 30 + (serial - 1) * 7;
  const hours = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const period = hours < 12 ? 'সকাল' : hours < 15 ? 'দুপুর' : 'বিকেল';
  const hour12 = hours % 12 || 12;
  const minStr = String(minute).padStart(2, '0');
  return toBnDigits(`${period} ${hour12}:${minStr}`);
}

export function confirmation(serial) {
  const [period, clock] = slot(serial).split(' ');
  const [hour, minute] = clock.split(':');
  const trimmedMinute = minute.replace(/^০+/, '');
  const minuteText = minute !== '০০' ? ` বেজে ${trimmedMinute} মিনিটে` : 'টায়';
  return `আপনার সিরিয়াল ${toBnDigits(serial)} নম্বর। শুক্রবার ${period} ${hour}${minuteText} আসবেন।`;
}

export function ageLabel(months) {
  const years = Math.floor(months / 12);
  const remainder = months % 12;
  if (years && remainder) return toBnDigits(`${years} বছর ${remainder} মাস`);
  const unit = years ? 'বছর' : 'মাস';
  return toBnDigits(`${years || remainder} ${unit}`);
}

export function cleanField(value, limit) {
  if (typeof value !== 'string') throw new Error('তথ্যটা আরেকবার বলবেন?');
  const cleaned = value.trim().split(/\s+/).filter(Boolean).join(' ');
  if (cleaned.length < 1 || cleaned.length > limit || !/\p{L}/u.test(cleaned)) {
    throw new Error('তথ্যটা আরেকবার বলবেন?');
  }
  return cleaned;
}

function randomCallId() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export class Booking {
  constructor(db) {
    this.db = db;
  }

  async state(nowMs, clinicOverride = null) {
    const clinic = clinicOverride || clinicDate(nowMs);
    const control = await this.db
      .prepare('SELECT enabled, generation FROM control WHERE id = 1')
      .first();
    const cancelledRow = await this.db
      .prepare('SELECT 1 AS ok FROM cancelled WHERE clinic = ?')
      .bind(clinic)
      .first();
    const countRow = await this.db
      .prepare('SELECT COUNT(*) AS cnt FROM appointments WHERE clinic = ?')
      .bind(clinic)
      .first();

    const cancelled = Boolean(cancelledRow);
    const count = Number(countRow?.cnt ?? 0);
    const [y, m, d] = clinic.split('-').map(Number);
    const startMs = Date.UTC(y, m - 1, d - 1, 19 - 6, 0, 0);
    const finishMs = Date.UTC(y, m - 1, d, 9 - 6, 30, 0);

    let mode;
    if (!control?.enabled) mode = 'off';
    else if (!(startMs <= nowMs && nowMs < finishMs)) mode = 'scheduled';
    else if (cancelled) mode = 'cancelled';
    else if (count >= CAPACITY) mode = 'full';
    else mode = 'open';

    return {
      clinic,
      enabled: Boolean(control?.enabled),
      cancelled,
      generation: Number(control?.generation ?? 0),
      count,
      capacity: CAPACITY,
      mode,
    };
  }

  async dashboard(nowMs, change = null) {
    const clinic = clinicDate(nowMs);
    if (change === 'enable' || change === 'disable') {
      const enabled = change === 'enable' ? 1 : 0;
      await this.db
        .prepare('UPDATE control SET enabled = ?, generation = generation + 1 WHERE enabled != ?')
        .bind(enabled, enabled)
        .run();
    } else if (change === 'cancel') {
      await this.db.batch([
        this.db.prepare('INSERT OR IGNORE INTO cancelled VALUES (?)').bind(clinic),
        this.db.prepare('UPDATE calls SET ended = 1 WHERE clinic = ? AND ended = 0').bind(clinic),
      ]);
    } else if (change === 'restore') {
      await this.db.prepare('DELETE FROM cancelled WHERE clinic = ?').bind(clinic).run();
    } else if (change !== null && change !== undefined) {
      throw new Error('অজানা পরিবর্তন।');
    }

    const state = await this.state(nowMs, clinic);
    const { results } = await this.db
      .prepare(
        'SELECT serial, phone, name, age, address FROM appointments WHERE clinic = ? ORDER BY serial',
      )
      .bind(clinic)
      .all();

    state.appointments = (results || []).map((row) => ({
      ...row,
      time: slot(row.serial),
      age_text: ageLabel(row.age),
    }));
    return state;
  }

  static routed(mode) {
    if (mode === 'cancelled') {
      return { route: 'announcement', message: CANCELLED, ended: true };
    }
    return { route: 'doctor', reason: mode, message: DIRECT, ended: true };
  }

  async start(nowMs, rawPhone) {
    const phone = phoneKey(rawPhone);
    const state = await this.state(nowMs);
    if (state.mode !== 'open') return Booking.routed(state.mode);

    const previous = await this.db
      .prepare('SELECT 1 AS ok FROM calls WHERE clinic = ? AND phone = ? LIMIT 1')
      .bind(state.clinic, phone)
      .first();

    const callId = randomCallId();
    await this.db
      .prepare('INSERT INTO calls (id, clinic, phone, generation, stage) VALUES (?, ?, ?, ?, ?)')
      .bind(callId, state.clinic, phone, state.generation, 'name')
      .run();

    const intro =
      'হ্যালো। আপনি প্রফেসর ডাঃ প্রণব কান্তি মল্লিকের চেম্বারে সিরিয়ালের জন্য কল করেছেন। ' +
      (previous ? 'এই নম্বর থেকে আগে কল এসেছিল। ' : '');

    return {
      call_id: callId,
      route: 'agent',
      stage: 'name',
      message: intro + 'যার জন্য সিরিয়াল নেবেন, তার পুরো নাম বলুন।',
    };
  }

  static prompt(call) {
    const stage = call.stage;
    if (stage === 'name') return 'শিশুর পুরো নাম বলবেন?';
    if (stage === 'age') return 'বাচ্চার বয়স কত বছর বা কত মাস?';
    if (stage === 'address') return 'বাচ্চার ঠিকানাটা বলবেন?';
    if (stage === 'resume') {
      return 'আগের কলের ঠিকানাটা রেখে বুকিং শেষ করব? চাইলে নতুন ঠিকানাও বলতে পারেন।';
    }
    if (stage === 'confirm') {
      const label = ageLabel(call.age);
      return `নাম ${call.name}। বয়স ${label}। ঠিকানা ${call.address}। তথ্যগুলো ঠিক আছে?`;
    }
    return confirmation(call.serial) + ' সিরিয়াল আর সময় ঠিকমতো শুনতে পেরেছেন?';
  }

  async turn(nowMs, callId, action, value = null, interpreter = null) {
    const call = await this.db
      .prepare('SELECT * FROM calls WHERE id = ?')
      .bind(callId ?? '')
      .first();
    if (!call) throw new Error('কলটি পাওয়া যায়নি।');

    const state = await this.state(nowMs, call.clinic);
    if (!state.enabled || call.generation !== state.generation || state.mode === 'scheduled') {
      return Booking.routed(state.mode !== 'scheduled' ? 'off' : 'scheduled');
    }
    if (state.cancelled) return Booking.routed('cancelled');
    if (call.ended) return { route: 'ended', ended: true, message: 'কল শেষ হয়েছে।' };
    if (action === 'hangup') {
      await this.db.prepare('UPDATE calls SET ended = 1 WHERE id = ?').bind(callId).run();
      return { route: 'ended', ended: true, message: 'কল শেষ হয়েছে।' };
    }
    if (state.mode === 'full' && call.stage !== 'booked') {
      return Booking.routed('full');
    }

    let resolvedAction = action;
    let resolvedValue = value;
    if (interpreter) {
      [resolvedAction, resolvedValue] = interpreter(call.stage, value);
    }

    const response = await this.advance(call, resolvedAction, resolvedValue);
    await this.db
      .prepare(
        'UPDATE calls SET stage = ?, name = ?, age = ?, address = ?, serial = ?, ended = ? WHERE id = ?',
      )
      .bind(
        call.stage,
        call.name ?? null,
        call.age ?? null,
        call.address ?? null,
        call.serial ?? null,
        call.ended ?? 0,
        callId,
      )
      .run();

    const result = {
      route: 'agent',
      stage: call.stage,
      ended: Boolean(call.ended),
      message: response || Booking.prompt(call),
    };
    if (call.serial) {
      result.serial = call.serial;
      result.time = slot(call.serial);
    }
    return result;
  }

  async advance(call, action, value) {
    const stage = call.stage;
    if (action === 'silence') {
      return 'আপনি কি শুনতে পাচ্ছেন? ' + Booking.prompt(call);
    }
    if (stage === 'booked') return Booking.afterBooking(call, action);
    if (action === 'clarify_confirmation' && stage === 'confirm') {
      return 'তথ্যগুলো ঠিক হলে বলুন বুক করে দিন। কোনোটা ভুল হলে বলুন কোনটা বদলাব।';
    }
    if (action === 'unclear') {
      return 'কথাটা ঠিক বুঝতে পারিনি। ' + Booking.prompt(call);
    }
    if (action === 'repeat') return null;
    if (action === 'correct' && (stage === 'confirm' || stage === 'resume')) {
      if (!['name', 'age', 'address'].includes(value)) {
        return 'কোনটা ঠিক করে বলবেন? নাম, বয়স, নাকি ঠিকানা?';
      }
      call.stage = value;
      return null;
    }
    if (action === 'name' && stage === 'name') {
      call.name = cleanField(value, 100);
      call.stage = 'age';
    } else if (action === 'age' && stage === 'age') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 216) {
        return 'বয়সটা মাস বা বছরে আরেকবার বলবেন?';
      }
      call.age = value;
      await this.checkIdentity(call);
    } else if (action === 'address' && (stage === 'address' || stage === 'resume')) {
      call.address = cleanField(value, 250);
      call.stage = 'confirm';
    } else if (action === 'yes' && stage === 'resume') {
      call.stage = 'confirm';
    } else if (action === 'no' && stage === 'resume') {
      call.address = null;
      call.stage = 'address';
    } else if (action === 'yes' && stage === 'confirm') {
      await this.book(call);
    } else if (action === 'no' && stage === 'confirm') {
      return 'কোনটা ঠিক করে বলবেন? নাম, বয়স, নাকি ঠিকানা?';
    } else {
      return 'কথাটা ঠিক বুঝতে পারিনি। ' + Booking.prompt(call);
    }
    return null;
  }

  static afterBooking(call, action) {
    const serial = call.serial;
    if (action === 'yes') {
      call.ended = 1;
      return 'ধন্যবাদ। ভালো থাকবেন।';
    }
    if (action === 'clarify_booking') return 'সিরিয়াল বা সময় আবার বলব? শুনতে পেলে বলুন, শুনেছি।';
    if (action === 'repeat_serial') {
      return `আপনার সিরিয়াল ${toBnDigits(serial)} নম্বর।`;
    }
    if (action === 'repeat_time') {
      return confirmation(serial).split('। ', 2)[1];
    }
    if (action === 'reschedule') {
      return confirmation(serial) + ' সময় বদলানোর জন্য ডাক্তারের সঙ্গে কথা বলবেন।';
    }
    return confirmation(serial) + ' সিরিয়াল আর সময় ঠিকমতো শুনতে পেরেছেন?';
  }

  async checkIdentity(call) {
    const key = nameKey(call.name);
    const existing = await this.db
      .prepare(
        'SELECT serial FROM appointments WHERE clinic = ? AND phone = ? AND name_key = ? AND age = ?',
      )
      .bind(call.clinic, call.phone, key, call.age)
      .first();

    if (existing) {
      call.stage = 'booked';
      call.serial = existing.serial;
      return;
    }
    if (call.address) {
      call.stage = 'confirm';
      return;
    }
    const { results } = await this.db
      .prepare(
        'SELECT name, address FROM calls WHERE clinic = ? AND phone = ? AND age = ? ' +
        'AND generation = ? AND address IS NOT NULL AND serial IS NULL ' +
        'AND stage = ? AND id != ? ORDER BY rowid DESC',
      )
      .bind(call.clinic, call.phone, call.age, call.generation, 'confirm', call.id)
      .all();

    const matched = (results || []).find((row) => nameKey(row.name) === key);
    call.stage = matched ? 'resume' : 'address';
    call.address = matched ? matched.address : null;
  }

  async book(call) {
    const key = nameKey(call.name);
    for (let attempt = 0; attempt < 5; attempt++) {
      const existing = await this.db
        .prepare(
          'SELECT serial FROM appointments WHERE clinic = ? AND phone = ? AND name_key = ? AND age = ?',
        )
        .bind(call.clinic, call.phone, key, call.age)
        .first();
      if (existing) {
        call.stage = 'booked';
        call.serial = existing.serial;
        return;
      }
      const nextRow = await this.db
        .prepare('SELECT COALESCE(MAX(serial), 0) + 1 AS next_serial FROM appointments WHERE clinic = ?')
        .bind(call.clinic)
        .first();
      const serial = Number(nextRow?.next_serial ?? 1);
      try {
        await this.db
          .prepare(
            'INSERT INTO appointments (clinic, serial, phone, name, name_key, age, address) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?)',
          )
          .bind(call.clinic, serial, call.phone, call.name, key, call.age, call.address)
          .run();
        call.stage = 'booked';
        call.serial = serial;
        return;
      } catch (err) {
        if (!String(err).includes('UNIQUE')) throw err;
      }
    }
    throw new Error('বুকিং সম্পন্ন করা যায়নি।');
  }
}
