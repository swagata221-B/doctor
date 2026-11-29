import hashlib
import json
import os
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import DEFAULT_MODEL_ID, DEFAULT_VOICE_ID, VOICE_FILES, make_handler
from booking import Booking, DHAKA, confirmation, slot
from dialogue import interpret


THURSDAY = datetime(2026, 12, 3, 19, tzinfo=DHAKA)
PHONE = '01700000001'


class ChamberTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db_path = Path(directory.name) / 'chamber.sqlite3'
        self.booking = Booking(self.db_path)
        self.now = THURSDAY
        self.booking.dashboard(self.now, 'enable')

    def start(self, phone=PHONE):
        return self.booking.start(self.now, phone)

    def say(self, call_id, text):
        return self.booking.turn(self.now, call_id, None, text, interpreter=interpret)

    def prepare(self, name, phone=PHONE):
        call = self.start(phone)['call_id']
        self.say(call, name)
        self.say(call, 'ওর বয়স দুই বছর ছয় মাস')
        response = self.say(call, 'মিরপুর, ঢাকা')
        self.assertEqual(response['stage'], 'confirm')
        return call

    def test_schedule_and_slots(self):
        self.assertEqual(self.booking.start(self.now - timedelta(seconds=1), PHONE)['reason'], 'scheduled')
        self.assertEqual(self.start()['route'], 'agent')
        self.assertEqual(self.booking.start(self.now + timedelta(hours=14, minutes=30), PHONE)['reason'], 'scheduled')
        self.assertEqual([slot(i) for i in (1, 2, 8, 60)],
                         ['সকাল ৯:৩০', 'সকাল ৯:৩৭', 'সকাল ১০:১৯', 'বিকেল ৪:২৩'])

    def test_followups_and_same_phone_sibling(self):
        call = self.prepare('মায়া আক্তার')
        self.assertIn('ঠিকানা মিরপুর', self.say(call, 'আরেকবার বলবেন?')['message'])
        response = self.say(call, 'হ্যাঁ সব ঠিক আছে')
        self.assertEqual(response['serial'], 1)
        self.assertIn(confirmation(1), response['message'])
        self.assertIn('সকাল ৯ বেজে ৩০', self.say(call, 'কয়টায় যেতে হবে')['message'])
        self.assertEqual(self.say(call, 'সিরিয়াল কত বললেন')['message'], 'আপনার সিরিয়াল ১ নম্বর।')
        self.assertIn(confirmation(1), self.say(call, 'আট না নয়, শুনিনি')['message'])
        self.assertIn('শুনতে পাচ্ছেন', self.say(call, '')['message'])
        self.booking.turn(self.now, call, 'hangup')
        second = self.start('+8801700000001')
        self.assertIn('আগে কল', second['message'])
        self.say(second['call_id'], 'মায়া  আক্তার')
        self.assertEqual(self.say(second['call_id'], '৩০ মাস')['serial'], 1)
        sibling = self.prepare('সায়ান আক্তার')
        self.assertEqual(self.say(sibling, 'ঠিক আছে')['serial'], 2)

    def test_confirmation_understands_bangla_banglish_and_english(self):
        replies = ('hae', 'HAE!', 'হ্যাঁ, সব ঠিক আছে', 'জ্বী', 'ji, shob thik ase',
                   'yes, all correct', 'হ্যাঁ, কোনো ভুল নেই', 'yes, book it')
        for index, reply in enumerate(replies, start=1):
            with self.subTest(reply=reply):
                call = self.prepare(f'নমুনা রোগী {index}')
                result = self.say(call, reply)
                self.assertEqual(result['serial'], index)
        self.assertEqual(self.booking.dashboard(self.now)['count'], len(replies))

    def test_corrections_and_uncertainty_do_not_book(self):
        call = self.prepare('স্বাগতা')
        for reply in ('hae?', 'maybe', 'হুম', 'জি বুঝেছি', 'hae but not sure',
                      'না', 'nope', 'thik nai', 'আবার বলবেন?', 'একটু দাঁড়ান'):
            with self.subTest(reply=reply):
                result = self.say(call, reply)
                self.assertEqual(result['stage'], 'confirm')
                self.assertNotIn('serial', result)
        self.assertEqual(self.say(call, 'hae, kintu thikana bhul')['stage'], 'address')
        self.assertEqual(self.say(call, 'ধানমন্ডি')['stage'], 'confirm')
        self.assertEqual(self.say(call, 'yes but age is wrong')['stage'], 'age')
        self.assertEqual(self.say(call, '১২')['stage'], 'confirm')
        self.assertEqual(self.booking.dashboard(self.now)['count'], 0)
        self.assertEqual(self.say(call, 'hae')['serial'], 1)
        self.assertIn('সকাল ৯ বেজে ৩০', self.say(call, 'what time again?')['message'])
        self.assertEqual(self.booking.dashboard(self.now)['count'], 1)

    def test_spoken_acknowledgement_closes_call_without_rebooking(self):
        replies = ('হ্যাঁ', 'জ্বি', 'জ্বি জ্বি জ্বি', 'হ্যাঁ শুনছি', 'হ্যাঁ পারছি', 'সি হ্যাঁ পারছি', 'জি শুনতে পাচ্ছি')
        for index, reply in enumerate(replies, 1):
            with self.subTest(reply=reply):
                call = self.prepare(f'নমুনা {index}')
                declined = self.say(call, 'না, না')
                self.assertIn('কোনটা ঠিক করে বলবেন?', declined['message'])
                self.assertNotIn('serial', declined)
                self.assertEqual(self.say(call, 'জ্বি, জ্বি, জ্বি')['serial'], index)
                self.assertIn('আবার বলব?', self.say(call, 'আচ্ছা')['message'])
                self.assertIn(confirmation(index), self.say(call, 'অ্যাঁ?')['message'])
                self.assertFalse(self.say(call, 'হ্যাঁ শুনতে পাচ্ছি না')['ended'])
                result = self.say(call, reply)
                self.assertTrue(result['ended'])
                self.assertIn('ধন্যবাদ', result['message'])
        self.assertEqual(self.booking.dashboard(self.now)['count'], len(replies))

    def test_incomplete_booking_and_correction(self):
        first_call = self.prepare('নাবিলা খান')
        self.booking.turn(self.now, first_call, 'hangup')
        self.assertEqual(self.booking.dashboard(self.now)['count'], 0)
        call = self.start()['call_id']
        self.say(call, 'নাবিলা খান')
        self.assertEqual(self.say(call, '৩০ মাস')['stage'], 'resume')
        self.assertEqual(self.say(call, 'হ্যাঁ')['stage'], 'confirm')
        self.assertEqual(self.say(call, 'বয়স ভুল হয়েছে')['stage'], 'age')
        checked = self.say(call, 'দেড় বছর')
        self.assertIn('১ বছর ৬ মাস', checked['message'])
        self.assertEqual(self.say(call, 'ঠিক আছে')['serial'], 1)
        self.assertEqual(Booking(self.db_path).dashboard(self.now)['count'], 1)

    def test_doctor_override_and_weekly_cancellation(self):
        pending = self.prepare('নমুনা রহমান')
        self.booking.dashboard(self.now, 'disable')
        self.assertEqual(self.start()['reason'], 'off')
        self.assertEqual(self.say(pending, 'ঠিক আছে')['route'], 'doctor')
        self.assertEqual(self.booking.start(self.now + timedelta(days=7), PHONE)['reason'], 'off')
        self.booking.dashboard(self.now, 'enable')
        self.assertEqual(self.say(pending, 'ঠিক আছে')['route'], 'doctor')
        self.assertEqual(self.booking.dashboard(self.now)['count'], 0)
        confirmed = self.prepare('মায়া রহমান')
        self.assertEqual(self.say(confirmed, 'ঠিক আছে')['serial'], 1)
        self.booking.dashboard(self.now, 'cancel')
        self.assertEqual(self.start()['message'],
                         'দুঃখিত, এই সপ্তাহে ডাক্তার বসছেন না, সিরিয়াল এখন বন্ধ।')
        self.assertEqual(self.say(confirmed, 'আরেকবার বলুন')['route'], 'announcement')
        self.assertEqual(self.booking.dashboard(self.now)['count'], 1)
        self.assertEqual(self.booking.start(self.now + timedelta(days=7), PHONE)['route'], 'agent')
        self.booking.dashboard(self.now, 'restore')
        self.assertEqual(self.start()['route'], 'agent')

    def test_simultaneous_last_slots(self):
        calls = [self.prepare(f'নমুনা {i}', f'017{i:08}') for i in range(62)]
        with ThreadPoolExecutor(max_workers=16) as pool:
            results = list(pool.map(lambda call: self.say(call, 'ঠিক আছে'), calls))
        self.assertEqual(sorted(r['serial'] for r in results if 'serial' in r), list(range(1, 61)))
        self.assertEqual(sum(r['route'] == 'doctor' for r in results), 2)
        self.assertEqual(self.start()['reason'], 'full')
        roster = self.booking.dashboard(self.now + timedelta(hours=15))
        self.assertEqual(roster['appointments'][-1]['time'], 'বিকেল ৪:২৩')

    def test_http_public_page_and_separate_access(self):
        handler = make_handler(self.booking, 'test-doctor', 'test-voice', True, 'test-destination')
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        with urlopen(origin) as response:
            page = response.read().decode()
            self.assertIn('ডাক্তারের কন্ট্রোল প্যানেল', page)
            self.assertIn('real phone not connected', page)
        self.assertIn('hello-returning.mp3', VOICE_FILES)
        for filename in VOICE_FILES:
            with urlopen(origin + '/voice/' + filename) as response:
                self.assertEqual(response.headers.get_content_type(), 'audio/mpeg')
                self.assertGreater(len(response.read()), 1000)
        with self.assertRaises(HTTPError) as missing:
            urlopen(origin + '/voice/not-a-real-clip.mp3')
        self.assertEqual(missing.exception.code, 404)

        def post(path, payload, key=None):
            headers = {'Content-Type': 'application/json'}
            if key:
                headers['Authorization'] = f'Bearer {key}'
            request = Request(origin + path, json.dumps(payload).encode(), headers)
            with urlopen(request) as response:
                return json.load(response)

        with self.assertRaises(HTTPError) as denied:
            post('/api/doctor', {'change': 'disable'}, 'test-voice')
        self.assertEqual(denied.exception.code, 401)
        with self.assertRaises(HTTPError) as denied:
            post('/api/voice/start', {'phone': PHONE}, 'test-doctor')
        self.assertEqual(denied.exception.code, 401)
        demo_time = self.now.isoformat()
        start = post('/api/demo/start', {'phone': PHONE, 'demo_time': demo_time}, 'test-doctor')
        self.assertTrue(start['message'].startswith('হ্যালো।'))
        turn = post('/api/demo/turn', {'call_id': start['call_id'], 'text': 'মায়া',
                                      'demo_time': demo_time}, 'test-doctor')
        self.assertEqual(turn['stage'], 'age')
        for answer, stage in (('১২', 'address'), ('mirpur', 'confirm')):
            turn = post('/api/demo/turn', {'call_id': start['call_id'], 'text': answer,
                                          'demo_time': demo_time}, 'test-doctor')
            self.assertEqual(turn['stage'], stage)
        turn = post('/api/demo/turn', {'call_id': start['call_id'], 'text': 'hae',
                                      'demo_time': demo_time}, 'test-doctor')
        self.assertEqual(turn['serial'], 1)
        roster = post('/api/doctor', {'demo_time': demo_time}, 'test-doctor')
        self.assertEqual(roster['appointments'][0]['serial'], turn['serial'])
        self.assertEqual(roster['appointments'][0]['time'], turn['time'])
        post('/api/doctor', {'change': 'disable'}, 'test-doctor')
        route = post('/api/voice/start', {'phone': PHONE}, 'test-voice')
        self.assertEqual(route['destination'], 'test-destination')

    def test_demo_tts_cache_and_auth(self):
        cache_dir = Path(self.db_path).parent / 'tts_cache'
        cache_dir.mkdir()
        voice_id = os.environ.get('ELEVENLABS_VOICE_ID') or DEFAULT_VOICE_ID
        model_id = os.environ.get('ELEVENLABS_MODEL_ID') or DEFAULT_MODEL_ID
        text = 'হ্যালো। পরীক্ষামূলক অডিও।'
        digest = hashlib.sha256(f'{voice_id}:{model_id}:{text}'.encode('utf-8')).hexdigest()
        (cache_dir / f'{digest}.mp3').write_bytes(b'ID3fake-mp3-bytes')
        handler = make_handler(self.booking, 'test-doctor', 'test-voice', True, 'test-destination', tts_cache=cache_dir)
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f'http://127.0.0.1:{server.server_port}'
        req = Request(origin + '/api/demo/tts', json.dumps({'text': text}).encode(),
                      {'Content-Type': 'application/json', 'Authorization': 'Bearer test-doctor'})
        with urlopen(req) as response:
            self.assertEqual(response.headers.get_content_type(), 'audio/mpeg')
            self.assertEqual(response.read(), b'ID3fake-mp3-bytes')
        with self.assertRaises(HTTPError) as bad_auth:
            urlopen(Request(origin + '/api/demo/tts', json.dumps({'text': text}).encode(),
                            {'Content-Type': 'application/json', 'Authorization': 'Bearer test-voice'}))
        self.assertEqual(bad_auth.exception.code, 401)
        with self.assertRaises(HTTPError) as bad_text:
            urlopen(Request(origin + '/api/demo/tts', json.dumps({'text': ''}).encode(),
                            {'Content-Type': 'application/json', 'Authorization': 'Bearer test-doctor'}))
        self.assertEqual(bad_text.exception.code, 400)


if __name__ == '__main__':
    unittest.main()
