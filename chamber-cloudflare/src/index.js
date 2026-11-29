import { Booking, parseDemoTime } from './booking.js';
import { interpret } from './dialogue.js';

const ACTIONS = new Set([
  'name', 'age', 'address', 'yes', 'no', 'correct', 'repeat', 'repeat_time',
  'repeat_serial', 'reschedule', 'silence', 'unclear', 'hangup',
]);

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

function jsonReply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
    },
  });
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function isAuthorized(request, expectedToken) {
  if (!expectedToken) return false;
  const actual = request.headers.get('Authorization') || '';
  return timingSafeEqual(actual, `Bearer ${expectedToken}`);
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > 8192) throw new Error('অনুরোধটি বেশি বড়।');
  if (!text) return {};
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('অনুরোধের তথ্য ঠিক নেই।');
  }
  return payload;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function synthesizeTts(text, env) {
  if (typeof text !== 'string' || !text.trim() || text.length > 500) {
    throw new Error('অডিও টেক্সটটি ঠিক নেই।');
  }
  const voiceId = env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
  const modelId = env.ELEVENLABS_MODEL_ID || 'eleven_v3';
  const cacheKey = await sha256Hex(`${voiceId}:${modelId}:${text}`);

  const cached = await env.DB
    .prepare('SELECT audio FROM tts_cache WHERE cache_key = ?')
    .bind(cacheKey)
    .first();
  if (cached?.audio) {
    return new Uint8Array(cached.audio);
  }

  const apiKey = (env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) return null;

  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'audio/mpeg',
    },
    body: JSON.stringify({ text, model_id: modelId }),
  });

  if (!response.ok) {
    throw new Error('TTS_UPSTREAM_ERROR');
  }

  const audioBytes = new Uint8Array(await response.arrayBuffer());
  await env.DB
    .prepare('INSERT OR IGNORE INTO tts_cache (cache_key, audio) VALUES (?, ?)')
    .bind(cacheKey, audioBytes)
    .run();
  return audioBytes;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const demo = env.DEMO_MODE === 'true';

    if (method === 'GET' && path === '/api/config') {
      return jsonReply(200, { demo });
    }

    if (!path.startsWith('/api/')) {
      return env.ASSETS.fetch(request);
    }

    const allowed = new Set([
      '/api/doctor', '/api/demo/start', '/api/demo/turn', '/api/demo/tts',
      '/api/voice/start', '/api/voice/turn',
    ]);
    if (!allowed.has(path)) {
      return jsonReply(404, { error: 'পাতাটি পাওয়া যায়নি।' });
    }

    const isDemo = path.startsWith('/api/demo/');
    const token = path.startsWith('/api/voice/') ? env.CHAMBER_VOICE_KEY : env.CHAMBER_DOCTOR_KEY;
    if ((isDemo && !demo) || !isAuthorized(request, token)) {
      return jsonReply(401, { error: 'অ্যাক্সেস কোডটি দেখুন।' });
    }

    if (method !== 'POST' && path !== '/api/doctor') {
      return jsonReply(405, { error: 'POST প্রয়োজন।' });
    }

    if (path === '/api/demo/tts') {
      try {
        const payload = await readBody(request);
        const audio = await synthesizeTts(payload.text, env);
        if (!audio) return jsonReply(503, { error: 'TTS key not configured.' });
        return new Response(audio, {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', ...SECURITY_HEADERS },
        });
      } catch (err) {
        if (err.message === 'TTS_UPSTREAM_ERROR') {
          return jsonReply(502, { error: 'TTS service unavailable.' });
        }
        return jsonReply(400, { error: err.message || 'অনুরোধের তথ্য ঠিক নেই।' });
      }
    }

    try {
      const payload = method === 'POST' ? await readBody(request) : {};
      let nowMs = Date.now();
      if (demo && token === env.CHAMBER_DOCTOR_KEY && payload.demo_time) {
        nowMs = parseDemoTime(payload.demo_time);
      }

      const booking = new Booking(env.DB);
      let result;
      if (path === '/api/doctor') {
        result = await booking.dashboard(nowMs, payload.change ?? null);
      } else if (path.endsWith('/start')) {
        result = await booking.start(nowMs, payload.phone);
      } else {
        const action = payload.action;
        const value = payload.value;
        const callId = payload.call_id;
        if (isDemo && action !== 'hangup') {
          const speech = payload.text ?? '';
          if (typeof speech !== 'string' || speech.length > 250) {
            throw new Error('কথাটা আরেকবার বলবেন?');
          }
          result = await booking.turn(nowMs, callId, null, speech, interpret);
        } else {
          if (!ACTIONS.has(action)) throw new Error('কথার উদ্দেশ্যটি বোঝা যায়নি।');
          result = await booking.turn(nowMs, callId, action, value);
        }
      }

      if (path.startsWith('/api/voice/') && result.route === 'doctor') {
        result.destination = env.CHAMBER_DOCTOR_DESTINATION || null;
      }
      return jsonReply(200, result);
    } catch (err) {
      return jsonReply(400, { error: err.message || 'অনুরোধের তথ্য ঠিক নেই।' });
    }
  },
};
