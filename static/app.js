const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('bn-BD', {useGrouping: false});
const date = new Intl.DateTimeFormat('bn-BD', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'});
const dhakaDateParts = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Dhaka',
});
const modes = {off: 'সিস্টেম বন্ধ', scheduled: 'নির্ধারিত সময়ের অপেক্ষায়', open: 'সিরিয়াল চলছে',
  cancelled: 'চেম্বার বাতিল', full: '৬০টি সিরিয়াল পূর্ণ'};

let key;
let demo = false;
let doctor;
let call;
let lastReply;
let busy = false;
const voiceTurns = new VoiceTurns(
  (text) => run(async () => {
    await sendTurn(text);
    byId('utterance').value = '';
  }),
  (message, phase) => {
    audioStatus(message);
    byId('audio-status').dataset.phase = phase || '';
    byId('mic').textContent = phase === 'speaking'
      ? 'এখন এজেন্ট বলছে'
      : phase === 'listening'
        ? 'শুনছি… (থামাতে বা পাঠাতে চাপুন)'
        : 'মাইক্রোফোনে বলুন (ঐচ্ছিক)';
  },
  (text) => { byId('utterance').value = text; },
  async (text, signal) => {
    if (!demo || !key || !text) return null;
    const response = await fetch('/api/demo/tts', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
      body: JSON.stringify({text}),
      signal,
    });
    if (!response.ok) return null;
    return URL.createObjectURL(await response.blob());
  },
);

function serialMessage(serial) {
  return `আপনার সিরিয়াল ${number.format(serial)} নম্বর।`;
}

function demoAudio(reply) {
  const {route, stage, message, serial, ended} = reply;
  if (route === 'announcement') return 'cancelled';
  if (route === 'doctor') return 'forward';
  if (route === 'ended') return 'ended';
  if (ended) return 'thanks';
  if (message.startsWith('আপনি কি শুনতে পাচ্ছেন?')) return 'silence';
  if (message.startsWith('কোনটা ঠিক করে বলবেন?')) return 'correct';
  if (message.startsWith('বয়সটা মাস বা বছরে')) return 'age';
  if (message.startsWith('সিরিয়াল বা সময় আবার বলব?')) return null;
  if (serial) {
    if (message.startsWith('শুক্রবার')) return `time-${serial}`;
    if (message === serialMessage(serial)) return `serial-${serial}`;
    if (message.includes('সময় বদলানোর জন্য')) return 'reschedule';
    return `booking-${serial}`;
  }
  if (message.startsWith('হ্যালো। এই নম্বর থেকে আগে')) return 'hello-returning';
  if (message.startsWith('হ্যালো।')) return 'hello';
  return stage;
}

function simulatedThursday() {
  const parts = Object.fromEntries(dhakaDateParts.formatToParts(new Date()).map(({type, value}) => [type, value]));
  const day = new Date(Date.UTC(+parts.year, parts.month - 1, +parts.day));
  day.setUTCDate(day.getUTCDate() + (4 - day.getUTCDay() + 7) % 7);
  return day.toISOString().slice(0, 10) + 'T19:00';
}

async function api(path, data = {}) {
  const connectionError = 'সার্ভারের সঙ্গে সংযোগ করা যায়নি। আবার চেষ্টা করুন।';
  const response = await fetch('/api/' + path, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
    body: JSON.stringify(demo ? {...data, demo_time: byId('demo-time').value} : data),
  }).catch(() => { throw new Error(connectionError); });
  if (response.status === 401) throw new Error('অ্যাক্সেস কোডটি গ্রহণ করা হয়নি। কোডটি মিলিয়ে আবার চেষ্টা করুন।');
  const result = await response.json().catch(() => { throw new Error(connectionError); });
  if (!response.ok) throw new Error(result.error || connectionError);
  return result;
}

function showError(error, errorId = 'error') {
  const alert = byId(errorId) ?? byId('error');
  alert.textContent = error ? error.message : '';
  alert.hidden = !error;
}

async function run(work, button, errorId = 'error') {
  if (busy) return;
  busy = true;
  if (button) button.disabled = true;
  showError(null, errorId);
  try {
    await work();
  } catch (error) {
    showError(error, errorId);
  } finally {
    if (button) button.disabled = false;
    busy = false;
  }
}

function render(data) {
  doctor = data;
  const effectiveMode = data.cancelled && data.enabled && data.mode === 'scheduled'
    ? 'cancelled' : data.mode;
  byId('clinic').textContent = date.format(new Date(data.clinic));
  byId('current-status').textContent = modes[effectiveMode];
  byId('current-status').dataset.mode = effectiveMode;
  byId('toggle').setAttribute('aria-checked', data.enabled);
  byId('switch-caption').textContent = data.enabled
    ? 'চালু · বৃহস্পতিবার সন্ধ্যা ৭টা থেকে'
    : 'বন্ধ · কল সরাসরি ডাক্তারের ফোনে';
  byId('cancel').textContent = data.cancelled
    ? 'এই সপ্তাহের চেম্বার পুনরায় চালু করুন'
    : 'এই সপ্তাহের চেম্বার বাতিল করুন';
  byId('count').textContent = number.format(data.count);
  byId('progress').value = data.count;
  byId('empty').hidden = data.count > 0;
  byId('table-wrap').hidden = !data.count;
  byId('appointments').replaceChildren(...data.appointments.map((entry) => {
    const row = document.createElement('tr');
    for (const content of [number.format(entry.serial), entry.time, entry.name, entry.age_text, entry.address, entry.phone]) {
      const cell = row.insertCell();
      cell.textContent = content;
    }
    return row;
  }));
}

function appendMessage(text, caller = false) {
  const item = document.createElement('li');
  item.classList.toggle('caller', caller);
  item.textContent = text;
  const messages = byId('messages');
  messages.append(item);
  messages.scrollTop = messages.scrollHeight;
}

function updateCall(result) {
  voiceTurns.stop();
  lastReply = result;
  appendMessage(result.message);
  call = result.ended || result.route !== 'agent' ? undefined : {
    id: result.call_id || call?.id, stage: result.stage,
  };
  byId('call-actions').hidden = !call;
  byId('play').hidden = false;
  if (call) voiceTurns.speak(result, true);
  else {
    voiceTurns.close();
    if (result.route !== 'ended') voiceTurns.speak(result, false);
    else audioStatus('');
  }
}

function audioStatus(text) {
  byId('audio-status').textContent = text;
  byId('audio-status').hidden = !text;
}

byId('login').addEventListener('submit', (event) => {
  event.preventDefault();
  const button = event.submitter ?? byId('login').querySelector('button');
  const label = button.textContent;
  run(async () => {
    button.textContent = 'যাচাই করা হচ্ছে…';
    try {
      key = byId('key').value.trim();
      render(await api('doctor'));
      byId('key').value = '';
      byId('login-card').hidden = true;
      byId('dashboard').hidden = false;
      byId('logout').hidden = false;
    } finally {
      button.textContent = label;
    }
  }, button, 'login-error');
});

byId('logout').addEventListener('click', () => location.reload());
byId('toggle').addEventListener('click', () => run(async () => {
  render(await api('doctor', {change: doctor.enabled ? 'disable' : 'enable'}));
}, byId('toggle')));

byId('cancel').addEventListener('click', () => run(async () => {
  if (doctor.cancelled || window.confirm('এই সপ্তাহের চেম্বার বাতিল করবেন?')) {
    render(await api('doctor', {change: doctor.cancelled ? 'restore' : 'cancel'}));
  }
}, byId('cancel')));

byId('demo-time').addEventListener('change', () => run(async () => render(await api('doctor'))));

byId('dial').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    voiceTurns.close();
    if (call) await sendTurn('', 'hangup');
    byId('messages').replaceChildren();
    audioStatus('');
    updateCall(await api('demo/start', {phone: byId('phone').value}));
    if (call) byId('utterance').focus();
  }, event.submitter);
});

async function sendTurn(text, action) {
  if (!call) return;
  voiceTurns.stop();
  if (action === 'hangup') voiceTurns.close();
  const result = await api('demo/turn', {call_id: call.id, text, action});
  if (text) appendMessage(text, true);
  updateCall(result);
  if (result.serial) render(await api('doctor'));
}

byId('say').addEventListener('submit', (event) => {
  event.preventDefault();
  run(async () => {
    const utterance = byId('utterance');
    await sendTurn(utterance.value);
    utterance.value = '';
    if (call) utterance.focus();
  }, event.submitter);
});
byId('hangup').addEventListener('click', () => run(() => sendTurn('', 'hangup'), byId('hangup')));
byId('mute').addEventListener('click', () => run(() => sendTurn(''), byId('mute')));

byId('play').addEventListener('click', () => voiceTurns.speak(lastReply, Boolean(call)));
byId('mic').addEventListener('click', () => voiceTurns.listen());

byId('demo-time').value = simulatedThursday();
fetch('/api/config').then((response) => response.json()).then((config) => {
  demo = config.demo;
  byId('demo-card').hidden = !demo;
  byId('demo-login').hidden = !demo;
}).catch(showError);

window.setInterval(() => {
  if (!demo && doctor && !busy) run(async () => render(await api('doctor')));
}, 15000);
